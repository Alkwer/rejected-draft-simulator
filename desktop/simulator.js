// @ts-check
// Finds a running simulator or starts one. It has no Electron imports, so the tests run it in Node.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../src/dev-server.js", import.meta.url));
/**
 * Electron's own executable runs the server, so no separate Node is needed.
 * It would open the game's app.asar as a folder, but the server reads that file itself.
 */
export const SERVER_ENV = { ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1" };
const START_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 3000;
/** A server that lived this long is started again. One that stops sooner would only stop again. */
const STABLE_MS = 10_000;

/** Whether a simulator with the small window answers at this address. @param {string} url */
export async function isSimulator(url) {
  const get = (/** @type {string} */ path) => fetch(url + path, { signal: AbortSignal.timeout(2000) });
  try {
    const health = await (await get("/api/health")).json();
    return health.service === "rejected-draft-simulator" && (await get("/overlay")).ok;
  } catch {
    return false;
  }
}

/**
 * Runs the simulator server as a child process, which stops with this one.
 * @param {{ port?: number, script?: string, env?: NodeJS.ProcessEnv, stopGraceMs?: number }} [options]
 * @returns {Promise<{ url: string, closed: Promise<void>, stop: () => Promise<void> }>}
 */
export async function startSimulator({ port, script = SCRIPT, env = process.env, stopGraceMs = STOP_GRACE_MS } = {}) {
  const child = spawn(process.execPath, [script], {
    env: { ...env, ...SERVER_ENV, ...(port && { PORT: String(port) }) },
    stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
  });
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", text => { errors = (errors + text).slice(-4000); });
  /** @type {Promise<void>} */
  const closed = new Promise(resolve => { child.once("exit", () => resolve()); });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("The simulator did not start in time.")); }, START_TIMEOUT_MS);
    child.once("message", (/** @type {any} */ message) => { clearTimeout(timer); resolve(message.url); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", () => {
      clearTimeout(timer);
      // The reason can arrive just after the exit.
      setTimeout(() => reject(new Error(errors.trim() || "The simulator stopped while starting.")), 50);
    });
  });
  return { url, closed,
    stop() {
      // The server closes its files and exits when the channel closes; kill it if it stalls.
      if (child.exitCode === null && child.signalCode === null) {
        if (child.connected) {
          try { child.disconnect(); } catch { /* ignore */ }
          const killTimer = setTimeout(() => {
            try { child.kill(); } catch { /* ignore */ }
          }, stopGraceMs);
          killTimer.unref();
          void closed.finally(() => clearTimeout(killTimer));
        } else {
          try { child.kill(); } catch { /* ignore */ }
        }
      }
      return closed;
    } };
}

/**
 * Uses the simulator already running at `url`, or starts one and keeps it running.
 * @param {{ url: string, options?: { script?: string, env?: NodeJS.ProcessEnv }, onUrl: (url: string) => void, onFailed: (error: Error) => void, start?: typeof startSimulator, stableMs?: number }} options
 */
export async function connectSimulator({ url, options, onUrl, onFailed, start = startSimulator, stableMs = STABLE_MS }) {
  /** @type {Awaited<ReturnType<typeof startSimulator>> | null} */
  let own = null;
  let stopping = false;

  async function run() {
    const startedAt = performance.now();
    try {
      own = await start({ ...options, port: Number(new URL(url).port) });
      if (stopping) return void own.stop();
      onUrl(own.url);
      await own.closed;
      own = null;
      if (stopping) return;
      if (performance.now() - startedAt < stableMs) throw new Error("The simulator stopped right after it started.");
      void run();
    } catch (error) {
      if (!stopping) onFailed(error instanceof Error ? error : new Error(String(error)));
    }
  }

  if (await isSimulator(url)) onUrl(url);
  else void run();
  return { async stop() { stopping = true; await own?.stop(); } };
}
