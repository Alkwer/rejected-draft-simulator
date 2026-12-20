import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { forecastThreads } from "./farm-forecast-worker.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import {
  buildPresetTasks, DEFAULT_Q_HORIZON_SECONDS, evaluatePresetSetting, finalizeRedrawQPresets,
} from "./redraw-q-presets.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { projectPostRedrawSkillPurchases } from "./steam-skill-tree.js";

const WORKER_TAG = "q-presets-worker";

if (!isMainThread && workerData?.tag === WORKER_TAG) {
  const shared = workerData.shared;
  if (workerData.shopCatalog) {
    if (shared.state) shared.state[STEAM_SHOP_CATALOG] = workerData.shopCatalog;
    if (shared.start?.state) shared.start.state[STEAM_SHOP_CATALOG] = workerData.shopCatalog;
  }
  if (workerData.skillCatalog) {
    if (shared.state) shared.state[STEAM_SKILL_CATALOG] = workerData.skillCatalog;
    if (shared.start?.state) shared.start.state[STEAM_SKILL_CATALOG] = workerData.skillCatalog;
  }
  parentPort.on("message", ({ index, preset, candidate }) => {
    try {
      const row = evaluatePresetSetting({ ...shared, preset, candidate });
      parentPort.postMessage({ index, row });
    } catch (error) {
      parentPort.postMessage({ index, error: error.message ?? String(error) });
    }
  });
}

/**
 * Run planRedrawQPresets across a bounded pool of worker_threads while preserving
 * exact per-setting determinism, progress callbacks and AbortSignal cancellation.
 */
export async function planRedrawQPresetsParallel({
  sketches, state, baseStats, presets = [{ name: "save", loadout: {} }], candidates = null, boards = 12,
  trials = 24, maxSeconds = 300, waitSeconds = 3600, qHorizonSeconds = DEFAULT_Q_HORIZON_SECONDS,
  seed = "redraw-q-presets", onProgress = null, workers = forecastThreads(), signal = null,
  includePivot = true, includeMeditation = true, buySkills = true, skillStrategy = "cheapest",
}) {
  if (!isFullSteamSave(state)) return { status: "steam_only", rows: [] };
  signal?.throwIfAborted();
  const purchased = projectPostRedrawSkillPurchases(state, {
    sketches, strategy: buySkills ? skillStrategy : "none",
  });
  const effectiveState = purchased.state;
  const threshold = toNumber(effectiveState.fundamentals?.targetedRedrawMinChance, 0);
  const start = nextRedrawStart(effectiveState, baseStats);
  const tasks = buildPresetTasks({ sketches, state: effectiveState, presets, candidates });
  const shared = {
    sketches, state: effectiveState, start, boards, trials, maxSeconds, waitSeconds, qHorizonSeconds,
    seed, includePivot, includeMeditation,
  };
  const threadCount = Math.max(1, Math.min(tasks.length, Number.isSafeInteger(workers) && workers > 0 ? workers : forecastThreads()));
  if (threadCount <= 1 || tasks.length <= 1) {
    const rows = [];
    for (const { preset, candidate } of tasks) {
      signal?.throwIfAborted();
      const row = evaluatePresetSetting({ ...shared, preset, candidate });
      rows.push(row);
      if (row.allowed) onProgress?.(row, { completed: rows.length, total: tasks.length });
    }
    return {
      ...finalizeRedrawQPresets({
        rows, threshold, boards, basis: start.basis, qHorizonSeconds, skillPurchases: purchased.summary,
      }),
      workersUsed: 1,
    };
  }

  const rows = new Array(tasks.length);
  let nextTask = 0;
  let completed = 0;
  let settled = false;
  const activeWorkers = new Set();

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      for (const worker of activeWorkers) void worker.terminate();
      activeWorkers.clear();
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const assign = (worker) => {
      if (settled || nextTask >= tasks.length) return;
      const index = nextTask++;
      worker.postMessage({ index, ...tasks[index] });
    };

    const shopCatalog = effectiveState?.[STEAM_SHOP_CATALOG] ?? start?.state?.[STEAM_SHOP_CATALOG] ?? null;
    const skillCatalog = effectiveState?.[STEAM_SKILL_CATALOG] ?? start?.state?.[STEAM_SKILL_CATALOG] ?? null;
    for (let i = 0; i < threadCount; i++) {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { tag: WORKER_TAG, shared, shopCatalog, skillCatalog },
        execArgv: [],
      });
      activeWorkers.add(worker);
      worker.on("message", ({ index, row, error }) => {
        if (settled) return;
        if (error) return fail(new Error(error));
        rows[index] = row;
        completed++;
        if (row.allowed) onProgress?.(row, { completed, total: tasks.length });
        if (completed === tasks.length) {
          settled = true;
          cleanup();
          resolve({
            ...finalizeRedrawQPresets({
              rows, threshold, boards, basis: start.basis, qHorizonSeconds, skillPurchases: purchased.summary,
            }),
            workersUsed: threadCount,
          });
          return;
        }
        assign(worker);
      });
      worker.on("error", fail);
      worker.on("exit", (code) => {
        if (!settled && code !== 0) fail(new Error(`Q presets worker exited with code ${code}.`));
      });
      assign(worker);
    }
  });
}
