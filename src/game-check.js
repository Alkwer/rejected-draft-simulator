// @ts-check
// Compare the installed game's Quintessence production with the forecast, in a separate process.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { forecastThreads } from "./farm-forecast-worker.js";

const SCRIPT = fileURLToPath(new URL("../scripts/check-engine-parity.js", import.meta.url));
const TIMEOUT_MS = 5 * 60_000;
const CANCEL_GRACE_MS = 1500;

/**
 * Resolves to true when every scenario matches, which records the game version as checked, and to false when one differs.
 * @param {{ dataPath: string, save: string, steamDir?: string, script?: string, signal?: AbortSignal | null }} options @returns {Promise<boolean>}
 */
export function checkInstalledProduction({ dataPath, save, steamDir, script = SCRIPT, signal = null }) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  const child = spawn(process.execPath, [script, "--groups", "production", "--record", "--parallel", String(Math.min(16, forecastThreads())),
    "--data", dataPath, "--save", save, ...(steamDir ? ["--steam-dir", steamDir] : [])],
  { stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true });
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", text => { errors = (errors + text).slice(-4000); });
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    /** @type {NodeJS.Timeout | null} */
    let killTimer = null;
    const stopChild = () => {
      // Closing the IPC channel lets scripts/check-engine-parity.js stop its own engine subprocesses
      // and clean up its temp directory even on Windows, where kill() terminates without running finally.
      if (child.connected) {
        try { child.disconnect(); } catch { /* ignore */ }
        killTimer = setTimeout(() => {
          killTimer = null;
          try { child.kill(); } catch { /* ignore */ }
        }, CANCEL_GRACE_MS);
        killTimer.unref();
      } else {
        try { child.kill(); } catch { /* ignore */ }
      }
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, TIMEOUT_MS);
    timeoutTimer.unref();
    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      fn(value);
    };
    const onAbort = () => {
      clearTimeout(timeoutTimer);
      stopChild();
      finish(reject, signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", error => {
      clearTimers();
      finish(reject, error);
    });
    child.once("close", (code, closeSignal) => {
      clearTimers();
      if (signal?.aborted) finish(reject, signal.reason ?? new DOMException("Aborted", "AbortError"));
      else if (timedOut || closeSignal) finish(reject, new Error("The check took too long and was stopped."));
      else if (code === 0) finish(resolve, true);
      else if (code === 2) finish(resolve, false);
      else finish(reject, new Error(/^Error: (.+)$/m.exec(errors)?.[1] ?? "The check could not run the game's code."));
    });
  });
}
