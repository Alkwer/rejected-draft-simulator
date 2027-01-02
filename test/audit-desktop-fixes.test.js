import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { connectSimulator, parsePort } from "../desktop/simulator.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-audit-desktop-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

test("parsePort accepts valid TCP ports and falls back for invalid values", () => {
  assert.equal(parsePort(undefined), 5173);
  assert.equal(parsePort(null), 5173);
  assert.equal(parsePort(""), 5173);
  assert.equal(parsePort("   "), 5173);
  assert.equal(parsePort("0"), 5173);
  assert.equal(parsePort("-1"), 5173);
  assert.equal(parsePort("65536"), 5173);
  assert.equal(parsePort("5173.5"), 5173);
  assert.equal(parsePort("5173abc"), 5173);
  assert.equal(parsePort("not-a-port"), 5173);
  assert.equal(parsePort("1"), 1);
  assert.equal(parsePort(" 8080 "), 8080);
  assert.equal(parsePort("65535"), 65535);
  assert.equal(parsePort(3000), 3000);
  assert.equal(parsePort("bad", 4000), 4000);
});

test("connectSimulator stops an in-flight child process when stop() is called during start()", { timeout: 15_000 }, async t => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "child.pid");
  const script = path.join(dir, "slow-start.mjs");
  // Writes its PID and never sends an IPC url message, simulating a server still starting up.
  fs.writeFileSync(script, [
    "import fs from 'node:fs';",
    `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
    "setInterval(() => {}, 10_000);",
  ].join("\n"));

  const urls = [];
  const failures = [];
  const handle = await connectSimulator({
    url: "http://127.0.0.1:1",
    options: { script, stopGraceMs: 250 },
    onUrl: url => urls.push(url),
    onFailed: error => failures.push(error.message),
  });

  // Wait until the spawned child has actually started and written its PID file.
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(pidFile) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(fs.existsSync(pidFile), "expected child process to start");
  const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(pid) && pid > 0);

  await handle.stop();

  assert.equal(isPidAlive(pid), false, "child process should not remain orphaned after stop()");
  assert.deepEqual(urls, []);
  assert.deepEqual(failures, []);
});

test("connectSimulator respects AbortSignal during isSimulator() and never spawns a child", async t => {
  const sockets = new Set();
  const server = http.createServer((_req, _res) => {
    // Intentionally hang so isSimulator() is still in flight when aborted.
  });
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });

  const controller = new AbortController();
  let startCalled = false;
  const urls = [];
  const failures = [];

  const pending = connectSimulator({
    url,
    signal: controller.signal,
    onUrl: value => urls.push(value),
    onFailed: error => failures.push(error.message),
    start: async () => {
      startCalled = true;
      throw new Error("start should not be called");
    },
  });

  setTimeout(() => controller.abort(), 50);
  const handle = await pending;
  await handle.stop();

  assert.equal(startCalled, false);
  assert.deepEqual(urls, []);
  assert.deepEqual(failures, []);
});

test("Simulator Status.cmd passes -ExecutionPolicy Bypass to PowerShell", () => {
  const content = fs.readFileSync(path.join(ROOT, "Simulator Status.cmd"), "utf8");
  assert.match(content, /powershell\.exe\s+-NoProfile\s+-ExecutionPolicy\s+Bypass\s+-STA\s+-File\s+"%~dp0scripts\\launcher-status\.ps1"/i);
});

test(".github/dependabot.yml monitors npm dependencies in /desktop", () => {
  const content = fs.readFileSync(path.join(ROOT, ".github", "dependabot.yml"), "utf8");
  assert.match(content, /package-ecosystem:\s*npm[\s\S]*?directory:\s*\/desktop[\s\S]*?interval:\s*monthly/);
});

test("desktop/package.json version matches root package.json and desktop script checks electron install", () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const desktopPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "desktop", "package.json"), "utf8"));
  assert.equal(desktopPkg.version, rootPkg.version);
  assert.match(rootPkg.scripts.desktop, /desktop\/node_modules\/electron/);
});

test("scripts and eslint config include audit fixes", () => {
  const ps1 = fs.readFileSync(path.join(ROOT, "scripts", "launcher-status.ps1"), "utf8");
  assert.match(ps1, /if \(\$process\.HasExited\) \{ \$process\.ExitCode \} else \{ 'running' \}/);

  const installer = fs.readFileSync(path.join(ROOT, "scripts", "check-installer.js"), "utf8");
  assert.match(installer, /let app;\s*try \{/);
  assert.match(installer, /finally \{[\s\S]*?await app\?\.close\(\)\.catch\(\(\) => \{\}\);[\s\S]*?fs\.rmSync\(profile/);

  const eslintConfig = fs.readFileSync(path.join(ROOT, "eslint.config.js"), "utf8");
  assert.match(eslintConfig, /files:\s*\["\*\*\/\*\.{js,mjs,cjs}"\]/);
});

test("desktop/main.js validates PORT, handles startup errors, and guards window/quitting transitions", () => {
  const main = fs.readFileSync(path.join(ROOT, "desktop", "main.js"), "utf8");
  assert.match(main, /parsePort\(process\.env\.PORT\)/);
  assert.match(main, /app\.whenReady\(\)\.then\(start\)\.catch\(/);
  assert.match(main, /before-quit[\s\S]*?globalShortcut\.unregisterAll\(\)/);
  assert.match(main, /function resetPlace\(\)[\s\S]*?clearTimeout\(placeTimer\)[\s\S]*?pendingPlace = null/);
  assert.match(main, /simulator = await connectSimulator\([\s\S]*?if \(quitting\) \{\s*void simulator\.stop\(\);\s*return;\s*\}/);
});
