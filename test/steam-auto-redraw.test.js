import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import test from "node:test";
import { createAutoRedraw, readRedrawSlot, windowsRedrawInput } from "../src/steam-auto-redraw.js";
import { createWebServer } from "../src/web-server.js";

const targets = ["art_istotle", "marie_blur_ie"], minimums = [0, 23, 12, 1, 0];
const settings = { targets, minimums };

function harness({ onEvent, ...options } = {}) {
  const b = { scope: "slot-1/original", number: 44, since: 20, savedAt: 20, summary: 40,
    minimums, counts: [...minimums], board: new Set(), summaryEnabled: true, success: true };
  let time = 100, wake, sends = 0, releases = 0, readHook = null;
  const live = { ready: true, summary: 40, pid: 123 };
  const pauses = [];
  const read = () => { readHook?.(); return { ...b }; };
  const c = createAutoRedraw({ supported: true, read, now: () => time, flushMs: 10, onEvent, ...options,
    acquire: async () => () => releases++,
    pause: (signal, ms) => new Promise(resolve => {
      pauses.push(ms);
      wake = () => { signal.removeEventListener("abort", wake); resolve(); };
      signal.addEventListener("abort", wake, { once: true });
    }),
    input: async action => {
      if (action === "Inspect") return live;
      sends++;
      return { sent: true };
    } });
  return { c, b, live, pauses, sends: () => sends, releases: () => releases, setReadHook: hook => { readHook = hook; },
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

test("targets count the sketch Auto Swapper will take from the redraw's pre-selected pivots", async () => {
  const opus = id => ({ id, name: id, rarity: "opus" });
  const sketches = Object.fromEntries(["art_istotle", "marie_blur_ie", "kahn", "napo"].map(id => [id, opus(id)]));
  const search = async (toolAutoBuy) => {
    const h = harness({ getSketches: () => sketches });
    h.b.board.add("kahn");
    // The redraw locked Sketch Swapper. Tool Auto-Buy buys it during the run.
    h.b.save = { state: { sketchSwapperUnlocked: false, fundamentals: { swapperUses: 0, toolAutoBuy }, sketchVictories: {},
      autoSwapperSketches: ["kahn"], preSelectedPivotSketches: { opus: ["art_istotle", "napo"] } } };
    await h.start();
    await h.tick(false);
    await h.tick();
    return h;
  };
  const bought = await search(1);
  assert.equal(bought.c.get().phase, "matched");
  assert.deepEqual(bought.c.get().hits, ["art_istotle"]);
  assert.equal(bought.sends(), 0);
  const manual = await search(0);
  assert.notEqual(manual.c.get().phase, "matched");
  assert.equal(manual.sends(), 1);
  manual.c.stop();
});

test("a target that Auto Swapper will swap away is no confirmed hit and the search redraws", async () => {
  const opus = id => ({ id, name: id, rarity: "opus" });
  const sketches = Object.fromEntries(["art_istotle", "marie_blur_ie", "napo"].map(id => [id, opus(id)]));
  const search = async (preSelectedPivotSketches) => {
    const h = harness({ getSketches: () => sketches });
    h.b.board.add("art_istotle");
    h.b.save = { state: { sketchSwapperUnlocked: true, fundamentals: { swapperUses: 0 }, sketchVictories: {},
      autoSwapperSketches: ["art_istotle"], preSelectedPivotSketches } };
    await h.start();
    await h.tick(false);
    await h.tick();
    return h;
  };
  // A known swap into a non-target, and a random swap once the list has run out.
  for (const lists of [{ opus: ["napo"] }, { opus: [] }]) {
    const h = await search(lists);
    assert.equal(h.c.get().phase, "running");
    assert.equal(h.sends(), 1);
    h.c.stop();
  }
});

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

test("a half-written save during the search is retried instead of ending it", async () => {
  const h = harness();
  await h.start();
  h.setReadHook(() => { throw SyntaxError("Unexpected end of JSON input"); });
  await h.tick();
  h.wait(60000); await h.tick();
  assert.equal(h.c.get().phase, "running");
  h.setReadHook(null);
  await h.tick();
  assert.equal(h.c.get().phase, "running");
  assert.equal(h.sends(), 1);

  // A failed re-read right before input skips that Advance until the save reads cleanly.
  let reads = 0;
  h.setReadHook(() => { if (++reads === 2) throw Error("Waiting for a complete save from the active Steam slot."); });
  Object.assign(h.b, { number: 45, since: 30 });
  await h.tick(); await h.tick();
  assert.equal(reads, 2);
  assert.equal(h.sends(), 1);
  await h.tick();
  assert.equal(h.sends(), 2);
  assert.equal(h.c.get().phase, "running");
});

test("a save that stays unreadable ends the search with its error", async () => {
  const h = harness();
  await h.start();
  h.setReadHook(() => { throw Error("Waiting for a complete save from the active Steam slot."); });
  await h.tick();
  h.wait(89000); await h.tick();
  assert.equal(h.c.get().phase, "running");
  h.wait(2000); await h.tick();
  assert.equal(h.c.get().phase, "error");
  assert.match(h.c.get().message, /complete save/);
  assert.equal(h.sends(), 0);
  assert.equal(h.releases(), 1);
});

test("Inspect polls slower while the game is busy, except right after Advance or for a pending summary", async () => {
  const h = harness();
  Object.assign(h.live, { ready: false, message: "Rejected Draft is still searching for a board." });
  await h.start();
  assert.equal(h.pauses.at(-1), 1500);
  h.live.pending = true;
  await h.tick();
  assert.equal(h.pauses.at(-1), 350);
  Object.assign(h.live, { ready: true, pending: false });
  await h.tick(); await h.tick();
  assert.equal(h.sends(), 1);
  assert.equal(h.pauses.at(-1), 350);
  // The native search of that Advance saves new boards while Stop Search is visible.
  Object.assign(h.b, { number: 45, since: 30 });
  h.live.ready = false;
  await h.tick();
  assert.equal(h.pauses.at(-1), 350);
  h.wait(6000); await h.tick();
  assert.equal(h.pauses.at(-1), 1500);
  assert.equal(h.c.get().phase, "running");
});

// Stands in for the persistent PowerShell worker: one JSON request and one JSON reply per line.
const fakeWorker = `
const readline = require("node:readline");
if (process.argv.includes("crash")) {
  process.stderr.write("Add-Type failed: UIAutomationClient is missing.\\r\\nat line 1\\r\\n");
  process.exit(1);
}
readline.createInterface({ input: process.stdin }).on("line", line => {
  const request = JSON.parse(line);
  if (request.action === "Hang") return;
  if (request.action === "Fail") return console.log(JSON.stringify({ ok: false, error: "Unsupported redraw action: Fail." }));
  if (request.action === "Array") return console.log(JSON.stringify({ ok: true, result: [1, 2] }));
  console.log(JSON.stringify({ ok: true, result: { ...request, workerPid: process.pid } }));
});
`;

function fakeInput({ crashFirst = false, timeoutMs = 10000 } = {}) {
  const children = [];
  const send = windowsRedrawInput("unused", {
    findExe: () => "Rejected Draft.exe",
    timeoutMs,
    launch: exe => {
      assert.equal(exe, "Rejected Draft.exe");
      const child = spawn(process.execPath, ["-e", fakeWorker, ...(crashFirst && !children.length ? ["crash"] : [])]);
      child.closed = once(child, "close");
      children.push(child);
      return child;
    },
  });
  return { send, children };
}

test("the persistent redraw worker answers queued requests in order and survives command errors", async t => {
  const { send, children } = fakeInput();
  t.after(() => send.close());
  const [inspect, advance] = await Promise.all([
    send("Inspect", { minimums }),
    send("Advance", { minimums, pid: 77, summary: 1234, skipConfirm: true }),
  ]);
  assert.equal(children.length, 1);
  assert.equal(inspect.workerPid, children[0].pid);
  assert.deepEqual({ ...inspect, workerPid: 0 }, { action: "Inspect", minimums: "0,23,12,1,0", expectedPid: 0,
    expectedSummary: 0, skipConfirm: 0, expectedAudit: 0, newAudit: 0, auditMax: 0, workerPid: 0 });
  assert.deepEqual({ ...advance, workerPid: 0 }, { action: "Advance", minimums: "0,23,12,1,0", expectedPid: 77,
    expectedSummary: 1234, skipConfirm: 1, expectedAudit: 0, newAudit: 0, auditMax: 0, workerPid: 0 });
  const audit = await send("SetAudit", { minimums, pid: 77, current: 150, desired: 145, max: 300 });
  assert.deepEqual([audit.expectedAudit, audit.newAudit, audit.auditMax], [150, 145, 300]);
  await assert.rejects(send("Fail", { minimums }), /^Error: Unsupported redraw action: Fail\.$/);
  await assert.rejects(send("Array", { minimums }), /Could not read the game's redraw controls/);
  assert.equal((await send("Inspect", { minimums })).workerPid, children[0].pid);
  assert.equal(children.length, 1);
  send.close();
  await children[0].closed;
  assert.ok(children[0].stdout.destroyed && children[0].stderr.destroyed, "the closed worker releases its pipes");
});

test("a redraw worker that fails at startup reports its first error line and restarts on the next request", async t => {
  const { send, children } = fakeInput({ crashFirst: true });
  t.after(() => send.close());
  await assert.rejects(send("Inspect", { minimums }), /^Error: Add-Type failed: UIAutomationClient is missing\.$/);
  const reply = await send("Inspect", { minimums });
  assert.equal(children.length, 2);
  assert.equal(reply.workerPid, children[1].pid);
});

test("a timed out or aborted redraw command stops its worker and the next request starts a fresh one", async t => {
  // The limit also covers starting a worker, which takes a while on a busy machine.
  const { send, children } = fakeInput({ timeoutMs: 3000 });
  t.after(() => send.close());
  await assert.rejects(send("Hang", { minimums }), /Timed out reading the game's redraw controls/);
  await children[0].closed;
  assert.ok(children[0].stdout.destroyed, "the timed out worker releases its pipes");
  assert.equal((await send("Inspect", { minimums })).workerPid, children[1].pid);

  const controller = new AbortController();
  const pending = send("Hang", { minimums, signal: controller.signal });
  setTimeout(() => controller.abort(Error("Stopped by test.")), 50);
  await assert.rejects(pending, /Stopped by test/);
  await children[1].closed;
  await assert.rejects(send("Inspect", { minimums, signal: controller.signal }), /Stopped by test/);
  assert.equal(children.length, 2);
  assert.equal((await send("Inspect", { minimums })).workerPid, children[2].pid);
});
