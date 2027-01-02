import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { forecastThreads } from "./farm-forecast-worker.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { presetSlots, rankPresetSketches } from "./preset-generator.js";
import { normalizePreset, optimizePreset, proposePresetMoves } from "./preset-optimizer.js";
import {
  allowedMinimumFrontier, buildPresetTasks, DEFAULT_Q_HORIZON_SECONDS, evaluatePresetSetting, finalizeRedrawQPresets,
  presetFightPriorities, presetLoadout,
} from "./redraw-q-presets.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { evaluateSkillRank, prepareSkillRanking, rankSkillRows } from "./skill-ranking.js";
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
  parentPort.on("message", ({ index, ...task }) => {
    try {
      const row = Object.hasOwn(task, "skill") ? evaluateSkillRank({ ...shared, ...task }) : evaluatePresetSetting({ ...shared, ...task });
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

  const pool = createPresetPool({ shared, workers: threadCount, signal });
  try {
    const rows = await pool.run(tasks, (row, meta) => { if (row.allowed) onProgress?.(row, meta); });
    return {
      ...finalizeRedrawQPresets({
        rows, threshold, boards, basis: start.basis, qHorizonSeconds, skillPurchases: purchased.summary,
      }),
      workersUsed: threadCount,
    };
  } finally {
    pool.close();
  }
}

/** Rank the next rank of every buyable skill by the Q and Artist odds it adds to the next run. */
export async function rankSkillsParallel({ state, sketches, workers = forecastThreads(), signal = null, onProgress = null, ...options }) {
  signal?.throwIfAborted();
  const { plan, tasks, shared } = prepareSkillRanking({ state, sketches, ...options });
  if (!tasks) return plan;
  const pool = createPresetPool({ shared, workers: Math.min(workers, tasks.length), signal });
  try {
    return rankSkillRows(plan, await pool.run(tasks, (_row, meta) => onProgress?.(meta)));
  } finally {
    pool.close();
  }
}

/**
 * Worker threads that share one save and evaluate preset settings. `run` resolves to the rows in
 * task order. A task may override shared options such as `boards` and `seed`.
 */
function createPresetPool({ shared, workers: size, signal = null }) {
  const workers = [];
  let current = null;
  let failure = null;
  let closed = false;
  const close = () => {
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    for (const worker of workers) void worker.terminate();
    workers.length = 0;
  };
  const fail = (error) => {
    if (failure) return;
    failure = error;
    close();
    current?.reject(error);
    current = null;
  };
  const onAbort = () => fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
  signal?.addEventListener("abort", onAbort, { once: true });
  const assign = (worker) => {
    if (!current || current.next >= current.tasks.length) return;
    const index = current.next++;
    worker.postMessage({ index, ...current.tasks[index] });
  };
  const shopCatalog = shared.state?.[STEAM_SHOP_CATALOG] ?? shared.start?.state?.[STEAM_SHOP_CATALOG] ?? null;
  const skillCatalog = shared.state?.[STEAM_SKILL_CATALOG] ?? shared.start?.state?.[STEAM_SKILL_CATALOG] ?? null;
  try {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { tag: WORKER_TAG, shared, shopCatalog, skillCatalog },
        execArgv: [],
      });
      workers.push(worker);
      worker.on("message", ({ index, row, error }) => {
        if (!current) return;
        if (error) return fail(new Error(error));
        const { tasks, rows, onRow, resolve } = current;
        rows[index] = row;
        current.completed++;
        try {
          onRow?.(row, { completed: current.completed, total: tasks.length });
        } catch (callbackError) {
          return fail(callbackError);
        }
        if (current?.completed === tasks.length) {
          current = null;
          resolve(rows);
        } else assign(worker);
      });
      worker.on("error", fail);
      worker.on("exit", (code) => {
        if (!closed && workers.includes(worker) && (code !== 0 || current != null)) {
          fail(new Error(`Q presets worker exited with code ${code}.`));
        }
      });
    }
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    run(tasks, onRow = null) {
      if (failure) return Promise.reject(failure);
      if (current) return Promise.reject(new Error("The preset pool is already running."));
      if (!tasks.length) return Promise.resolve([]);
      return new Promise((resolve, reject) => {
        current = { tasks, onRow, resolve, reject, rows: new Array(tasks.length), next: 0, completed: 0 };
        for (const worker of workers) assign(worker);
      });
    },
  };
}

/**
 * Search single loadout changes that raise geometric mean Q within a time budget.
 * Without `minimums`, a first comparison picks the best allowed Targeted Redraw setting.
 */
export async function optimizePresetParallel({
  sketches, state, baseStats, preset = null, minimums = null, budgetSeconds = 300, trials = 12, maxSeconds = 300, waitSeconds = 3600,
  qHorizonSeconds = DEFAULT_Q_HORIZON_SECONDS, seed = "preset-optimizer", workers = forecastThreads(), signal = null,
  onProgress = null, buySkills = true, skillStrategy = "cheapest", limits = {},
}) {
  if (!isFullSteamSave(state)) return { status: "steam_only" };
  signal?.throwIfAborted();
  const startedAt = performance.now();
  const purchased = projectPostRedrawSkillPurchases(state, { sketches, strategy: buySkills ? skillStrategy : "none" });
  const effectiveState = purchased.state;
  const start = nextRedrawStart(effectiveState, baseStats);
  const ranked = rankPresetSketches({ sketches, state: effectiveState, start, seed: `${seed}:rank` });
  const slots = presetSlots(effectiveState, sketches);
  // Without a preset file the search starts from the save, including its fight priorities.
  const initial = normalizePreset({
    ...(state.portfolioPriorityUnlocked ? presetFightPriorities(state.sketchPriorities, sketches) : null),
    ...presetLoadout(effectiveState, preset ?? {}),
    ...presetFightPriorities(preset ?? {}, sketches),
  });
  const frontierFor = loadout => allowedMinimumFrontier({ sketches, state: { ...effectiveState, ...presetLoadout(effectiveState, loadout) } });
  const pool = createPresetPool({
    shared: { sketches, state: effectiveState, start, trials, maxSeconds, waitSeconds, qHorizonSeconds, seed },
    workers: Math.max(1, workers), signal,
  });
  // One board per task keeps every worker busy until the last board.
  const evaluate = async (settings) => {
    const tasks = settings.flatMap((setting, index) => Array.from({ length: setting.boards }, (_, board) => ({
      index, preset: { name: "candidate", loadout: setting.preset }, candidate: { minimums: setting.minimums },
      boards: 1, seed: `${setting.seed}:${board}`,
    })));
    const rows = await pool.run(tasks.map(({ index: _index, ...task }) => task));
    return settings.map((_, index) => {
      const own = rows.filter((__, i) => tasks[i].index === index);
      return own.every(row => row.allowed && row.boards > 0 && row.qLog10Boards.length === 1) ? own.map(row => row.qLog10Boards[0]) : null;
    });
  };
  try {
    let chosen = minimums;
    const measured = { boards: 0, ms: 0 };
    if (!chosen) {
      const frontier = frontierFor(initial);
      if (!frontier.length) return { status: "no_allowed_setting" };
      onProgress?.({ stage: "minimums", total: frontier.length });
      const before = performance.now();
      const samples = await evaluate(frontier.map(point => ({ preset: initial, minimums: point, boards: 6, seed: `${seed}:minimums` })));
      Object.assign(measured, { boards: 6 * frontier.length, ms: performance.now() - before });
      const mean = logs => (logs && logs.every(value => value != null) ? logs.reduce((sum, value) => sum + value, 0) / logs.length : -Infinity);
      chosen = frontier[samples.reduce((best, logs, index) => (mean(logs) > mean(samples[best]) ? index : best), 0)];
    }
    const result = await optimizePreset({
      ...limits, measured, preset: initial, minimums: chosen, seed, signal, onProgress, evaluate,
      budgetMs: Math.max(0, budgetSeconds * 1000 - (performance.now() - startedAt)),
      moves: incumbent => proposePresetMoves({ ...incumbent, ranked, slots, state: effectiveState, frontier: frontierFor(incumbent.preset) }),
    });
    return {
      ...result, qHorizonSeconds, workersUsed: Math.max(1, workers),
      ...(purchased.summary.applied && { skillPurchases: purchased.summary }),
    };
  } finally {
    pool.close();
  }
}
