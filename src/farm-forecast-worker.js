import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { serialize } from "node:v8";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { createWinTrial, runMonteCarloWinRate } from "./combat.js";

const WORKER_NAME = "target-farm-forecast";
const MAX_CACHED_FORECASTS = 1024;

function countWins(fight, first, end) {
  let wins = 0;
  for (let trial = first; trial < end; trial++) if (fight(trial)) wins++;
  return wins;
}

// Slot zero is the next chunk to claim. Each remaining slot holds wins + 1
// so that an unfinished chunk is distinguishable from a completed loss streak.
function processChunks({ options, counts, chunkSize }) {
  let chunk = Atomics.add(counts, 0, 1);
  if (chunk >= counts.length - 1) return;
  const fight = createWinTrial(options);
  while (chunk < counts.length - 1) {
    const wins = countWins(fight, chunk * chunkSize, Math.min(options.trials, (chunk + 1) * chunkSize));
    Atomics.store(counts, chunk + 1, wins + 1);
    chunk = Atomics.add(counts, 0, 1);
  }
  return fight;
}

if (workerData === WORKER_NAME) parentPort.on("message", processChunks);

// Leave most cores to the running game: a quarter of the logical processors,
// at most four. SIMULATOR_THREADS overrides the count, up to every processor.
export function forecastThreads({ parallelism = availableParallelism(), env = process.env } = {}) {
  const requested = Number(env.SIMULATOR_THREADS);
  if (Number.isSafeInteger(requested) && requested > 0) return Math.min(requested, parallelism);
  return Math.max(1, Math.min(4, Math.floor(parallelism / 4)));
}

// One pool per dashboard request. Avoid starting helpers for inexpensive plans.
export function createFarmForecastPool({
  concurrency = forecastThreads(),
  startupThresholdMs = 60,
  cache = new Map(),
} = {}) {
  const workers = new Set();
  let serialMs = 0;
  let started = false;
  function simulate(options) {
    if (concurrency < 2 || !Number.isSafeInteger(options.trials) || options.trials < 32 || serialMs < startupThresholdMs) {
      const start = performance.now();
      const rate = runMonteCarloWinRate(options);
      serialMs += performance.now() - start;
      return rate;
    }
    if (!started) {
      started = true;
      for (let i = 1; i < concurrency; i++) {
        try {
          const worker = new Worker(new URL(import.meta.url), { workerData: WORKER_NAME, execArgv: [] });
          workers.add(worker);
          worker.on("error", () => workers.delete(worker));
          worker.on("exit", () => workers.delete(worker));
        } catch (error) {
          if (error.code !== "ERR_WORKER_INIT_FAILED") throw error;
          break;
        }
      }
    }
    if (!workers.size) return runMonteCarloWinRate(options);
    const chunkSize = Math.ceil(options.trials / ((workers.size + 1) * 8));
    const slots = 1 + Math.ceil(options.trials / chunkSize);
    const counts = new Int32Array(new SharedArrayBuffer(slots * Int32Array.BYTES_PER_ELEMENT));
    const job = { options, counts, chunkSize };
    for (const worker of workers) worker.postMessage(job);
    let fight = processChunks(job);
    let wins = 0;
    for (let slot = 1; slot < slots; slot++) {
      const result = Atomics.load(counts, slot);
      if (result) wins += result - 1;
      else {
        // Finish outstanding chunks locally, including any interrupted by
        // a worker error. Only one result per range enters the forecast.
        fight ??= createWinTrial(options);
        wins += countWins(fight, (slot - 1) * chunkSize, Math.min(options.trials, slot * chunkSize));
      }
    }
    return wins / options.trials;
  }
  return {
    forecast({ player, enemy, seed = "default", trials = 1000, maxSeconds = 300, assumptions = {} }) {
      // Wallet and clock changes can reuse a sample if all fight inputs match.
      const options = { player, enemy, seed, trials, maxSeconds, assumptions };
      const key = createHash("sha256").update(serialize(options)).digest("hex");
      let rate = cache.get(key);
      if (rate === undefined) {
        rate = simulate(options);
        if (cache.size >= MAX_CACHED_FORECASTS) cache.delete(cache.keys().next().value);
      } else {
        cache.delete(key);
      }
      cache.set(key, rate);
      return rate;
    },
    close() {
      for (const worker of workers) void worker.terminate();
      workers.clear();
    },
  };
}
