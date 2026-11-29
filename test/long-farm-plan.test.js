import assert from "node:assert/strict";
import test from "node:test";

import { getLongFarmBoosterOptions, planLongFarm } from "../src/long-farm-plan.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";

const playerStats = { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 };

function sketch(id, maxHp, { attack = 0, attackSpeed = 3000, rewards = [], currencyRewards = [] } = {}) {
  return { id, name: id, rarity: "rough", stats: { maxHp, attack, attackSpeed, minDamage: 100, maxDamage: 100 },
    rewards, currencyRewards };
}

function settings(sketches, state = {}) {
  return {
    sketches, targetId: "target", maxSeconds: 1.5, waitSeconds: 0,
    state: { saveProfile: "steam", playerStats, availableSketches: Object.keys(sketches),
      fundamentals: { maxVictories: 2, rewardDecay: 0 }, sketchVictories: {}, ...state },
  };
}

test("farms thousands of credits from the saved limits and skips unavailable helpers", () => {
  const helpers = Object.fromEntries(Array.from({ length: 13 }, (_, index) => {
    const id = `helper_${String(index).padStart(2, "0")}`;
    return [id, sketch(id, 5, { rewards: [{ statName: "attack", amount: 1 }] })];
  }));
  const ineligible = Object.fromEntries(["hidden", "absent", "retired", "maxed"].map((id) => [
    id, sketch(id, 1, { rewards: [{ statName: "attack", amount: 10000 }] }),
  ]));
  const options = settings({ target: sketch("target", 2260), ...helpers, ...ineligible }, {
    availableSketches: Object.fromEntries(["target", "hidden", "retired", "maxed", ...Object.keys(helpers)].map((id, index) => [index, id])),
    hiddenSketches: ["hidden"], sketchVictories: { helper_00: 100, maxed: 200 },
    fundamentals: { maxVictories: 200, rewardDecay: 0 }, multiverse: { retiredSketchIds: ["retired"] },
  });
  const original = structuredClone(options.state);
  const plan = planLongFarm(options);
  assert.equal(plan.status, "found");
  assert.equal(plan.baseline.winRate, 0);
  assert.equal(plan.forecast.winRate, 1);
  assert.ok(plan.forecast.winRateLower95 >= 0.5);
  assert.equal(plan.totalWins, 2300);
  assert.equal(plan.stages.length, 12);
  assert.deepEqual(plan.stages[0], { id: "helper_00", name: "helper_00", from: 100, to: 200, wins: 100,
    winRate: 1, openingWinRate: 1, midWinRate: 1, endWinRate: 1 });
  assert.ok(plan.stages.every(({ id, to }) => Object.hasOwn(helpers, id) && to === 200));
  assert.deepEqual(planLongFarm(options), plan);
  assert.deepEqual(options.state, original);
});

test("rechecks a helper that becomes reachable after a later stage", () => {
  const plan = planLongFarm(settings({
    target: sketch("target", 20),
    hard: sketch("hard", 1, { attack: 1000, attackSpeed: 600, rewards: [{ statName: "attack", amount: 15 }] }),
    support: sketch("support", 9, { rewards: [{ statName: "maxHp", amount: 5000 }] }),
  }, { fundamentals: { maxVictories: 1, rewardDecay: 0 } }));
  assert.equal(plan.status, "found");
  assert.deepEqual(plan.stages.map(({ id }) => id), ["support", "hard"]);
});

test("uses only saved generators and carries battle earnings, balances and shop levels between stages", () => {
  const options = settings({
    target: sketch("target", 17),
    helper: sketch("helper", 1, { currencyRewards: [{ name: "Graphite", amount: 250 }] }),
  }, {
    fundamentals: { maxVictories: 1, rewardDecay: 0 }, playerStats: { ...playerStats, attack: 12.5 },
    graphitePlusUnlocked: true, waxGeneratorUnlocked: false, currencyGeneratorRates: { Wax: 1e8 },
    totalBattleEarnedCurrencies: { Graphite: 1000 }, totalEarnedCurrencies: { Graphite: 1e8 }, currencies: { Graphite: 0 },
    shopLevels: { attack: 1 },
    [STEAM_SHOP_CATALOG]: { attack: { id: "attack", statName: "attack", currency: "Graphite", baseCost: 100,
      costMultiplier: 2, perLevel: 0.25, maxLevel: 5 } },
  });
  const plan = planLongFarm({ ...options, waitSeconds: 3600 });
  assert.equal(plan.status, "found");
  assert.equal(plan.totalWins, 1);
  assert.equal(plan.waitSeconds, 3600);
  assert.equal(plan.beforeWait.winRate, 0);
  assert.equal(plan.forecast.winRate, 1);
  assert.deepEqual(plan.generatedCurrencies, { Graphite: 450 });
  assert.deepEqual(plan.purchases, [{ id: "attack", from: 1, to: 3 }]);
  assert.equal(plan.upgradesPurchased, 2);
  assert.equal(planLongFarm(options).status, "limited");
  assert.equal(planLongFarm({ ...options, waitSeconds: 3600, state: { ...options.state, graphitePlusUnlocked: false } }).status,
    "limited");
});

test("applies only the selected eligible new booster and reports rejected selections", () => {
  const options = settings({ target: sketch("target", 19), helper: sketch("helper", 1, {
    rewards: [{ statName: "attack", amount: 4 }],
  }) }, {
    sketchVictories: { helper: 1 }, boostedSketchIds: ["saved"], rewardBoosterUnlocked: true,
    fundamentals: { maxVictories: 2, rewardDecay: 0, rewardBoosterUses: 1, rewardBoosterRetroactive: 1, rewardBoosterEffect: 100 },
  });
  assert.equal(planLongFarm(options).status, "limited");
  const plan = planLongFarm({ ...options, boosterId: "helper" });
  assert.deepEqual(getLongFarmBoosterOptions(options.state, options.sketches, "target"), [{ id: "helper", name: "helper" }]);
  assert.deepEqual(getLongFarmBoosterOptions({ ...options.state, hiddenSketches: ["helper"] }, options.sketches, "target"), []);
  assert.equal(plan.status, "found");
  assert.equal(plan.boosterId, "helper");
  assert.equal(plan.totalWins, 1);
  for (const [boosterId, reason] of [["saved", "boosted_already_saved"], ["missing", "target_unknown"],
    ["target", "booster_target"], [10, "target_unknown"]]) {
    const rejected = planLongFarm({ ...options, boosterId });
    assert.equal(rejected.boosterReason, reason);
    assert.equal(rejected.boosterId, null);
    assert.equal(rejected.status, "limited");
  }
  const exhausted = planLongFarm({ ...options, boosterId: "helper",
    state: { ...options.state, fundamentals: { ...options.state.fundamentals, rewardBoosterUses: 0 } } });
  assert.equal(exhausted.boosterReason, "no_booster_uses");
});

test("stops a stage before a saved-board cull can remove the target", () => {
  const options = settings({ target: sketch("target", 20), helper: sketch("helper", 1, {
    rewards: [{ statName: "attack", amount: 8 }],
  }) }, { gameMode: "madman", sketchRunVictories: {}, playerStats: { ...playerStats, minDamage: 75, maxDamage: 125 } });
  const plan = planLongFarm(options);
  assert.equal(plan.status, "limited");
  assert.equal(plan.totalWins, 1);
  assert.equal(plan.stages[0].to, 1);
  assert.ok(plan.forecast.winRate > 0 && plan.forecast.winRateLower95 < 0.5);
  assert.equal(planLongFarm({ ...options, state: { ...options.state, gameMode: "standard" } }).status, "found");
});

test("models the saved eraser for fresh challenges and excludes stale Flow State and battle speedup", () => {
  const options = settings({ target: sketch("target", 20) });
  const state = { ...options.state, activeBattleSpeedupRemainingSeconds: 30,
    fundamentals: { ...options.state.fundamentals, battleSpeedupRate: 10 },
    combatState: { isFighting: true, isInFlowState: true, enemyId: "target" }, glossaryUnlocks: ["target"] };
  const assumptions = { flowStateActive: true, flowStateLevel: 80, flowStateKnownTargetIds: ["target"],
    battleSpeedup: { multiplier: 10, remainingSeconds: 30 } };
  const withoutEraser = planLongFarm({ ...options, state, assumptions });
  const erased = planLongFarm({ ...options, state: { ...state, erasedSketchIds: { 0: "target" } }, assumptions });
  assert.equal(withoutEraser.status, "limited");
  assert.equal(withoutEraser.baseline.winRate, 0);
  assert.equal(erased.status, "ready");
  assert.equal(erased.baseline.winRate, 1);
});

test("requires a trusted partial save and checks the target's Wilson lower bound", () => {
  const options = settings({ target: sketch("target", 10) }, { playerStats: { ...playerStats, minDamage: 75, maxDamage: 125 } });
  const plan = planLongFarm({ ...options, seed: "marginal-target" });
  assert.equal(plan.status, "limited");
  assert.ok(plan.forecast.winRate >= 0.5);
  assert.ok(plan.forecast.winRateLower95 < 0.5);
  assert.equal(planLongFarm({ ...options, state: { ...options.state, availableSketches: {} } }).reason, "target_off_board");
  const partial = planLongFarm({ ...options, state: { ...options.state, fundamentals: {} } });
  assert.equal(partial.reason, "victory_cap_missing");
  assert.equal(partial.forecast, null);
});

test("leaves enough trial budget for the final target forecast", () => {
  const unreachable = Object.fromEntries(Array.from({ length: 700 }, (_, index) => {
    const id = `unreachable_${index}`;
    return [id, sketch(id, 1000)];
  }));
  const plan = planLongFarm(settings({ target: sketch("target", 1000), ...unreachable }));
  assert.equal(plan.status, "limited");
  assert.equal(plan.reason, "search_budget");
  assert.ok(plan.combatTrials <= 10000);
  assert.equal(plan.forecast.trials, 96);
  assert.equal(plan.beforeWait.trials, 96);
  assert.equal(plan.totalWins, 0);
});
