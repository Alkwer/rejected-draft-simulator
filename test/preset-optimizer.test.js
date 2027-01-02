import assert from "node:assert/strict";
import test from "node:test";
import { qLeaderNote, qRatioRange } from "../web/q-leader.js";
import { redrawQPresetsFixture } from "../fixtures/redraw-q-presets.js";
import { pairedInterval, studentQuantile } from "../src/paired-comparison.js";
import { presetSlots, rankPresetSketches } from "../src/preset-generator.js";
import { normalizePreset, optimizePreset, proposePresetMoves } from "../src/preset-optimizer.js";
import { optimizePresetParallel } from "../src/q-presets-worker.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { finalizeRedrawQPresets, presetLoadout, validatePresetLoadout } from "../src/redraw-q-presets.js";
import { createRng } from "../src/rng.js";

const near = (actual, expected, tolerance = 0.001) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);

test("Student quantiles match published tables for odd and even degrees of freedom", () => {
  for (const [confidence, df, expected] of [[0.95, 1, 12.706], [0.95, 2, 4.303], [0.95, 7, 2.365], [0.99, 8, 3.355], [0.95, 30, 2.042]]) {
    near(studentQuantile(confidence, df), expected);
  }
});

test("paired intervals use differences per board and refuse missing samples", () => {
  // Boards vary by far more than the settings do; pairing isolates the constant gain.
  const interval = pairedInterval([1.1, 5.2, 9.1, 3.2], [1, 5, 9, 3]);
  near(interval.mean, 0.15);
  assert.ok(interval.lower > 0 && interval.upper < 0.3);
  assert.equal(interval.pairs, 4);
  const corrected = pairedInterval([1.1, 5.2, 9.1, 3.2], [1, 5, 9, 3], { comparisons: 10 });
  assert.ok(corrected.lower < interval.lower && corrected.upper > interval.upper);
  assert.equal(pairedInterval([1], [2]), null);
  assert.equal(pairedInterval([1, null], [2, 3]), null);
  assert.equal(pairedInterval(null, [2, 3]), null);
});

test("the preset ranking separates a clear leader from settings inside sampling error", () => {
  const row = (preset, logs) => ({ preset, allowed: true, boards: logs.length, qBasis: "synthesis", maxed: 1,
    qLog10Boards: logs, qLog10: logs.reduce((a, b) => a + b, 0) / logs.length, expectedQ: "1" });
  const plan = rows => finalizeRedrawQPresets({ rows, threshold: 0.08, boards: 4, basis: "x", qHorizonSeconds: 1 });
  const close = plan([row("a", [10, 12, 11, 13]), row("b", [10.4, 11.5, 11.3, 12.7]), row("c", [7, 9, 8, 10])]);
  assert.equal(close.best.preset, "a");
  assert.deepEqual(close.leader, { status: "tied", tied: 1 });
  assert.deepEqual(close.rows.map(item => item.tiedWithBest), [undefined, true, false]);
  assert.match(qLeaderNote(close), /No clear leader: 1 other setting is within sampling error after 4 boards/);
  assert.match(qRatioRange(close.rows[1]), /^[\d.]+%–\d+%$/);
  const clear = plan([row("a", [10, 12, 11, 13]), row("c", [7, 9, 8, 10])]);
  assert.equal(clear.leader.status, "clear");
  near(clear.rows[1].qRatioInterval.upper, 0.001, 1e-6);
  assert.equal(plan([row("a", [10]), row("b", [9])]).leader.status, "unresolved");
  assert.equal(plan([row("a", [10, 11])]).leader.status, "only");
  assert.equal(plan([]).leader.status, "none");
});

function moveInputs(overrides = {}) {
  const { sketches, state: base } = redrawQPresetsFixture();
  const state = { ...base, ...overrides };
  const start = nextRedrawStart(state, state.playerStats);
  return { sketches, state, ranked: rankPresetSketches({ sketches, state, start }), slots: presetSlots(state, sketches) };
}

test("equally good settings are rarely called worse than the one that happened to lead", () => {
  const rng = createRng("coverage");
  const normal = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  let wrong = 0;
  for (let i = 0; i < 400; i++) {
    const rows = Array.from({ length: 12 }, (_, index) => {
      const logs = Array.from({ length: 8 }, normal);
      return { preset: `p${index}`, allowed: true, boards: 8, qBasis: "synthesis", maxed: 1, qLog10Boards: logs, qLog10: logs.reduce((a, b) => a + b) / 8, expectedQ: "1" };
    });
    if (finalizeRedrawQPresets({ rows, threshold: 0, boards: 8, basis: "x", qHorizonSeconds: 1 }).rows.some(row => row.tiedWithBest === false)) wrong++;
  }
  // Correcting only for the pairs with the sampled leader gave about 12%.
  assert.ok(wrong / 400 < 0.05, `${wrong} of 400`);
});

test("tools the current run has not bought yet are still planned for the next one", () => {
  const { state, ranked, slots } = moveInputs();
  const steam = { ...state, saveProfile: "steam", rewardBoosterUnlocked: false, preciseEraserUnlocked: false };
  const labels = proposePresetMoves({ preset: {}, ranked: ranked.map(item => ({ ...item, winRate: 0.5 })), slots, state: steam }).map(move => move.label);
  assert.ok(labels.some(label => label.startsWith("Auto booster: add")));
  assert.ok(labels.some(label => label.startsWith("Auto eraser: add")));
});

test("proposed changes respect slots, exclusivity and the portfolio unlock", () => {
  const { sketches, state, ranked, slots } = moveInputs({
    guaranteedSketchSelections: { framed: ["f1"] }, banishedSketchSelections: { rough: ["rough_wall"] },
  });
  const loadout = presetLoadout(state);
  const moves = proposePresetMoves({ preset: loadout, ranked, slots, state, frontier: [] });
  assert.ok(moves.length > 5);
  for (const { label, preset } of moves) {
    assert.deepEqual(validatePresetLoadout(preset, sketches).warnings, [], label);
    const guaranteed = Object.values(preset.guaranteedSketchSelections).flat();
    const banished = Object.values(preset.banishedSketchSelections).flat();
    assert.ok(guaranteed.every(id => !banished.includes(id)), label);
    assert.equal(new Set(guaranteed).size, guaranteed.length, label);
    assert.ok(preset.guaranteedSketchSelections.framed.length <= slots.guarantees.framed, label);
    assert.ok(preset.autoBoosterSketches.length <= slots.boosters, label);
    for (const id of guaranteed) assert.ok(sketches[id], label);
  }
  assert.ok(moves.some(move => move.label === "Framed guarantee: remove f1"));
  assert.ok(moves.some(move => move.label.startsWith("Framed guarantee: f1 → ")));
  assert.ok(!moves.some(move => move.label.startsWith("Priorities")));
  const unlocked = { ...state, portfolioPriorityUnlocked: true };
  assert.ok(proposePresetMoves({ preset: loadout, ranked, slots, state: unlocked }).some(move => move.label.startsWith("Priorities: skip")));
  const frontier = [{ rough: 6, framed: 2, opus: 0, masterpiece: 0 }];
  assert.ok(proposePresetMoves({ preset: loadout, minimums: { rough: 4 }, ranked, slots, state, frontier }).some(move => move.label === "Minimums: 6/2/0/0"));
});

test("the preset search treats a sketch without a number as last", () => {
  const { ranked, slots, state } = moveInputs({ portfolioPriorityUnlocked: true });
  const labels = (/** @type {Record<string, number>} */ numbers) => proposePresetMoves({ preset: { ...presetLoadout(state), ...numbers }, ranked, slots, state })
    .map(move => move.label).filter(label => label.startsWith("Priorities"));
  const none = labels({});
  assert.ok(none.some(label => label.endsWith("in the first group")), "moving one ahead changes the order");
  assert.ok(!none.includes("Priorities: catalog order"), "the order already follows the catalog");
  assert.ok(labels({ [ranked[0].id]: 1 }).includes("Priorities: catalog order"));
});

// A synthetic objective: every board has its own luck, and each setting adds a known log10 gain.
function objective(gainOf, noise = 0.3) {
  const calls = [];
  const evaluate = async tasks => {
    calls.push(...tasks);
    return tasks.map(({ preset, boards, seed }) => {
      const gain = gainOf(preset);
      if (gain == null) return null;
      const luck = createRng(seed);
      const own = createRng(`${seed}:${JSON.stringify(preset)}`);
      return Array.from({ length: boards }, () => 100 + 2 * luck() + noise * (own() - 0.5) + gain);
    });
  };
  return { evaluate, calls };
}
const boosterMoves = ids => ({ preset }) => ids.filter(id => !preset.autoBoosterSketches.includes(id))
  .map(id => ({ label: `add ${id}`, minimums: null, preset: { ...normalizePreset(preset), autoBoosterSketches: [...preset.autoBoosterSketches, id] } }));

test("the search keeps changes that hold on unseen boards and reports the verified gain", async () => {
  const worth = { good: 0.3, better: 0.5, bad: -0.4, none: 0 };
  const { evaluate, calls } = objective(preset => preset.autoBoosterSketches.reduce((sum, id) => sum + worth[id], 0));
  const stages = [];
  const result = await optimizePreset({ preset: {}, minimums: null, evaluate, moves: boosterMoves(Object.keys(worth)), budgetMs: 1e9,
    seed: "search", onProgress: item => stages.push(item.stage) });
  assert.equal(result.status, "improved");
  assert.deepEqual(result.accepted.map(item => item.label), ["add better", "add good"]);
  assert.deepEqual(result.preset.autoBoosterSketches, ["better", "good"]);
  assert.equal(result.stopped, "no_better_change");
  near(Math.log10(result.verification.ratio), 0.8, 0.05);
  assert.ok(result.verification.lower > 1 && result.verification.lower < result.verification.ratio);
  assert.deepEqual([...new Set(stages)], ["screening", "narrowing", "confirming", "accepted", "verifying"]);
  // Verification never reuses boards the search has already seen.
  const verify = new Set(calls.filter(call => call.seed === "search:verify").map(call => call.seed));
  assert.equal(verify.size, 1);
  assert.equal(calls.slice(0, -2).some(call => call.seed === "search:verify"), false);
});

test("noise alone rarely changes a preset and rejected settings are skipped", async () => {
  let changed = 0;
  for (let i = 0; i < 40; i++) {
    const { evaluate } = objective(() => 0, 1);
    const result = await optimizePreset({ preset: {}, minimums: null, evaluate, moves: boosterMoves(["a", "b", "c", "d", "e", "f"]), budgetMs: 1e9, seed: `null-${i}` });
    if (result.status === "improved") changed++;
  }
  assert.ok(changed <= 3, `${changed} of 40 false improvements`);
  const { evaluate } = objective(preset => (preset.autoBoosterSketches.length ? null : 0));
  const blocked = await optimizePreset({ preset: {}, minimums: null, evaluate, moves: boosterMoves(["a", "b"]), budgetMs: 1e9 });
  assert.deepEqual([blocked.status, blocked.stopped, blocked.coverage.screened], ["unchanged", "no_better_change", 2]);
});

test("the time budget ends the search and still reserves the final check", async () => {
  let clock = 0;
  const { evaluate } = objective(preset => 0.4 * preset.autoBoosterSketches.length);
  const timed = async tasks => { clock += 100 * tasks.reduce((sum, task) => sum + task.boards, 0); return evaluate(tasks); };
  const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
  const result = await optimizePreset({ preset: {}, minimums: null, evaluate: timed, moves: boosterMoves(ids), budgetMs: 90_000, now: () => clock });
  assert.equal(result.stopped, "time_budget");
  assert.ok(result.accepted.length >= 1 && result.accepted.length < 12);
  assert.ok(result.verification.lower > 1);
  assert.ok(clock <= 95_000, String(clock));
  // A first batch without a gain must not end the search while other changes are untried.
  clock = 0;
  const single = objective(preset => (preset.autoBoosterSketches.includes("s7") ? 0.5 : 0));
  const slow = async tasks => { clock += 100 * tasks.reduce((sum, task) => sum + task.boards, 0); return single.evaluate(tasks); };
  const many = Array.from({ length: 60 }, (_, i) => `s${i}`);
  const persistent = await optimizePreset({ preset: {}, minimums: null, evaluate: slow, moves: boosterMoves(many), budgetMs: 100_000, now: () => clock, seed: "persist" });
  assert.ok(persistent.accepted.some(item => item.label === "add s7"), JSON.stringify(persistent.coverage));
  const none = await optimizePreset({ preset: {}, minimums: null, evaluate: async tasks => tasks.map(task => Array(task.boards).fill(null)),
    moves: boosterMoves(ids), budgetMs: 1000 });
  assert.deepEqual([none.status, none.stopped], ["unchanged", "no_q_forecast"]);
});

test("a slow first measurement does not end the search before it starts", async () => {
  let clock = 0;
  const { evaluate } = objective(preset => 0.4 * preset.autoBoosterSketches.length);
  const timed = async tasks => { clock += tasks.reduce((sum, task) => sum + task.boards, 0); return evaluate(tasks); };
  // Twelve boards that seemed to take a second each, while a warm board takes a millisecond.
  const options = { preset: {}, minimums: null, evaluate: timed, moves: boosterMoves(["a", "b", "c"]), now: () => clock, measured: { boards: 12, ms: 12_000 } };
  assert.ok((await optimizePreset({ ...options, budgetMs: 60_000 })).accepted.length > 0);
  // Without any time left nothing is farmed.
  assert.equal((await optimizePreset({ ...options, budgetMs: 0 })).coverage.boardsFarmed, 0);
});

test("the worker search improves a deliberately poor loadout and stops when canceled", async () => {
  const { sketches, state: base } = redrawQPresetsFixture();
  // Guaranteeing the unbeatable wall wastes the slot; replacing it raises the farmed multipliers.
  const state = { ...base, fundamentals: { ...base.fundamentals, maxVictories: 5000, overkillMultiplier: 1000 },
    guaranteedSketchSelections: { rough: [], framed: ["framed_wall"] } };
  const limits = { screenBoards: 6, narrowBoards: 8, confirmBoards: 150, verifyBoards: 400 };
  const options = { sketches, state, baseStats: state.playerStats, budgetSeconds: 60, workers: 2, trials: 2, maxSeconds: 5, waitSeconds: 0, buySkills: false, limits };
  const result = await optimizePresetParallel({ ...options, seed: "worker" });
  assert.equal(result.status, "improved", JSON.stringify(result));
  assert.ok(!result.preset.guaranteedSketchSelections.framed.includes("framed_wall"));
  assert.equal(result.workersUsed, 2);
  const controller = new AbortController();
  const pending = optimizePresetParallel({ ...options, signal: controller.signal, onProgress: () => controller.abort() });
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal((await optimizePresetParallel({ sketches, state: {} })).status, "steam_only");
});
