// @ts-check
import { MessageChannel, parentPort, receiveMessageOnPort, Worker, workerData } from "node:worker_threads";
import { forecastThreads } from "./farm-forecast-worker.js";
import { compareBoardQ, createBoardQRun } from "./framed-q-plan.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";

const WORKER_NAME = "board-q";
// Slot 0 holds the next opponent index to claim. Slots 1..N hold one busy flag (1/0) per helper worker.
const NEXT = 0;
const HELPER_TIMEOUT_MS = 30_000;

// Messages drop symbol keys, so send the catalogs attached to the state separately.
const STATE_CATALOGS = { shop: STEAM_SHOP_CATALOG, skills: STEAM_SKILL_CATALOG };
const catalogSymbols = Object.values(STATE_CATALOGS);

function packOptions({ state, ...options }) {
  const catalogs = Object.fromEntries(Object.entries(STATE_CATALOGS).map(([name, symbol]) => [name, state[symbol]]));
  return { ...options, state: { ...state }, catalogs };
}

/** @returns {any} */
function unpackOptions({ catalogs, state, ...options }) {
  for (const [name, symbol] of Object.entries(STATE_CATALOGS)) if (catalogs[name] !== undefined) state[symbol] = catalogs[name];
  return { ...options, state };
}

const canPack = ({ state, baseStats }) => Object.getOwnPropertySymbols(state).every(symbol => catalogSymbols.includes(symbol))
  && !Object.getOwnPropertySymbols(baseStats ?? {}).length;

function claimOpponents({ run, counters, onProjection, keepGoing = () => true }) {
  while (keepGoing()) {
    const index = Atomics.add(counters, NEXT, 1);
    if (index >= run.candidates.length) return;
    onProjection(index, run.project(index));
  }
}

/** @param {Int32Array} counters @param {number} slot */
function leave(counters, slot) {
  Atomics.store(counters, slot, 0);
  Atomics.notify(counters, slot);
}

// A helper reports only what it finished. The analysis computes anything missing
// itself, so an error surfaces there exactly as without helpers.
function helpCompare({ options, counters, slot, port }) {
  /** @type {ReturnType<typeof createBoardQRun> | null} */
  let run = null;
  try {
    run = createBoardQRun(unpackOptions(options));
    claimOpponents({ run, counters, onProjection: (index, projection) => port.postMessage({ index, projection }) });
  } catch {
    run = null;
  } finally {
    leave(counters, slot);
  }
  port.on("message", ({ suggestions, trialBudget }) => {
    try {
      if (run?.route) for (const { index, suggestion } of suggestions) port.postMessage({ index, route: run.route(suggestion, trialBudget) });
    } catch {
      // The analysis repeats the missing routes.
    } finally {
      leave(counters, slot);
    }
  });
  port.once("close", () => {
    run = null;
  });
}

if (workerData === WORKER_NAME && parentPort) parentPort.on("message", helpCompare);

/**
 * Shares the Q comparison of a board between threads. Every opponent and route has
 * its own seed and trial budget, so the result does not depend on the thread count.
 * Helpers stay ready for the next analysis and start only for expensive boards.
 */
export function createBoardQPool({ concurrency = forecastThreads(), startupThresholdMs = 60, helperTimeoutMs = HELPER_TIMEOUT_MS } = {}) {
  /** @type {Set<Worker>} */
  const workers = new Set();
  /** @type {Map<Worker, { counters: Int32Array, slot: number }>} */
  const activeSlots = new Map();

  function releaseWorkerSlot(worker) {
    const active = activeSlots.get(worker);
    if (!active) return;
    activeSlots.delete(worker);
    leave(active.counters, active.slot);
  }

  function startWorkers() {
    while (workers.size < concurrency - 1) {
      try {
        const worker = new Worker(new URL(import.meta.url), { workerData: WORKER_NAME, execArgv: [] });
        workers.add(worker);
        const onWorkerDone = () => {
          workers.delete(worker);
          releaseWorkerSlot(worker);
        };
        worker.on("error", onWorkerDone);
        worker.on("exit", onWorkerDone);
      } catch (/** @type {any} */ error) {
        if (error.code !== "ERR_WORKER_INIT_FAILED") throw error;
        return;
      }
    }
  }

  function retireWorker(worker) {
    workers.delete(worker);
    releaseWorkerSlot(worker);
    void worker.terminate();
  }

  function openLanes(run, options) {
    /** @type {Array<{ worker: Worker, port: import("node:worker_threads").MessagePort, slot: number }>} */
    const lanes = [];
    let counters = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    /** @type {Map<string, { worker: Worker, port: import("node:worker_threads").MessagePort, slot: number }>} */
    const owners = new Map();

    function receive(activeLanes, onMessage) {
      const deadline = performance.now() + helperTimeoutMs;
      for (const lane of activeLanes) {
        while (Atomics.load(counters, lane.slot) !== 0) {
          if (!workers.has(lane.worker)) {
            releaseWorkerSlot(lane.worker);
            break;
          }
          const remaining = Math.max(0, Math.ceil(deadline - performance.now()));
          if (remaining === 0 || Atomics.wait(counters, lane.slot, 1, remaining) === "timed-out") {
            retireWorker(lane.worker);
            break;
          }
        }
        activeSlots.delete(lane.worker);
      }
      for (const lane of activeLanes) {
        for (let received = receiveMessageOnPort(lane.port); received; received = receiveMessageOnPort(lane.port)) {
          onMessage(received.message, lane);
        }
      }
    }

    return {
      projectAll() {
        const projections = [];
        const onProjection = (index, projection) => { projections[index] = projection; };
        const start = performance.now();
        claimOpponents({ run, counters, onProjection, keepGoing: () => performance.now() - start < startupThresholdMs });
        if (Atomics.load(counters, NEXT) < run.candidates.length) {
          startWorkers();
          const helperList = [...workers];
          if (helperList.length) {
            const nextIndex = Atomics.load(counters, NEXT);
            counters = new Int32Array(new SharedArrayBuffer((1 + helperList.length) * Int32Array.BYTES_PER_ELEMENT));
            Atomics.store(counters, NEXT, nextIndex);
            const packed = packOptions(options);
            for (const [index, worker] of helperList.entries()) {
              const slot = index + 1;
              const { port1, port2 } = new MessageChannel();
              Atomics.store(counters, slot, 1);
              activeSlots.set(worker, { counters, slot });
              try {
                worker.postMessage({ options: packed, counters, slot, port: port2 }, [port2]);
                lanes.push({ worker, port: port1, slot });
              } catch {
                activeSlots.delete(worker);
                leave(counters, slot);
                port1.close();
                port2.close();
                retireWorker(worker);
              }
            }
          }
          claimOpponents({ run, counters, onProjection });
          receive(lanes, ({ index, projection }, lane) => {
            projections[index] = projection;
            owners.set(run.candidates[index].id, lane);
          });
        }
        return run.candidates.map((_, index) => projections[index] ?? run.project(index));
      },
      // The thread that fought a starter already holds the paths its routes continue.
      projectRoutes(suggestions, trialBudget) {
        const shares = Map.groupBy(suggestions.map((suggestion, index) => ({ suggestion, index })),
          ({ suggestion }) => {
            const lane = owners.get(suggestion.starterId);
            return lane && workers.has(lane.worker) ? lane : undefined;
          });
        const own = shares.get(undefined) ?? [];
        shares.delete(undefined);
        const routes = [];
        const activeLanes = [];
        for (const [lane, share] of shares) {
          if (!lane) continue;
          Atomics.store(counters, lane.slot, 1);
          activeSlots.set(lane.worker, { counters, slot: lane.slot });
          try {
            lane.port.postMessage({ suggestions: share, trialBudget });
            activeLanes.push(lane);
          } catch {
            activeSlots.delete(lane.worker);
            leave(counters, lane.slot);
            own.push(...share);
          }
        }
        for (const { index, suggestion } of own) routes[index] = run.route(suggestion, trialBudget);
        receive(activeLanes, ({ index, route }) => { routes[index] = route; });
        return suggestions.map((suggestion, index) => routes[index] ?? run.route(suggestion, trialBudget));
      },
      close() {
        for (const lane of lanes) {
          activeSlots.delete(lane.worker);
          lane.port.close();
        }
      },
    };
  }

  return {
    compare(options) {
      return compareBoardQ(options, concurrency > 1 && canPack(options) ? openLanes : undefined);
    },
    close() {
      for (const worker of workers) void worker.terminate();
      workers.clear();
    },
  };
}
