// @ts-check
import { planArtist } from "./artist-plan.js";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { planAllPercent } from "./all-percent-plan.js";
import { planBuffstack } from "./buffstack-plan.js";
import { planClearOrder } from "./clear-order.js";
import { judgeFights } from "./fight-journal-model.js";
import { generateAutoPreset } from "./preset-generator.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { amountLog10, estimateFarmQuintessence, farmFreshBoard, presetFightPriorities, presetLoadout } from "./redraw-q-presets.js";
import { planRedrawTiming } from "./redraw-timing.js";
import { isFullSteamSave, normalizeStats, projectionStateFromSave } from "./save.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { redrawCollectedQuintessence } from "./steam-skill-tree.js";

const WORKER_TAG = "simulation-job-worker";

/**
 * Projected pending Q for a board read from a save written just after the redraw
 * that drew it. The save already counts that redraw and the last run's Q, and its
 * auto booster, eraser and swapper settings apply to the farm, and Auto Swapper takes
 * the pivots the game pre-selected at that redraw. With Adaptive Audit
 * settings {opening, opus}, the farm follows the audit's stages.
 */
/** @param {any} options */
export function evaluateRedrawnBoardQ(options) {
  const farmed = farmRedrawnBoard(options);
  /** @type {any} */
  const estimate = farmed && estimateFarmQuintessence(farmed.state, farmed.farm, { sketches: options.sketches, alreadyRedrawn: true });
  return estimate?.projectedPendingQuintessence ?? null;
}

/** Q paid by a redraw after several run lengths of the same farm, as [{ seconds, log10Q }], for the run journal. @param {any} options */
export function evaluateRedrawnBoardCurve({ horizons, ...options }) {
  const farmed = farmRedrawnBoard(options);
  return farmed && horizons.map(seconds => {
    /** @type {any} */
    const estimate = estimateFarmQuintessence(farmed.state, farmed.farm, { sketches: options.sketches, alreadyRedrawn: true, horizonSeconds: seconds });
    const pending = estimate?.projectedPendingQuintessence;
    if (pending == null) return { seconds, log10Q: null };
    const { collectedQuintessence } = redrawCollectedQuintessence({ ...farmed.state, activeTime: seconds, offlineTime: 0 }, { extraPendingQuintessence: pending });
    return { seconds, log10Q: amountLog10(collectedQuintessence) };
  });
}

/** @param {any} options */
function farmRedrawnBoard({ sketches, shopUpgrades = null, skillTree = null, save, board, seed = "auto-redraw", audit = null }) {
  if (!save || !isFullSteamSave(save)) return null;
  /** @type {any} */
  const state = projectionStateFromSave(save);
  if (shopUpgrades) state[STEAM_SHOP_CATALOG] = shopUpgrades;
  if (skillTree) state[STEAM_SKILL_CATALOG] = skillTree;
  const start = nextRedrawStart(state, normalizeStats(state.playerStats), { alreadyRedrawn: true });
  const ids = [...board].filter(id => Object.hasOwn(sketches, id));
  /** @type {any} */
  const priorities = state.portfolioPriorityUnlocked ? presetFightPriorities(state.sketchPriorities, sketches) : null;
  const farm = farmFreshBoard({
    sketches, start, saved: state, loadout: presetLoadout(state), board: ids, priorities,
    trials: 8, maxSeconds: 60, waitSeconds: 0, seed, audit, drawn: state,
  });
  return { state, farm };
}

/** @type {Record<string, (payload: any) => any>} */
const JOBS = {
  "all-percent": ({ skillTree, ...options }) => {
    if (skillTree) options.state[STEAM_SKILL_CATALOG] = skillTree;
    return planAllPercent(options);
  },
  artist: ({ skillTree, shopUpgrades, ...options }) => {
    if (shopUpgrades) options.state[STEAM_SHOP_CATALOG] = shopUpgrades;
    if (skillTree) options.state[STEAM_SKILL_CATALOG] = skillTree;
    return planArtist(options);
  },
  "clear-order": ({ skillTree, shopUpgrades, ...options }) => {
    if (shopUpgrades) options.state[STEAM_SHOP_CATALOG] = shopUpgrades;
    if (skillTree) options.state[STEAM_SKILL_CATALOG] = skillTree;
    return planClearOrder(options);
  },
  buffstack: ({ skillTree, shopUpgrades, ...options }) => {
    if (shopUpgrades) options.state[STEAM_SHOP_CATALOG] = shopUpgrades;
    if (skillTree) options.state[STEAM_SKILL_CATALOG] = skillTree;
    return planBuffstack(options);
  },
  "judge-fights": payload => judgeFights(payload),
  "board-q": payload => evaluateRedrawnBoardQ(payload),
  "board-curve": payload => evaluateRedrawnBoardCurve(payload),
  "redraw-timing": ({ shopUpgrades, skillTree, state, ...options }) => {
    if (shopUpgrades && state) state[STEAM_SHOP_CATALOG] = shopUpgrades;
    if (skillTree && state) state[STEAM_SKILL_CATALOG] = skillTree;
    return planRedrawTiming(state, options);
  },
  "generate-preset": ({ shopUpgrades, skillTree, ...options }) => {
    if (shopUpgrades && options.state) options.state[STEAM_SHOP_CATALOG] = shopUpgrades;
    if (skillTree && options.state) options.state[STEAM_SKILL_CATALOG] = skillTree;
    return generateAutoPreset(options);
  },
};

if (!isMainThread && workerData?.tag === WORKER_TAG && parentPort) {
  try {
    parentPort.postMessage({ result: JOBS[workerData.job](workerData.payload) });
  } catch (/** @type {any} */ error) {
    parentPort.postMessage({ error: error?.message ?? String(error) });
  }
}

/**
 * Run one heavy simulation job on a worker thread so the HTTP server stays responsive.
 * The Steam shop catalog travels separately because a symbol key does not survive cloning.
 * @param {string} job
 * @param {Record<string, any>} payload
 * @param {{ signal?: AbortSignal | null }} [options]
 */
export function runSimulationJob(job, payload, { signal = null } = {}) {
  if (!Object.hasOwn(JOBS, job)) return Promise.reject(new Error(`Unknown simulation job: ${job}`));
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let settled = false;
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { tag: WORKER_TAG, job, payload },
      execArgv: [],
    });
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      void worker.terminate();
      fn(value);
    };
    const onAbort = () => finish(reject, signal?.reason ?? new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.once("message", ({ result, error }) => (error ? finish(reject, new Error(error)) : finish(resolve, result)));
    worker.once("error", error => finish(reject, error));
    worker.once("exit", code => finish(reject, new Error(`Simulation worker exited with code ${code}.`)));
  });
}
