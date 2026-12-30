import { MessageChannel, parentPort, receiveMessageOnPort, Worker, workerData } from "node:worker_threads";
import { forecastThreads } from "./farm-forecast-worker.js";
import { compareBoardQ, createBoardQRun } from "./framed-q-plan.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";

const WORKER_NAME = "board-q";
// Slots of the shared counters: the next opponent to claim, and the helpers still working.
const NEXT = 0;
const BUSY = 1;
const HELPER_TIMEOUT_MS = 30_000;

// Messages drop symbol keys, so send the catalogs attached to the state separately.
const STATE_CATALOGS = { shop: STEAM_SHOP_CATALOG, skills: STEAM_SKILL_CATALOG };
const catalogSymbols = Object.values(STATE_CATALOGS);

function packOptions({ state, ...options }) {
  const catalogs = Object.fromEntries(Object.entries(STATE_CATALOGS).map(([name, symbol]) => [name, state[symbol]]));
  return { ...options, state: { ...state }, catalogs };
}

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

function leave(counters) {
  Atomics.sub(counters, BUSY, 1);
  Atomics.notify(counters, BUSY);
}

// A helper reports only what it finished. The analysis computes anything missing
// itself, so an error surfaces there exactly as without helpers.
function helpCompare({ options, counters, port }) {
  Atomics.add(counters, BUSY, 1);
  let run;
  try {
    run = createBoardQRun(unpackOptions(options));
    claimOpponents({ run, counters, onProjection: (index, projection) => port.postMessage({ index, projection }) });
  } catch {
    run = null;
  } finally {
    leave(counters);
  }
  port.on("message", ({ suggestions, trialBudget }) => {
    try {
      if (run) for (const { index, suggestion } of suggestions) port.postMessage({ index, route: run.route(suggestion, trialBudget) });
    } catch {
      // The analysis repeats the missing routes.
    } finally {
      leave(counters);
    }
  });
}

if (workerData === WORKER_NAME) parentPort.on("message", helpCompare);

/**
 * Shares the Q comparison of a board between threads. Every opponent and route has
 * its own seed and trial budget, so the result does not depend on the thread count.
 * Helpers stay ready for the next analysis and start only for expensive boards.
 */
export function createBoardQPool({ concurrency = forecastThreads(), startupThresholdMs = 60 } = {}) {
  const workers = new Set();

  function startWorkers() {
    while (workers.size < concurrency - 1) {
      try {
        const worker = new Worker(new URL(import.meta.url), { workerData: WORKER_NAME, execArgv: [] });
        workers.add(worker);
        worker.on("error", () => workers.delete(worker));
        worker.on("exit", () => workers.delete(worker));
      } catch (error) {
        if (error.code !== "ERR_WORKER_INIT_FAILED") throw error;
        return;
      }
    }
  }

  function openLanes(run, options) {
    const counters = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
    const ports = [];
    const owners = new Map();

    function receive(onMessage) {
      for (let busy = Atomics.load(counters, BUSY); busy > 0; busy = Atomics.load(counters, BUSY)) {
        if (Atomics.wait(counters, BUSY, busy, HELPER_TIMEOUT_MS) === "timed-out") break;
      }
      for (const port of ports) {
        for (let received = receiveMessageOnPort(port); received; received = receiveMessageOnPort(port)) onMessage(received.message, port);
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
          const packed = packOptions(options);
          for (const worker of workers) {
            const { port1, port2 } = new MessageChannel();
            worker.postMessage({ options: packed, counters, port: port2 }, [port2]);
            ports.push(port1);
          }
          claimOpponents({ run, counters, onProjection });
          receive(({ index, projection }, port) => {
            projections[index] = projection;
            owners.set(run.candidates[index].id, port);
          });
        }
        return run.candidates.map((_, index) => projections[index] ?? run.project(index));
      },
      // The thread that fought a starter already holds the paths its routes continue.
      projectRoutes(suggestions, trialBudget) {
        const shares = Map.groupBy(suggestions.map((suggestion, index) => ({ suggestion, index })),
          ({ suggestion }) => owners.get(suggestion.starterId));
        const own = shares.get(undefined) ?? [];
        shares.delete(undefined);
        const routes = [];
        Atomics.add(counters, BUSY, shares.size);
        for (const [port, share] of shares) port.postMessage({ suggestions: share, trialBudget });
        for (const { index, suggestion } of own) routes[index] = run.route(suggestion, trialBudget);
        receive(({ index, route }) => { routes[index] = route; });
        return suggestions.map((suggestion, index) => routes[index] ?? run.route(suggestion, trialBudget));
      },
      close() { for (const port of ports) port.close(); },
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
