// @ts-check
import { parentPort, Worker, workerData } from "node:worker_threads";
import { importObservations } from "./research-library.js";
import { requestError } from "./web-request-limits.js";

if (parentPort && workerData?.type === "library-observation-import") {
  try { parentPort.postMessage({ result: importObservations(workerData.root, workerData.body) }); }
  catch (/** @type {any} */ error) { parentPort.postMessage({ error: error?.message ?? String(error), status: error?.status }); }
}

/** @param {string} root */
export function createObservationImporter(root) {
  let pending = 0;
  let closed = false;
  /** @type {Worker | null} */
  let activeWorker = null;
  const shutdown = new AbortController();
  let queue = Promise.resolve();

  /**
   * @param {Record<string, any>} body
   * @param {{ signal?: AbortSignal | null }} [options]
   */
  const importer = async (body, { signal = null } = {}) => {
    if (closed) throw new Error("Simulator server closed.");
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
    if (pending >= 3) throw requestError("The observations import queue is full. Try again shortly.", 503);
    const combinedSignal = signal ? AbortSignal.any([shutdown.signal, signal]) : shutdown.signal;
    pending++;
    const operation = queue.then(() => new Promise((resolve, reject) => {
      if (closed) return reject(new Error("Simulator server closed."));
      if (combinedSignal.aborted) return reject(combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
      const worker = new Worker(new URL(import.meta.url), {
        execArgv: [], workerData: { type: "library-observation-import", root, body },
      });
      activeWorker = worker;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        combinedSignal.removeEventListener("abort", onAbort);
        if (activeWorker === worker) activeWorker = null;
        void worker.terminate();
        fn(value);
      };
      const onAbort = () => finish(reject, combinedSignal.reason ?? new DOMException("Aborted", "AbortError"));
      combinedSignal.addEventListener("abort", onAbort, { once: true });
      worker.once("message", ({ result, error, status }) => {
        if (error !== undefined) finish(reject, requestError(error, status ?? 500));
        else finish(resolve, result);
      });
      worker.once("error", error => finish(reject, error));
      worker.once("exit", () => finish(reject, new Error("Observation import worker stopped before returning a result.")));
    }));
    queue = operation.catch(() => {});
    try { return await operation; }
    finally { pending--; }
  };

  importer.close = () => {
    if (closed) return;
    closed = true;
    const error = new Error("Simulator server closed.");
    shutdown.abort(error);
    if (activeWorker) {
      const worker = activeWorker;
      activeWorker = null;
      void worker.terminate();
    }
  };

  return importer;
}
