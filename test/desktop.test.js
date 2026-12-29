import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeSettings, placeWindow, readSettings, writeSettings } from "../desktop/settings.js";
import { connectSimulator, isSimulator, startSimulator } from "../desktop/simulator.js";

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-desktop-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the desktop window keeps valid settings and repairs damaged ones", t => {
  const file = path.join(tempDir(t), "profile", "overlay.json");
  const defaults = { x: null, y: null, width: 340, opacity: 1, clickThrough: false, introduced: false };
  assert.deepEqual(readSettings(file), defaults);
  const saved = { x: -50, y: 20, width: 400, opacity: 0.7, clickThrough: true, introduced: true };
  writeSettings(file, saved);
  assert.deepEqual(readSettings(file), saved);
  fs.writeFileSync(file, "{");
  assert.deepEqual(readSettings(file), defaults);
  assert.deepEqual(normalizeSettings({ x: 5, y: "1", width: 5, opacity: 0, clickThrough: "yes" }), { ...defaults, width: 240 });
});

test("the desktop window returns to its place unless that screen is gone", () => {
  const main = { x: 0, y: 0, width: 1920, height: 1040 };
  const left = { x: -1280, y: 0, width: 1280, height: 1000 };
  const place = { x: -600, y: 40, width: 340 };
  assert.deepEqual(placeWindow(place, 200, [main, left]), { ...place, height: 200 });
  assert.deepEqual(placeWindow(place, 200, [main]), { x: 1564, y: 16, width: 340, height: 200 });
  assert.deepEqual(placeWindow({ x: null, y: null, width: 340 }, 200, [main]), { x: 1564, y: 16, width: 340, height: 200 });
});

test("the desktop window recognizes only a simulator that has the small window", async t => {
  let service = "rejected-draft-simulator";
  let overlay = 200;
  const server = http.createServer((req, res) => {
    if (req.url === "/overlay") res.writeHead(overlay).end();
    else res.end(JSON.stringify({ service }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());
  assert.equal(await isSimulator(url), true);
  const urls = [];
  const running = await connectSimulator({ url, onUrl: value => urls.push(value), onFailed: assert.fail, start: assert.fail });
  await running.stop();
  assert.deepEqual(urls, [url]);
  overlay = 404;
  assert.equal(await isSimulator(url), false);
  [service, overlay] = ["other", 200];
  assert.equal(await isSimulator(url), false);
  assert.equal(await isSimulator("http://127.0.0.1:1"), false);
});

test("the desktop window restarts a simulator that stops, but not one that cannot stay up", async () => {
  const urls = [];
  const failures = [];
  const exits = [];
  const start = async () => {
    let exit;
    const closed = new Promise(resolve => { exit = resolve; });
    exits.push(exit);
    return { url: `http://127.0.0.1:${exits.length}`, closed, stop: async () => exit() };
  };
  const options = { url: "http://127.0.0.1:1", onUrl: url => urls.push(url), onFailed: error => failures.push(error.message), start };
  const steady = await connectSimulator({ ...options, stableMs: 0 });
  await settle();
  exits[0]();
  await settle();
  assert.deepEqual([urls.length, failures], [2, []]);
  await steady.stop();
  await settle();
  assert.equal(exits.length, 2);
  await connectSimulator({ ...options, stableMs: 60_000 });
  await settle();
  exits[2]();
  await settle();
  assert.deepEqual([exits.length, failures], [3, ["The simulator stopped right after it started."]]);
});

test("the simulator server reports its address to the desktop window and stops with it", { timeout: 60_000 }, async t => {
  const server = await startSimulator({ port: 0, env: { ...process.env, PORT: "0", HOST: "127.0.0.1", SIMULATOR_UPDATE_CHECK: "off" } });
  t.after(() => server.stop());
  assert.equal(await isSimulator(server.url), true);
  await server.stop();
  assert.equal(await isSimulator(server.url), false);
  const script = path.join(tempDir(t), "broken.mjs");
  fs.writeFileSync(script, "console.error('No catalog'); process.exit(1);");
  await assert.rejects(startSimulator({ script }), /No catalog/);
});
