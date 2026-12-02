import assert from "node:assert/strict";
import test from "node:test";
import { planFirstWin } from "../src/first-win-plan.js";
import { planLongFarm } from "../src/long-farm-plan.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { createWebFarmProgress } from "../src/web-core.js";

const stats = { attack: 10, maxHp: 100, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 };
const enemy = (id, hp) => ({ id, name: id, rarity: "rough", stats: { ...stats, attack: 1e6, maxHp: hp, attackSpeed: 1400 } });
const sketches = { boss: enemy("boss", 17), helper: { ...enemy("helper", 2), rewards: [{ statName: "attack", amount: 10 }] } };
const state = { saveProfile: "steam", playerStats: stats, availableSketches: ["boss", "helper"], sketchVictories: {},
  fundamentals: { maxVictories: 2, rewardDecay: 0 } };
const options = { sketches, state, targetId: "boss", helperId: "helper", sessionSeconds: 60, maxSeconds: 5, seed: "session" };

test("one helper win can unlock the target only if both fights finish before the deadline", () => {
  const result = planFirstWin(options);
  assert.equal(result.bestId, "farm");
  assert.equal(result.rows[0].chance, 0);
  assert.equal(result.rows[1].reason, "shop_data_missing");
  assert.equal(result.rows[2].chance, 1);
  assert.equal(result.rows[2].medianSeconds, 2);
  assert.deepEqual(result.rows[2].fightSamples, [
    { kind: "helper", wins: 128, trials: 128 },
    { kind: "target", credits: 1, wins: 128, trials: 128 },
  ]);
  assert.equal(planFirstWin({ ...options, sessionSeconds: 1.9 }).bestId, null);
  assert.deepEqual(planFirstWin(options), result);
  assert.equal(planFirstWin({ ...options, state: { ...state, hiddenSketches: ["helper"] } }).rows[2].reason, "helper_unavailable");
  assert.equal(planFirstWin({ ...options, state: { ...state, gameMode: "madman", sketchRunVictories: {},
    victoryLapActive: true } }).rows[2].chance, 0);
});

test("compares shortlisted helpers with the same direct and shopping routes", () => {
  const filler = enemy("filler", 2);
  const plan = planFirstWin({ ...options, state: { ...state, availableSketches: [...state.availableSketches, "filler"] },
    sketches: { ...sketches, filler }, helperIds: ["filler", "helper", "filler"] });
  assert.deepEqual(plan.rows.map(row => row.helperId ?? row.id), ["direct", "shop", "filler", "helper"]);
  assert.equal(plan.rows[2].chance, 0);
  assert.equal(plan.rows[3].chance, 1);
  assert.equal(plan.bestHelperId, "helper");
  assert.deepEqual(plan.rows[0], planFirstWin(options).rows[0]);
});

test("first-win sessions only start fights visible at the saved lookahead", () => {
  const limited = { ...state, fundamentals: { ...state.fundamentals, lookahead: 1 } };
  assert.equal(planFirstWin({ ...options, state: limited }).rows[2].reason, "helper_unavailable");
  assert.equal(planFirstWin({ ...options, targetId: "helper", state: limited }).reason, "target_outside_lookahead");
});

test("a session without sampled wins reports an uncertain estimate and no recommendation", () => {
  const result = planFirstWin({ ...options, helperId: null });
  const direct = result.rows[0];
  assert.equal(direct.wins, 0);
  assert.deepEqual(direct.fightSamples, [{ kind: "target", wins: 0, trials: 2048 }]);
  assert.equal(direct.uncertain, true);
  assert.equal(result.bestId, null);
  assert.equal(result.recommendationUncertain, true);
});

test("extra independent fights recover rare wins across fixed seeds and retain uncertainty at the cap", () => {
  const rareWinOptions = { ...options, helperId: null, sessionSeconds: 600,
    state: { ...state, playerStats: { ...stats, critChance: 1 }, fundamentals: { ...state.fundamentals, deathRecovery: 5 } },
    sketches: { ...sketches, boss: enemy("boss", 12) } };
  // The last fixed sample still has fewer than 12 wins at the cap.
  for (const seed of ["0", "1", "2", "46"]) {
    const input = { ...rareWinOptions, seed };
    const result = planFirstWin(input);
    const direct = result.rows[0];
    const [sample] = direct.fightSamples;
    assert.ok(sample.trials > 128 && sample.trials <= 2048, seed);
    assert.ok(sample.wins > 0, seed);
    assert.ok(direct.chance > 0.3 && direct.chance < 0.95, seed);
    assert.equal(result.bestId, "direct", seed);
    assert.equal(direct.uncertain, seed === "46", seed);
    assert.equal(result.recommendationUncertain, direct.uncertain, seed);
    if (direct.uncertain) assert.equal(sample.trials, 2048, seed);
    assert.deepEqual(planFirstWin(input), result, seed);
  }
});

test("loss recovery and timeout penalties reduce the chance of a win by the deadline", () => {
  for (const [penalty, maxSeconds] of [["deathRecovery", 5], ["fleePenalty", 1.1]]) {
    const setup = { ...options, helperId: null, maxSeconds, sessionSeconds: 20,
      state: { ...state, playerStats: { ...stats, accuracy: 0 } },
      sketches: { ...sketches, boss: { ...sketches.boss, stats: { ...sketches.boss.stats, maxHp: 3, dodge: 65 } } } };
    const compare = seconds => planFirstWin({ ...setup, state: { ...setup.state,
      fundamentals: { ...state.fundamentals, [penalty]: seconds } } }).rows[0];
    assert.ok(compare(0).chance > compare(60).chance);
  }
});

test("session and long farm planners can spend the same wallet differently from catalog order", () => {
  const upgrade = (id, statName) => ({ id, statName, currency: "Graphite", baseCost: 5, costMultiplier: 2, perLevel: 1, maxLevel: 1 });
  const withShop = { ...state, currencies: { Graphite: 5 }, shopLevels: {},
    [STEAM_SHOP_CATALOG]: { hp: upgrade("hp", "maxHp"), damage: upgrade("damage", "attack") } };
  const session = planFirstWin({ ...options, state: withShop });
  assert.equal(session.bestId, "shop");
  assert.deepEqual(session.rows[1].purchases, [{ id: "damage", from: 0, to: 1 }]);
  const long = planLongFarm({ ...options, state: withShop, waitSeconds: 0 });
  assert.equal(long.status, "found");
  assert.equal(long.totalWins, 0);
  assert.deepEqual(long.purchaseSteps, [{ afterStage: 0, waited: 0, purchases: session.rows[1].purchases }]);
  assert.deepEqual(withShop.shopLevels, {});
});

test("large payout budgets leave the direct session estimate available", () => {
  const result = planFirstWin({ ...options, state: { ...state, victoryLapActive: true,
    fundamentals: { maxVictories: 100000, extraVictoriesPerWin: 40000 } } });
  assert.equal(result.rows[0].chance, 0);
  assert.equal(result.rows[2].reason, "payout_budget");
});

test("route tracking reuses target odds across credit-only updates and checks changed combat stats", () => {
  const settings = { ...options, save: { meta: { profile: "steam" }, state }, trials: 96 };
  const first = createWebFarmProgress(settings);
  assert.equal(first.forecast.winRate, 0);
  const progress = next => createWebFarmProgress({ ...settings, forecastKey: first.forecastKey,
    save: { ...settings.save, state: { ...state, ...next } } });
  const changed = progress({ sketchVictories: { helper: 2 } });
  assert.equal(changed.counters.helper, 2);
  assert.equal(changed.forecast, undefined);
  assert.deepEqual(changed.availableIds, ["boss"]);
  assert.ok(progress({ playerStats: { ...stats, attack: 20 } }).forecast.lower > 0.5);
  assert.equal(progress({ availableSketches: ["helper"] }).reason, "target_off_board");
  assert.equal(progress({ availableSketches: null }).reason, "board_missing");
});
