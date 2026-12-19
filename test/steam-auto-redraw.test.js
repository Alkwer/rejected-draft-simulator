import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import test from "node:test";
import { createAutoRedraw, readRedrawSlot } from "../src/steam-auto-redraw.js";
import { createWebServer } from "../src/web-server.js";

const targets = ["art_istotle", "marie_blur_ie"], minimums = [0, 23, 12, 1, 0];
const settings = { targets, minimums };

function harness({ onEvent, ...options } = {}) {
  const b = { scope: "slot-1/original", number: 44, since: 20, savedAt: 20, summary: 40,
    minimums, counts: [...minimums], board: new Set(), summaryEnabled: true, success: true };
  let time = 100, wake, sends = 0, releases = 0;
  const live = { ready: true, summary: 40, pid: 123 };
  const c = createAutoRedraw({ supported: true, read: () => ({ ...b }), now: () => time, flushMs: 10, onEvent, ...options,
    acquire: async () => () => releases++,
    pause: signal => new Promise(resolve => {
      wake = () => { signal.removeEventListener("abort", wake); resolve(); };
      signal.addEventListener("abort", wake, { once: true });
    }),
    input: async action => {
      if (action === "Inspect") return live;
      sends++;
      return { sent: true };
    } });
  return { c, b, live, sends: () => sends, releases: () => releases,
    start: async () => { await c.start(settings, () => true); await turn(); },
    wait: ms => { time += ms; },
    tick: async (fresh = true) => { time += 12; if (fresh) b.savedAt = time; wake(); await turn(); } };
}

for (const target of targets) {
  test(`keeps an existing qualifying board with ${target} after a fresh autosave`, async () => {
    const h = harness();
    h.b.board.add(target);
    await h.start();
    await h.tick(false);
    assert.equal(h.c.get().phase, "running");
    await h.tick();
    assert.deepEqual(h.c.get().hits, [target]);
    assert.equal(h.sends(), 0);
    assert.equal(h.releases(), 1);
  });
}

test("by default the first autosave stamped after the visible summary is enough", async () => {
  const h = harness({ flushMs: undefined });
  h.b.board.add(targets[0]);
  await h.start();
  h.b.savedAt = 99; // Written before the summary was seen.
  await h.tick(false);
  assert.equal(h.c.get().phase, "running");
  await h.tick();
  assert.equal(h.c.get().phase, "matched");
  assert.equal(h.sends(), 0);
});

test("target below the minimum, eligible miss, and later eligible hit run through distinct native searches", async () => {
  const h = harness();
  h.b.counts = [77, 23, 11, 1, 0];
  h.b.board.add(targets[0]);
  await h.start();
  await h.tick();
  await h.tick(); // Old autosaves after input can never send it twice.
  assert.equal(h.sends(), 1);
  Object.assign(h.b, { number: 54, since: 65, counts: minimums, board: new Set(["froyd"]) });
  h.live.ready = false;
  await h.tick();
  h.live.ready = true;
  await h.tick(); await h.tick();
  assert.equal(h.sends(), 2);
  Object.assign(h.b, { number: 55, since: 91, board: new Set(targets) });
  await h.tick(); await h.tick();
  assert.deepEqual(h.c.get().hits, targets);
  assert.equal(h.sends(), 2);
});

test("a redraw summary that never matches the new board stops the search instead of waiting forever", async () => {
  const h = harness();
  await h.start(); await h.tick();
  assert.equal(h.sends(), 1);
  Object.assign(h.b, { number: 45, since: 30 });
  h.live.summary = 39;
  await h.tick();
  h.wait(60000); await h.tick();
  assert.equal(h.c.get().phase, "running");
  Object.assign(h.b, { number: 46, since: 40 }); // A native search that keeps saving new boards is still progressing.
  await h.tick();
  h.wait(60000); await h.tick();
  assert.equal(h.c.get().phase, "running");
  h.wait(31000); await h.tick();
  assert.equal(h.c.get().phase, "error");
  assert.match(h.c.get().message, /redraw summary/);
  assert.equal(h.sends(), 1);
  assert.equal(h.releases(), 1);
});

test("slot switch, changed minimums, conflicting game automation or a different game process stops input", async () => {
  for (const change of [h => { h.b.scope = "slot-2"; }, h => { h.b.minimums = [0, 25, 11, 1, 0]; },
    h => { h.b.nativeAuto = true; }, h => { h.live.pid++; }]) {
    const h = harness(); await h.start(); change(h); await h.tick();
    assert.equal(h.c.get().phase, "error"); assert.equal(h.sends(), 0);
  }
});

test("stop cancels the loop, starts are exclusive, and a wrong preset cannot arm", async () => {
  const h = harness();
  await assert.rejects(h.c.start({ targets, minimums: [0, 25, 11, 1, 0] }, () => true), /minimums/);
  await assert.rejects(h.c.start({ targets: ["oops"] }, () => false), /sketch/);
  await h.start();
  await assert.rejects(h.c.start(settings, () => true), /already active/);
  h.c.stop(); await turn();
  assert.equal(h.c.get().phase, "stopped"); assert.equal(h.sends(), 0); assert.equal(h.releases(), 1);
});

test("native search results need current game and save evidence even with a reused summary number", async () => {
  const h = harness(); await h.start(); await h.tick();
  Object.assign(h.b, { number: 53, since: 68, board: new Set(targets), savedAt: 20 });
  await h.tick(false); await h.tick(false);
  assert.equal(h.c.get().phase, "running");
  h.b.board.clear(); h.b.success = false;
  await h.tick(); assert.equal(h.c.get().phase, "error"); assert.equal(h.sends(), 1);
});

test("save reader pins the selected slot and recovers original counts and cleared targets", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-auto-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rarities = ["scrap", "rough", "framed", "opus", "masterpiece"];
  const counts = Object.fromEntries(rarities.map((r, i) => [r, minimums[i]]));
  const data = { state: { saveProfile: "steam", playerStats: { maxHp: 1, attack: 1, attackSpeed: 1 },
    currentSaveSlot: 1, redrawCount: 7, lastRedrawTime: 1234,
    targetedRedrawMins: counts, availableSketchCountsByRarity: {}, runTotalSketchCountsByRarity: counts,
    availableSketches: ["wolly"], sketchRunVictories: { art_istotle: 200, froyd: 0 }, sketchesRemovedByFirstVictory: ["test"] },
    meta: { slot: 1, profile: "steam", savedAt: 1400 } };
  fs.writeFileSync(path.join(dir, "slot-1.json"), JSON.stringify(data));
  const marker = path.join(dir, "last-slot.txt");
  fs.writeFileSync(marker, "1");
  const board = readRedrawSlot(dir);
  assert.deepEqual(board.counts, minimums);
  assert.deepEqual([...board.board], ["wolly", "art_istotle", "test"]);
  fs.writeFileSync(marker, "2");
  assert.throws(() => readRedrawSlot(dir));
});

test("redraw control API accepts only local explicit control requests", async t => {
  let starts = 0;
  const server = createWebServer({ autoRedraw: { get: () => ({ phase: "idle" }), stop: () => ({}),
    start(body, known) {
      starts++;
      if (body.action === "audit") {
        assert.deepEqual(body.adaptiveAudit, { opening: 150, opus: 5 });
        return { phase: "auditing" };
      }
      assert.ok(known(body.targets[0]));
      return { phase: "running" };
    } } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/auto-redraw`;
  const request = (headers, body = { action: "start", ...settings }) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await (await fetch(url)).json()).phase, "idle");
  assert.equal((await request({})).status, 403);
  assert.equal((await request({ "x-redraw-control": "1", origin: "https://example.com" })).status, 403);
  assert.equal((await request({ "x-redraw-control": "1", "content-type": "text/plain" })).status, 403);
  assert.equal(starts, 0);
  assert.equal((await request({ "x-redraw-control": "1" })).status, 200);
  assert.equal(starts, 1);
  const audit = { action: "audit", adaptiveAudit: { opening: 150, opus: 5 } };
  assert.equal((await request({}, audit)).status, 403);
  assert.equal((await (await request({ "x-redraw-control": "1" }, audit)).json()).phase, "auditing");
  assert.equal(starts, 2);
});

test("auto-redraw reports lifecycle events for console logging", async () => {
  const events = [];
  const h = harness({ onEvent: (event) => events.push(event) });
  h.b.board.add("art_istotle");
  await h.start();
  await h.tick();
  assert.deepEqual(events.map((event) => event.type), ["started", "matched"]);
  assert.deepEqual(events[1].hits, ["art_istotle"]);

  events.length = 0;
  h.b.board.clear();
  await h.start();
  h.c.stop();
  assert.deepEqual(events.map((event) => event.type), ["started", "stopped"]);
});

test("auto-redraw enforces minMatchCount and minQ stop criteria", async () => {
  const b = { scope: "slot-1/original", number: 10, since: 20, savedAt: 20, summary: 10,
    minimums, counts: [...minimums], board: new Set(["art_istotle"]), summaryEnabled: true, success: true };
  let time = 100, wake, sends = 0, projectedQ = "1e100";
  const live = { ready: true, summary: 10, pid: 123 };
  const c = createAutoRedraw({
    supported: true,
    read: () => ({ ...b }),
    now: () => time,
    flushMs: 10,
    evaluateBoardQ: async () => projectedQ,
    acquire: async () => () => {},
    pause: signal => new Promise(resolve => {
      wake = () => { signal.removeEventListener("abort", wake); resolve(); };
      signal.addEventListener("abort", wake, { once: true });
    }),
    input: async action => action === "Inspect" ? live : (sends++, { sent: true }),
  });
  const tick = async () => { time += 12; b.savedAt = time; wake(); await turn(); };

  await c.start({ targets, minimums, minMatchCount: 2, minQ: "1e200" }, () => true);
  await turn();
  await tick();
  assert.equal(sends, 1);

  Object.assign(b, { number: 11, since: 35, summary: 11, board: new Set(targets) });
  live.summary = 11;
  await tick(); await tick();
  assert.equal(sends, 2);

  projectedQ = "5e200";
  Object.assign(b, { number: 12, since: 50, summary: 12, board: new Set(targets) });
  live.summary = 12;
  await tick(); await tick();
  assert.equal(c.get().phase, "matched");
  assert.equal(c.get().projectedQ, "5e200");
  assert.deepEqual(c.get().hits, targets);
  assert.equal(sends, 2);
});

test("the dashboard reads Q preset minimum labels", async () => {
  const { parseMinimumsInput } = await import("../web/auto-redraw.js");
  assert.equal(parseMinimumsInput(""), null);
  assert.deepEqual(parseMinimumsInput("23/12/1/0"), [0, 23, 12, 1, 0]);
  assert.deepEqual(parseMinimumsInput("2/23/12/1/0"), [2, 23, 12, 1, 0]);
  assert.deepEqual(parseMinimumsInput("23/12/1/0 + 2 Scrap"), [2, 23, 12, 1, 0]);
  assert.deepEqual(parseMinimumsInput("6/2/0/0+1 scrap"), [1, 6, 2, 0, 0]);
  assert.throws(() => parseMinimumsInput("1/23/12/1/0 + 2 Scrap"), /Enter minimums/);
  assert.throws(() => parseMinimumsInput("23/12"), /Enter minimums/);
});

test("Stop aborts a running projected-Q evaluation and releases the search", async () => {
  const b = { scope: "slot-1/original", number: 10, since: 20, savedAt: 20, summary: 10,
    minimums, counts: [...minimums], board: new Set(["art_istotle"]), summaryEnabled: true, success: true };
  let time = 100, wake, evaluationSignal, releases = 0;
  const live = { ready: true, summary: 10, pid: 123 };
  const c = createAutoRedraw({
    supported: true,
    read: () => ({ ...b }),
    now: () => time,
    flushMs: 10,
    // Never settles on its own, like a long farm simulation; only its signal ends it.
    evaluateBoardQ: (_board, { signal }) => new Promise((_resolve, reject) => {
      evaluationSignal = signal;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
    acquire: async () => () => releases++,
    pause: signal => new Promise(resolve => {
      wake = () => { signal.removeEventListener("abort", wake); resolve(); };
      signal.addEventListener("abort", wake, { once: true });
    }),
    input: async () => live,
  });
  await c.start({ targets, minimums, minQ: "1e200" }, () => true);
  await turn();
  time += 12; b.savedAt = time; wake(); await turn(); await turn();
  assert.ok(evaluationSignal, "the board evaluation started");
  assert.equal(evaluationSignal.aborted, false);
  c.stop();
  assert.equal(evaluationSignal.aborted, true);
  await turn(); await turn();
  assert.equal(releases, 1);
  assert.equal(c.get().phase, "stopped");
});

test("post-Advance board with a new verified summary does not wait for a second periodic autosave and closes input", async () => {
  const b = { scope: "slot-1/original", number: 10, since: 20, savedAt: 20, summary: 10,
    minimums, counts: [...minimums], board: new Set(), summaryEnabled: true, success: true };
  let time = 100, wake, sends = 0, closed = 0;
  const live = { ready: true, summary: 10, pid: 123 };
  const input = async action => action === "Inspect" ? live : (sends++, { sent: true });
  input.close = () => { closed++; };
  const c = createAutoRedraw({
    supported: true,
    read: () => ({ ...b }),
    now: () => time,
    flushMs: 0,
    acquire: async () => () => {},
    pause: signal => new Promise(resolve => {
      wake = () => { signal.removeEventListener("abort", wake); resolve(); };
      signal.addEventListener("abort", wake, { once: true });
    }),
    input,
  });

  await c.start(settings, () => true);
  await turn();
  // Initial board still needs an autosave stamped at or after start.
  time = 110; b.savedAt = 110; wake(); await turn();
  assert.equal(sends, 1);

  // Game finishes redraw #11 and saves at t=115, before our next poll inspects at t=125.
  // Because summary changed (10 -> 11) and savedAt (115) >= after.time (110), one poll suffices.
  Object.assign(b, { number: 11, since: 115, savedAt: 115, summary: 11, board: new Set([targets[0]]) });
  live.summary = 11;
  time = 125;
  wake(); await turn();
  assert.equal(c.get().phase, "matched");
  assert.deepEqual(c.get().hits, [targets[0]]);
  assert.equal(sends, 1);
  assert.equal(closed, 1);
});
