import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSlotFeed } from "../src/slot-feed.js";
import { createWebServer } from "../src/web-server.js";

/** A feed over a pretend slot. Analyses finish when the test calls `finish` or `fail`. */
function setup(t, { gapMs = 0 } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const slot = { save: { slotName: "slot-1.json", savedAt: 1 }, problem: null };
  const runs = [];
  const feed = createSlotFeed({ pollMs: 10, gapMs, defaults: { targetId: "default" }, latest: () => slot.save,
    read: () => { if (slot.problem) throw new Error(slot.problem); return { ...slot.save, save: {} }; },
    analyze: (settings, { slotName, savedAt }, { signal }) => new Promise((resolve, reject) => {
      runs.push({ settings, savedAt, signal, finish: extra => resolve({ slotName, savedAt, ...extra }), fail: reject });
    }) });
  const open = (settings, seen = slot.save) => {
    const log = [];
    const close = feed.subscribe({ settings, seen, send: message => log.push(message.state === "result" ? message.data.savedAt : message.state),
      end: () => log.push("end") });
    return { log, close };
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { feed, slot, runs, open, settle, poll: async (ms = 10) => { now += ms; t.mock.timers.tick(ms); await settle(); },
    write: savedAt => { slot.save = { ...slot.save, savedAt }; } };
}

test("a slot feed analyzes each new save once for all windows with the same settings", async t => {
  const { runs, open, poll, settle, write } = setup(t);
  const first = open({ targetId: "a", referenceTimeMs: 1 });
  const second = open({ targetId: "a", referenceTimeMs: 2 });
  await poll();
  assert.deepEqual([first.log, runs.length], [["current"], 0]);
  write(2);
  await poll();
  await poll();
  assert.equal(runs.length, 1);
  runs[0].finish();
  await settle();
  await poll();
  await poll();
  assert.deepEqual(first.log, ["current", "updating", 2, "current"]);
  assert.deepEqual(second.log, first.log);
  assert.equal(runs.length, 1);
  // A window that missed the update gets the finished analysis at once.
  assert.deepEqual(open({ targetId: "a" }, { slotName: "slot-1.json", savedAt: 1 }).log, [2, "current"]);
  assert.equal(runs.length, 1);
});

test("a slot feed stops with its last window and hands over to new settings", async t => {
  const { runs, open, poll, write, slot, settle } = setup(t);
  const first = open({ targetId: "a" });
  write(2);
  await poll();
  first.close();
  assert.equal(runs[0].signal.aborted, true);
  write(3);
  await poll();
  assert.equal(runs.length, 1);
  const again = open({ targetId: "a" }, null);
  assert.equal(runs.length, 2);
  const other = open({ targetId: "b" });
  assert.equal(runs[1].signal.aborted, true);
  // A canceled analysis that still finishes must not reach the new window.
  runs[1].finish();
  await settle();
  assert.deepEqual(again.log, ["updating", "superseded", "end"]);
  assert.deepEqual(other.log, ["current"]);
  again.close();
  slot.save = { slotName: "slot-2.json", savedAt: 1 };
  await poll();
  assert.equal(runs[2].settings.targetId, "b");
  runs[2].finish();
  await settle();
  assert.deepEqual(other.log, ["current", "updating", 1]);
});

test("a page without settings follows those of the dashboard and never takes over", async t => {
  const { runs, open, poll, settle, write } = setup(t);
  const overlay = open(undefined, null);
  assert.equal(runs[0].settings.targetId, "default");
  const dashboard = open({ targetId: "a", autoTarget: true });
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(runs[1].settings.targetId, "a");
  runs[1].finish();
  await settle();
  assert.deepEqual(overlay.log, ["updating", 1]);
  assert.deepEqual(dashboard.log, ["updating"]);
  // The automatic target moves with the board and does not start another analysis.
  dashboard.close();
  const again = open({ targetId: "b", autoTarget: true });
  await poll();
  assert.equal(runs.length, 2);
  assert.deepEqual([overlay.log.at(-1), again.log], ["current", ["current"]]);
  again.close();
  write(2);
  await poll();
  assert.equal(runs[2].settings.targetId, "a");
});

test("a new run clears the settings of the previous one", async t => {
  const { runs, open, poll, settle, write } = setup(t);
  const overlay = open(undefined, null);
  open({ targetId: "a", hiddenSketchIds: ["b"], scenarioRunKey: "old" });
  runs[1].finish({ runChanged: true, runKey: "new" });
  await settle();
  // The dashboard asks again with the new run and gets no second analysis of the same save.
  const dashboard = open({ targetId: "a", hiddenSketchIds: [], scenarioRunKey: "new", assumedVictories: {}, routeIds: [], scenarioSlot: "slot-1.json" });
  await poll();
  assert.equal(runs.length, 2);
  write(2);
  await poll();
  assert.deepEqual(runs[2].settings.hiddenSketchIds, []);
  assert.deepEqual([dashboard.log, overlay.log.at(-1)], [["current", "updating"], "updating"]);
});

test("a slot feed retries an unreadable save and a full queue but not a failed analysis", async t => {
  const { runs, open, poll, settle, write, slot } = setup(t);
  const { log } = open({ targetId: "a" });
  slot.problem = "Half written";
  write(2);
  await poll();
  await poll();
  slot.problem = null;
  await poll();
  runs[0].fail(Object.assign(new Error("Busy"), { status: 503 }));
  await settle();
  await poll();
  runs[1].fail(new Error("Unknown sketch"));
  await settle();
  await poll();
  await poll();
  assert.equal(runs.length, 2);
  assert.deepEqual(log, ["current", "waiting", "updating", "waiting", "updating", "failed"]);
  write(3);
  await poll();
  assert.equal(runs.length, 3);
});

test("a slot feed leaves a pause between two analyses", async t => {
  const { runs, open, poll, settle, write } = setup(t, { gapMs: 50 });
  open({ targetId: "a" });
  write(2);
  await poll();
  runs[0].finish();
  await settle();
  write(3);
  await poll(40);
  assert.equal(runs.length, 1);
  await poll(10);
  assert.equal(runs[1].savedAt, 3);
});

test("the slot feed streams analyses of new saves to local pages and lets the server close", { timeout: 20_000 }, async t => {
  const steamSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-feed-"));
  t.after(() => fs.rmSync(steamSaveDir, { recursive: true, force: true }));
  const dataPath = path.join(steamSaveDir, "catalog.json");
  fs.writeFileSync(dataPath, JSON.stringify({ metadata: { platform: "steam" }, shopUpgrades: {}, sketches: {
    wall: { id: "wall", name: "Wall", rarity: "opus", stats: { maxHp: 200, attack: 10, attackSpeed: 1000 } } } }));
  const write = (redrawCount, attack) => fs.writeFileSync(path.join(steamSaveDir, "slot-1.json"), JSON.stringify({ meta: { profile: "steam" },
    state: { redrawCount, availableSketches: ["wall"], playerStats: { maxHp: 100, attack, attackSpeed: 1000 } } }));
  write(1, 10);
  fs.writeFileSync(path.join(steamSaveDir, "last-slot.txt"), "1");
  const server = createWebServer({ dataPath, steamSaveDir, slotFeedTiming: { pollMs: 20, gapMs: 0 } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/slot-feed`;
  const settings = { targetId: "wall", trials: 20, maxSeconds: 60, scenarioSlot: "slot-1.json", assumedVictories: { wall: 1 } };
  const post = (body, headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({ settings }, { origin: "https://example.com" })).status, 403);
  assert.equal((await post({ settings: null })).status, 400);
  assert.equal((await post({ settings: {} })).status, 400);
  assert.equal((await post({ settings: { ...settings, trials: 1e9 } })).status, 400);
  assert.equal((await post({ settings, seen: { slotName: 1 } })).status, 400);
  const response = await post({ settings });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const next = async () => {
    while (!buffer.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += value;
    }
    const line = buffer.slice(0, buffer.indexOf("\n"));
    buffer = buffer.slice(line.length + 1);
    return JSON.parse(line);
  };
  const result = async () => {
    for (;;) {
      const message = await next();
      if (message.state === "result") return message.data;
      assert.ok(["updating", "current"].includes(message.state), JSON.stringify(message));
    }
  };
  const first = await result();
  assert.equal(first.slotName, "slot-1.json");
  assert.equal(first.savedAt, fs.statSync(path.join(steamSaveDir, "slot-1.json")).mtimeMs);
  assert.deepEqual(first.analysis.assumedVictoryIds, ["wall"]);
  await new Promise(resolve => setTimeout(resolve, 20));
  write(1, 30);
  assert.equal((await result()).analysis.baseStats.attack, 30);
  const closed = new Promise(resolve => server.close(resolve));
  while (await next());
  await closed;
});
