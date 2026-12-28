import assert from "node:assert/strict";
import test from "node:test";
import { createAnalysisRunner } from "../src/analysis-worker.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { compareWhatIf } from "../src/what-if.js";
import { getPreciseEraserEligibility, boosterRestriction, sketchToolUnlockState } from "../src/tool-rules.js";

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

test("the batch shortcut returns the same rates as the full comparison", () => {
  const options = { trials: 64, loadouts: [{ name: "Routed", routeIds: ["first"] }] };
  const full = compare({ playerStats: { ...state.playerStats, critChance: 30, minDamage: 50 } }, options);
  const short = compare({ playerStats: { ...state.playerStats, critChance: 30, minDamage: 50 } }, { ...options, ratesOnly: true });
  assert.equal(short.rows.length, 1);
  assert.deepEqual(short.budget, full.budget);
  assert.deepEqual(short.rows[0], { ...full.rows[1], fight: { ...full.rows[1].fight, sensitivity: [] } });
  for (const { gain, lower, upper } of full.rows[1].fight.sensitivity) assert.ok(lower <= gain && gain <= upper);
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

test("the tool search compares all four kinds of tool and reports its branch and sampling budgets", () => {
  const search = { eraserIds: ["target"], guaranteeIds: ["target"], meditationIds: ["first"] };
  const options = { loadouts: [{ name: "First route", routeIds: ["first"] }],
    boosterCandidates: ["first"], toolSearch: search, trials: 32, redrawTrials: 200 };
  const result = compare({}, options);
  assert.deepEqual(result.search, {
    candidates: 15, checked: 15, branchLimit: 24, compared: 15, truncated: false, rejected: [],
  });
  const combined = result.rows.find(({ loadout }) =>
    loadout.boostedIds.length && loadout.guaranteedIds.length && loadout.erasedIds.length && loadout.meditation);
  assert.deepEqual(combined.loadout.routeIds, ["first"]);
  assert.deepEqual(combined.loadout.meditation, { sketchId: "first", zone: "gold", stats: ["regen"] });
  assert.equal(combined.fight.status, "ok");
  assert.equal(combined.redraw.targetChance, 1);
  assert.deepEqual(compare({}, options), result);
  assert.ok(result.budget.redrawTrials * result.rows.length <= result.budget.maxDraws);
});

test("the tool search reports rejected combinations and stops at its branch limit", () => {
  const options = { boosterCandidates: ["first", "second", "expensive"], toolSearch: {
    eraserIds: ["target", "second"], guaranteeIds: ["target", "expensive"], meditationIds: ["first", "second"],
  }, trials: 8, redrawTrials: 10 };
  const result = compare({ rewardBoosterUnlocked: false }, options);
  assert.equal(result.search.truncated, true);
  assert.equal(result.search.checked, result.search.branchLimit);
  assert.ok(result.search.candidates > result.search.checked);
  assert.equal(result.search.checked, result.search.compared + result.search.rejected.length);
  assert.ok(result.search.rejected.some(({ reason }) => /booster locked/i.test(reason)));
  assert.ok(result.search.rejected.some(({ reason }) => /slots|capacity/i.test(reason)));
  assert.ok(result.rows.every(({ loadout }) => !loadout.boostedIds.length));
  assert.throws(() => compare({}, { toolSearch: { meditationIds: ["not_a_sketch"] } }), { status: 400 });
});

test("Steam loadouts and shared tool rules distinguish unlocked, locked and unknown tools", () => {
  for (const [value, unlock] of [[true, "unlocked"], [false, "locked"], [undefined, "unknown"]]) {
    const snapshot = { ...state, rewardBoosterUnlocked: value, preciseEraserUnlocked: value };
    const { rows } = compare(snapshot, { loadouts: [{ boostedIds: ["first"] }, { erasedIds: ["target"] }] });
    const booster = boosterRestriction(sketches.first, snapshot);
    const eraser = getPreciseEraserEligibility(sketches.target, snapshot);
    assert.equal(sketchToolUnlockState(snapshot, "booster"), unlock);
    assert.equal(sketchToolUnlockState(snapshot, "eraser"), unlock);
    assert.equal(booster, value === true ? null : value === false ? "booster_locked" : "booster_unlock_unknown");
    assert.equal(eraser.reason, value === true ? null : value === false ? "eraser_locked" : "eraser_unlock_unknown");
    if (value === true) {
      assert.equal(rows[1].fight.status, "ok");
      assert.equal(rows[2].fight.status, "ok");
    } else {
      const message = value === false ? /unavailable/ : /does not report/;
      assert.match(rows[1].fight.reason, message);
      assert.match(rows[2].fight.reason, message);
    }
  }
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
  const units = 7 + 5 * (7 + 8 + 2 * (7 + 8));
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
  const opts = { save, targetId, maxSeconds: 2, trials: 2, redrawTrials: 5 };
  const result = await runner.runWhatIf(DEFAULT_DATA_PATH, opts);
  assert.deepEqual(await runner.runWhatIf(DEFAULT_DATA_PATH,opts), result);
  await runner.runWhatIf(DEFAULT_DATA_PATH,{ ...opts, seed: "different" });
  assert.deepEqual(runner.comparisonCacheStats(),{ comparisons:3,reused:1 });
  assert.equal(result.status, "ok");
  assert.equal(result.targetId, targetId);
  assert.equal(result.rows[0].fight.trials, 2);
  assert.match(result.csv, /Saved setup/);
  await assert.rejects(runner.runWhatIf(DEFAULT_DATA_PATH, { save, targetId: "unknown", trials: 2 }), { status: 400 });
});

test("a Scrap minimum survives comparison and enforces the saved Targeted Redraw rules", () => {
  const newSketches = { ...sketches, scrap: draft("scrap", "scrap", 3) };
  const loadouts = [{ minimums: { scrap: 1 } }];
  const overrides = { rarityChances: { ...state.rarityChances, scrap: 75 },
    fundamentals: { ...state.fundamentals, targetedRedraw: 1 } };
  const selected = compare(overrides, { sketches: newSketches, loadouts }).rows[1];
  assert.deepEqual(selected.loadout.minimums, { scrap: 1 });
  assert.equal(selected.redraw.minimums.scrap, 1);
  assert.equal(selected.redraw.status, "ok");
  assert.ok(selected.redraw.acceptedDraws > 0 && selected.redraw.acceptedDraws < selected.redraw.draws);
  const locked = compare({ ...overrides, fundamentals: { ...overrides.fundamentals, targetedRedraw: 0 } },
    { sketches: newSketches, loadouts }).rows[1];
  assert.equal(locked.redraw.status, "unavailable");
  assert.match(locked.redraw.reason, /Targeted Redraw is locked/);
});

test("one-step Overkill routes average payout branches, including any branch that removes the target", () => {
  const newSketches = { first: draft("first", "rough", 8, 6), target: draft("target", "rough", 22) };
  const overrides = { availableSketches: ["first", "target"],
    playerStats: { ...state.playerStats, minDamage: 80, maxDamage: 220 },
    fundamentals: { ...state.fundamentals, maxVictories: 2, overkillMultiplier: 1 } };
  for (const gameMode of ["standard", "madman"]) {
    const result = compare({ ...overrides, gameMode }, { sketches: newSketches, trials: 512, seed: "payout",
      loadouts: [{ routeIds: ["first"] }] });
    const { fight } = result.rows[1];
    const { branches, complete, availableProbability } = fight.payoutForecast;
    assert.equal(fight.status, "ok");
    assert.equal(complete, true);
    assert.deepEqual(branches.map(branch => branch.credits), [[1], [2]]);
    assert.equal(branches[0].available, true);
    assert.equal(branches[1].available, gameMode === "standard");
    assert.equal(availableProbability, gameMode === "standard" ? 1 : branches[0].probability);
    assert.equal(fight.winRate, branches.reduce((sum, branch) => sum + branch.probability * (branch.winRate ?? 0), 0));
    assert.notEqual(fight.winRate, branches[0].winRate);
  }
});

test("What-If sensitivity tracks real bleedChance/poisonChance stats and scales non-gold meditation zones", () => {
  const overrides = {
    playerStats: { ...state.playerStats, bleedChance: 50, poisonChance: 40, armor: 100 },
    battleStats: { ...state.battleStats, bleedChance: 50, poisonChance: 40, armor: 100 },
    fundamentals: { ...state.fundamentals, meditationRewardMax: 0.1, meditationTealZoneBonus: 5 },
    multiverse: { resolvedEffects: { meditationEffectMultiplier: 1 } },
  };
  const medSketches = {
    ...sketches,
    first: { ...sketches.first, stats: { ...sketches.first.stats, armor: 1 } },
  };
  const result = compare(overrides, {
    sketches: medSketches,
    trials: 16,
    loadouts: [{ meditation: { sketchId: "first", zone: "teal", stats: ["armor"] } }],
  });
  const baseSensitivityStats = result.rows[0].fight.sensitivity.map(entry => entry.stat);
  assert.ok(baseSensitivityStats.includes("bleedChance"));
  assert.ok(baseSensitivityStats.includes("poisonChance"));
  // Teal multiplier: 1 + (10 + 5) * (1 + 1) / 100 = 1.3
  assert.equal(result.rows[1].fight.meditation.multiplier, 1.3);
  assert.equal(result.rows[1].fight.stats.armor, 130);
});
