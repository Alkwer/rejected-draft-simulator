// @ts-check
import { requestError } from "./web-request-limits.js";

/**
 * Serializes heavy worker-pool HTTP endpoints (Q presets, skill ranking, batch loadouts,
 * preset optimizer, artist/all-percent planners) and aborts active or queued jobs on server shutdown.
 * @param {{ maxConcurrent?: number, maxQueued?: number }} [options]
 */
export function createHeavyJobLimiter({ maxConcurrent = 1, maxQueued = 2 } = {}) {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError("Invalid heavy job concurrency limit.");
  }
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) {
    throw new RangeError("Invalid heavy job queue limit.");
  }
  let active = 0;
  let closed = false;
  const shutdown = new AbortController();
  /** @type {Array<{ start: () => void, reject: (error: Error) => void, cleanup: () => void }>} */
  const queue = [];

  function pump() {
    while (!closed && active < maxConcurrent && queue.length) {
      const next = queue.shift();
      if (!next) return;
      next.cleanup();
      next.start();
    }
  }

  /**
   * Runs `task(combinedSignal)` within the concurrency limit.
   * @template T
   * @param {(signal: AbortSignal) => Promise<T> | T} task
   * @param {{ signal?: AbortSignal | null }} [options]
   * @returns {Promise<T>}
   */
  function run(task, { signal = null } = {}) {
    if (closed) return Promise.reject(new Error("Simulator server closed."));
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (active >= maxConcurrent && queue.length >= maxQueued) {
      return Promise.reject(requestError("The simulation queue is full. Try again shortly.", 503));
    }
    const combinedSignal = signal ? AbortSignal.any([shutdown.signal, signal]) : shutdown.signal;
    return new Promise((resolve, reject) => {
      const start = () => {
        if (closed) return reject(new Error("Simulator server closed."));
        if (combinedSignal.aborted) return reject(combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
        active += 1;
        Promise.resolve().then(() => task(combinedSignal)).then(resolve, reject).finally(() => {
          active -= 1;
          pump();
        });
      };
      if (active < maxConcurrent) {
        start();
        return;
      }
      const onAbort = () => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        cleanup();
        reject(combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      const cleanup = () => combinedSignal.removeEventListener("abort", onAbort);
      const entry = { start, reject, cleanup };
      combinedSignal.addEventListener("abort", onAbort, { once: true });
      queue.push(entry);
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    const error = new Error("Simulator server closed.");
    shutdown.abort(error);
    for (const entry of queue.splice(0)) {
      entry.cleanup();
      entry.reject(error);
    }
  }

  return {
    run,
    close,
    stats() { return { active, queued: queue.length, closed }; },
  };
}
