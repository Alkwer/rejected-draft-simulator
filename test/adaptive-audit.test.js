import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { auditProgress, auditSettings } from "../src/adaptive-audit.js";
import { createAutoRedraw } from "../src/steam-auto-redraw.js";
import { notificationsForTransition } from "../web/auto-redraw.js";

const sketches = {
  a: { rarity: "rough" }, b: { rarity: "opus" }, c: { rarity: "opus" },
  off: { name: "Skipped", rarity: "opus" }, hidden: { name: "Hidden", rarity: "framed" },
};
const audit = { action: "audit", adaptiveAudit: { opening: 150, opus: 5 } };

function harness(overrides = {}) {
  const state = {
    reviewAuditUnlocked: true, reviewAuditLimit: 210, autoAdvanceActive: true, autoChallengeActive: true,
    portfolioPriorityUnlocked: true, sketchPriorities: { off: 0 }, sketchVictories: {}, sketchRunVictories: {},
    hiddenSketches: ["hidden"], availableSketches: Object.keys(sketches), fundamentals: { maxVictories: 210 },
  };
  const board = { scope: "slot-1", number: 42, since: 20, savedAt: 50, save: { state }, board: new Set(["b"]),
    minimums: [0, 0, 0, 1, 0], counts: [0, 1, 1, 3, 0], summaryEnabled: true, summary: 41 };
  const sent = [], inspected = [];
  let wake, time = 100, released = 0;
  const controller = createAutoRedraw({
    supported: true, now: () => time, read: () => structuredClone(board), getSketches: () => sketches,
    acquire: async () => () => released++,
    pause: signal => new Promise(resolve => {
      wake = () => { signal.removeEventListener("abort", wake); resolve(); };
      signal.addEventListener("abort", wake, { once: true });
    }),
    input: async (action, options) => {
      if (action === "Inspect") return { ready: true, pid: 7, summary: board.summary };
      if (action === "InspectAudit") {
        inspected.push(options.pid);
        return { threshold: state.reviewAuditLimit, max: 210, pid: 7 };
      }
      assert.equal(action, "SetAudit");
      assert.equal(options.pid, 7);
      assert.equal(options.current, state.reviewAuditLimit);
      sent.push(options.desired);
      return { pid: 7, threshold: options.desired };
    },
    ...overrides,
  });
  return { controller, board, state, sent, inspected, released: () => released,
    advanceTime: ms => { time += ms; },
    start: async (params = audit) => { await controller.start(params, () => true); await turn(); },
    tick: async (fresh = true, ms = 1000) => {
      time += ms;
      if (fresh) board.savedAt = time;
      wake();
      await turn();
    } };
}

test("current board audit waits for fresh saves and finishes all enabled sketches at the real cap", async () => {
  const h = harness();
  await h.start();
  await h.tick(false);
  assert.deepEqual(h.inspected, []);
  await h.tick();
  await h.tick(); // Old slider value is still saved. Never repeat the command.
  assert.deepEqual(h.sent, [150]);
  h.state.reviewAuditLimit = 150;
  await h.tick();
  h.state.lastEnemyId = "b";
  await h.tick();
  assert.deepEqual(h.sent, [150, 5]);
  h.state.reviewAuditLimit = 5;
  h.state.sketchVictories = { a: 150, b: 6, c: 3 };
  await h.tick();
  assert.equal(h.controller.get().progress.stage, "opus");
  h.state.sketchVictories.c = 6;
  await h.tick();
  assert.deepEqual(h.sent, [150, 5, 210]);
  h.state.reviewAuditLimit = 210;
  await h.tick();
  assert.equal(h.controller.get().progress.stage, "finish");
  assert.equal(h.controller.get().phase, "auditing");
  h.state.sketchVictories = { a: 210, b: 210, c: 210 };
  await h.tick();
  const done = h.controller.get();
  assert.equal(done.phase, "complete");
  assert.equal(done.progress.maxed, 3);
  assert.deepEqual(done.progress.skipped, ["Skipped", "Hidden"]);
  assert.match(done.message, /Temporal Skips/);
  assert.equal(h.released(), 1);
});

test("the last Opus reaching the short threshold restores MAX until every rarity is finished", async () => {
  const events = [];
  const h = harness({ onEvent: event => events.push(event.type) });
  h.state.hiddenSketches = [];
  h.state.sketchPriorities.off = 1;
  h.state.reviewAuditLimit = 5;
  h.state.sketchVictories = { a: 150, b: 210, c: 6, off: 4, hidden: 200 };
  h.state.sketchRunVictories = { a: 150, b: 210, c: 6, off: 4, hidden: 200 };
  await h.start();
  await h.tick();
  assert.equal(h.controller.get().progress.stage, "opus");
  h.state.sketchVictories.off = 5;
  await h.tick();
  assert.deepEqual(h.sent, [210]);
  h.state.reviewAuditLimit = 210;
  Object.assign(h.state.sketchVictories, { c: 210, off: 210, hidden: 210 });
  await h.tick();
  assert.equal(h.controller.get().phase, "auditing");
  assert.equal(h.controller.get().progress.maxed, 4);
  h.state.sketchVictories.a = 210;
  await h.tick();
  assert.equal(h.controller.get().phase, "complete");
  assert.match(h.controller.get().message, /Board complete.*5\/5 maxed/);
  assert.deepEqual(events, ["audit-started", "audit-complete"]);
});

test("search hands the matching board and process to the audit without releasing the lock or redrawing", async () => {
  const h = harness();
  await h.start({ action: "start", adaptiveAudit: audit.adaptiveAudit, targets: ["b"] });
  await h.tick();
  assert.equal(h.controller.get().phase, "auditing");
  assert.deepEqual(h.controller.get().hits, ["b"]);
  assert.equal(h.released(), 0);
  h.state.sketchVictories.b = 6;
  h.state.sketchRunVictories.b = 6;
  await h.tick();
  assert.deepEqual(h.inspected, [7]);
  assert.deepEqual(h.sent, [5]);
  await assert.rejects(h.start(), /already active/);
  h.controller.stop();
  await turn();
  assert.equal(h.released(), 1);
  assert.equal(h.controller.get().phase, "stopped");
});

test("a search that hands off to an audit scores projected Q with the audit stages", async () => {
  const calls = [];
  const h = harness({ evaluateBoardQ: async (board, options) => { calls.push(options.audit); return "1e200"; } });
  await h.start({ action: "start", adaptiveAudit: audit.adaptiveAudit, targets: ["b"], minQ: "1e100" });
  await h.tick();
  assert.equal(h.controller.get().phase, "auditing");
  assert.deepEqual(calls, [{ opening: 150, opus: 5, max: 210 }]);
  h.controller.stop();
  await turn();
});

test("invalid or reversed thresholds cannot start an audit", async () => {
  for (const adaptiveAudit of [null, false, [], { opening: 240 }, { opening: 5 }, { opus: -5 }, { opus: 9 }, { opening: "150" }]) {
    await assert.rejects(harness().start({ action: "audit", adaptiveAudit }), /multiples/);
  }
});

test("audit respects custom thresholds, skipped sketches, completed Opuses and non-Opus boards", () => {
  const { state, board } = harness();
  state.fundamentals.maxVictories = 250;
  const settings = auditSettings({ opening: 120, opus: 10 }, board);
  const check = () => auditProgress(board, sketches, settings);
  assert.equal(check().threshold, 120);
  state.sketchVictories = { b: 9, c: 250 };
  assert.equal(check().stage, "opening");
  assert.equal(check().threshold, 120);
  state.sketchRunVictories = { b: 1 };
  assert.equal(check().stage, "opus");
  assert.equal(check().threshold, 10);
  state.sketchVictories.b = 12;
  assert.equal(check().threshold, 250);
  state.availableSketches = ["a"];
  assert.equal(check().stage, "finish");
  state.sketchVictories.a = 250;
  assert.equal(check().stage, "complete");
  assert.match(check().message, /1\/1 maxed/);
});

test("unsafe board, missing controls and conflicting automation stop before slider input", async () => {
  for (const change of [h => h.board.scope = "other", h => h.board.since++, h => h.board.number++,
    h => h.board.nativeAuto = true, h => h.state.targetedRedrawActive = true, h => h.state.randomizerActive = true,
    h => h.state.autoAdvanceActive = false, h => h.state.autoChallengeActive = false,
    h => h.state.reviewAuditUnlocked = false, h => h.state.fundamentals.maxVictories = 225,
    h => h.state.availableSketches.push("unknown")]) {
    const h = harness();
    await h.start();
    change(h);
    await h.tick();
    assert.equal(h.controller.get().phase, "error");
    assert.deepEqual(h.sent, []);
    assert.equal(h.released(), 1);
  }
});

test("audit waits for a hidden slider to appear after a match and stops only after the wait times out", async () => {
  let sliderVisible = false;
  const h = harness({
    input: async (action, options) => {
      if (action === "Inspect") return { ready: true, pid: 7, summary: h.board.summary };
      if (action === "InspectAudit") {
        h.inspected.push(options.pid);
        if (!sliderVisible) {
          return { ready: false, pid: 7, message: "Show the Audit Threshold slider under Portfolio Review in the game." };
        }
        return { ready: true, threshold: h.state.reviewAuditLimit, max: 210, pid: 7 };
      }
      h.sent.push(options.desired);
      return { pid: 7, threshold: options.desired };
    },
  });
  await h.start({ action: "start", adaptiveAudit: audit.adaptiveAudit, targets: ["b"] });
  await h.tick();
  assert.equal(h.controller.get().phase, "auditing");
  await h.tick();
  assert.equal(h.controller.get().phase, "auditing");
  assert.match(h.controller.get().message, /Portfolio Review/);
  assert.deepEqual(h.sent, []);
  await h.tick(false, 5000);
  assert.equal(h.controller.get().phase, "auditing");
  sliderVisible = true;
  await h.tick(false, 1000);
  assert.deepEqual(h.sent, [150]);
  assert.equal(h.controller.get().phase, "auditing");

  const timedOut = harness({
    input: async action => {
      if (action === "InspectAudit") {
        return { ready: false, pid: 7, message: "Show the Audit Threshold slider under Portfolio Review in the game." };
      }
      throw Error("unexpected SetAudit");
    },
  });
  await timedOut.start();
  await timedOut.tick();
  assert.equal(timedOut.controller.get().phase, "auditing");
  await timedOut.tick(true, 60000);
  assert.equal(timedOut.controller.get().phase, "auditing");
  await timedOut.tick(true, 31000);
  assert.equal(timedOut.controller.get().phase, "error");
  assert.match(timedOut.controller.get().message, /Portfolio Review/);
});

test("prior-board Opus victories do not trigger the Opus stage before a victory this run", async () => {
  const h = harness();
  h.state.sketchVictories = { b: 3 };
  h.state.sketchRunVictories = {};
  await h.start();
  await h.tick();
  assert.deepEqual(h.sent, [150]);
  assert.equal(h.controller.get().progress.stage, "opening");
  h.state.reviewAuditLimit = 150;
  await h.tick();
  h.state.sketchVictories.b = 4;
  h.state.sketchRunVictories.b = 1;
  await h.tick();
  assert.deepEqual(h.sent, [150, 5]);
  assert.equal(h.controller.get().progress.stage, "opus");
});

test("audit allows 90 s between saves, excludes command time, and stops on manual changes or slider mismatches", async () => {
  const stale = harness();
  await stale.start();
  await stale.tick(false, 65000);
  assert.equal(stale.controller.get().phase, "auditing");
  await stale.tick(false, 26000);
  assert.equal(stale.controller.get().phase, "error");

  const slowCommand = harness({
    input: async (action, options) => {
      slowCommand.advanceTime(15000);
      if (action === "InspectAudit") return { ready: true, threshold: slowCommand.state.reviewAuditLimit, max: 210, pid: 7 };
      slowCommand.sent.push(options.desired);
      return { pid: 7, threshold: options.desired };
    },
  });
  await slowCommand.start();
  await slowCommand.tick(true, 1000);
  assert.equal(slowCommand.controller.get().phase, "auditing");
  slowCommand.state.reviewAuditLimit = 150;
  await slowCommand.tick(true, 1000);
  slowCommand.state.lastEnemyId = "b";
  await slowCommand.tick(true, 80000);
  assert.equal(slowCommand.controller.get().phase, "auditing");
  assert.deepEqual(slowCommand.sent, [150, 5]);
  await slowCommand.tick(false, 80000);
  assert.equal(slowCommand.controller.get().phase, "auditing");

  for (const confirmed of [false, true]) {
    const h = harness();
    await h.start();
    await h.tick();
    if (confirmed) {
      h.state.reviewAuditLimit = 150;
      await h.tick();
      h.state.reviewAuditLimit = 80;
    }
    await h.tick(true, 31000);
    assert.equal(h.controller.get().phase, "error");
    assert.deepEqual(h.sent, [150]);
  }
  const mismatch = harness({ input: async () => ({ pid: 7, threshold: 10, max: 210 }) });
  await mismatch.start();
  await mismatch.tick();
  assert.match(mismatch.controller.get().message, /does not match/);
});

test("transition alerts report a kept board and audit label when after-match audit ends before the next poll", () => {
  const names = { b: "Opus B" };
  const nameFor = id => names[id] ?? id;
  const auditErrorAfterMatch = notificationsForTransition("running", {
    task: "audit",
    phase: "error",
    number: 42,
    hits: ["b"],
    adaptiveAudit: { opening: 150, opus: 5 },
    auditOnly: false,
    message: "Show the Audit Threshold slider under Portfolio Review in the game.",
  }, nameFor);
  assert.deepEqual(auditErrorAfterMatch, [
    { kind: "matched", title: "Rejected Draft Simulator — Redraw matched", body: "Opus B" },
    {
      kind: "error",
      title: "Rejected Draft Simulator — Audit stopped",
      body: "Show the Audit Threshold slider under Portfolio Review in the game.",
    },
  ]);

  const searchErrorBeforeMatch = notificationsForTransition("running", {
    task: "search",
    phase: "error",
    number: 42,
    adaptiveAudit: { opening: 150, opus: 5 },
    auditOnly: false,
    message: "The active slot, universe or rarity minimums changed.",
  }, nameFor);
  assert.deepEqual(searchErrorBeforeMatch, [
    {
      kind: "error",
      title: "Rejected Draft Simulator — Redraw stopped",
      body: "The active slot, universe or rarity minimums changed.",
    },
  ]);

  const completeAfterMatch = notificationsForTransition("running", {
    task: "audit",
    phase: "complete",
    number: 42,
    hits: [],
    projectedQ: "5e400",
    adaptiveAudit: { opening: 150, opus: 5 },
    auditOnly: false,
    message: "Redraw #42. Board complete. 3/3 maxed.",
  }, nameFor);
  assert.deepEqual(completeAfterMatch, [
    { kind: "matched", title: "Rejected Draft Simulator — Redraw matched", body: "Q 5e400" },
    {
      kind: "matched",
      title: "Rejected Draft Simulator — Audit complete",
      body: "Redraw #42. Board complete. 3/3 maxed.",
    },
  ]);

  const auditOnlyError = notificationsForTransition("running", {
    task: "audit",
    phase: "error",
    auditOnly: true,
    adaptiveAudit: { opening: 150, opus: 5 },
    message: "No fresh Steam autosave.",
  }, nameFor);
  assert.deepEqual(auditOnlyError, [
    { kind: "error", title: "Rejected Draft Simulator — Audit stopped", body: "No fresh Steam autosave." },
  ]);
});

test("ununlocked Opuses with zero victories do not hold the short threshold once unlocked Opuses pass it", async () => {
  const h = harness();
  h.state.glossaryUnlocks = ["a", "b"];
  await h.start();
  await h.tick();
  assert.deepEqual(h.sent, [150]);
  h.state.reviewAuditLimit = 150;
  await h.tick();
  h.state.lastEnemyId = "b";
  await h.tick();
  assert.deepEqual(h.sent, [150, 5]);
  h.state.reviewAuditLimit = 5;
  h.state.sketchVictories = { a: 150, b: 6 };
  await h.tick();
  // Opus c is ununlocked with 0 victories, so finishing unlocked Opus b restores MAX (210).
  assert.deepEqual(h.sent, [150, 5, 210]);
  assert.equal(h.controller.get().progress.stage, "finish");
});

test("unlocked unbeatable Opus restores MAX once farming resumes above the Opus threshold", async () => {
  const h = harness();
  h.state.glossaryUnlocks = ["a", "b", "c"];
  h.state.sketchVictories = { a: 150 };
  await h.start();
  await h.tick();
  assert.deepEqual(h.sent, [150]);
  h.state.reviewAuditLimit = 150;
  await h.tick();
  h.state.lastEnemyId = "b";
  await h.tick();
  assert.deepEqual(h.sent, [150, 5]);
  // Even if a gained victories during the 150 -> 5 slider transition, the first confirmed save at 5 stays in opus.
  h.state.reviewAuditLimit = 5;
  h.state.sketchVictories = { a: 153, b: 6 };
  h.state.lastEnemyId = "c";
  await h.tick();
  assert.equal(h.controller.get().progress.stage, "opus");
  assert.deepEqual(h.sent, [150, 5]);
  // While the game is still actively fighting Opus c, stay in opus even if another sketch changed.
  h.state.sketchVictories = { a: 154, b: 6 };
  await h.tick();
  assert.equal(h.controller.get().progress.stage, "opus");
  assert.deepEqual(h.sent, [150, 5]);
  // Once the game moves past unbeatable Opus c and resumes gaining victories on a (>= 5), restore MAX (210).
  h.state.lastEnemyId = "a";
  h.state.sketchVictories = { a: 156, b: 6 };
  await h.tick();
  assert.deepEqual(h.sent, [150, 5, 210]);
  assert.equal(h.controller.get().progress.stage, "finish");
});

test("finish transition from resumed farming survives hidden slider retries and mid-command saves", async () => {
  let sliderVisible = true;
  let bumpSaveDuringInspect = false;
  const h = harness({
    input: async (action, options) => {
      if (action === "InspectAudit") {
        h.inspected.push(options.pid);
        if (!sliderVisible) {
          return { ready: false, pid: 7, message: "Show the Audit Threshold slider under Portfolio Review in the game." };
        }
        if (bumpSaveDuringInspect) {
          bumpSaveDuringInspect = false;
          h.advanceTime(1000);
          h.board.savedAt += 1000;
        }
        return { ready: true, threshold: h.state.reviewAuditLimit, max: 210, pid: 7 };
      }
      h.sent.push(options.desired);
      return { pid: 7, threshold: options.desired };
    },
  });
  h.state.glossaryUnlocks = ["a", "b", "c"];
  h.state.reviewAuditLimit = 5;
  h.state.sketchVictories = { a: 150, b: 6 };
  h.state.sketchRunVictories = { b: 6 };
  await h.start();
  await h.tick();
  assert.equal(h.controller.get().progress.stage, "opus");

  // Trigger resumedAboveOpus while slider is hidden, then reveal the slider and simulate a fresh save before SetAudit.
  sliderVisible = false;
  h.state.lastEnemyId = "a";
  h.state.sketchVictories = { a: 155, b: 6 };
  await h.tick();
  assert.deepEqual(h.sent, []);
  assert.equal(h.controller.get().progress.stage, "finish");

  sliderVisible = true;
  bumpSaveDuringInspect = true;
  await h.tick(false, 1000);
  assert.deepEqual(h.sent, [210]);
  assert.equal(h.controller.get().progress.stage, "finish");
});
