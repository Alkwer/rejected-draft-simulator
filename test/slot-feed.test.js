import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSlotFeed } from "../src/slot-feed.js";
import { readSlotSettings, withGoal, writeSlotSettings } from "../src/slot-goal.js";
import { createWebServer } from "../src/web-server.js";

/** A feed over a pretend slot. Analyses finish when the test calls `finish` or `fail`. */
function setup(t, { gapMs = 0 } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const slot = { save: { slotName: "slot-1.json", savedAt: 1 }, problem: null };
  const runs = [];
  const saved = [];
  const feed = createSlotFeed({ pollMs: 10, gapMs, defaults: { targetId: "default" }, onSettings: settings => saved.push(settings), latest: () => slot.save,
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
  return { feed, slot, runs, saved, open, settle, poll: async (ms = 10) => { now += ms; t.mock.timers.tick(ms); await settle(); },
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

test("a changed goal or new game data repeats the analysis of the same save", async t => {
  const { feed, runs, saved, open, poll, settle } = setup(t);
  const overlay = open(undefined, null);
  const dashboard = open({ targetId: "a" });
  runs[1].finish();
  await settle();
  await poll();
  assert.deepEqual([runs.length, saved.length], [2, 1]);
  feed.change(settings => ({ ...settings, targetId: "b" }));
  assert.deepEqual([dashboard.log.at(-2), dashboard.log.at(-1)], ["superseded", "end"]);
  assert.deepEqual([runs[2].settings.targetId, saved.at(-1).targetId], ["b", "b"]);
  // New data makes the running analysis worthless.
  feed.refresh();
  assert.equal(runs[2].signal.aborted, true);
  runs[3].finish();
  await settle();
  assert.deepEqual(overlay.log.slice(-2), ["updating", 1]);
  feed.change(settings => ({ ...settings }));
  await poll();
  assert.deepEqual([runs.length, saved.length], [4, 2]);
  assert.throws(() => feed.change(() => { throw new Error("Unknown sketch"); }), /Unknown sketch/);
  assert.equal(saved.length, 2);
});

test("a goal keeps the other settings and must name a known sketch", t => {
  const sketches = { wall: {} };
  const settings = { targetId: "x", autoTarget: true, nextMoveGoal: "board", trials: 500 };
  assert.deepEqual(withGoal(settings, { goal: "target", targetId: "wall" }, sketches), { targetId: "wall", nextMoveGoal: "target", trials: 500 });
  assert.deepEqual(withGoal({ ...settings, autoTarget: false }, { goal: "artist" }, sketches), { ...settings, nextMoveGoal: "artist" });
  assert.deepEqual(withGoal({ ...settings, autoTarget: false }, { goal: "pending_q" }, sketches), { ...settings, nextMoveGoal: "pending_q" });
  for (const wrong of [{}, { goal: "win" }, { goal: "target" }, { goal: "target", targetId: "toString" }]) {
    assert.throws(() => withGoal(settings, wrong, sketches), error => error.status === 400);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-goal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "data", "slot-settings.json");
  assert.equal(readSlotSettings(file, () => {}), null);
  writeSlotSettings(file, settings);
  assert.deepEqual(readSlotSettings(file, () => {}), settings);
  assert.equal(readSlotSettings(file, () => { throw new Error("Unknown setting"); }), null);
  fs.writeFileSync(file, "{");
  assert.equal(readSlotSettings(file, () => {}), null);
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
  // The goal chosen for the small window returns after a restart.
  const slotSettingsPath = path.join(steamSaveDir, "data", "slot-settings.json");
  const goalAfterStart = async change => {
    const restarted = createWebServer({ dataPath, steamSaveDir, slotSettingsPath, slotFeedTiming: { pollMs: 20, gapMs: 0 } });
    await new Promise(resolve => restarted.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${restarted.address().port}/api/`;
    const send = (name, body, headers = {}) => fetch(origin + name, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    try {
      if (change) {
        assert.equal((await send("slot-goal", change, { origin: "https://example.com" })).status, 403);
        assert.equal((await send("slot-goal", { goal: "target", targetId: "missing" })).status, 400);
        assert.equal((await send("slot-goal", change)).status, 200);
      }
      let text = "";
      for await (const chunk of (await send("slot-feed", {})).body.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        const line = text.split("\n").slice(0, -1).find(item => item.includes('"result"'));
        if (line) return JSON.parse(line).data.analysis.nextMoveGoal;
      }
    } finally {
      await new Promise(resolve => restarted.close(resolve));
    }
  };
  assert.equal(await goalAfterStart(), "board");
  assert.equal(await goalAfterStart({ goal: "target", targetId: "wall" }), "target");
  assert.equal(await goalAfterStart(), "target");
});
