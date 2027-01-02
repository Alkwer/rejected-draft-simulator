import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import {
  createConsoleLogger,
  formatDevServerUrl,
  formatDurationMs,
  formatLogTimestamp,
  formatStartupSummary,
  lowerProcessPriority,
  maybeOpenBrowser,
  parseDevServerArgs,
} from "../src/dev-server-runtime.js";

test("parseDevServerArgs parses browser opening and verbose logging flags", () => {
  assert.deepEqual(parseDevServerArgs(["--open"]), { open: true, verbose: false });
  assert.deepEqual(parseDevServerArgs(["-o", "--verbose"]), { open: true, verbose: true });
  assert.deepEqual(parseDevServerArgs(["-v"]), { open: false, verbose: true });
  assert.deepEqual(parseDevServerArgs([]), { open: false, verbose: false });
});

test("formatLogTimestamp and formatDurationMs produce compact console values", () => {
  assert.equal(formatLogTimestamp(new Date(2026, 4, 23, 8, 5, 9)), "08:05:09");
  assert.equal(formatDurationMs(0), "0ms");
  assert.equal(formatDurationMs(42.4), "42ms");
  assert.equal(formatDurationMs(1250), "1.3s");
});

test("createConsoleLogger formats levels and gates debug behind verbose", () => {
  const entries = [];
  const fixedNow = () => new Date(2026, 4, 23, 17, 4, 2);
  const quiet = createConsoleLogger({
    verbose: false,
    now: fixedNow,
    write: (line) => entries.push(["log", line]),
    writeWarn: (line) => entries.push(["warn", line]),
    writeError: (line) => entries.push(["error", line]),
  });

  quiet.info("Started");
  quiet.warn("Port busy");
  quiet.debug("Hidden detail");
  const boom = new Error("Kaboom");
  quiet.error("Request failed", boom);

  assert.equal(entries.length, 3);
  assert.deepEqual(entries[0], ["log", "[17:04:02] Started"]);
  assert.deepEqual(entries[1], ["warn", "[17:04:02] WARN Port busy"]);
  assert.equal(entries[2][0], "error");
  assert.match(entries[2][1], /^\[17:04:02\] ERROR Request failed\nError: Kaboom/);

  const verboseEntries = [];
  const verboseLogger = createConsoleLogger({
    verbose: true,
    now: fixedNow,
    write: (line) => verboseEntries.push(line),
  });
  verboseLogger.debug("GET /api/health 200 1ms");
  assert.deepEqual(verboseEntries, ["[17:04:02] GET /api/health 200 1ms"]);
});

test("formatStartupSummary summarizes catalog, model, Steam slot, and runtime", () => {
  assert.equal(
    formatStartupSummary({
      catalogName: "steam-catalog.json",
      gameVersion: "0.9784",
      sketchCount: 152,
      modelVersion: 28,
      steamSlot: "slot-1.json",
      nodeVersion: "24.23.0",
      verbose: true,
    }),
    "Catalog: steam-catalog.json (v0.9784, 152 sketches) | Model v28 | Steam save: slot-1.json | Node 24.23.0 | verbose",
  );
  assert.match(formatStartupSummary({ catalogName: "steam-catalog.json", gameVersion: "v0.9781", sketchCount: 237 }),
    /^Catalog: steam-catalog\.json \(v0\.9781, 237 sketches\)/);
  assert.equal(
    formatStartupSummary({
      catalogName: "steam-catalog.json",
      modelVersion: 28,
      steamSlot: null,
      nodeVersion: "24.23.0",
    }),
    "Catalog: steam-catalog.json | Model v28 | Steam save: not found | Node 24.23.0",
  );
});

test("formatStartupSummary reports the simulation CPU budget", () => {
  assert.equal(
    formatStartupSummary({ catalogName: "steam-catalog.json", steamSlot: "slot-1.json", priority: "below-normal", simThreads: 4, nodeVersion: "24.23.0" }),
    "Catalog: steam-catalog.json | Steam save: slot-1.json | below-normal priority, 4 sim threads | Node 24.23.0",
  );
  assert.match(formatStartupSummary({ priority: "normal", simThreads: 1, nodeVersion: "24.23.0" }), /\| normal priority, 1 sim thread \| Node/);
});

test("lowerProcessPriority yields the CPU to the game unless the user opts out", () => {
  const calls = [];
  const setPriority = (...args) => calls.push(args);
  assert.deepEqual(lowerProcessPriority({ env: {}, setPriority }), { priority: "below-normal" });
  assert.deepEqual(calls, [[0, os.constants.priority.PRIORITY_BELOW_NORMAL]]);
  assert.deepEqual(lowerProcessPriority({ env: { SIMULATOR_PRIORITY: " Normal " }, setPriority }), { priority: "normal" });
  assert.equal(calls.length, 1);
  const denied = new Error("EACCES");
  assert.deepEqual(lowerProcessPriority({ env: {}, setPriority() { throw denied; } }), { priority: "normal", error: denied });
});

async function blockPort(t, port) {
  const blocker = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(port, "127.0.0.1", resolve);
    });
  } catch {
    return null; // Already taken or reserved: the server cannot use it either.
  }
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  return blocker.address().port;
}

async function startDevServerOnBusyPort(t, busyPort) {
  const devServerPath = fileURLToPath(new URL("../src/dev-server.js", import.meta.url));
  const child = spawn(process.execPath, [devServerPath], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(busyPort) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });

  let stdout = "";
  let stderr = "";
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for dev-server.\nstdout:\n${stdout}\nstderr:\n${stderr}`)), 10000);
    const check = () => {
      if (stdout.includes("Rejected Draft Simulator UI:") && stdout.includes("Catalog:") && stderr.includes(`Port ${busyPort} was busy`)) {
        clearTimeout(timer);
        resolve({ stdout, stderr });
      }
    };
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); check(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); check(); });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`dev-server exited early (${code}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });

  const urlLine = ready.stdout.split(/\r?\n/).find((line) => line.startsWith("Rejected Draft Simulator UI:"));
  assert.match(urlLine, /^Rejected Draft Simulator UI: http:\/\/127\.0\.0\.1:\d+$/);
  return { ...ready, actualPort: Number(urlLine.split(":").pop()) };
}

test("dev-server lets the OS pick a port when the nearby ports are all unavailable", async (t) => {
  let busyPort;
  let actualPort;
  // A test running in parallel can hold a nearby port while this one blocks the rest, then free it. Try another range then.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    busyPort = await blockPort(t, 0);
    const blocked = new Set();
    for (let port = busyPort + 1; port <= busyPort + 20; port += 1) if (await blockPort(t, port)) blocked.add(port);
    ({ actualPort } = await startDevServerOnBusyPort(t, busyPort));
    assert.ok(!blocked.has(actualPort), `served on blocked port ${actualPort}`);
    if (actualPort < busyPort || actualPort > busyPort + 20) return;
  }
  assert.fail(`served on nearby port ${actualPort} instead of one picked by the OS`);
});

test("dev-server logs the UI address, port fallback warning, and startup summary", async (t) => {
  const busyPort = await blockPort(t, 0);
  const ready = await startDevServerOnBusyPort(t, busyPort);
  const { actualPort } = ready;
  assert.notEqual(actualPort, busyPort);
  assert.match(ready.stderr, new RegExp(`WARN Port ${busyPort} was busy; serving on port ${actualPort}\\.`));
  assert.match(ready.stdout, /\[\d\d:\d\d:\d\d\] Catalog: .* \| Model v\d+ \| Steam save: .* \| below-normal priority, \d+ sim threads? \| Node /);
});

test("formatDevServerUrl formats the local server address", () => {
  assert.equal(formatDevServerUrl({ host: "127.0.0.1", port: 5173 }), "http://127.0.0.1:5173");
});

test("maybeOpenBrowser only calls the opener when requested", async () => {
  const opened = [];
  const opener = async (url) => opened.push(url);

  assert.equal(await maybeOpenBrowser("http://127.0.0.1:5173", { open: false, opener }), false);
  assert.deepEqual(opened, []);

  assert.equal(await maybeOpenBrowser("http://127.0.0.1:5173", { open: true, opener }), true);
  assert.deepEqual(opened, ["http://127.0.0.1:5173"]);
});

test("Windows launcher starts the dev server with browser opening enabled", async () => {
  const launcher = await readFile(new URL("../Start Simulator.cmd", import.meta.url), "utf8");
  assert.match(launcher, /where node/);
  assert.match(launcher, /set "RD_NODE=node"/);
  assert.match(launcher, /set "RD_NODE=%~dp0runtime\\node\.exe"/);
  assert.match(launcher, /"%RD_NODE%" "%~dp0src\\dev-server\.js" --open/);
  assert.match(launcher, /Starting Rejected Draft Simulator/);
  assert.doesNotMatch(launcher, /Nie znaleziono|Startuje|Serwer zostal|Kod bledu/i);
});

test("dev-server shuts down cleanly when SIMULATOR_EXIT_ON_STDIN_EOF=1 and stdin closes", async (t) => {
  const devServerPath = fileURLToPath(new URL("../src/dev-server.js", import.meta.url));
  const child = spawn(process.execPath, [devServerPath], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", SIMULATOR_UPDATE_CHECK: "off", SIMULATOR_EXIT_ON_STDIN_EOF: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });

  let stdout = "";
  let stderr = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for dev-server.\nstdout:\n${stdout}\nstderr:\n${stderr}`)), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.includes("Rejected Draft Simulator UI:")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`dev-server exited early (${code}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });

  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  child.stdin.end();
  const { code, signal } = await exited;
  assert.equal(code, 0);
  assert.equal(signal, null);
});
