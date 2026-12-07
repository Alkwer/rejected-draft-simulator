import { spawn } from "node:child_process";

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
  parts.push(`Node ${nodeVersion}`);
  if (verbose) parts.push("verbose");
  return parts.join(" | ");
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

function getOpenCommand(url) {
  if (process.platform === "win32") {
    return { command: "cmd.exe", args: ["/c", "start", "", url] };
  }
  if (process.platform === "darwin") {
    return { command: "open", args: [url] };
  }
  return { command: "xdg-open", args: [url] };
}
