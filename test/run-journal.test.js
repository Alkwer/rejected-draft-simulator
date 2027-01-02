import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { synthesisFixture } from "../fixtures/redraw-q-presets.js";
import { alertFor, createNotifier, validateWebhook, webhookRequest } from "../src/notifications.js";
import { planClosedGame, planRedrawTiming } from "../src/redraw-timing.js";
import { createRunJournal, forecastAt, rolledBoard, summarizeRuns } from "../src/run-journal.js";
import { evaluateRedrawnBoardCurve, evaluateRedrawnBoardQ } from "../src/simulation-job-worker.js";
import { estimateSteamQuintessence } from "../src/steam-quintessence.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { createWebAnalysis } from "../src/web-core.js";
import { createWebServer } from "../src/web-server.js";
import { closedGameSummary, describeTimingWithoutSkips, formatDuration, formatQ, redrawVerdict, timingAssumptions, timingSummary } from "../web/run-journal-text.js";
import { rangeFor, rateShares } from "../web/redraw-timing.js";

const HOUR = 3600;
const T0 = Date.UTC(2026, 0, 1);
const { sketches, state: fixtureState } = synthesisFixture();

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-journal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A save of redraw `redraw`, started and saved at the given minutes after T0. */
function saveAt({ redraw, start, saved, pending = "0", lifetime = "1e30", victories = 0, slot = 1, ...state }) {
  return { meta: { profile: "steam", slot, savedAt: T0 + saved * 60_000, gameVersion: "0.9782" }, state: { ...fixtureState,
    redrawCount: redraw, lastRedrawTime: T0 + start * 60_000, activeTime: (saved - start) * 60, offlineTime: 0,
    pendingQuintessence: pending, totalQuintessenceGained: lifetime, redrawVictories: victories, maxedSketchesThisRedraw: 0, timeSkipCharges: 0, ...state } };
}

test("the journal records farms, skips rejected boards and measures the search between them", t => {
  const root = tempDir(t);
  const events = [];
  const journal = createRunJournal({ root, onEvent: event => events.push(event) });
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 0.1 }));
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 }));
  // The next board is read right after its redraw, so lifetime Q holds the exact final amount.
  const finished = journal.observe(saveAt({ redraw: 11, start: 61, saved: 61.1, lifetime: "1.2e100" }));
  assert.equal(finished.quintessence, "1.2e100");
  assert.equal(finished.exact, true);
  assert.equal(finished.seconds, 61 * 60);
  assert.equal(finished.search, null);
  // Rejected boards 11-14 add search time, not runs.
  assert.equal(journal.observe(saveAt({ redraw: 14, start: 65, saved: 65.1, lifetime: "1.2e100" })), null);
  journal.observe(saveAt({ redraw: 16, start: 71, saved: 71.1, lifetime: "1.2e100" }));
  journal.observe(saveAt({ redraw: 16, start: 71, saved: 130, lifetime: "1.2e100", pending: "5e100", victories: 400 }));
  const second = journal.observe(saveAt({ redraw: 17, start: 131, saved: 131.1, lifetime: "6.2e100" }));
  assert.deepEqual(second.search, { redraws: 6, seconds: 600 });
  assert.equal(second.quintessence, "5e100");
  assert.deepEqual(events.map(event => event.type), ["run-finished", "run-finished"]);
  assert.equal(fs.readFileSync(path.join(root, "runs.jsonl"), "utf8").trim().split("\n").length, 2);
});

test("a run whose end was not seen keeps the last known amount and no search time", t => {
  const journal = createRunJournal({ root: tempDir(t) });
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 }));
  // The simulator was closed for hours and other runs may have finished in between.
  const run = journal.observe(saveAt({ redraw: 40, start: 900, saved: 901, lifetime: "9e120" }));
  assert.deepEqual([run.quintessence, run.exact, run.seconds], ["1e100", false, HOUR]);
  journal.observe(saveAt({ redraw: 40, start: 900, saved: 960, lifetime: "9e120", pending: "1e121", victories: 500 }));
  assert.equal(journal.observe(saveAt({ redraw: 41, start: 961, saved: 961.1, lifetime: "1.9e121" })).search, null);
});

test("redraws between two close reads never add their payout to the farm", t => {
  const journal = createRunJournal({ root: tempDir(t) });
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 }));
  // Redraw 11 paid 5e100 before the next read, one minute later.
  const run = journal.observe(saveAt({ redraw: 12, start: 60.8, saved: 61, lifetime: "6e100" }));
  assert.deepEqual([run.quintessence, run.exact], ["1e100", false]);
});

test("speedrun payouts count in the journal, the forecast and the redraw timing", t => {
  const journal = createRunJournal({ root: tempDir(t) });
  const speedrun = { gameMode: "speedrun", victories: 500 };
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "6e100", ...speedrun }));
  assert.equal(journal.observe(saveAt({ redraw: 12, start: 60.8, saved: 61, ...speedrun, victories: 0 })).quintessence, "1e99");
  // Collected Q per hour falls with every minute waited, although pending Q still grows.
  const { state } = saveAt({ redraw: 5, start: 0, saved: 15, pending: "1e8", ...speedrun });
  const plan = planRedrawTiming(state);
  assert.equal(plan.status, "now");
  assert.equal(Number(plan.current.quintessence).toPrecision(6), (1e8 / 15).toPrecision(6));
  const curve = gameMode => evaluateRedrawnBoardCurve({ sketches, save: { meta: { profile: "steam" }, state: { ...fixtureState, gameMode } },
    board: ["r1", "f1"], seed: "curve", horizons: [HOUR] })[0].log10Q;
  assert.ok(Math.abs(curve("standard") - curve("speedrun") - Math.log10(60)) < 1e-9);
});

test("timing never counts milestones the player would have to buy", () => {
  const { state } = saveAt({ redraw: 5, start: 0, saved: 60, pending: "1e6", conceptualBridgeUnlocked: false });
  const passive = estimateSteamQuintessence(state, { horizonSeconds: 72 * HOUR, timeSkips: true, milestonePolicy: "bridge" });
  const bought = estimateSteamQuintessence(state, { horizonSeconds: 72 * HOUR, timeSkips: true });
  assert.notEqual(passive.projectedPendingQuintessence, bought.projectedPendingQuintessence);
  const last = planRedrawTiming(state).points.at(-1);
  assert.equal(Number(last.quintessence).toPrecision(6), Number(passive.projectedPendingQuintessence).toPrecision(6));
});

test("a closed game keeps its milestones while a running one buys the automatic ones", () => {
  // The best run already had these levels, so the bridge buys them again while the game runs.
  const { state } = saveAt({ redraw: 5, start: 0, saved: 60, pending: "1e6", conceptualBridgeUnlocked: true,
    maxReachedConceptMilestones: { Graphite: 3, Wax: 3, Charcoal: 3 } });
  const closed = planClosedGame(state, { hours: 72 });
  const forecast = milestonePolicy => estimateSteamQuintessence(state, { horizonSeconds: 72 * HOUR, milestonePolicy });
  assert.equal(closed.status, "ok");
  assert.equal(Number(closed.quintessence).toPrecision(6), Number(forecast("fixed").projectedPendingQuintessence).toPrecision(6));
  assert.equal(Number(closed.runningQuintessence).toPrecision(6), Number(forecast("bridge").projectedPendingQuintessence).toPrecision(6));
  assert.deepEqual(forecast("fixed").projectedConceptMilestones, estimateSteamQuintessence(state, { horizonSeconds: 0, milestonePolicy: "fixed" }).projectedConceptMilestones);
  assert.ok(closed.missed.length > 0);
  assert.ok(closed.gain > 1);
  // Without the bridge Steam buys nothing by itself, so closing the game costs nothing.
  const manual = planClosedGame({ ...state, conceptualBridgeUnlocked: false }, { hours: 72 });
  assert.deepEqual([manual.missed, manual.gain], [[], 1]);
  assert.equal(planClosedGame({}).status, "unsupported");
  // Q that only starts with a missed milestone still shows what closing the game costs.
  const unstarted = planClosedGame({ ...state, pendingQuintessence: "0" }, { hours: 72 });
  assert.deepEqual([unstarted.status, unstarted.quintessence, unstarted.gain], ["ok", "0", null]);
  assert.match(closedGameSummary(unstarted)[1], /^Left running: .* Q \(over 1000x\)\. It would buy Graphite 1 /);
  assert.equal(planClosedGame({ ...state, pendingQuintessence: "0", conceptualBridgeUnlocked: false }).status, "no_q");
});

test("another slot, universe or an older save never finishes a run", t => {
  const journal = createRunJournal({ root: tempDir(t) });
  const farm = { redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 };
  for (const other of [
    { redraw: 11, start: 61, saved: 61.1, slot: 2 },
    { redraw: 11, start: 61, saved: 61.1, multiverse: { currentUniverseId: "mv-hard-5" } },
    { redraw: 9, start: -60, saved: 62 },
  ]) {
    journal.observe(saveAt(farm));
    assert.equal(journal.observe(saveAt(other)), null);
  }
  assert.equal(journal.observe({ meta: {}, state: {} }), null);
});

test("the journal survives a restart and a line cut short by a crash", t => {
  const root = tempDir(t);
  createRunJournal({ root }).observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 }));
  fs.writeFileSync(path.join(root, "runs.jsonl"), '{"startedAt": 5, "loa');
  const journal = createRunJournal({ root, readSave: () => null });
  assert.ok(journal.observe(saveAt({ redraw: 11, start: 61, saved: 61.1, lifetime: "1e100" })));
  const { runs, loadouts } = journal.overview();
  assert.equal(runs.length, 1);
  assert.equal(journal.known(loadouts[0].loadout), true);
  journal.setLabel(loadouts[0].loadout, "  Long farm ");
  assert.equal(journal.overview().loadouts[0].label, "Long farm");
  journal.setLabel(loadouts[0].loadout, "");
  assert.equal(journal.overview().runs[0].label, "");
});

test("only a kept board is forecast, from the save right after its redraw", async t => {
  const requested = [];
  const journal = createRunJournal({ root: tempDir(t), readSave: () => null, forecast: async save => {
    requested.push([save.state.redrawCount, save.state.redrawVictories]);
    return [{ seconds: HOUR, log10Q: 100 }, { seconds: 4 * HOUR, log10Q: 102 }];
  } });
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 0.1 }));
  journal.observe(saveAt({ redraw: 11, start: 1, saved: 1.1 }));
  journal.observe(saveAt({ redraw: 11, start: 1, saved: 30, pending: "1e90", victories: 50 }));
  journal.observe(saveAt({ redraw: 11, start: 1, saved: 120, pending: "1e102", victories: 60 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requested, [[11, 0]]);
  journal.observe(saveAt({ redraw: 12, start: 121, saved: 121.1, lifetime: "1e102" }));
  const [run] = journal.overview().runs;
  assert.ok(Math.abs(run.log10Forecast - 101) < 1e-9);
  assert.ok(Math.abs(run.log10ForecastRatio - 1) < 1e-9);
  // The first read of redraw 30 came too late to know its starting state.
  journal.observe(saveAt({ redraw: 30, start: 200, saved: 260, pending: "1e90", victories: 50 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requested.length, 1);
});

test("run summaries compare loadouts by median Q per hour and count duplicates once", () => {
  const run = (redraw, loadout, quintessence, seconds, extra) => ({ scope: "a", redraw, startedAt: T0 + redraw, endedAt: T0, loadout, setup: loadout,
    quintessence, seconds, search: null, forecast: null, ...extra });
  const records = [run(1, "x", "1e100", HOUR), run(1, "x", "1e100", HOUR), run(2, "x", "1e102", HOUR), run(3, "x", "1e101", HOUR),
    run(4, "y", "1e103", 9 * HOUR, { search: { redraws: 5, seconds: HOUR } })];
  const { runs, loadouts, medianSearchSeconds } = summarizeRuns(records, { y: "Long" });
  assert.equal(runs.length, 4);
  assert.equal(medianSearchSeconds, HOUR);
  assert.deepEqual(loadouts.map(item => [item.loadout, item.label, item.runs, Math.round(item.medianLog10PerHour * 100) / 100]),
    [["y", "Long", 1, 102], ["x", "", 3, 101]]);
  assert.equal(forecastAt([{ seconds: 10, log10Q: 1 }, { seconds: 20, log10Q: 2 }], 5), null);
  assert.equal(forecastAt([{ seconds: 10, log10Q: 1 }, { seconds: 20, log10Q: 2 }], 30), null);
  assert.equal(forecastAt([{ seconds: 10, log10Q: 1 }, { seconds: 20, log10Q: 2 }], 20), 2);
});

test("the board curve agrees with the single forecast at its horizon", () => {
  const save = { meta: { profile: "steam" }, state: fixtureState };
  const options = { sketches, save, board: rolledBoard({ availableSketches: ["r1", "f1"], sketchRunVictories: { r1: 2, f1: 0 } }), seed: "curve" };
  const curve = evaluateRedrawnBoardCurve({ ...options, horizons: [HOUR, 24 * HOUR] });
  const single = evaluateRedrawnBoardQ(options);
  const [mantissa, exponent = 0] = String(single).split("e").map(Number);
  assert.ok(Math.abs(curve[1].log10Q - (Math.log10(mantissa) + exponent)) < 1e-9);
  assert.ok(curve[0].log10Q <= curve[1].log10Q);
});

test("ready Temporal Skips count at now instead of inventing a wait, and a soon refill is sampled directly", () => {
  const { state } = saveAt({ redraw: 5, start: 0, saved: 60, pending: "1e6", lifetime: "1e6", conceptualBridgeUnlocked: false,
    conceptMilestones: { ...fixtureState.conceptMilestones, Graphite: 2 },
    concepts: { ...fixtureState.concepts, Graphite: "1e3" },
    fundamentals: { ...fixtureState.fundamentals, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 60, timeSkipChargeHours: 6, maxTimeSkips: 4 } });
  // With a whole charge already ready, using it now raises Q immediately and beats waiting for a later sample.
  const ready = planRedrawTiming({ ...state, timeSkipCharges: 1 }, { overheadSeconds: 0 });
  assert.equal(ready.readyTimeSkips, 1);
  assert.ok(Number(ready.current.quintessence) > 2e6, ready.current.quintessence);
  assert.equal(ready.status, "now");
  assert.equal(ready.best.seconds, 0);
  assert.equal(redrawVerdict(ready, T0, T0).headline, "Use Temporal Skip, then redraw");
  assert.match(timingSummary(ready)[0], /^Use Temporal Skip, then redraw\./);
  assert.match(timingAssumptions(ready).join(" "), /Includes 1 ready Temporal Skip\./);
  assert.equal(redrawVerdict({ ...ready, readyTimeSkips: 2 }, T0, T0).headline, "Use 2 Temporal Skips, then redraw");
  assert.deepEqual(
    alertFor({ type: "redraw-due", number: 5, timing: ready }),
    { event: "redrawDue", title: "Use Temporal Skip, then redraw",
      message: `Use your Temporal Skip before redrawing. Redraw #5 has peaked: ${formatQ(ready.current.quintessence)} Q after 1 h, ${formatQ(ready.current.perHour)} Q per hour.` },
  );

  // A charge finishing in 45 seconds is hit at 45 s rather than clamped to a coarse 3:45 grid step.
  const soon = planRedrawTiming({ ...state, timeSkipCharges: 1 - 45 / (6 * HOUR) }, { overheadSeconds: 0 });
  assert.equal(soon.readyTimeSkips, 0);
  assert.equal(soon.status, "wait");
  assert.equal(soon.best.seconds, 45);
  assert.equal(redrawVerdict(soon, T0, T0).headline, "Redraw in 0:45");

  // Automatic milestones after a non-grid Temporal Skip refill are still sampled from the full-horizon forecast.
  const withBridge = saveAt({ redraw: 5, start: 0, saved: 60, pending: "1e6", conceptualBridgeUnlocked: true,
    maxReachedConceptMilestones: { Graphite: 3, Wax: 3, Charcoal: 3 },
    fundamentals: { ...fixtureState.fundamentals, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 4 },
    timeSkipCharges: 0.99 }).state;
  const full = estimateSteamQuintessence(withBridge, { horizonSeconds: 72 * HOUR, timeSkips: true, milestonePolicy: "bridge" });
  const milestoneSeconds = full.automaticMilestones.map(m => Math.ceil(m.seconds)).filter(s => s > 0 && s < 72 * HOUR);
  assert.ok(milestoneSeconds.length > 0);
  const sampledSeconds = new Set(planRedrawTiming(withBridge).points.map(p => p.seconds));
  for (const at of milestoneSeconds) assert.ok(sampledSeconds.has(at), `missing milestone sample at ${at}s`);
});

test("redraw timing maximizes Q per hour of the whole run including the next search", () => {
  const { state } = saveAt({ redraw: 5, start: 0, saved: 60, pending: "1e6" });
  const plan = planRedrawTiming(state, { overheadSeconds: 600 });
  assert.ok(["now", "wait", "rising"].includes(plan.status), plan.status);
  assert.equal(plan.elapsedSeconds, HOUR);
  const rates = plan.points.map(point => Number(point.perHour));
  assert.equal(Number(plan.points[0].perHour).toPrecision(6), (1e6 / (4200 / HOUR)).toPrecision(6));
  if (plan.status !== "now") assert.equal(Number(plan.best.perHour), Math.max(...rates));
  assert.equal(planRedrawTiming({}).status, "unsupported");
  assert.equal(planRedrawTiming({ ...state, pendingQuintessence: "1e300" }).status, "now");
});

test("redraw alerts wait until the run stops winning and fire once per run", t => {
  const events = [];
  const peaked = { redraw: 10, start: 0, pending: "1e300", victories: 500 };
  let save;
  let clock = T0;
  const journal = createRunJournal({ root: tempDir(t), onEvent: event => events.push(event.type), readSave: () => save, changed: () => true, now: () => clock,
    onError: error => { throw error; } });
  for (const [saved, victories] of [[60, 500], [65, 501], [70, 501], [76, 501], [90, 501]]) {
    clock = T0 + saved * 60_000;
    save = saveAt({ ...peaked, saved, victories });
    journal.poll();
    assert.deepEqual(events, saved < 76 ? [] : ["redraw-due"], String(saved));
  }
});

test("a run played for the Artist gets no redraw alert until the goal changes", t => {
  const events = [];
  let goal = "artist";
  let clock = T0;
  let save;
  const journal = createRunJournal({ root: tempDir(t), onEvent: event => events.push(event.type), redrawAlerts: () => goal !== "artist",
    readSave: () => save, changed: () => true, now: () => clock, onError: error => { throw error; } });
  for (const [saved, expected] of [[60, 0], [76, 0], [90, 0], [100, 1]]) {
    if (saved === 100) goal = "board";
    clock = T0 + saved * 60_000;
    save = saveAt({ redraw: 10, start: 0, pending: "1e300", victories: 500, saved });
    journal.poll();
    assert.equal(events.length, expected, String(saved));
  }
});

test("a save that could not be read is read again although it did not change", t => {
  const root = tempDir(t);
  const errors = [];
  let changed = true;
  let locked = true;
  let save = saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 });
  const journal = createRunJournal({ root, onError: error => errors.push(error.message),
    readSave: () => { if (locked) throw new Error("locked"); return save; },
    changed: () => { const result = changed; changed = false; return result; } });
  const victories = () => JSON.parse(fs.readFileSync(path.join(root, "current.json"), "utf8")).last.victories;
  journal.poll();
  journal.poll();
  assert.deepEqual(errors, ["locked", "locked"]);
  locked = false;
  journal.poll();
  assert.equal(victories(), 500);
  // A save that was read is left alone until it changes.
  save = saveAt({ redraw: 10, start: 0, saved: 70, pending: "1e101", victories: 600 });
  journal.poll();
  assert.equal(victories(), 500);
  changed = true;
  journal.poll();
  assert.equal(victories(), 600);
});

test("a failed forecast is tried again with the same starting save, up to three times", async t => {
  const requested = [];
  let failures = 1;
  const errors = [];
  const journal = createRunJournal({ root: tempDir(t), readSave: () => null, onError: error => errors.push(error.message), forecast: async save => {
    requested.push([save.state.redrawCount, save.state.redrawVictories]);
    if (failures-- > 0) throw new Error("queue full");
    return [{ seconds: HOUR, log10Q: 100 }, { seconds: 4 * HOUR, log10Q: 102 }];
  } });
  const farm = async (redraw, start) => {
    journal.observe(saveAt({ redraw, start, saved: start + 0.1 }));
    for (const minutes of [30, 60, 90, 120, 150]) {
      journal.observe(saveAt({ redraw, start, saved: start + minutes, pending: "1e102", victories: minutes }));
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  await farm(11, 0);
  assert.deepEqual(requested, [[11, 0], [11, 0]]);
  failures = Infinity;
  await farm(12, 200);
  assert.deepEqual(requested.slice(2), [[12, 0], [12, 0], [12, 0]]);
  assert.equal(errors.length, 4);
  journal.observe(saveAt({ redraw: 13, start: 400, saved: 400.1 }));
  assert.deepEqual(journal.overview().runs.map(run => [run.redraw, run.log10Forecast != null]), [[12, false], [11, true]]);
});

test("an undelivered redraw alert is sent again without a new save and survives a restart", async t => {
  const root = tempDir(t);
  const save = saveAt({ redraw: 10, start: 0, saved: 90, pending: "1e300", victories: 500 });
  let clock = T0 + 90 * 60_000;
  let attempts = 0;
  let deliver = async () => false;
  const open = () => {
    let changed = true;
    return createRunJournal({ root, readSave: () => save, now: () => clock, onError: error => { throw error; },
      changed: () => { const result = changed; changed = false; return result; },
      onEvent: () => { attempts += 1; return deliver(); } });
  };
  const poll = async (journal, minutes = 0) => {
    clock += minutes * 60_000;
    journal.poll();
    await new Promise(resolve => setImmediate(resolve));
  };
  // The run was quiet for 30 minutes before the save that the polls read.
  createRunJournal({ root }).observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e300", victories: 500 }));
  const journal = open();
  await poll(journal);
  await poll(journal, 1);
  assert.equal(attempts, 1);
  await poll(journal, 5);
  assert.equal(attempts, 2);
  const restarted = open();
  deliver = async () => true;
  await poll(restarted);
  await poll(restarted, 6);
  assert.equal(attempts, 3);
  await poll(open(), 6);
  assert.equal(attempts, 3);
});

test("the CLI prints the redraw timing of a full Steam save", t => {
  const dir = tempDir(t);
  const run = (name, save, ...extra) => {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(save));
    return spawnSync(process.execPath, ["src/cli.js", "--save", path.join(dir, name), "--redraw-timing", ...extra],
      { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" });
  };
  const save = saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e300" });
  assert.match(run("save.json", save).stdout, /^Redraw now\./);
  assert.equal(JSON.parse(run("save.json", save, "--json").stdout).status, "now");
  assert.equal(JSON.parse(run("save.json", save, "--closed-hours", "48", "--json").stdout).closed.seconds, 48 * HOUR);
  assert.match(run("save.json", save, "--closed-hours", "48").stdout, /Closed for 2\.0 days: /);
  assert.match(run("save.json", save, "--closed-hours", "0").stderr, /above 0/);
  const partial = run("partial.json", { state: { playerStats: { maxHp: 1, attack: 1, attackSpeed: 500 } } });
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /full Steam save/);
});

test("timing and amounts read clearly", () => {
  assert.deepEqual([0, 20, 59.6, 90, 3600, 5400, 200_000].map(formatDuration), ["0 min", "20 s", "1 min", "2 min", "1 h", "1 h 30 min", "2.3 days"]);
  assert.deepEqual(["1.23456e154", "9.999e10", "1234", "0", null].map(formatQ), ["1.23e154", "1.00e11", "1234", "0", "—"]);
  const point = { seconds: 7200, quintessence: "2e10", perHour: "1e10" };
  const plan = { status: "wait", elapsedSeconds: 3600, overheadSeconds: 300, current: point, best: point, gain: 1.5 };
  assert.match(timingSummary(plan)[0], /^Redraw in about 2 h\.$/);
  assert.match(timingSummary({ ...plan, status: "now" })[0], /^Redraw now/);
  assert.equal(timingSummary({ status: "no_q" }).length, 1);
  const closed = { status: "ok", seconds: 142 * HOUR, quintessence: "7.7e161", runningQuintessence: "1.2e163", gain: 15.6, missed: [{ currency: "Spray", level: 4, seconds: 9000 }] };
  assert.deepEqual(closedGameSummary(closed).slice(0, 2), ["Closed for 5.9 days: 7.70e161 Q.",
    "Left running: 1.20e163 Q (16x). It would buy Spray 4 (in 2 h 30 min). A closed game buys no Concept milestones."]);
  assert.match(closedGameSummary({ ...closed, missed: [], gain: 1 })[1], /adds nothing/);
});

test("the redraw headline counts down from the save", () => {
  const point = (seconds, perHour) => ({ seconds, quintessence: "1e10", perHour });
  const timing = { status: "wait", current: point(0, "1e10"), best: point(225, "2e10"), gain: 2 };
  const at = (seconds, plan = timing) => redrawVerdict(plan, 1000, 1000 + seconds * 1000).headline;
  assert.deepEqual([0, 165, 225, 599].map(seconds => at(seconds)), ["Redraw in 3:45", "Redraw in 1:00", "Redraw now", "Redraw now"]);
  // The game may be closed by now, or the clock may be wrong.
  assert.deepEqual([600, -5].map(seconds => at(seconds)), ["Redraw in about 4 min", "Redraw in about 4 min"]);
  assert.equal(redrawVerdict(timing, undefined, 1000).headline, "Redraw in about 4 min");
  const long = { ...timing, best: point(7200, "2e10") };
  assert.deepEqual([0, 3601].map(seconds => at(seconds, long)), ["Redraw in about 2 h", "Redraw in 59:59"]);
  assert.equal(at(0, { ...timing, status: "now" }), "Redraw now");
  assert.equal(at(0, { ...timing, status: "rising" }), "Keep this run");
  assert.equal(redrawVerdict({ status: "no_q" }, 0, 0).lead, "This run has no Quintessence yet, so keep playing it.");
  assert.equal(redrawVerdict(null, 0, 0).headline, "When to redraw");
});

test("rates compare as shares beyond the largest number", () => {
  const point = (seconds, perHour) => ({ seconds, quintessence: "0", perHour });
  const shares = rateShares([point(0, "0"), point(60, "5e400"), point(60, "5e400"), point(120, "1e401")]);
  assert.deepEqual(shares.map(({ seconds, share }) => [seconds, Number(share.toFixed(6))]), [[0, 0], [60, 0.5], [120, 1]]);
  assert.deepEqual([0, 225, 3000, 21600, 259200].map(rangeFor), [3600, 3600, 28800, 28800, 259200]);
});

test("webhooks need https outside the local network and a matching address", () => {
  const events = ["matched"];
  assert.equal(validateWebhook({ type: "ntfy", url: " https://ntfy.sh/topic ", events }).url, "https://ntfy.sh/topic");
  assert.ok(validateWebhook({ type: "json", url: "http://192.168.1.5:8080/hook", events }));
  for (const [input, message] of [
    [{ type: "json", url: "http://example.com/hook" }, /Use https/], [{ type: "json", url: "http://172.32.0.1/" }, /Use https/],
    [{ type: "json", url: "nope" }, /full webhook address/], [{ type: "json", url: "https://a:b@example.com/" }, /user name/],
    [{ type: "discord", url: "https://example.com/api/webhooks/1" }, /Discord webhook/], [{ type: "ntfy", url: "https://ntfy.sh/" }, /topic/],
    [{ type: "sms", url: "https://example.com" }, /Choose Discord/], [{ type: "json", url: "https://example.com", events: [] }, /one alert/],
  ]) assert.throws(() => validateWebhook({ events, ...input }), message);
  const discord = JSON.parse(webhookRequest({ type: "discord" }, { event: "error", title: "T", message: "@everyone" }).body);
  assert.deepEqual(discord.allowed_mentions, { parse: [] });
  assert.equal(alertFor({ type: "stopped" }), null);
  assert.equal(alertFor({ type: "matched", number: 7, hits: ["f1"], projectedQ: "1.5e40" }, id => id.toUpperCase()).message, "Kept redraw #7: F1, projected Q 1.50e40.");
});

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test("the notifier delivers chosen alerts and reports failures without the address", async t => {
  const received = [];
  let status = 200;
  const hook = await listen(t, http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    received.push(JSON.parse(text));
    res.writeHead(status, status === 302 ? { location: "/elsewhere" } : {}).end();
  }));
  const errors = [];
  const notifier = createNotifier({ file: path.join(tempDir(t), "notifications.json"), onError: error => errors.push(error.message) });
  assert.equal(notifier.notify({ type: "error", message: "x" }), null);
  await assert.rejects(notifier.test(), /Save a webhook first/);
  notifier.save({ type: "json", url: `${hook}/secret-token`, events: ["error"] });
  assert.ok(!JSON.stringify(notifier.get()).includes("secret-token"));
  assert.equal(notifier.notify({ type: "matched", number: 1 }), null);
  await notifier.notify({ type: "error", message: "Game closed" });
  assert.deepEqual(received, [{ event: "error", title: "Redraw stopped", message: "Game closed" }]);
  assert.equal(notifier.get().last.ok, true);
  notifier.save({ type: "json", url: "", events: ["matched"] });
  assert.deepEqual(notifier.get().events, ["matched"]);
  status = 500;
  await assert.rejects(notifier.test(), /status 500/);
  // A redirect could forward the alert to an address nobody chose.
  status = 302;
  await assert.rejects(notifier.test(), /Could not reach/);
  assert.equal(received.length, 3);
  assert.ok(errors.every(message => !message.includes("secret-token")));
  notifier.remove();
  assert.deepEqual(notifier.get(), { configured: false, last: null });
});

test("journal and alert routes are local, guarded and hide the webhook address", async t => {
  const dir = tempDir(t);
  const dataPath = path.join(dir, "catalog.json");
  fs.writeFileSync(dataPath, JSON.stringify({ metadata: { platform: "steam", gameVersion: "v0.9782" }, sketches, shopUpgrades: {} }));
  fs.writeFileSync(path.join(dir, "last-slot.txt"), "1");
  fs.writeFileSync(path.join(dir, "slot-1.json"), JSON.stringify(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 })));
  const base = await listen(t, createWebServer({ dataPath, steamSaveDir: dir, journalDir: path.join(dir, "journal"), fightJournalDir: path.join(dir, "fight-journal"),
    notificationsPath: path.join(dir, "notifications.json"), watchRunsOnStart: true, updateDataOnImport: false }));
  const post = (route, body, headers = { "x-redraw-control": "1" }) => fetch(base + route, { method: "POST",
    headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const journal = await (await fetch(`${base}/api/run-journal`)).json();
  assert.equal(journal.watching, true);
  assert.equal(journal.current.redraw, 10);
  assert.ok(journal.timing.status);
  assert.equal(journal.closed.seconds, 8 * HOUR);
  assert.equal((await (await fetch(`${base}/api/run-journal?closedHours=48`)).json()).closed.seconds, 48 * HOUR);
  for (const hours of ["", "0", "-1", "soon", "1441"])
    assert.equal((await fetch(`${base}/api/run-journal?closedHours=${hours}`)).status, 400, hours);
  assert.equal((await post("/api/run-journal", { action: "label", loadout: "missing", label: "x" })).status, 400);
  const labeled = await (await post("/api/run-journal", { action: "label", loadout: journal.current.loadout, label: "Mine" })).json();
  assert.equal(labeled.current.label, "Mine");
  const webhook = { action: "save", type: "ntfy", url: "https://ntfy.sh/private-topic", events: ["redrawDue"] };
  assert.equal((await post("/api/notifications", webhook, {})).status, 403);
  assert.equal((await fetch(`${base}/api/notifications`, { headers: { origin: "https://example.com" } })).status, 403);
  const saved = await (await post("/api/notifications", webhook)).json();
  assert.equal(saved.address, "ntfy.sh/…opic");
  assert.equal((await (await post("/api/notifications", { action: "remove" })).json()).configured, false);
  assert.equal((await post("/api/notifications", { action: "launch" })).status, 400);
});

test("the journal gives a save the forecast of its own board", async t => {
  const points = [{ seconds: 2700, log10Q: 50 }];
  let save = saveAt({ redraw: 10, start: 0, saved: 1, pending: "1e10", victories: 50 });
  const root = tempDir(t);
  const journal = createRunJournal({ root, forecast: async () => points, readSave: () => save });
  assert.equal(journal.timingContext(save).boardForecast, null);
  journal.observe(save);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(journal.timingContext(save), { overheadSeconds: 300, boardForecast: points });
  const first = save;
  save = saveAt({ redraw: 11, start: 61, saved: 61.1, lifetime: "1e100" });
  journal.observe(save);
  assert.equal(journal.timingContext(save).boardForecast, null);
  // A replay of an older save still finds its board, also after a restart.
  assert.deepEqual(createRunJournal({ root }).timingContext(first).boardForecast, points);
  assert.equal(journal.timingContext({ state: {} }), null);
});

test("a run recorded without its Q keeps the journal readable", t => {
  const root = tempDir(t);
  const journal = createRunJournal({ root, readSave: () => null });
  journal.observe(saveAt({ redraw: 10, start: 0, saved: 60, pending: "1e100", victories: 500 }));
  journal.observe(saveAt({ redraw: 11, start: 61, saved: 61.1, lifetime: "1e100" }));
  const file = path.join(root, "runs.jsonl");
  const [run] = fs.readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const { quintessence, ...older } = run;
  fs.appendFileSync(file, `\n${JSON.stringify({ ...older, redraw: 9, startedAt: run.startedAt - 1 })}`);
  const { runs } = journal.overview();
  assert.deepEqual(runs.map(({ redraw, log10Q, log10PerHour }) => [redraw, log10Q == null, log10PerHour == null]), [[10, false, false], [9, true, true]]);
  assert.ok(quintessence);

  // A run started by that version has no payout in its last read. Its pending Q stands in.
  const current = JSON.parse(fs.readFileSync(path.join(root, "current.json"), "utf8"));
  delete current.last.payoutQ;
  Object.assign(current.last, { victories: 500, pendingQ: "2e90" });
  fs.writeFileSync(path.join(root, "current.json"), JSON.stringify(current));
  const finished = createRunJournal({ root }).observe(saveAt({ redraw: 13, start: 200, saved: 200.1 }));
  assert.equal(finished.quintessence, "2e90");
});

test("redraw timing can leave Temporal Skips unused and says when to keep them", () => {
  const { state } = saveAt({ redraw: 5, start: 0, saved: 2, pending: "1e3", lifetime: "1e6", timeSkipCharges: 2,
    concepts: { ...fixtureState.concepts, Graphite: "1e3" },
    fundamentals: { ...fixtureState.fundamentals, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 60, timeSkipChargeHours: 6, maxTimeSkips: 4 } });
  const used = planRedrawTiming(state);
  const unused = planRedrawTiming(state, { timeSkips: false });
  assert.equal(used.readyTimeSkips, 2);
  assert.equal(unused.readyTimeSkips, 0);
  assert.ok(Number(unused.current.perHour) < Number(used.current.perHour));

  const point = (perHour, seconds = 0) => ({ seconds, quintessence: "1e6", perHour });
  const wait = { status: "wait", elapsedSeconds: 60, overheadSeconds: 300, readyTimeSkips: 2, holdTimeSkips: true,
    current: point("1e6"), best: point("2e6", 600), gain: 2 };
  assert.match(redrawVerdict(wait, T0, T0).lead, /Keep your ready Temporal Skips until then\.$/);
  assert.match(timingAssumptions(wait).join(" "), /Includes 2 ready Temporal Skips, kept until the redraw\./);
  assert.equal(describeTimingWithoutSkips(wait), "Without Temporal Skips: 1.00e6 Q per hour now, peaking at 2.00e6 in about 10 min.");
  assert.equal(describeTimingWithoutSkips({ ...wait, status: "now" }), "Without Temporal Skips: 1.00e6 Q per hour, and waiting does not raise it.");
  assert.equal(describeTimingWithoutSkips({ status: "unsupported" }), "");
});

test("redraw timing recommends redrawing early and saving Temporal Skips when post-redraw skills beat waiting", () => {
  const strongCatalog = {
    "archive-1": {
      id: "archive-1",
      name: "Essence Refinement",
      effectType: "QUINTESSENCE_GAIN",
      baseCost: "1e3",
      costMultiplier: "10",
      maxLevel: 10,
      effectPerLevel: 5000,
      parentId: null,
      category: "archive",
    },
  };
  const weakCatalog = {
    "archive-1": {
      id: "archive-1",
      name: "Essence Refinement",
      effectType: "QUINTESSENCE_GAIN",
      baseCost: "1e3",
      costMultiplier: "1e9",
      maxLevel: 1,
      effectPerLevel: 1,
      parentId: null,
      category: "archive",
    },
  };
  const baseSave = saveAt({
    redraw: 5,
    start: 0,
    saved: 120,
    pending: "1e8",
    lifetime: "1e6",
    timeSkipCharges: 2,
    availableSketches: Object.keys(sketches),
    skillLevels: {},
    concepts: { ...fixtureState.concepts, Graphite: "1e4", Wax: "1e2", Charcoal: "1", Coffee: "0", Ink: "0" },
    conceptMilestones: { ...fixtureState.conceptMilestones, Graphite: 1, Wax: 1, Charcoal: 1, Coffee: 0, Ink: 0 },
    maxReachedConceptMilestones: { Graphite: 1, Wax: 1, Charcoal: 1, Coffee: 0, Ink: 0 },
    fundamentals: { ...fixtureState.fundamentals, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 4 },
  });
  const strongState = { ...baseSave.state, [STEAM_SKILL_CATALOG]: strongCatalog };
  const withoutCatalog = planRedrawTiming(baseSave.state);
  assert.notEqual(withoutCatalog.status, "now");
  assert.equal(withoutCatalog.readyTimeSkips, 2);

  // A large skill jump overrules waiting and saves ready Temporal Skips for the stronger next run.
  const upgraded = planRedrawTiming(strongState, { sketches });
  assert.equal(upgraded.status, "now");
  assert.ok(upgraded.skillUpgrades && upgraded.skillUpgrades.levels >= 5);
  assert.equal(upgraded.readyTimeSkips, 0);
  assert.equal(upgraded.saveTimeSkips, 2);
  // Plotted points match the no-skip current payout when ready skips are saved for the next run.
  assert.equal(upgraded.points[0].quintessence, upgraded.current.quintessence);
  assert.equal(upgraded.points[0].perHour, upgraded.current.perHour);
  assert.equal(redrawVerdict(upgraded, T0, T0).headline, "Redraw now");
  assert.match(redrawVerdict(upgraded, T0, T0).lead, /Redrawing buys \d+ skill levels across 1 skill.*Save your 2 ready Temporal Skips for the next run\./);
  assert.match(timingSummary(upgraded)[0], /^Redraw now\. Redrawing buys \d+ skill levels/);
  assert.match(timingAssumptions(upgraded).join(" "), /Keeps 2 ready Temporal Skips for the next run\./);
  const alert = alertFor({ type: "redraw-due", number: 5, timing: upgraded });
  assert.equal(alert.title, "Time to redraw");
  assert.match(alert.message, /Save your 2 ready Temporal Skips for the next run\. Redraw #5 can buy \d+ skill levels/);

  // Fractional skip charge progress is preserved in the spend-now comparison baseline.
  const fractional = planRedrawTiming({ ...strongState, timeSkipCharges: 2.9 }, { sketches });
  assert.equal(fractional.status, "now");
  assert.equal(fractional.saveTimeSkips, 2);
  assert.equal(fractional.points[0].quintessence, fractional.current.quintessence);

  // Board next-move recommendation also switches to Redraw now instead of a long farm on the old board.
  const web = createWebAnalysis({
    save: { ...baseSave, state: strongState },
    sketches,
    targetId: Object.keys(sketches)[0],
    nextMoveGoal: "board",
    trials: 20,
  });
  assert.equal(web.nextAction.type, "redraw");
  assert.equal(web.nextAction.title, "Redraw now");
  assert.match(web.nextAction.detail, /Redrawing buys \d+ skill levels.*Save your 2 ready Temporal Skips for the next run\./);

  // A run that has not regained a Concept milestone from earlier runs is not interrupted early.
  const missingPrior = planRedrawTiming({
    ...strongState,
    maxReachedConceptMilestones: { ...strongState.maxReachedConceptMilestones, Coffee: 1 },
  }, { sketches });
  assert.notEqual(missingPrior.status, "now");
  assert.equal(missingPrior.skillUpgrades, undefined);

  // A tiny upgrade that barely changes the next run does not interrupt waiting.
  const weakState = { ...baseSave.state, [STEAM_SKILL_CATALOG]: weakCatalog };
  const weak = planRedrawTiming(weakState, { sketches });
  assert.notEqual(weak.status, "now");
  assert.equal(weak.skillUpgrades, undefined);
});

test("journal overview uses async planTiming worker without blocking the server thread", async t => {
  const root = tempDir(t);
  const save = saveAt({ redraw: 5, start: 0, saved: 120, pending: "1e8", lifetime: "1e6", victories: 20 });
  let calls = 0;
  const workerTiming = {
    status: "now",
    elapsedSeconds: 7200,
    overheadSeconds: 300,
    brushes: null,
    readyTimeSkips: 0,
    saveTimeSkips: 2,
    skillUpgrades: { levels: 5, skills: 1, nextRun: { seconds: 3600, quintessence: "1e13", perHour: "1e13" }, gain: 100 },
    current: { seconds: 0, quintessence: "1e8", perHour: "5e7" },
    best: { seconds: 0, quintessence: "1e8", perHour: "5e7" },
    gain: 1,
    points: [{ seconds: 0, quintessence: "1e8", perHour: "5e7" }],
  };
  const journal = createRunJournal({
    root,
    readSave: () => save,
    planTiming: async () => { calls += 1; return workerTiming; },
  });
  const first = journal.overview();
  assert.equal(first.timing.skillUpgrades, undefined);
  assert.equal(first.timing.saveTimeSkips, undefined);
  await new Promise(resolve => setImmediate(resolve));
  const second = journal.overview();
  assert.equal(calls, 1);
  assert.equal(second.timing.status, "now");
  assert.equal(second.timing.saveTimeSkips, 2);
  assert.equal(second.timing.skillUpgrades.levels, 5);
});

test("webhook validation accepts IPv4-mapped loopback and ignores tampered config files on disk", async t => {
  const { createNotifier, validateWebhook } = await import("../src/notifications.js");
  assert.equal(
    validateWebhook({ type: "json", url: "http://[::ffff:127.0.0.1]:8080/hook", events: ["matched"] }).url,
    "http://[::ffff:7f00:1]:8080/hook",
  );
  const file = path.join(tempDir(t), "notifications.json");
  fs.writeFileSync(file, JSON.stringify({ type: "json", url: "http://example.com/insecure", events: ["matched"] }));
  let called = false;
  const notifier = createNotifier({ file, fetchImpl: async () => { called = true; return new Response(null, { status: 200 }); } });
  assert.deepEqual(notifier.get(), { configured: false, last: null });
  assert.equal(await notifier.notify({ type: "matched", number: 1, hits: [] }), null);
  assert.equal(called, false);
});
