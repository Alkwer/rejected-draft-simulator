// @ts-check
import { isAuditThreshold as isThreshold, validAuditThresholds } from "../web/audit-threshold.js";
import { sketchIds } from "./save.js";
import { requestError } from "./web-request-limits.js";

const STALE_SAVE_MS = 90000;
const SLIDER_WAIT_MS = 90000;
const CONFIRM_WAIT_MS = 30000;

export function auditSettings(options, board) {
  const max = board.save?.state?.fundamentals?.maxVictories;
  const { opening = 150, opus = 5 } = options ?? {};
  if (!options || typeof options !== "object" || Array.isArray(options)
      || !validAuditThresholds({ opening, opus }) || opening > max || !isThreshold(max)) {
    throw requestError("Use multiples of 5 with Opus below opening and opening at most Max Victories.");
  }
  return { opening, opus, max };
}

// Portfolio Review ranks the whole gallery below one shared threshold. Let the
// game choose opponents and apply Victory Lap / Overkill credits itself.
export function auditProgress(board, sketches, settings, previousStage, { previousVictories = null } = {}) {
  const s = board.save.state;
  const { opening, opus, max } = settings;
  if (!s.reviewAuditUnlocked || !s.autoAdvanceActive || !s.autoChallengeActive || s.randomizerActive) {
    throw Error("Unlock Review Audit, enable Portfolio Review and Auto-Challenge, and turn Randomizer off.");
  }
  if (s.fundamentals?.maxVictories !== max || !isThreshold(s.reviewAuditLimit) || s.reviewAuditLimit > max) {
    throw Error("Check Audit Threshold and Max Victories in the game before restarting.");
  }
  const ids = sketchIds(s.availableSketches);
  const hidden = new Set(sketchIds(s.hiddenSketches) ?? []);
  const victories = id => s.sketchVictories[id] ?? 0;
  const runVictories = id => s.sketchRunVictories?.[id] ?? 0;
  if (!ids?.length || !s.sketchVictories
      || (s.sketchRunVictories != null && (typeof s.sketchRunVictories !== "object" || Array.isArray(s.sketchRunVictories)))
      || ids.some(id => !Object.hasOwn(sketches, id)
        || !Number.isSafeInteger(victories(id)) || victories(id) < 0
        || !Number.isSafeInteger(runVictories(id)) || runVictories(id) < 0)) {
    throw Error("The Steam board or victory counts could not be verified. Check the game catalog.");
  }
  const glossary = Array.isArray(s.glossaryUnlocks) ? new Set(sketchIds(s.glossaryUnlocks) ?? []) : null;
  const remaining = ids.filter(id => victories(id) < max);
  const isEnabled = id => !hidden.has(id) && !(s.portfolioPriorityUnlocked && s.sketchPriorities?.[id] === 0);
  const enabled = remaining.filter(isEnabled);
  const skipped = remaining.filter(id => !isEnabled(id)).map(id => sketches[id].name ?? id);
  const opuses = enabled.filter(id => sketches[id].rarity === "opus");
  // Ununlocked (unscrambled) Opuses are not skipped by default even when unbeatable; do not hold the short threshold for them.
  const trackedOpuses = glossary ? opuses.filter(id => glossary.has(id) || victories(id) > 0) : opuses;
  const below = trackedOpuses.filter(id => victories(id) < opus);
  const resumedAboveOpus = previousStage === "opus" && s.reviewAuditLimit === opus && previousVictories != null
    && !below.includes(s.lastEnemyId)
    && below.every(id => victories(id) <= (previousVictories[id] ?? 0))
    && ids.some(id => (previousVictories[id] ?? 0) >= opus && victories(id) > (previousVictories[id] ?? 0));
  const started = previousStage === "opus" || ids.some(id => sketches[id].rarity === "opus"
    && (id === s.lastEnemyId || runVictories(id) > 0));
  const stage = !enabled.length ? "complete"
    : !below.length || resumedAboveOpus || previousStage === "finish" ? "finish"
    : started ? "opus" : "opening";
  const threshold = stage === "opening" ? opening : stage === "opus" ? opus : max;
  const maxed = ids.length - remaining.length;
  const progress = `${maxed}/${ids.length} maxed.`;
  const message = {
    opening: `Building up to ${opening}. Waiting for the first Opus. ${progress}`,
    opus: `Opus round at ${opus}. ${below.length} below the threshold. ${progress}`,
    finish: `Finishing at ${max}. ${progress}`,
    complete: skipped.length
      ? `Active sketches finished. ${progress} Check hidden or priority 0 sketches before using Temporal Skips.`
      : `Board complete. ${progress} Check milestones before using Temporal Skips.`,
  }[stage];
  return { stage, threshold, maxed, total: ids.length, skipped, message };
}

// Run under the same game lock as the search, scoped to one kept board.
// Only write on a transition. A manual slider change takes precedence.
export async function monitorAudit({ initial, settings, sketches, read, input, signal, now, pause, report, pid = 0 }) {
  const { number, scope, since, minimums } = initial;
  const startedAt = now();
  let lastSave = initial.savedAt, commandMs = 0, applied, pendingSince, sliderWaitSince, lastOpusVictories, stage;
  /** @type {number | null} */
  let readFailure = null;
  function readBoard() {
    try {
      const value = read();
      readFailure = null;
      return value;
    } catch (error) {
      const failedAt = readFailure ?? (readFailure = now());
      if (now() - failedAt > STALE_SAVE_MS) throw error;
      return null;
    }
  }
  function checkBoard(board) {
    if (board.scope !== scope || board.number !== number || board.since !== since || board.savedAt < lastSave
        || board.nativeAuto || board.save.state.targetedRedrawActive) {
      throw Error("Board changed or another redraw started. Audit stopped.");
    }
    const pendingCommandMs = board.savedAt === lastSave ? commandMs : 0;
    const elapsed = now() - Math.max(startedAt, board.savedAt) - pendingCommandMs;
    if (board.savedAt > now() + 1000 || elapsed > STALE_SAVE_MS) {
      throw Error("No fresh Steam autosave. Check the game before restarting the audit.");
    }
  }
  async function runInput(action, options) {
    const before = now();
    try {
      return await input(action, options);
    } finally {
      commandMs += Math.max(0, now() - before);
    }
  }
  while (!signal.aborted) {
    const board = readBoard();
    if (!board) {
      await pause(signal);
      continue;
    }
    checkBoard(board);
    const hasFreshSave = board.savedAt > lastSave && board.savedAt >= startedAt;
    if (!hasFreshSave && sliderWaitSince == null) {
      await pause(signal);
      continue;
    }
    if (hasFreshSave) {
      lastSave = board.savedAt;
      commandMs = 0;
    }
    const current = board.save.state.reviewAuditLimit;
    const progress = auditProgress(board, sketches, settings, stage ?? applied?.stage, { previousVictories: lastOpusVictories });
    if (applied && current !== applied.threshold) {
      if (pendingSince == null || now() - pendingSince > CONFIRM_WAIT_MS) {
        throw Error("Audit Threshold changed or was not saved. Check the slider before restarting.");
      }
      await pause(signal);
      continue;
    }
    pendingSince = null;
    stage = progress.stage;
    const desired = progress.threshold;
    if (!applied || current !== desired) {
      const live = await runInput("InspectAudit", { minimums, pid, signal });
      if (signal.aborted) return;
      if (!Number.isSafeInteger(live.pid) || live.pid < 1 || (pid && pid !== live.pid)) {
        throw Error("The game window or Audit Threshold does not match the Steam save.");
      }
      pid = live.pid;
      if (live.ready === false) {
        const waitMessage = live.message || "Show the Audit Threshold slider under Portfolio Review in the game.";
        if (sliderWaitSince == null) sliderWaitSince = now();
        else if (now() - sliderWaitSince > SLIDER_WAIT_MS) throw Error(waitMessage);
        report({ ...progress, message: waitMessage });
        await pause(signal);
        continue;
      }
      sliderWaitSince = null;
      if (live.threshold !== current || live.max !== settings.max) {
        throw Error("The game window or Audit Threshold does not match the Steam save.");
      }
      if (current !== desired) {
        const latest = readBoard();
        if (!latest) {
          await pause(signal);
          continue;
        }
        checkBoard(latest);
        if (latest.savedAt !== lastSave) continue;
        const result = await runInput("SetAudit", { minimums, pid, signal, current, desired, max: settings.max });
        if (signal.aborted) return;
        if (result.threshold !== desired || result.pid !== pid) throw Error("The game did not confirm Audit Threshold.");
        pendingSince = now();
      }
    }
    sliderWaitSince = null;
    applied = progress;
    lastOpusVictories = progress.stage === "opus" && current === settings.opus
      ? { ...board.save.state.sketchVictories } : null;
    if (pendingSince != null) report({ ...progress, message: `Confirming Audit Threshold ${desired} in the next autosave.` });
    else {
      report(progress);
      if (progress.stage === "complete") return;
    }
    await pause(signal);
  }
}
