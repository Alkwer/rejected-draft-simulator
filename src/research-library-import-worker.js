import { parentPort, Worker, workerData } from "node:worker_threads";
import { importObservations } from "./research-library.js";
import { requestError } from "./web-request-limits.js";

if (parentPort && workerData?.type === "library-observation-import") {
  try { parentPort.postMessage({ result: importObservations(workerData.root, workerData.body) }); }
  catch (error) { parentPort.postMessage({ error: error.message, status: error.status }); }
}

export function createObservationImporter(root) {
  let pending = 0;
  let queue = Promise.resolve();
  return async body => {
    if (pending >= 3) throw requestError("The observations import queue is full. Try again shortly.", 503);
    pending++;
    const operation = queue.then(() => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        execArgv: [], workerData: { type: "library-observation-import", root, body },
      });
      worker.once("message", ({ result, error, status }) => {
        if (error !== undefined) reject(requestError(error, status ?? 500));
        else resolve(result);
      });
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("Observation import worker stopped before returning a result.")));
    }));
    queue = operation.catch(() => {});
    try { return await operation; }
    finally { pending--; }
  };
}
