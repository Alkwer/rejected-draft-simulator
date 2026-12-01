import assert from "node:assert/strict";
import test from "node:test";
import { createAnalysisRunner } from "../src/analysis-worker.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { compareWhatIf } from "../src/what-if.js";

function draft(id, rarity, hp, reward = 0) {
  return { id, name: id, rarity, stats: { maxHp: hp, attack: 0, attackSpeed: 4000, regen: 0 },
    rewards: reward ? [{ statName: "attack", amount: reward }] : [] };
}

const sketches = {
  target: draft("target", "masterpiece", 30),
  first: draft("first", "rough", 5, 6),
  second: draft("second", "rough", 5, 6),
  expensive: draft("expensive", "opus", 1, 1),
};
const state = {
  saveProfile: "steam", playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, regen: 4 },
  saveVersion: 87, availableSketches: ["target", "first", "second", "expensive"], sketchVictories: {}, sketchRunVictories: {},
  rank: 2, rewardBoosterUnlocked: true, preciseEraserUnlocked: true, preBattleMeditationUnlocked: true,
  glossaryUnlocks: Object.keys(sketches), rarityChances: { rough: 40, opus: 25, masterpiece: 15 },
  fundamentals: { maxVictories: 10, rewardDecay: 0, rewardBoosterUses: 1, rewardBoosterEffect: 100,
    roughSketches: 2, masterpieceSketches: 1, opusSketches: 0, masterpieceEraser: 1 },
};

function compare(overrides = {}, extra = {}) {
  return compareWhatIf({
    save: { state: { ...state, ...overrides }, meta: { profile: "steam" } },
    sketches, targetId: "target", trials: 32, redrawTrials: 200, maxSeconds: 1.5, ...extra,
  });
}

test("full loadouts distinguish current-board wins from the next draw", () => {
  const options = { loadouts: [{ name: "Routed", routeIds: ["first", "second"], boostedIds: ["first"],
    erasedIds: ["target"], guaranteedIds: ["target"] }] };
  const result = compare({}, options);
  const [saved, routed] = result.rows;
  assert.equal(saved.fight.winRate, 0);
  assert.ok(saved.redraw.targetChance < 1);
  assert.equal(routed.fight.winRate, 1);
  assert.deepEqual(routed.fight.steps.map(step => step.id), ["first", "second"]);
  assert.equal(routed.redraw.targetChance, 1);
  assert.ok(routed.redraw.loadoutChance > 0 && routed.redraw.loadoutChance < 1);
  assert.ok(routed.fight.sensitivity.some(({ stat }) => stat === "attack"));
  assert.equal(routed.fight.attempts, 1);
  assert.match(result.csv, /"Routed","first, second","first","target","target"/);
  assert.deepEqual(result, compare({}, options));
});

test("the booster search tests singles and pairs while enforcing game limits", () => {
  const options = { loadouts: [{ routeIds: ["first", "second"] }], boosterCandidates: ["first", "second", "expensive"] };
  const result = compare({}, options);
  assert.equal(result.rows.length, 8);
  const duo = result.rows.find(row => row.loadout.name === "Boost first + second");
  assert.equal(duo.fight.winRate, 1);
  assert.ok(result.rows.filter(row => row.loadout.boostedIds.includes("expensive"))
    .every(row => row.fight.reason.includes("booster rarity locked")));
  const singleSlot = compare({ fundamentals: { ...state.fundamentals, rewardBoosterUses: 0 } }, options);
  assert.match(singleSlot.rows.find(row => row.loadout.name === duo.loadout.name).fight.reason, /no booster uses/i);
});

test("a draw-only guarantee can succeed while the target is off the current board", () => {
  const result = compare({ availableSketches: ["first"] }, { loadouts: [{ guaranteedIds: ["target"] }] });
  assert.equal(result.rows[1].fight.status, "unavailable");
  assert.equal(result.rows[1].redraw.targetChance, 1);
  assert.match(compare({ fundamentals: { ...state.fundamentals, masterpieceSketches: 0 } },
    { loadouts: [{ guaranteedIds: ["target"] }] }).rows[1].redraw.reason, /exceed the unlocked slots/);
  assert.match(compare({ glossaryUnlocks: ["first"] },
    { loadouts: [{ guaranteedIds: ["target"] }] }).rows[1].redraw.reason, /does not unlock/);
});

test("a specified meditation roll uses the saved unlocks and the gold multiplier", () => {
  const roll = { meditation: { sketchId: "first", stats: ["regen"], zone: "gold" } };
  const result = compare({}, { loadouts: [roll, { meditation: { ...roll.meditation, stats: ["attack"] } }] });
  assert.equal(result.rows[1].fight.meditation.stats[0], "regen");
  assert.equal(result.rows[1].fight.meditation.multiplier, 1.15);
  assert.equal(result.rows[1].fight.stats.regen, 4.6);
  assert.match(result.rows[2].fight.reason, /exactly 1 eligible meditation stats/);
  assert.match(compare({ preBattleMeditationUnlocked: false }, { loadouts: [roll] }).rows[1].fight.reason, /locked/);
});

test("loadout trial allowance includes alternative multi-step Overkill payouts", () => {
  const routeIds = Array(8).fill("first");
  const loadouts = Array.from({ length: 5 }, (_, i) => ({ name: "Route " + i, routeIds }));
  const result = compare({ gameMode: "madman", fundamentals: { ...state.fundamentals, overkillMultiplier: 1 } },
    { trials: 512, loadouts });
  const units = 7 + 5 * (7 + 8 + 2 * 8);
  assert.ok(result.budget.fightTrials * units <= result.budget.maxCombatTrials);
});

test("budgets are shared and CSV keeps user-entered names as text", () => {
  const result = compare({}, { trials: 512, redrawTrials: 2000, boosterCandidates: ["first", "second", "target", "expensive"],
    loadouts: Array.from({ length: 5 }, (_, i) => ({ name: `=${i},"`, routeIds: Array(8).fill("first") })) });
  assert.equal(result.rows.length, 16);
  assert.ok(result.budget.fightTrials < 512);
  assert.ok(result.budget.redrawTrials < 2000);
  assert.match(result.csv, /"'=0,"""/);
  assert.throws(() => compare({}, { loadouts: [{ erasedIds: ["does_not_exist"] }] }), { status: 400 });
  assert.throws(() => compare({}, { loadouts: [{ minimums: { opus: -1 } }] }), { status: 400 });
});

test("the dashboard worker compares catalog loadouts and returns the CSV", async t => {
  const runner = createAnalysisRunner();
  t.after(() => runner.close());
  const targetId = "duct_taped_banana";
  const save = { state: { ...state, availableSketches: [targetId], glossaryUnlocks: [targetId] }, meta: { profile: "steam" } };
  const result = await runner.runWhatIf(DEFAULT_DATA_PATH, { save, targetId, maxSeconds: 2, trials: 2, redrawTrials: 5 });
  assert.equal(result.status, "ok");
  assert.equal(result.targetId, targetId);
  assert.equal(result.rows[0].fight.trials, 2);
  assert.match(result.csv, /Saved setup/);
  await assert.rejects(runner.runWhatIf(DEFAULT_DATA_PATH, { save, targetId: "unknown", trials: 2 }), { status: 400 });
});
