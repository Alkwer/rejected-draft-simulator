import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { auditSettings, monitorAudit } from "./adaptive-audit.js";
import { readAmount } from "./quintessence-amount.js";
import { defaultSteamSaveDir, isSteamSave, readSaveFile, sketchIds } from "./save.js";
import { findSteamInstall } from "./steam-install.js";
import { Amount } from "./steam-quintessence.js";
import { requestError } from "./web-request-limits.js";

const rarities = ["scrap", "rough", "framed", "opus", "masterpiece"];
const integers = values => values.every(n => Number.isSafeInteger(n) && n >= 0);
const execute = promisify(execFile);
const script = fileURLToPath(new URL("./windows-targeted-redraw.ps1", import.meta.url));

export function readRedrawSlot(dir = defaultSteamSaveDir()) {
  const marker = path.join(dir, "last-slot.txt");
  const slot = fs.readFileSync(marker, "utf8").trim();
  if (!/^[1-6]$/.test(slot)) throw Error("Select an active Steam slot in the game.");
  const save = readSaveFile(path.join(dir, `slot-${slot}.json`));
  const s = save.state;
  const board = sketchIds(s.availableSketches);
  const minimums = rarities.map(r => s.targetedRedrawMins?.[r]);
  // The available counts fall as the player farms. These totals describe the rolled board.
  const counts = rarities.map(r => s.runTotalSketchCountsByRarity?.[r]);
  if (fs.readFileSync(marker, "utf8").trim() !== slot || !isSteamSave(save)
    || s.currentSaveSlot !== Number(slot) || save.meta?.slot !== Number(slot)
    || !board || !integers([...counts, ...minimums, s.redrawCount, s.lastRedrawTime, save.meta.savedAt])) {
    throw Error("Waiting for a complete save from the active Steam slot.");
  }
  const beaten = Object.keys(s.sketchRunVictories ?? {}).filter(id => s.sketchRunVictories[id] > 0);
  return {
    scope: JSON.stringify([slot, s.multiverse?.currentUniverseId, s.multiverse?.currentUniverseStartedAt]),
    number: s.redrawCount, since: s.lastRedrawTime, savedAt: save.meta.savedAt,
    minimums, counts, board: new Set([...board, ...beaten, ...(sketchIds(s.sketchesRemovedByFirstVictory) ?? [])]),
    summary: s.showRedrawSummaryModal === true ? s.redrawSummaryData?.redrawCount : null,
    summaryEnabled: s.autoShowRedrawSummary === true, nativeAuto: s.autoRedrawConfig?.enabled === true,
    exploratory: s.targetedRedrawSearchNew === true, success: s.targetedRedrawResult === "success",
    skipConfirm: s.skipRedrawConfirmation === true,
    save,
  };
}

// Windows releases the named pipe even if the simulator exits unexpectedly.
async function acquireGame() {
  const lock = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once("error", () => reject(requestError("Another simulator is controlling the game.", 409)));
    lock.listen("\\\\.\\pipe\\rejected-draft-simulator-auto-redraw", resolve);
  });
  return () => lock.close();
}

export function windowsRedrawInput(steamDir) {
  let exe;
  return async (action, { minimums, pid = 0, summary = 0, skipConfirm = false, signal, current, desired, max }) => {
    if (!exe) {
      const install = findSteamInstall({ steamDir });
      if (!install) throw Error("The Rejected Draft Steam installation could not be found.");
      exe = path.join(install.dir, "Rejected Draft.exe");
    }
    const shell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const { stdout } = await execute(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", script, "-Action", action, "-ExpectedExe", exe, "-Minimums", minimums.join(","),
      "-ExpectedPid", String(pid), "-ExpectedSummary", String(summary), "-SkipConfirm", skipConfirm ? "1" : "0",
      ...(action === "SetAudit" ? ["-ExpectedAudit", String(current), "-NewAudit", String(desired), "-AuditMax", String(max)] : [])],
    { windowsHide: true, signal, timeout: 15000 }).catch(error => {
      throw Error(error.stderr?.trim().split(/\r?\n/)[0] || "Could not read the game's redraw controls.");
    });
    return JSON.parse(stdout.trim());
  };
}

export function createAutoRedraw({ read, input, getSketches, supported = process.platform === "win32", acquire = acquireGame,
  now = Date.now, pause = (signal) => sleep(2000, undefined, { signal }), flushMs = 0, evaluateBoardQ = null, onEvent } = {}) {
  let job;
  let status = { phase: "idle", message: "" };
  function get() { return { ...status, supported }; }

  async function boardMeetsCriteria(board, { targets, minMatchCount, minQAmount }, signal) {
    const hits = targets.filter(id => board.board.has(id));
    const targetsOk = !targets.length || hits.length >= minMatchCount;
    if (!targetsOk) return { matched: false, hits, projectedQ: null };
    if (!minQAmount) return { matched: true, hits, projectedQ: null };
    if (typeof evaluateBoardQ !== "function") {
      throw Error("Projected Q stop criteria are unavailable on this server.");
    }
    // Stop aborts a running evaluation so the search and its game lock end promptly.
    const projectedQ = await evaluateBoardQ(board, { signal });
    const projectedAmount = projectedQ != null ? Amount.from(projectedQ) : null;
    const qOk = Boolean(projectedAmount && projectedAmount.compare(minQAmount) >= 0);
    return { matched: qOk, hits, projectedQ: projectedAmount ? projectedAmount.toString() : null };
  }

  async function audit(initial, settings, signal, pid) {
    status = { ...status, phase: "auditing", message: `Watching redraw #${initial.number}. Waiting for a fresh Steam autosave.` };
    onEvent?.({ type: "audit-started", number: initial.number });
    await monitorAudit({ initial, settings, sketches: getSketches(), read, input, signal, now, pause, pid,
      report(progress) {
        status = { ...status, progress, message: `Redraw #${initial.number}. ${progress.message}` };
      },
    });
    if (!signal.aborted) {
      status.phase = "complete";
      onEvent?.({ type: "audit-complete", message: status.message });
    }
  }

  async function run(session, initial, criteria) {
    const { signal } = session;
    if (criteria.auditOnly) return audit(initial, criteria.audit, signal);
    const { minimums } = status;
    let fence, after, processId, stalled;
    while (!signal.aborted) {
      const board = read();
      if (initial.scope !== board.scope || String(minimums) !== String(board.minimums))
        throw Error("The active slot, universe or rarity minimums changed. Start a new search.");
      if (board.nativeAuto || board.exploratory || !board.summaryEnabled)
        throw Error("Enable Show Redraw Summary and turn off the game's Auto-Redraw and Find New Sketch.");
      if (after && (board.number < after.number || board.since < after.since))
        throw Error("The save moved back to an earlier board.");
      status.number = board.number;
      if (after && (board.number === after.number || board.since === after.since)) {
        if (now() - after.time > 90000) throw Error("The game did not save a new redraw. Check the game before restarting.");
      } else {
        const live = await input("Inspect", { minimums, signal });
        if (signal.aborted) return;
        if (live.pid && processId && live.pid !== processId) throw Error("The game process changed. Start a new search.");
        if (live.pid) processId = live.pid;
        if (!live.ready || !Number.isSafeInteger(live.summary) || live.summary !== board.summary) {
          fence = null;
          // Each redraw of a native search saves a new board. Without one, the search has stalled.
          const key = board.number + "/" + board.since;
          if (stalled?.key !== key) stalled = { key, time: now() };
          else if (after && now() - stalled.time > 90000)
            throw Error("The game did not finish its redraw summary. Check the game before restarting.");
          status.message = live.message || "Waiting for the completed redraw summary in the game.";
        } else {
          stalled = null;
          const key = [live.pid, live.summary, board.number, board.since].join("/");
          if (fence?.key !== key) fence = { key, time: now() };
          status.message = "Checking the completed board against a fresh Steam autosave…";
          // The game serializes its latest state when a throttled save fires and stamps savedAt then,
          // so any save stamped after the summary was seen already contains the completed board.
          if (board.savedAt >= fence.time + flushMs && board.savedAt <= now() + 1000) {
            const meets = minimums.every((min, i) => board.counts[i] >= min);
            const verdict = meets ? await boardMeetsCriteria(board, criteria, signal) : { matched: false, hits: [], projectedQ: null };
            if (signal.aborted) return;
            if (verdict.projectedQ != null) status.lastProjectedQ = verdict.projectedQ;
            if (meets && verdict.matched) {
              status = {
                ...status,
                phase: "matched",
                hits: verdict.hits,
                ...(verdict.projectedQ != null && { projectedQ: verdict.projectedQ }),
                message: `Kept redraw #${board.number}.`,
              };
              onEvent?.({ type: "matched", number: board.number, hits: verdict.hits, batches: status.batches, projectedQ: verdict.projectedQ });
              if (criteria.audit) return audit(board, criteria.audit, signal, live.pid);
              return;
            }
            if (after && minimums.some(Boolean) && (!meets || !board.success))
              throw Error("The game's targeted search ended without confirming its minimums.");
            const latest = read();
            const latestHits = criteria.targets.filter(id => latest.board.has(id));
            const latestTargetMatch = criteria.targets.length > 0 && latestHits.length >= criteria.minMatchCount && !criteria.minQAmount;
            if (latest.scope !== board.scope || latest.number !== board.number || latest.since !== board.since
              || latest.summary !== live.summary || String(latest.minimums) !== String(minimums) || latest.nativeAuto
              || latest.exploratory || !latest.summaryEnabled || (latestTargetMatch && meets)) {
              throw Error("The board or redraw settings changed before input. Check the game before restarting.");
            }
            const reply = await input("Advance", { minimums, pid: live.pid, summary: live.summary, skipConfirm: latest.skipConfirm, signal });
            if (signal.aborted) return;
            if (reply.sent !== true) throw Error("The game did not confirm the redraw command.");
            after = { number: board.number, since: board.since, time: now() };
            fence = null;
            status.batches++;
            status.message = "Waiting for the game to finish its redraw.";
          } else if (now() - fence.time > 90000) throw Error("No fresh Steam autosave arrived. Check that the game is running.");
        }
      }
      await pause(signal);
    }
  }
  return {
    get,
    async start({ action, targets = [], minimums, minMatchCount = 1, minQ = null, adaptiveAudit }, knownTarget) {
      if (!supported) throw requestError("Automatic redraw requires the Windows Steam game.", 400);
      if (job) throw requestError("A redraw search or audit is already active.", 409);
      const auditOnly = action === "audit";
      if (!Array.isArray(targets) || targets.length > 512 || !targets.every(id => typeof id === "string" && knownTarget(id)))
        throw requestError("Choose valid Steam sketches.");
      const uniqueTargets = [...new Set(targets)];
      let minQAmount = null;
      if (minQ != null && String(minQ).trim() !== "") {
        const parsed = readAmount(String(minQ).trim());
        if (!parsed || !(parsed.m > 0)) throw requestError("Enter a positive minimum Q threshold, such as 1e400.");
        minQAmount = Amount.from(parsed);
      }
      if (!auditOnly && !uniqueTargets.length && !minQAmount) {
        throw requestError("Choose at least one valid Steam sketch or a minimum Q threshold.");
      }
      const matchCount = Number(minMatchCount ?? 1);
      if (uniqueTargets.length && (!Number.isSafeInteger(matchCount) || matchCount < 1 || matchCount > uniqueTargets.length)) {
        throw requestError(`Choose a minimum match count from 1 to ${uniqueTargets.length}.`);
      }
      const initial = read();
      const settings = auditOnly || adaptiveAudit != null ? auditSettings(adaptiveAudit, initial) : null;
      if (minimums != null && (!Array.isArray(minimums) || minimums.length !== rarities.length || !integers(minimums)
        || String(minimums) !== String(initial.minimums))) throw requestError("Set the requested rarity minimums in the game first.", 409);
      const session = new AbortController();
      job = session;
      let release;
      try { release = await acquire(); } catch (error) { job = null; throw error; }
      if (session.signal.aborted) { release(); job = null; return get(); }
      status = {
        phase: "running",
        message: "Reading the game's redraw controls…",
        number: initial.number,
        targets: uniqueTargets,
        minMatchCount: uniqueTargets.length ? matchCount : 0,
        ...(settings && { adaptiveAudit: settings, auditOnly }),
        ...(minQAmount && { minQ: minQAmount.toString() }),
        minimums: initial.minimums,
        batches: 0,
      };
      if (!auditOnly) onEvent?.({ type: "started", number: initial.number, targets: status.targets, minimums: initial.minimums });
      const criteria = { targets: uniqueTargets, minMatchCount: uniqueTargets.length ? matchCount : 0, minQAmount, auditOnly, audit: settings };
      void run(session, initial, criteria).catch(error => {
        if (!session.signal.aborted) {
          const auditing = status.phase === "auditing";
          status = { ...status, phase: "error", message: error.message };
          onEvent?.({ type: "error", auditing, message: error.message, number: status.number, batches: status.batches });
        }
      }).finally(() => { release(); job = null; });
      return get();
    },
    stop() {
      if (job) {
        job.abort();
        const auditing = status.phase === "auditing";
        status = { ...status, phase: "stopped", message: auditing
          ? "Audit stopped. The game keeps its current threshold."
          : "Stopped. Any redraw already started in the game will finish." };
        onEvent?.({ type: "stopped", auditing, number: status.number, batches: status.batches });
      }
      return get();
    },
  };
}
