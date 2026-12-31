import { spawn } from "node:child_process";
import os from "node:os";

export function parseDevServerArgs(args = []) {
  return {
    open: args.includes("--open") || args.includes("-o"),
    verbose: args.includes("--verbose") || args.includes("-v"),
  };
}

export function formatLogTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function createConsoleLogger({
  verbose = false,
  now = () => new Date(),
  write = console.log,
  writeWarn = console.warn,
  writeError = console.error,
} = {}) {
  const prefix = () => `[${formatLogTimestamp(now())}]`;
  return {
    verbose,
    info(message) {
      write(`${prefix()} ${message}`);
    },
    warn(message) {
      writeWarn(`${prefix()} WARN ${message}`);
    },
    error(message, error) {
      const detail = error?.stack ?? (error && error.message && !String(message).includes(error.message) ? error.message : "");
      writeError(detail ? `${prefix()} ERROR ${message}\n${detail}` : `${prefix()} ERROR ${message}`);
    },
    debug(message) {
      if (verbose) write(`${prefix()} ${message}`);
    },
  };
}

export function formatStartupSummary({
  catalogName,
  gameVersion,
  sketchCount,
  modelVersion,
  steamSlot,
  priority,
  simThreads,
  nodeVersion = process.versions.node,
  verbose = false,
} = {}) {
  const parts = [];
  if (catalogName) {
    const details = [gameVersion ? `v${String(gameVersion).replace(/^v/i, "")}` : null, Number.isFinite(sketchCount) ? `${sketchCount} sketches` : null].filter(Boolean);
    parts.push(`Catalog: ${catalogName}${details.length ? ` (${details.join(", ")})` : ""}`);
  }
  if (modelVersion != null) parts.push(`Model v${modelVersion}`);
  parts.push(`Steam save: ${steamSlot ?? "not found"}`);
  const load = [priority && `${priority} priority`, Number.isSafeInteger(simThreads) && `${simThreads} sim thread${simThreads === 1 ? "" : "s"}`].filter(Boolean);
  if (load.length) parts.push(load.join(", "));
  parts.push(`Node ${nodeVersion}`);
  if (verbose) parts.push("verbose");
  return parts.join(" | ");
}

// Simulations share the CPU with the game. Below-normal priority lets the game,
// browser and desktop run first; idle cores still finish the simulation at full
// speed. Worker threads inherit the process priority. SIMULATOR_PRIORITY=normal opts out.
export function lowerProcessPriority({ env = process.env, setPriority = os.setPriority } = {}) {
  if (env.SIMULATOR_PRIORITY?.trim().toLowerCase() === "normal") return { priority: "normal" };
  try {
    setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL);
    return { priority: "below-normal" };
  } catch (error) {
    return { priority: "normal", error };
  }
}

export function formatDevServerUrl({ host, port }) {
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") ? `[${host}]` : host;
  return `http://${displayHost}:${port}`;
}

export async function maybeOpenBrowser(url, { open = false, opener = openUrl } = {}) {
  if (!open) {
    return false;
  }
  await opener(url);
  return true;
}

export function openUrl(url) {
  const { command, args } = getOpenCommand(url);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export function getOpenCommand(url, platform = process.platform) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error("Invalid browser URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs can be opened in a browser.");
  }
  const safeUrl = parsed.href;
  if (platform === "win32") {
    return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", safeUrl] };
  }
  if (platform === "darwin") {
    return { command: "open", args: [safeUrl] };
  }
  return { command: "xdg-open", args: [safeUrl] };
}
