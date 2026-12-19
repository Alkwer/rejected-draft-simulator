import assert from "node:assert/strict";
import test from "node:test";

import { buildSteamEnemy, enemyFromSketch } from "../src/combat/steam-encounter.js";
import { runMonteCarlo } from "../src/combat.js";
import { DEEP_FARM_SEARCH_TRIALS } from "../src/farm-route-check.js";
import { projectVictories } from "../src/route.js";
import { checkLongFarmRoute, freshFarmAssumptions, getLongFarmBoosterOptions, hasDeferredRunPotential, planLongFarm, visibleFarmSketchIds } from "../src/long-farm-plan.js";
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

test("deep check validates a reachable capped farm and a separate detrimental-reward route", () => {
  const helpers = Object.fromEntries(Array.from({ length: 12 }, (_, index) => {
    const id = `helper_${String(index).padStart(2, "0")}`;
    return [id, sketch(id, 1, { rewards: [{ statName: "attack", amount: 1 }] })];
  }));
  const options = settings({
    target: sketch("target", 10_000_000), ...helpers,
    harmful: sketch("harmful", 1, { rewards: [{ statName: "attackSpeed", amount: 1 }] }),
    hidden: sketch("hidden", 1, { rewards: [{ statName: "attack", amount: 10_000_000 }] }),
    unavailable: sketch("unavailable", 1, { rewards: [{ statName: "attack", amount: 10_000_000 }] }),
  }, {
    availableSketches: ["target", "hidden", "harmful", ...Object.keys(helpers)], hiddenSketches: ["hidden"],
    fundamentals: { maxVictories: 200, rewardDecay: 0 },
    graphitePlusUnlocked: true, totalBattleEarnedCurrencies: { Graphite: 1_000 },
    currencies: { Graphite: 0 }, shopLevels: { attack: 0 },
    [STEAM_SHOP_CATALOG]: { attack: { id: "attack", statName: "attack", currency: "Graphite", baseCost: 100,
      costMultiplier: 2, perLevel: 0.25, maxLevel: 1 } },
  });
  const stateBefore = { ...structuredClone(options.state),
    [STEAM_SHOP_CATALOG]: structuredClone(options.state[STEAM_SHOP_CATALOG]) };
  const check = checkLongFarmRoute({ ...options, waitSeconds: 3600 });
  assert.equal(check.status, "checked");
  assert.equal(check.targetWinObserved, false);
  const [farm, risky, best] = check.samples;
  assert.deepEqual(check.samples.map(({ kind, wins, trials }) => ({ kind, wins, trials })), [
    { kind: "farm", wins: 0, trials: 2048 }, { kind: "risky_rewards", wins: 0, trials: 2048 },
    { kind: "best_setup", wins: 0, trials: 4096 },
  ]);
  assert.deepEqual(farm.stages.map(stage => stage.id), Object.keys(helpers));
  assert.ok(farm.stages.every(stage => stage.from === 0 && stage.to === 200));
  // Generators produce while the helper fights run, so the farm pays for the upgrade without the wait.
  assert.equal(farm.waitSeconds, 0);
  assert.deepEqual(farm.purchaseSteps, [{ afterStage: 5, waited: 0, purchases: [{ id: "attack", from: 0, to: 1 }] }]);
  assert.deepEqual(farm.purchases, [{ id: "attack", from: 0, to: 1 }]);
  assert.deepEqual(risky.stages.slice(0, -1), farm.stages);
  assert.equal(risky.stages.at(-1).id, "harmful");
  assert.equal(risky.stages.at(-1).to, 200);
  assert.deepEqual(best.stages, farm.stages);
  assert.deepEqual(options.state, stateBefore);
});

test("planLongFarm credits generator income earned during a stage's fights", () => {
  const plan = (waxGeneratorUnlocked) => planLongFarm({
    sketches: {
      target: { id: "target", name: "target", rarity: "opus", stats: { maxHp: 30, attack: 0, attackSpeed: 10000 } },
      helper: { id: "helper", name: "helper", rarity: "rough", stats: { maxHp: 1, attack: 0, attackSpeed: 10000 },
        rewards: [], currencyRewards: [] },
    },
    targetId: "target", maxSeconds: 5, waitSeconds: 0,
    state: { saveProfile: "steam", playerStats: { ...playerStats, attack: 1, accuracy: 100 },
      availableSketches: ["target", "helper"], fundamentals: { maxVictories: 50, rewardDecay: 0 }, sketchVictories: {},
      waxGeneratorUnlocked, currencies: { Wax: 0 }, shopLevels: { training: 0 },
      [STEAM_SHOP_CATALOG]: { training: { id: "training", statName: "attack", currency: "Wax", baseCost: 10,
        maxLevel: 1, costMultiplier: 2, perLevel: 100 } } },
  });
  // The helper rewards nothing, so only the 0.5 Wax/s generator running during its fights pays for the upgrade.
  const funded = plan(true);
  assert.equal(funded.status, "found");
  assert.equal(funded.waitSeconds, 0);
  assert.deepEqual(funded.stages.map(stage => stage.id), ["helper"]);
  assert.deepEqual(funded.purchaseSteps, [{ afterStage: 1, waited: 0, purchases: [{ id: "training", from: 0, to: 1 }] }]);
  assert.equal(plan(false).status, "limited");
});

test("deep check can stop below cap to retain a guaranteed gold meditation", () => {
  const source = sketch("source", 1, { rewards: [{ statName: "attack", amount: 10 }] });
  source.stats.armor = 1;
  const result = checkLongFarmRoute({
    ...settings({ source, target: sketch("target", 26, { attack: 100, attackSpeed: 600 }) }, {
      playerStats: { ...playerStats, armor: 90, maxHp: 5 }, preBattleMeditationUnlocked: true,
      fundamentals: { maxVictories: 3, rewardDecay: 0 },
    }),
    maxSeconds: 6,
  });
  const [farm, best] = result.samples;
  assert.equal(farm.stages[0].to, 3);
  assert.equal(farm.wins, 0);
  assert.equal(best.meditation.id, "source");
  assert.equal(best.stages[0].to, 2);
  assert.equal(best.wins, 4096);
  assert.equal(result.targetWinObserved, true);
});

test("deep check follows lookahead progression and cannot cull the target to improve a forecast", () => {
  const options = settings({
    first: sketch("first", 1, { rewards: [{ statName: "attack", amount: 4 }] }),
    second: sketch("second", 1, { rewards: [{ statName: "attack", amount: 4 }] }),
    target: sketch("target", 19),
  }, { fundamentals: { maxVictories: 2, lookahead: 1 }, availableSketches: ["target", "second", "first"] });
  assert.deepEqual([...visibleFarmSketchIds(options.state, options.sketches)], ["first"]);
  const check = checkLongFarmRoute(options);
  assert.deepEqual(check.samples[0].stages.map(stage => stage.id), ["first", "second"]);
  assert.equal(check.samples[0].wins, 2048);

  const culled = checkLongFarmRoute(settings({
    target: sketch("target", 17), cannotCap: sketch("cannotCap", 1, { rewards: [{ statName: "attack", amount: 8 }] }),
  }, { gameMode: "madman", sketchRunVictories: {}, victoryLapActive: true }));
  assert.equal(culled.targetWinObserved, false);
  assert.ok(culled.samples.every(sample => sample.stages.length === 0 && sample.wins === 0));
});

test("deep check reserves full samples when reachable-route search hits its budget", () => {
  const helpers = Object.fromEntries(Array.from({ length: Math.ceil(DEEP_FARM_SEARCH_TRIALS / 32) + 2 }, (_, index) => {
    const id = `helper_${index}`;
    return [id, sketch(id, 1_000_000)];
  }));
  const check = checkLongFarmRoute(settings({ target: sketch("target", 10_000_000), ...helpers }));
  assert.equal(check.status, "incomplete");
  assert.equal(check.reason, "search_budget");
  assert.ok(check.combatTrials <= DEEP_FARM_SEARCH_TRIALS + 2048 + 4096 + 4 * 128);
  assert.deepEqual(check.samples.map(({ kind, trials, wins, stages }) => ({ kind, trials, wins, stages })), [
    { kind: "farm", trials: 2048, wins: 0, stages: [] },
    { kind: "best_setup", trials: 4096, wins: 0, stages: [] },
  ]);
});

function withUnwinnableGuards(options) {
  const guards = Object.fromEntries(Array.from({ length: 13 }, (_, i) => {
    const id = "guard" + i;
    return [id, sketch(id, 1_000_000)];
  }));
  const sketches = { ...guards, ...options.sketches };
  return { ...options, sketches, state: { currencies: {}, shopLevels: {}, ...options.state, availableSketches: Object.keys(sketches) } };
}

test("after a limited primary search, gold meditation can open the first helper win", () => {
  const helper = sketch("helper", 25, { attack: 100, attackSpeed: 600, rewards: [{ statName: "attack", amount: 100 }] });
  helper.stats.armor = 1;
  const options = withUnwinnableGuards({ ...settings({ helper, target: sketch("target", 150, { attack: 10000, attackSpeed: 3000 }) }, {
    playerStats: { ...playerStats, armor: 90, maxHp: 5 }, preBattleMeditationUnlocked: true,
    fundamentals: { maxVictories: 3, rewardDecay: 0 }, currencies: {}, shopLevels: {},
  }), maxSeconds: 6 });
  assert.equal(planLongFarm(options).reason, "search_budget");
  const result = checkLongFarmRoute(options);
  assert.equal(result.status, "checked");
  const best = result.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.equal(best.stages[0].opening.meditation.id, "helper");
  assert.equal(best.stages[0].wins, 1);
});

test("the extended check farms with an alternative initial cart that unlocks a helper", () => {
  const upgrade = (id, statName) => ({ id, statName, currency: "Graphite", baseCost: 100,
    costMultiplier: 2, perLevel: 2, maxLevel: 1 });
  const options = withUnwinnableGuards(settings({
    helper: sketch("helper", 25, { rewards: [{ statName: "attack", amount: 10 }] }), target: sketch("target", 50),
  }, { currencies: { Graphite: 100 }, shopLevels: {},
    playerStats: { ...playerStats, armor: 1 },
    [STEAM_SHOP_CATALOG]: { armor: upgrade("armor", "armor"), attack: upgrade("attack", "attack") } }));
  assert.equal(planLongFarm(options).reason, "search_budget");
  const check = checkLongFarmRoute(options);
  const best = check.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.deepEqual(best.purchaseSteps[0], { afterStage: 0, waited: 0, purchases: [{ id: "attack", from: 0, to: 1 }] });
  assert.equal(best.stages[0].id, "helper");
});

test("a failed target route offers one visible new glossary win on the saved build", () => {
  const sketches = Object.fromEntries(["known", "hidden", "maxed", "target", "twig", "later"]
    .map(id => [id, sketch(id, id === "target" ? 1e6 : 1)]));
  const options = settings(sketches, { redrawCount: 1337, guaranteedSketchIds: ["target"], glossaryUnlocks: ["known"],
    hiddenSketches: ["hidden"], sketchVictories: { maxed: 2 },
    availableSketches: Object.keys(sketches).reverse(), fundamentals: { maxVictories: 2, lookahead: 2 } });
  const plan = planLongFarm(options);
  assert.equal(plan.reason, "no_reachable_checkpoint");
  assert.equal(plan.targetWinObserved, false);
  assert.deepEqual(plan.glossaryOpportunity, { id: "twig", name: "twig", wins: 16, trials: 16 });
  for (const glossaryUnlocks of [["known", "twig"], undefined]) {
    assert.equal(planLongFarm({ ...options, state: { ...options.state, glossaryUnlocks } }).glossaryOpportunity, undefined);
  }
});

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
  assert.equal(plan.totalWins, 2250);
  assert.equal(plan.stages.length, 12);
  assert.deepEqual(plan.stages[0], { id: "helper_00", name: "helper_00", from: 100, to: 200, wins: 100,
    winRate: 1, openingWinRate: 1, midWinRate: 1, endWinRate: 1 });
  assert.ok(plan.stages.slice(0, -1).every(({ id, to }) => Object.hasOwn(helpers, id) && to === 200));
  assert.equal(plan.stages.at(-1).to, 150);
  assert.deepEqual(planLongFarm(options), plan);
  assert.deepEqual(options.state, original);
});

test("shortens a capped final stage to the first win that meets the goal", () => {
  const options = settings({ target: sketch("target", 30, { attackSpeed: 10000 }),
    helper: sketch("helper", 1, { attack: 80, attackSpeed: 700, rewards: [{ statName: "attack", amount: 100 }] }),
  }, { fundamentals: { maxVictories: 250, rewardDecay: 0 }, playerStats: { ...playerStats, attack: 1, accuracy: 100 } });
  const plan = planLongFarm({ ...options, maxSeconds: 5 });
  assert.equal(plan.status, "found");
  assert.equal(plan.totalWins, 1);
  assert.equal(plan.stages.at(-1).wins, 1);
  assert.equal(plan.forecast.wins, 96);
});

test("checks short prefixes even when a helper has rewards with mixed signs", () => {
  const options = settings({ target: sketch("target", 26, { attackSpeed: 10000 }),
    helper: sketch("helper", 1, { rewards: [{ statName: "attack", amount: 4 }, { statName: "maxHp", amount: -0.1 }] }),
  }, { fundamentals: { maxVictories: 250, rewardDecay: 0 }, playerStats: { ...playerStats, attack: 1, accuracy: 100 } });
  const plan = planLongFarm({ ...options, maxSeconds: 5 });
  assert.equal(plan.status, "found");
  assert.equal(plan.totalWins, 2);
  assert.equal(plan.forecast.wins, 96);
});

test("finds a winning prefix when the final reward would make the target unwinnable", () => {
  const plan = planLongFarm(settings({
    target: sketch("target", 20, { attack: 50, attackSpeed: 600 }),
    helper: sketch("helper", 5, { rewards: [{ statName: "attack", amount: 15 }, { statName: "maxHp", amount: -30 }] }),
  }));
  assert.equal(plan.status, "found");
  assert.equal(plan.baseline.winRate, 0);
  assert.equal(plan.totalWins, 1);
  assert.equal(plan.stages[0].to, 1);
  assert.equal(plan.forecast.winRate, 1);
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

test("a gold meditation can open a helper that failed the initial board screen", () => {
  const helper = sketch("helper", 25, { attack: 100, attackSpeed: 600, rewards: [{ statName: "attack", amount: 100 }] });
  helper.stats.armor = 1;
  const options = settings({ helper, target: sketch("target", 150, { attack: 10000, attackSpeed: 3000 }) }, {
    playerStats: { ...playerStats, armor: 90, maxHp: 5 }, preBattleMeditationUnlocked: true,
    fundamentals: { maxVictories: 3, rewardDecay: 0 },
  });
  const plan = planLongFarm({ ...options, maxSeconds: 6 });
  assert.equal(plan.status, "found");
  assert.equal(plan.stages[0].opening.meditation.id, "helper");
  assert.deepEqual(plan.stages[0].opening.meditation.stats, ["armor"]);
  assert.ok(plan.stages[0].opening.seconds > 0);
  assert.equal(plan.stages[0].wins, 1);
  assert.ok(plan.stages[0].opening.afterFirstWinRate >= 0.25);
  assert.equal(plan.baseline.wins, 0);
  assert.ok(plan.forecast.winRateLower95 >= plan.requestedTargetWinRate);
  assert.ok(plan.combatTrials <= 10000);
  assert.equal(options.state.activeMeditationBuffs, undefined);
  assert.equal(planLongFarm({ ...options, maxSeconds: 6, state: { ...options.state, preBattleMeditationUnlocked: false } }).status, "limited");
  const direct = planLongFarm({ ...options, maxSeconds: 6,
    sketches: { ...options.sketches, target: sketch("target", 25, { attack: 100, attackSpeed: 600 }) } });
  assert.equal(direct.status, "found");
  assert.equal(direct.finalMeditation.id, "helper");
  assert.equal(direct.totalWins, 0);
  assert.deepEqual(direct.stages, []);
});

test("checks the target after a rare first win even when the helper remains difficult", () => {
  const playerStats = { maxHp: 50, attack: 10, attackSpeed: 1000, minDamage: 90, maxDamage: 110,
    critChance: 10, critDmg: 180, accuracy: 90 };
  const options = settings({
    helper: { ...sketch("helper", 19.5, { attack: 1000, attackSpeed: 1400,
      rewards: [{ statName: "armor", amount: 70 }] }),
    stats: { maxHp: 19.5, attack: 1000, attackSpeed: 1400, critDmg: 150 } },
    target: sketch("target", 15, { attack: 55, attackSpeed: 800 }),
  }, { playerStats, battleStats: { critDmg: 30 }, preBattleMeditationUnlocked: false });
  const plan = planLongFarm({ ...options, seed: "rare", maxSeconds: 5 });
  assert.equal(plan.status, "found");
  assert.equal(plan.baseline.winRate, 0);
  assert.equal(plan.forecast.winRate, 1);
  assert.equal(plan.totalWins, 1);
  const [stage] = plan.stages;
  assert.equal(stage.id, "helper");
  assert.ok(stage.opening.winRate > 0 && stage.opening.winRate < 0.15);
  assert.ok(stage.opening.afterFirstWinRate < plan.minHelperWinRate);
  assert.ok(stage.opening.seconds > 0);
  const crowded = withUnwinnableGuards({ ...options, seed: "rare", maxSeconds: 5 });
  assert.equal(planLongFarm(crowded).reason, "search_budget");
  const best = checkLongFarmRoute(crowded).samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.equal(best.stages[0].id, "helper");
  assert.equal(best.stages[0].wins, 1);
  assert.equal(best.stages[0].opening.meditation, null);
});

test("retains a stat-only farm when the save has a very large historical currency total", () => {
  const options = settings({ helper: sketch("helper", 5, { rewards: [{ statName: "attack", amount: 10 }] }),
    target: sketch("target", 15) });
  const baseline = planLongFarm(options);
  const withLargeAmount = planLongFarm({ ...options, state: {
    ...options.state, totalBattleEarnedCurrencies: { Photon: "1e400" },
  } });
  assert.equal(baseline.status, "found");
  assert.deepEqual(withLargeAmount, baseline);
  const activeGenerator = planLongFarm({ ...options, waitSeconds: 30, state: {
    ...options.state, photonOverdriveUnlocked: true, totalBattleEarnedCurrencies: { Photon: "1e400" },
  } });
  assert.equal(activeGenerator.status, "found");
  assert.equal(activeGenerator.waitReason, undefined);
  assert.deepEqual(activeGenerator.stages, baseline.stages);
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

test("projects a whole Victory Lap payout before checking whether the target remains", () => {
  const options = settings({ target: sketch("target", 17), helper: sketch("helper", 1, {
    rewards: [{ statName: "attack", amount: 8 }],
  }) }, { gameMode: "madman", sketchRunVictories: {}, victoryLapActive: true });

  const culled = planLongFarm(options);
  assert.equal(culled.status, "limited");
  assert.equal(culled.totalWins, 0);
  assert.deepEqual(culled.stages, []);

  const safe = planLongFarm({
    ...options, state: { ...options.state, fundamentals: { maxVictories: 3, rewardDecay: 0 } },
  });
  assert.equal(safe.status, "found");
  assert.equal(safe.totalWins, 2);
  assert.deepEqual(safe.stages.map(({ from, to, wins }) => ({ from, to, wins })), [{ from: 0, to: 2, wins: 2 }]);
  assert.equal(safe.forecast.winRate, 1);
});

test("applies the sampled Overkill credits up to the helper's cap", () => {
  const options = settings({ target: sketch("target", 40), helper: sketch("helper", 1, {
    rewards: [{ statName: "attack", amount: 8 }],
  }) }, { fundamentals: { maxVictories: 4, rewardDecay: 0, overkillMultiplier: 1 } });
  const plan = planLongFarm(options);
  assert.equal(plan.status, "found");
  assert.equal(plan.totalWins, 4);
  assert.deepEqual(plan.stages.map(({ from, to, wins }) => ({ from, to, wins })), [{ from: 0, to: 4, wins: 4 }]);
  assert.equal(plan.forecast.winRate, 1);
});

test("uses the first-clear currency perk once for all credits from a Victory Lap win", () => {
  const options = settings({ target: sketch("target", 17), helper: sketch("helper", 1, {
    currencyRewards: [{ name: "Graphite", amount: 10 }],
  }) }, {
    victoryLapActive: true, currencies: { Graphite: 0 }, shopLevels: { attack: 0 },
    multiverse: { firstClearPerkIds: ["first-ten-wins-currency"] }, currentUniverseBoostedCurrencyWins: 9,
    [STEAM_SHOP_CATALOG]: { attack: { id: "attack", statName: "attack", currency: "Graphite", baseCost: 150,
      costMultiplier: 2, perLevel: 1, maxLevel: 1 } },
  });
  const plan = planLongFarm(options);
  assert.equal(plan.status, "found");
  assert.equal(plan.totalWins, 2);
  assert.deepEqual(plan.purchases, [{ id: "attack", from: 0, to: 1 }]);
});

test("does not depend on a low Overkill payout when a higher payout could cull the target", () => {
  const options = settings({ target: sketch("target", 17), helper: sketch("helper", 1, {
    rewards: [{ statName: "attack", amount: 8 }],
  }) }, {
    gameMode: "madman", sketchRunVictories: {},
    playerStats: { ...playerStats, minDamage: 100, maxDamage: 125 },
    fundamentals: { maxVictories: 2, rewardDecay: 0, overkillMultiplier: 0.1 },
  });
  const plan = planLongFarm(options);
  assert.equal(plan.status, "limited");
  assert.equal(plan.totalWins, 0);
  assert.deepEqual(plan.stages, []);

  const targetAlreadyWon = planLongFarm({
    ...options, state: { ...options.state, sketchVictories: { target: 1 }, sketchRunVictories: { target: 1 } },
  });
  assert.equal(targetAlreadyWon.status, "found");
  assert.equal(targetAlreadyWon.forecast.winRate, 1);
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

test("long farming continues when the seeded Madman cull removes a different sketch", () => {
  const options = settings({ helper: sketch("helper", 8, { rewards: [{ statName: "attack", amount: 6 }] }),
    target: sketch("target", 22), junk: sketch("junk", 100000) }, {
    gameMode: "madman", sketchRemovalSeed: 0, sketchRunVictories: {},
    fundamentals: { maxVictories: 2, rewardDecay: 0, overkillMultiplier: 1 },
  });
  for (const [availableSketches, removed, expected] of [
    [["helper", "target", "junk"], "junk", "found"], [["helper", "junk", "target"], "target", "limited"],
  ]) {
    const state = { ...options.state, availableSketches };
    const projected = projectVictories({ state, baseStats: playerStats, sketches: options.sketches,
      ids: ["helper", "helper"], requireAvailability: true });
    assert.deepEqual(projected.lastReward.availabilityChanges, [{ id: removed, retired: false }]);
    const plan = planLongFarm({ ...options, state });
    assert.equal(plan.status, expected);
    if (expected === "found") {
      assert.equal(plan.totalWins, 2);
      assert.equal(plan.forecast.winRate, 1);
    }
  }
});

test("refines a helper whose initial sample falls between 15% and 25%", () => {
  const playerStats = { maxHp: 50, attack: 10, attackSpeed: 1000, minDamage: 90, maxDamage: 110,
    critChance: 20, critDmg: 180, accuracy: 90 };
  const options = settings({
    helper: { ...sketch("helper", 17, { rewards: [{ statName: "armor", amount: 70 }] }),
      stats: { maxHp: 17, attack: 1000, attackSpeed: 1400, critDmg: 150 } },
    target: sketch("target", 15, { attack: 55, attackSpeed: 800 }),
  }, { playerStats, battleStats: { critDmg: 30 }, preBattleMeditationUnlocked: false });
  const assumptions = freshFarmAssumptions(options.state);
  const helper = buildSteamEnemy(enemyFromSketch(options.sketches.helper), assumptions.steam);
  const probe = runMonteCarlo({ player: playerStats, enemy: helper, assumptions, trials: 16,
    maxSeconds: 5, seed: "gap13:long-farm:helper" });
  assert.equal(probe.wins, 3);
  const plan = planLongFarm({ ...options, maxSeconds: 5, seed: "gap13" });
  assert.equal(plan.status, "found");
  assert.equal(plan.totalWins, 1);
  assert.equal(plan.forecast.winRate, 1);
  assert.equal(plan.stages[0].opening.trials, 512);
  assert.ok(plan.stages[0].opening.winRate > 0.15 && plan.stages[0].opening.winRate < 0.25);
});

test("deep check unlocks affordable run tools mid-route and applies auto-tools", () => {
  const starter = sketch("starter", 1, {
    currencyRewards: [{ name: "Coffee", amount: 5e12 }, { name: "Spray", amount: 10 }],
  });
  const helper = sketch("helper", 30, { attack: 0, attackSpeed: 3000, rewards: [{ statName: "attack", amount: 8 }] });
  helper.stats.armor = 1;
  const options = settings({
    starter,
    helper,
    target: sketch("target", 40, { attack: 100, attackSpeed: 600 }),
  }, {
    playerStats: { ...playerStats, armor: 90, maxHp: 5 },
    battleStats: { maxHp: 5, attack: 10, armor: 90 },
    currencies: { Coffee: 0, Spray: 0 },
    shopLevels: {},
    preBattleMeditationUnlocked: false,
    rewardBoosterUnlocked: false,
    preciseEraserUnlocked: false,
    persistentToolUnlocks: ["PRE_BATTLE_MEDITATION", "REWARD_BOOSTER", "PRECISE_ERASER"],
    autoBoosterSketches: ["helper"],
    autoEraserSketches: ["helper"],
    boostedSketchIds: [],
    erasedSketchIds: [],
    fundamentals: { maxVictories: 2, rewardDecay: 0, rewardBoosterEffect: 100, rewardBoosterUses: 0, preciseEraserUses: 0 },
  });
  const before = structuredClone(options.state);
  const check = checkLongFarmRoute({ ...options, maxSeconds: 2.5 });
  assert.equal(check.targetWinObserved, true);
  assert.deepEqual(check.assumedTools.unlocked.map(item => item.id), ["REWARD_BOOSTER", "PRE_BATTLE_MEDITATION", "PRECISE_ERASER"]);
  assert.deepEqual(check.assumedTools.erased.map(item => item.id), ["helper"]);
  assert.deepEqual(check.assumedTools.boosted.map(item => item.id), ["helper"]);
  const best = check.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.equal(best.meditation.id, "helper");
  assert.deepEqual(best.boosterIds, ["helper"]);
  assert.deepEqual(best.erasedIds, ["helper"]);
  assert.deepEqual(best.unlockedTools.map(item => item.id), ["REWARD_BOOSTER", "PRE_BATTLE_MEDITATION", "PRECISE_ERASER"]);
  assert.deepEqual(options.state, before);
});

test("deep check credits 2 + extra victories per fight after a route buys Victory Lap", () => {
  const options = settings({
    starter: sketch("starter", 1, { currencyRewards: [{ name: "Ink", amount: 1e12 }] }),
    grind: sketch("grind", 15, { rewards: [{ statName: "attack", amount: 1 }] }),
    target: sketch("target", 2000, { attack: 100, attackSpeed: 3000 }),
  }, {
    currencies: { Ink: 0 }, shopLevels: {}, victoryLapUnlocked: false, victoryLapActive: false,
    persistentToolUnlocks: ["VICTORY_LAP"],
    fundamentals: { maxVictories: 1000, rewardDecay: 0, extraVictoriesPerWin: 1 },
  });
  const check = checkLongFarmRoute({ ...options, maxSeconds: 2.5 });
  assert.deepEqual(check.assumedTools.unlocked.map(item => item.id), ["VICTORY_LAP"]);
  const best = check.samples.find(sample => sample.kind === "best_setup");
  // The first stage pays for Victory Lap; a 250-fight stage then credits 3 victories per fight.
  assert.deepEqual(best.stages.slice(0, 2).map(stage => [stage.id, stage.from, stage.to]), [["starter", 0, 250], ["grind", 0, 750]]);
});

test("deep check only unlocks Photon and Spray generators when their discounted currency cost is reached", () => {
  const unbeatable = sketch("unbeatable", 1e12, { currencyRewards: [{ name: "Photon", amount: 100 }] });
  const target = sketch("target", 30, { attack: 100, attackSpeed: 3000 });
  const baseState = {
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
    currencies: { Acrylic: 1e16, Photon: 0 },
    totalBattleEarnedCurrencies: { Acrylic: 1e14, Photon: 0 },
    shopLevels: { upgrade_attack_photon: 0 },
    [STEAM_SHOP_CATALOG]: {
      upgrade_attack_photon: {
        id: "upgrade_attack_photon", statName: "attack", currency: "Photon",
        baseCost: 500, costMultiplier: 2, perLevel: 1, maxLevel: 1,
      },
    },
    sprayGeneratorUnlocked: false,
    photonGeneratorUnlocked: false,
    persistentToolUnlocks: ["SPRAY_GENERATOR", "PHOTON_GENERATOR"],
    fundamentals: { maxVictories: 1, rewardDecay: 0, acrylicUpgradeCost: 40, photonUpgradeCost: 15 },
  };

  // Without a beatable Photon source, persistentToolUnlocks must NOT unlock Photon or Spray Generator.
  const locked = checkLongFarmRoute({
    ...settings({ unbeatable, target }, baseState),
    waitSeconds: 3600,
    maxSeconds: 2.5,
  });
  assert.equal(locked.targetWinObserved, false);
  assert.equal(locked.assumedTools, undefined);
  assert.ok(locked.samples.every(sample => !sample.unlockedTools?.length));

  // Just below discounted Photon Generator cost (200 * 0.85 = 170): still locked.
  const almost = checkLongFarmRoute({
    ...settings({
      almost_photon: sketch("almost_photon", 1, { currencyRewards: [{ name: "Photon", amount: 169 }] }),
      target,
    }, baseState),
    waitSeconds: 3600,
    maxSeconds: 2.5,
  });
  assert.equal(almost.targetWinObserved, false);
  assert.equal(almost.assumedTools, undefined);

  // At exact discounted cost (170 Photon): unlocks Photon Generator mid-route, generates Photon during wait, and wins.
  const unlocked = checkLongFarmRoute({
    ...settings({
      photon_source: sketch("photon_source", 1, { currencyRewards: [{ name: "Photon", amount: 170 }] }),
      target,
    }, baseState),
    waitSeconds: 3600,
    maxSeconds: 2.5,
  });
  assert.equal(unlocked.targetWinObserved, true);
  assert.deepEqual(unlocked.assumedTools.unlocked.map(item => item.id), ["PHOTON_GENERATOR"]);
  const best = unlocked.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.equal(best.waitSeconds, 3600);
  assert.deepEqual(best.unlockedTools.map(item => item.id), ["PHOTON_GENERATOR"]);
  assert.deepEqual(best.purchases, [{ id: "upgrade_attack_photon", from: 0, to: 1 }]);
});

test("deep check preserves a winning route that skips optional paid tool purchases", () => {
  const target = sketch("target", 30, { attack: 100, attackSpeed: 3000 });
  const sharedState = {
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
    shopLevels: { upgrade_atk_graphite: 0 },
    [STEAM_SHOP_CATALOG]: {
      upgrade_atk_graphite: {
        id: "upgrade_atk_graphite", statName: "attack", currency: "Graphite",
        baseCost: 1e6, costMultiplier: 2, perLevel: 1, maxLevel: 1,
      },
    },
    charcoalOverdriveUnlocked: false,
    fundamentals: { maxVictories: 1, rewardDecay: 0 },
  };

  // Starting balance shares 1e6 Graphite between Charcoal Overdrive and the winning attack upgrade.
  const fromBalance = checkLongFarmRoute({
    ...settings({ target }, { ...sharedState, currencies: { Graphite: 1e6 } }),
    maxSeconds: 2.5,
  });
  assert.equal(fromBalance.targetWinObserved, true);
  const balanceBest = fromBalance.samples.find(sample => sample.kind === "best_setup");
  assert.equal(balanceBest.wins, 4096);
  assert.equal(balanceBest.unlockedTools, undefined);
  assert.deepEqual(balanceBest.purchases, [{ id: "upgrade_atk_graphite", from: 0, to: 1 }]);

  // Mid-route earned 1e6 Graphite also preserves the no-tool-purchase upgrade route.
  const starter = sketch("starter", 1, { currencyRewards: [{ name: "Graphite", amount: 1e6 }] });
  const fromStage = checkLongFarmRoute({
    ...settings({ starter, target }, { ...sharedState, currencies: { Graphite: 0 } }),
    maxSeconds: 2.5,
  });
  assert.equal(fromStage.targetWinObserved, true);
  const stageBest = fromStage.samples.find(sample => sample.kind === "best_setup");
  assert.equal(stageBest.wins, 4096);
  assert.equal(stageBest.unlockedTools, undefined);
  assert.deepEqual(stageBest.purchases, [{ id: "upgrade_atk_graphite", from: 0, to: 1 }]);
});

test("deep check continues farming after generator upgrades and can use saved time skips", () => {
  const starter = sketch("starter", 1, { currencyRewards: [{ name: "Graphite", amount: 2000 }] });
  const heavy = sketch("heavy", 25, { rewards: [{ statName: "attack", amount: 12 }] });
  heavy.stats.armor = 1;
  const options = settings({
    starter,
    heavy,
    target: sketch("target", 70, { attack: 100, attackSpeed: 600 }),
  }, {
    playerStats: { ...playerStats, armor: 90, maxHp: 5 },
    battleStats: { maxHp: 5, attack: 10, armor: 90 },
    preBattleMeditationUnlocked: true,
    graphitePlusUnlocked: true,
    timeSkipCharges: 2,
    fundamentals: { maxVictories: 2, rewardDecay: 0, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30 },
    currencies: { Graphite: 0 },
    totalBattleEarnedCurrencies: { Graphite: 0 },
    shopLevels: { attack: 0 },
    [STEAM_SHOP_CATALOG]: {
      attack: { id: "attack", statName: "attack", currency: "Graphite", baseCost: 5600, costMultiplier: 10, perLevel: 1.0, maxLevel: 1 },
    },
  });
  const check = checkLongFarmRoute({ ...options, waitSeconds: 3600, maxSeconds: 2.5 });
  assert.equal(check.targetWinObserved, true);
  const best = check.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.ok(best.stages.some(stage => stage.id === "heavy"));
  assert.equal(best.meditation.id, "heavy");
  assert.equal(best.timeSkipsUsed, 2);
  assert.equal(best.timeSkipSeconds, 3600);
});

test("deep check extends the fight horizon to 1800 s when long target fights time out", () => {
  const slowTarget = sketch("target", 5000, { attack: 0, attackSpeed: 10000 });
  const options = settings({ target: slowTarget }, {
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    fundamentals: { maxVictories: 2, rewardDecay: 0 },
  });
  const extended = checkLongFarmRoute({ ...options, maxSeconds: 300 });
  assert.equal(extended.targetWinObserved, true);
  const best = extended.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.equal(best.maxSeconds, 1800);
  assert.equal(best.horizonExtended, true);

  const shortLimit = checkLongFarmRoute({ ...options, maxSeconds: 5 });
  assert.equal(shortLimit.targetWinObserved, false);
  assert.equal(shortLimit.samples.find(sample => sample.kind === "best_setup").maxSeconds, 5);
});

test("planLongFarm enforces lookahead for both helpers and target visibility", () => {
  const first = sketch("first", 1, { rewards: [{ statName: "attack", amount: 5 }] });
  const second = sketch("second", 1, { rewards: [{ statName: "attack", amount: 100 }] });
  const target = sketch("target", 10);
  const blocked = planLongFarm(settings({ first: sketch("first", 1e6), second, target }, {
    fundamentals: { maxVictories: 2, rewardDecay: 0, lookahead: 1 },
    availableSketches: ["target", "second", "first"],
  }));
  assert.equal(blocked.status, "limited");
  assert.equal(blocked.reason, "target_outside_lookahead");
  assert.equal(blocked.stages.length, 0);

  const unlocked = planLongFarm(settings({ first, second, target }, {
    fundamentals: { maxVictories: 2, rewardDecay: 0, lookahead: 1 },
    availableSketches: ["target", "second", "first"],
  }));
  assert.equal(unlocked.status, "found");
  assert.deepEqual(unlocked.stages.map(stage => stage.id), ["first", "second"]);
});

test("deep check saves shared currency across helper stages to unlock a deferred run tool", () => {
  const first = sketch("first", 1, { currencyRewards: [{ name: "Spray", amount: 5 }] });
  const second = sketch("second", 1, { currencyRewards: [{ name: "Spray", amount: 5 }] });
  second.stats.armor = 1;
  const target = sketch("target", 20, { attack: 100, attackSpeed: 600 });
  const options = settings({ first, second, target }, {
    playerStats: { ...playerStats, armor: 90, maxHp: 5 },
    battleStats: { maxHp: 5, attack: 10, armor: 90 },
    currencies: { Spray: 0 },
    shopLevels: { spray_hp: 0 },
    [STEAM_SHOP_CATALOG]: {
      spray_hp: { id: "spray_hp", statName: "maxHp", currency: "Spray", baseCost: 5, costMultiplier: 2, perLevel: 0.01, maxLevel: 5 },
    },
    preBattleMeditationUnlocked: false,
    fundamentals: { maxVictories: 2, rewardDecay: 0 },
  });
  const check = checkLongFarmRoute({ ...options, maxSeconds: 6 });
  assert.equal(check.targetWinObserved, true);
  const best = check.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.deepEqual(best.unlockedTools.map(item => item.id), ["PRE_BATTLE_MEDITATION"]);
  assert.equal(best.meditation.id, "second");
});

test("saved time skips remain available when waitSeconds is zero", () => {
  const options = settings({ target: sketch("target", 30, { attack: 100, attackSpeed: 3000 }) }, {
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
    graphitePlusUnlocked: true,
    timeSkipCharges: 2,
    currencies: { Graphite: 0 },
    totalBattleEarnedCurrencies: { Graphite: 5000 },
    shopLevels: { attack: 0 },
    [STEAM_SHOP_CATALOG]: {
      attack: { id: "attack", statName: "attack", currency: "Graphite", baseCost: 1500, costMultiplier: 10, perLevel: 1, maxLevel: 1 },
    },
    fundamentals: { maxVictories: 2, rewardDecay: 0, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30 },
  });
  assert.equal(hasDeferredRunPotential(options.state, options.sketches, "target", { waitSeconds: 0 }), true);
  const check = checkLongFarmRoute({ ...options, waitSeconds: 0, maxSeconds: 2.5 });
  assert.equal(check.targetWinObserved, true);
  const best = check.samples.find(sample => sample.kind === "best_setup");
  assert.equal(best.wins, 4096);
  assert.equal(best.timeSkipsUsed, 2);
  assert.equal(best.timeSkipSeconds, 3600);
});

test("deep checks use Steam's Temporal Skip defaults and refill charges during the wait", () => {
  const options = (state) => settings({ target: sketch("target", 30, { attack: 100, attackSpeed: 3000 }) }, {
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
    graphitePlusUnlocked: true,
    currencies: { Graphite: 0 },
    totalBattleEarnedCurrencies: { Graphite: 5000 },
    shopLevels: { attack: 0 },
    [STEAM_SHOP_CATALOG]: {
      attack: { id: "attack", statName: "attack", currency: "Graphite", baseCost: 1500, costMultiplier: 10, perLevel: 1, maxLevel: 1 },
    },
    ...state,
  });
  const best = (state, waitSeconds) => checkLongFarmRoute({ ...options(state), waitSeconds, maxSeconds: 2.5 })
    .samples.find(sample => sample.kind === "best_setup");

  // Steam grants 30 minutes per charge when the save omits the duration.
  const defaults = best({ timeSkipCharges: 2, fundamentals: { maxVictories: 2, rewardDecay: 0, timeSkipsUnlocked: 1 } }, 0);
  assert.equal(defaults.timeSkipsUsed, 2);
  assert.equal(defaults.timeSkipSeconds, 3600);

  // 1.9 charges with a one-hour recharge become two whole charges after a 6-minute wait.
  // One charge alone cannot fund the upgrade, so the route without a wait skips none.
  const fundamentals = { maxVictories: 2, rewardDecay: 0, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 1 };
  const refilled = best({ timeSkipCharges: 1.9, fundamentals }, 360);
  assert.equal(refilled.timeSkipsUsed, 2);
  assert.equal(refilled.timeSkipSeconds, 3600);
  assert.equal(best({ timeSkipCharges: 1.9, fundamentals }, 0).timeSkipsUsed ?? 0, 0);
});
