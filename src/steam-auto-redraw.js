import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { auditSettings, monitorAudit } from "./adaptive-audit.js";
import { projectAutoSwaps } from "./creative-pivot-plan.js";
import { readAmount } from "./quintessence-amount.js";
import { defaultSteamSaveDir, isSteamSave, readSaveFile, sketchIds, toNumber } from "./save.js";
import { findSteamInstall } from "./steam-install.js";
import { Amount } from "./steam-quintessence.js";
import { requestError } from "./web-request-limits.js";

const rarities = ["scrap", "rough", "framed", "opus", "masterpiece"];
const integers = values => values.every(n => Number.isSafeInteger(n) && n >= 0);
const script = fileURLToPath(new URL("./windows-targeted-redraw.ps1", import.meta.url));
const INPUT_TIMEOUT_MS = 15000;
const SEARCH_PAUSE_MS = 350;
// While the game searches natively or waits for the player, each Inspect walks its whole
// accessibility tree, so the loop polls slower outside the short window after its own Advance.
const BUSY_PAUSE_MS = 1500;
const FAST_WINDOW_MS = 5000;
// The game rewrites the slot file in place, so a poll can read it half written.
const SAVE_RETRY_MS = 90000;
const AUDIT_PAUSE_MS = 2000;

export function readRedrawSlot(dir = defaultSteamSaveDir()) {
  const marker = path.join(dir, "last-slot.txt");
  let slot;
  try {
    slot = fs.readFileSync(marker, "utf8").trim();
  } catch (error) {
    if (error?.code === "ENOENT") throw requestError("Select an active Steam slot in the game.", 409);
    throw error;
  }
  if (!/^[1-6]$/.test(slot)) throw requestError("Select an active Steam slot in the game.", 409);
  let save;
  try {
    save = readSaveFile(path.join(dir, `slot-${slot}.json`));
  } catch {
    throw requestError("Waiting for a complete save from the active Steam slot.", 409);
  }
  const s = save?.state;
  const board = sketchIds(s?.availableSketches);
  const minimums = rarities.map(r => s?.targetedRedrawMins?.[r]);
  // The available counts fall as the player farms. These totals describe the rolled board.
  const counts = rarities.map(r => s?.runTotalSketchCountsByRarity?.[r]);
  if (fs.readFileSync(marker, "utf8").trim() !== slot || !isSteamSave(save)
    || s.currentSaveSlot !== Number(slot) || save.meta?.slot !== Number(slot)
    || !board || !integers([...counts, ...minimums, s.redrawCount, s.lastRedrawTime, save.meta.savedAt])) {
    throw requestError("Waiting for a complete save from the active Steam slot.", 409);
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

function launchPowerShellWorker(exe) {
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  return spawn(shell, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", script, "-Persistent", "-ExpectedExe", exe,
  ], { windowsHide: true });
}

function findGameExe(steamDir) {
  const install = findSteamInstall({ steamDir });
  if (!install) throw Error("The Rejected Draft Steam installation could not be found.");
  return path.join(install.dir, "Rejected Draft.exe");
}

// One PowerShell process answers JSON-line requests, one at a time, so each command skips the
// PowerShell and UI Automation startup. Tests pass `launch` to run a stand-in worker.
export function windowsRedrawInput(steamDir, { launch = launchPowerShellWorker, findExe = findGameExe,
  timeoutMs = INPUT_TIMEOUT_MS } = {}) {
  const fallback = "Could not read the game's redraw controls.";
  let exe;
  let worker = null;
  let current = null;
  let queue = Promise.resolve();

  // Each child keeps its own handlers. They ignore a child that is no longer the active worker,
  // so a late 'close' or reply from a replaced worker never touches the next one. The handlers
  // stay attached until the pipes end, which lets Node destroy the stdio handles.
  function killWorker(reason) {
    const active = worker;
    worker = null;
    if (current) {
      const pending = current;
      current = null;
      pending.reject(reason ?? Error(fallback));
    }
    if (active) {
      try { active.stdin?.end(); } catch { /* ignore */ }
      try { active.kill(); } catch { /* ignore */ }
    }
  }

  function ensureWorker() {
    if (worker && worker.exitCode == null && worker.signalCode == null && !worker.killed) return worker;
    if (worker) killWorker(Error(fallback));
    exe ??= findExe(steamDir);
    const child = launch(exe);
    let buffer = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", () => {});
    child.stdout.on("data", chunk => {
      if (worker !== child) return;
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line || !current) continue;
        const pending = current;
        current = null;
        let reply;
        try { reply = JSON.parse(line); } catch { reply = null; }
        if (reply?.ok === true && reply.result && typeof reply.result === "object" && !Array.isArray(reply.result)) {
          pending.resolve(reply.result);
        } else {
          pending.reject(Error(reply?.ok === false && reply.error ? String(reply.error) : fallback));
        }
      }
    });
    child.stderr.on("data", chunk => {
      stderr += chunk;
      if (stderr.length > 4096) stderr = stderr.slice(-4096);
    });
    child.once("error", error => {
      if (worker === child) killWorker(Error(error?.message || fallback));
    });
    // 'close' follows the end of stdout and stderr, so the worker's last error line has arrived.
    child.once("close", () => {
      if (worker !== child) return;
      const firstLine = stderr.trim().split(/\r?\n/)[0];
      killWorker(Error(firstLine || fallback));
    });
    worker = child;
    return child;
  }

  function runOne(action, { minimums, pid = 0, summary = 0, skipConfirm = false, signal, current: cur = 0, desired = 0, max = 0 }) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    let child;
    try { child = ensureWorker(); } catch (error) { return Promise.reject(error); }
    const payload = JSON.stringify({
      action,
      minimums: minimums.join(","),
      expectedPid: pid,
      expectedSummary: summary,
      skipConfirm: skipConfirm ? 1 : 0,
      expectedAudit: cur,
      newAudit: desired,
      auditMax: max,
    });
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        fn(value);
      };
      const onAbort = () => killWorker(signal.reason ?? new DOMException("Aborted", "AbortError"));
      const timer = setTimeout(() => killWorker(Error("Timed out reading the game's redraw controls.")), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      current = {
        resolve: value => finish(resolve, value),
        reject: error => finish(reject, error),
      };
      try {
        child.stdin.write(`${payload}\n`);
      } catch (error) {
        killWorker(Error(error?.message || fallback));
      }
    });
  }

  const send = (action, options) => {
    const next = queue.then(() => runOne(action, options));
    queue = next.catch(() => {});
    return next;
  };
  send.close = () => killWorker(Error("Redraw input closed."));
  return send;
}

export function createAutoRedraw({ read, input, getSketches, supported = process.platform === "win32", acquire = acquireGame,
  now = Date.now, pause = null, flushMs = 0, evaluateBoardQ = null, onEvent } = {}) {
  const searchPause = pause ?? ((signal, ms = SEARCH_PAUSE_MS) => sleep(ms, undefined, { signal }));
  const auditPause = pause ?? ((signal) => sleep(AUDIT_PAUSE_MS, undefined, { signal }));
  let job;
  let status = { phase: "idle", message: "" };
  function get() { return { ...status, supported }; }

  // Auto Swapper takes the pivots the game pre-selected at this redraw, so the save already
  // tells which sketches the run will swap in. Targets count on that board. A redraw locks
  // Sketch Swapper again unless it is a Free Tool, and Tool Auto-Buy buys it early in the run.
  // This assumes the farm reveals the swapped slots. The projected-Q forecast checks lookahead.
  // A slot whose pivot list has run out swaps at random, so its sketch is no confirmed hit.
  function boardAfterSwaps(board) {
    const state = board.save?.state;
    if (!state || typeof getSketches !== "function") return board.board;
    const autoBuys = toNumber(state.fundamentals?.toolAutoBuy) > 0
      && !(sketchIds(state.mutedStatUpgrades) ?? []).includes("SKETCH_SWAPPER");
    const unlocked = state.sketchSwapperUnlocked === true || (state.sketchSwapperUnlocked === false && autoBuys);
    const swaps = projectAutoSwaps({ state, board: [...board.board], sketches: getSketches(), unlocked });
    const unknown = new Set(swaps.pivoted.filter(item => !item.to).map(item => item.from));
    return new Set(swaps.board.filter(id => !unknown.has(id)));
  }

  async function boardMeetsCriteria(board, { targets, minMatchCount, minQAmount, audit = null }, signal) {
    const drawn = boardAfterSwaps(board);
    const hits = targets.filter(id => drawn.has(id));
    const targetsOk = !targets.length || hits.length >= minMatchCount;
    if (!targetsOk) return { matched: false, hits, projectedQ: null };
    if (!minQAmount) return { matched: true, hits, projectedQ: null };
    if (typeof evaluateBoardQ !== "function") {
      throw Error("Projected Q stop criteria are unavailable on this server.");
    }
    // Stop aborts a running evaluation so the search and its game lock end promptly.
    // The forecast farms in the Adaptive Audit's order when the search will start one.
    const projectedQ = await evaluateBoardQ(board, { signal, audit });
    const projectedAmount = projectedQ != null ? Amount.from(projectedQ) : null;
    const qOk = Boolean(projectedAmount && projectedAmount.compare(minQAmount) >= 0);
    return { matched: qOk, hits, projectedQ: projectedAmount ? projectedAmount.toString() : null };
  }

  async function audit(initial, settings, signal, pid) {
    status = { ...status, task: "audit", phase: "auditing", message: `Watching redraw #${initial.number}. Waiting for a fresh Steam autosave.` };
    onEvent?.({ type: "audit-started", number: initial.number });
    await monitorAudit({ initial, settings, sketches: getSketches(), read, input, signal, now, pause: auditPause, pid,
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
    const { minimums } = status;
    onEvent?.({ type: "started", number: initial.number, targets: status.targets, minimums });
    let fence, after, processId, stalled, readFailure;
    const readSave = () => {
      try {
        const value = read();
        readFailure = null;
        return value;
      } catch (error) {
        readFailure ??= now();
        if (now() - readFailure > SAVE_RETRY_MS) throw error;
        return null;
      }
    };
    while (!signal.aborted) {
      let pauseMs = SEARCH_PAUSE_MS;
      const board = readSave();
      if (!board) {
        await searchPause(signal, pauseMs);
        continue;
      }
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
          if (!live.ready && !live.pending && !(after && now() - after.time < FAST_WINDOW_MS)) pauseMs = BUSY_PAUSE_MS;
        } else {
          stalled = null;
          const key = [live.pid, live.summary, board.number, board.since].join("/");
          if (fence?.key !== key) fence = { key, time: now() };
          status.message = "Checking the completed board against a fresh Steam autosave…";
          // The game serializes its latest state when a throttled save fires and stamps savedAt then,
          // so any save stamped after the summary was seen already contains the completed board.
          // After an Advance we triggered, a new summary number stamped after Advance also proves a fresh board.
          const postAdvanceFresh = Boolean(
            after && board.summary !== after.summary && board.savedAt >= after.time + flushMs,
          );
          if ((board.savedAt >= fence.time + flushMs || postAdvanceFresh) && board.savedAt <= now() + 1000) {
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
            const latest = readSave();
            if (!latest) {
              await searchPause(signal, pauseMs);
              continue;
            }
            const latestBoard = boardAfterSwaps(latest);
            const latestHits = criteria.targets.filter(id => latestBoard.has(id));
            const latestTargetMatch = criteria.targets.length > 0 && latestHits.length >= criteria.minMatchCount && !criteria.minQAmount;
            if (latest.scope !== board.scope || latest.number !== board.number || latest.since !== board.since
              || latest.summary !== live.summary || String(latest.minimums) !== String(minimums) || latest.nativeAuto
              || latest.exploratory || !latest.summaryEnabled || (latestTargetMatch && meets)) {
              throw Error("The board or redraw settings changed before input. Check the game before restarting.");
            }
            const reply = await input("Advance", { minimums, pid: live.pid, summary: live.summary, skipConfirm: latest.skipConfirm, signal });
            if (signal.aborted) return;
            if (reply.sent !== true) throw Error("The game did not confirm the redraw command.");
            after = { number: board.number, since: board.since, summary: live.summary, time: now() };
            fence = null;
            status.batches++;
            status.message = "Waiting for the game to finish its redraw.";
          } else if (now() - fence.time > 90000) throw Error("No fresh Steam autosave arrived. Check that the game is running.");
        }
      }
      await searchPause(signal, pauseMs);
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
        task: "search",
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
      const criteria = { targets: uniqueTargets, minMatchCount: uniqueTargets.length ? matchCount : 0, minQAmount, audit: settings };
      void (auditOnly ? audit(initial, settings, session.signal) : run(session, initial, criteria)).catch(error => {
        if (!session.signal.aborted) {
          status = { ...status, phase: "error", message: error.message };
          onEvent?.({ type: "error", auditing: status.task === "audit", message: error.message, number: status.number, batches: status.batches });
        }
      }).finally(() => { input?.close?.(); release(); job = null; });
      return get();
    },
    stop() {
      if (job) {
        job.abort();
        const auditing = status.task === "audit";
        status = { ...status, phase: "stopped", message: auditing
          ? "Audit stopped. The game keeps its current threshold."
          : "Stopped. Any redraw already started in the game will finish." };
        onEvent?.({ type: "stopped", auditing, number: status.number, batches: status.batches });
      }
      return get();
    },
  };
}
