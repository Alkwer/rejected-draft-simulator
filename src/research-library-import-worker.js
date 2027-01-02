// @ts-check
import { parentPort, Worker, workerData } from "node:worker_threads";
import { importObservations } from "./research-library.js";
import { requestError } from "./web-request-limits.js";

if (parentPort && workerData?.type === "library-observation-import") {
  try { parentPort.postMessage({ result: importObservations(workerData.root, workerData.body) }); }
  catch (/** @type {any} */ error) { parentPort.postMessage({ error: error?.message ?? String(error), status: error?.status }); }
}

const MAX_QUEUED = 2;

/** @param {string} root */
export function createObservationImporter(root) {
  let active = false;
  let closed = false;
  /** @type {Worker | null} */
  let activeWorker = null;
  const shutdown = new AbortController();
  /** @type {Array<{ start: () => void, reject: (error: Error) => void, cleanup: () => void }>} */
  const queue = [];

  function pump() {
    while (!closed && !active && queue.length) {
      const next = queue.shift();
      if (!next) return;
      next.cleanup();
      next.start();
    }
  }

  /**
   * @param {Record<string, any>} body
   * @param {{ signal?: AbortSignal | null }} [options]
   */
  const importer = (body, { signal = null } = {}) => {
    if (closed) return Promise.reject(new Error("Simulator server closed."));
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (active && queue.length >= MAX_QUEUED) {
      return Promise.reject(requestError("The observations import queue is full. Try again shortly.", 503));
    }
    const combinedSignal = signal ? AbortSignal.any([shutdown.signal, signal]) : shutdown.signal;
    return new Promise((resolve, reject) => {
      const start = () => {
        if (closed) return reject(new Error("Simulator server closed."));
        if (combinedSignal.aborted) return reject(combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
        active = true;
        /** @type {Worker} */
        let worker;
        try {
          worker = new Worker(new URL(import.meta.url), {
            execArgv: [], workerData: { type: "library-observation-import", root, body },
          });
        } catch (/** @type {any} */ error) {
          active = false;
          reject(error);
          pump();
          return;
        }
        activeWorker = worker;
        let settled = false;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          combinedSignal.removeEventListener("abort", onActiveAbort);
          if (activeWorker === worker) activeWorker = null;
          active = false;
          void worker.terminate();
          fn(value);
          pump();
        };
        const onActiveAbort = () => finish(reject, combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
        combinedSignal.addEventListener("abort", onActiveAbort, { once: true });
        worker.once("message", ({ result, error, status }) => {
          if (error !== undefined) finish(reject, requestError(error, status ?? 500));
          else finish(resolve, result);
        });
        worker.once("error", error => finish(reject, error));
        worker.once("exit", () => finish(reject, new Error("Observation import worker stopped before returning a result.")));
      };
      if (!active) {
        start();
        return;
      }
      const onQueuedAbort = () => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        cleanup();
        reject(combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      const cleanup = () => combinedSignal.removeEventListener("abort", onQueuedAbort);
      const entry = { start, reject, cleanup };
      combinedSignal.addEventListener("abort", onQueuedAbort, { once: true });
      queue.push(entry);
    });
  };

  importer.close = () => {
    if (closed) return;
    closed = true;
    const error = new Error("Simulator server closed.");
    shutdown.abort(error);
    for (const entry of queue.splice(0)) {
      entry.cleanup();
      entry.reject(error);
    }
    if (activeWorker) {
      const worker = activeWorker;
      activeWorker = null;
      void worker.terminate();
    }
  };

  return importer;
}
