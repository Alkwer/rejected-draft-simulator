import { compareSnapshots } from "./research-library.js";
import { compareWhatIf } from "./what-if.js";
import { createHash } from "node:crypto";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { compareFarmCheckpoint } from "./farm-checkpoint.js";
import { createCompanionFightFixture } from "./companion-fight-fixture.js";
import { readOnlyGameBundle as readGameBundle } from "./sketch-data.js";
import { findReplayCatalog } from "./catalog-history.js";
import { createBoardQPool } from "./board-q-worker.js";
import { createFarmForecastPool } from "./farm-forecast-worker.js";
import { planNeededStats, planStatCurve, rankStats } from "./stat-curve.js";
import { createSteamFightForecast } from "./steam-fight-forecast.js";
import { createCompanionAnalysis, createWebAnalysis, createWebFarmProgress, createWebFirstWinPlan, createWebLongFarmPlan, createWebMeditationPlan, verifyReplaySave } from "./web-core.js";

const workerName = "simulator-analysis";

if (workerData === workerName && parentPort) {
  const farmWinRates = new Map();
  // Closing this worker also ends the helpers the pool keeps ready.
  const boardQ = createBoardQPool();
  const catalogAnalyses = {
    snapshots: compareSnapshots, whatIf: compareWhatIf, checkpoint: compareFarmCheckpoint, companion: createCompanionAnalysis, companionFixture: createCompanionFightFixture,
    dashboard(options, onPrimary, onBoard) {
      const pool = createFarmForecastPool({ cache: farmWinRates });
      try {
        return createWebAnalysis(options, onPrimary, onBoard, pool.forecast, boardQ.compare);
      } finally {
        pool.close();
      }
    },
    longFarm: createWebLongFarmPlan, meditation: createWebMeditationPlan, firstWin: createWebFirstWinPlan, statCurve: planStatCurve, statRanking: rankStats, neededStats: planNeededStats, farmProgress: createWebFarmProgress,
  };
  // A worker's model is fixed. The catalog cache returns a new immutable object
  // after a file changes. Cache only deterministic loadout comparisons.
  const comparisons = new Map();
  let comparisonCatalog;
  let cacheBytes = 0;
  function cachedComparison(bundle, options) {
    if (comparisonCatalog !== bundle) {
      comparisons.clear(); cacheBytes = 0; comparisonCatalog = bundle;
    }
    const key = createHash("sha256").update(JSON.stringify(options)).digest("hex");
    const hit = comparisons.get(key);
    if (hit) { comparisons.delete(key); comparisons.set(key, hit); return { analysis: hit.value, cacheHit: true }; }
    const value = compareWhatIf({ ...options, ...bundle });
    const bytes = Buffer.byteLength(JSON.stringify(value));
    const maxBytes = 2 * 1024 * 1024;
    if (bytes <= maxBytes && value.status === "ok") {
      while (comparisons.size >= 8 || cacheBytes + bytes > maxBytes) {
        const oldest = comparisons.keys().next().value;
        cacheBytes -= comparisons.get(oldest).bytes;
        comparisons.delete(oldest);
      }
      comparisons.set(key, { value, bytes }); cacheBytes += bytes;
    }
    return { analysis: value, cacheHit: false };
  }
  parentPort.on("message", ({ id, mode, dataPath, options, progressive, streamBoard }) => {
    try {
      const onPrimary = progressive ? (primary) => parentPort.postMessage({ id, primary }) : undefined;
      const onBoard = streamBoard ? (board, boardDecision) => parentPort.postMessage({ id, board, boardDecision }) : undefined;
      if (mode === "dashboard" && options.expectedCatalogHash) verifyReplaySave(options);
      const selection = mode === "steamForecast" ? {} : options.expectedCatalogHash
        ? findReplayCatalog(dataPath, { catalogRevision: options.expectedCatalogRevision, catalogHash: options.expectedCatalogHash, readBundle: readGameBundle })
        : { bundle: readGameBundle(dataPath) };
      if (mode === "whatIf") {
        const result = cachedComparison(selection.bundle, options);
        parentPort.postMessage({ id, ...result, analysis: selection.archived ? { ...result.analysis, replayCatalogArchived: true } : result.analysis });
        return;
      }
      const analysis = mode === "steamForecast" ? createSteamFightForecast(options)
        : catalogAnalyses[mode]({ ...options, ...selection.bundle }, onPrimary, onBoard);
      if (selection.archived) analysis.replayCatalogArchived = true;
      parentPort.postMessage({ id, analysis });
    } catch (error) {
      parentPort.postMessage({ id, error: error.message ?? String(error), status: error.status });
    }
  });
}

// Each runner serializes CPU-heavy work while HTTP and Steam monitoring callbacks run on the main thread.
export function createAnalysisRunner({ maxQueued = 2, onWorkerError } = {}) {
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) throw new RangeError("Invalid analysis queue limit.");
  let worker;
  let active;
  let stopping = false;
  let closed = false;
  let nextId = 0;
  const cacheStats = { comparisons: 0, reused: 0 };
  const pending = new Map();

  function finish(request, error, analysis) {
    pending.delete(request.id);
    request.signal?.removeEventListener("abort", request.cancel);
    if (request === active) active = undefined;
    if (error) request.reject(error);
    else request.resolve(analysis);
  }

  function dispatch() {
    if (closed || active || stopping || !pending.size) return;
    const request = pending.values().next().value;
    active = request;
    try {
      request.onStart?.(Math.round(performance.now() - request.queuedAt));
      if (active !== request) return;
      if (!worker) {
        const instance = new Worker(new URL(import.meta.url), { workerData: workerName, execArgv: [] });
        worker = instance;
        instance.on("message", ({ id, board, boardDecision, primary, analysis, error, status, cacheHit }) => {
          if (worker !== instance || id !== active?.id) return;
          if (board) {
            try {
              active.onBoard(board, boardDecision);
            } catch (callbackError) {
              finish(active, callbackError);
              dispatch();
            }
            return;
          }
          if (primary) {
            try {
              active.onPrimary(primary);
            } catch (callbackError) {
              finish(active, callbackError);
              dispatch();
            }
            return;
          }
          if (typeof cacheHit === "boolean") {
            cacheStats.comparisons++;
            if (cacheHit) cacheStats.reused++;
          }
          finish(active, error === undefined ? null : Object.assign(new Error(error), { status }), analysis);
          dispatch();
        });
        const disconnected = (error) => {
          if (worker !== instance) return;
          worker = undefined;
          if (!closed) onWorkerError?.(error);
          if (active) finish(active, error);
          dispatch();
        };
        instance.once("error", disconnected);
        instance.once("exit", (code) => disconnected(new Error(`Analysis worker exited (${code}).`)));
      }
      worker.postMessage({ id: request.id, ...request.payload, progressive: Boolean(request.onPrimary), streamBoard: Boolean(request.onBoard) });
    } catch (error) {
      finish(request, error);
      dispatch();
    }
  }

  function runRequest(payload, onPrimary, signal, { onBoard, onStart } = {}) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error("Simulator server closed."));
      signal?.throwIfAborted();
      if (pending.size + Number(stopping) >= maxQueued + 1) {
        return reject(Object.assign(new Error("The simulation queue is full. Try again shortly."), { status: 503 }));
      }
      const request = { id: nextId++, payload, onPrimary, onBoard, onStart, queuedAt: performance.now(), signal, resolve, reject };
      request.cancel = () => {
        if (active === request && worker) {
          stopping = true;
          const canceledWorker = worker;
          worker = undefined;
          void canceledWorker.terminate().finally(() => {
            stopping = false;
            dispatch();
          });
        }
        finish(request, signal.reason);
        dispatch();
      };
      signal?.addEventListener("abort", request.cancel, { once: true });
      pending.set(request.id, request);
      dispatch();
    });
  }
  return {
    comparisonCacheStats() { return { ...cacheStats }; },
    run(dataPath, options, companion = false, onPrimary, signal, progress) {
      return runRequest({ dataPath, options, mode: companion ? "companion" : "dashboard" }, onPrimary, signal, progress);
    },
    compareSnapshots(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "snapshots" }, undefined, signal);
    },
    runWhatIf(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "whatIf" }, undefined, signal);
    },
    runSteamForecast(options) {
      return runRequest({ mode: "steamForecast", options });
    },
    runCompanionFixture(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "companionFixture" }, undefined, signal);
    },
    runLongFarm(dataPath, options, signal, onProgress) {
      return runRequest({ dataPath, options, mode: "longFarm" }, onProgress, signal);
    },
    runFirstWin(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "firstWin" }, undefined, signal);
    },
    compareCheckpoint(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "checkpoint" }, undefined, signal);
    },
    runFarmProgress(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "farmProgress" }, undefined, signal);
    },
    runMeditation(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "meditation" }, undefined, signal);
    },
    runStatCurve(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "statCurve" }, undefined, signal);
    },
    runStatRanking(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "statRanking" }, undefined, signal);
    },
    runNeededStats(dataPath, options, signal) {
      return runRequest({ dataPath, options, mode: "neededStats" }, undefined, signal);
    },
    close() {
      closed = true;
      for (const request of pending.values()) finish(request, new Error("Simulator server closed."));
      if (worker) {
        void worker.terminate();
        worker = undefined;
      }
    },
  };
}
