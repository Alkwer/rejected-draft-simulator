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

/**
 * Parses a TCP port from an environment value, falling back to `fallback` when invalid.
 * @param {string | number | undefined | null} value
 * @param {number} [fallback]
 */
export function parsePort(value, fallback = 5173) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return fallback;
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : fallback;
}

/**
 * Whether a simulator with the small window answers at this address.
 * @param {string} url
 * @param {AbortSignal} [signal]
 */
export async function isSimulator(url, signal) {
  const timeout = AbortSignal.timeout(2000);
  const fetchSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const get = (/** @type {string} */ path) => fetch(url + path, { signal: fetchSignal });
  try {
    const health = await (await get("/api/health")).json();
    return health.service === "rejected-draft-simulator" && (await get("/overlay")).ok;
  } catch {
    return false;
  }
}

/**
 * Runs the simulator server as a child process, which stops with this one.
 * @param {{ port?: number, script?: string, env?: NodeJS.ProcessEnv, stopGraceMs?: number, signal?: AbortSignal, onSpawn?: (handle: { closed: Promise<void>, stop: () => Promise<void> }) => void }} [options]
 * @returns {Promise<{ url: string, closed: Promise<void>, stop: () => Promise<void> }>}
 */
export async function startSimulator({ port, script = SCRIPT, env = process.env, stopGraceMs = STOP_GRACE_MS, signal, onSpawn } = {}) {
  if (signal?.aborted) throw new Error("The simulator start was canceled.");
  const child = spawn(process.execPath, [script], {
    env: { ...env, ...SERVER_ENV, ...(port && { PORT: String(port) }) },
    stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
  });
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", text => { errors = (errors + text).slice(-4000); });
  /** @type {Promise<void>} */
  const closed = new Promise(resolve => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  function stop() {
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
  }
  onSpawn?.({ closed, stop });
  const url = await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      void stop();
      reject(new Error("The simulator start was canceled."));
    };
    const timer = setTimeout(() => { cleanup(); void stop(); reject(new Error("The simulator did not start in time.")); }, START_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("message", (/** @type {any} */ message) => { cleanup(); resolve(message.url); });
    child.once("error", error => { cleanup(); reject(error); });
    child.once("exit", () => {
      cleanup();
      if (signal?.aborted) {
        reject(new Error("The simulator start was canceled."));
        return;
      }
      // The reason can arrive just after the exit.
      setTimeout(() => reject(new Error(errors.trim() || "The simulator stopped while starting.")), 50);
    });
  });
  return { url, closed, stop };
}

/**
 * Uses the simulator already running at `url`, or starts one and keeps it running.
 * @param {{ url: string, options?: { script?: string, env?: NodeJS.ProcessEnv, stopGraceMs?: number }, onUrl: (url: string) => void, onFailed: (error: Error) => void, start?: typeof startSimulator, stableMs?: number, signal?: AbortSignal }} options
 */
export async function connectSimulator({ url, options, onUrl, onFailed, start = startSimulator, stableMs = STABLE_MS, signal }) {
  /** @type {Awaited<ReturnType<typeof startSimulator>> | null} */
  let own = null;
  /** @type {(() => Promise<void>) | null} */
  let activeStop = null;
  let stopping = false;
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) {
      stopping = true;
      controller.abort();
    } else {
      signal.addEventListener("abort", () => {
        stopping = true;
        controller.abort();
      }, { once: true });
    }
  }
  /** @type {Promise<void> | null} */
  let runPromise = null;

  async function run() {
    if (stopping) return;
    const startedAt = performance.now();
    try {
      own = await start({
        ...options,
        port: Number(new URL(url).port),
        signal: controller.signal,
        onSpawn(handle) {
          activeStop = handle.stop;
          if (stopping) void handle.stop();
        },
      });
      activeStop = own.stop;
      if (stopping) {
        await own.stop();
        return;
      }
      onUrl(own.url);
      await own.closed;
      own = null;
      activeStop = null;
      if (stopping) return;
      if (performance.now() - startedAt < stableMs) throw new Error("The simulator stopped right after it started.");
      runPromise = run();
    } catch (error) {
      if (stopping) {
        await activeStop?.();
      } else {
        onFailed(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      if (stopping) own = null;
    }
  }

  if (await isSimulator(url, controller.signal)) {
    if (!stopping) onUrl(url);
  } else if (!stopping) {
    runPromise = run();
  }
  return {
    async stop() {
      stopping = true;
      controller.abort();
      await (own?.stop() ?? activeStop?.());
      await runPromise;
    },
  };
}
