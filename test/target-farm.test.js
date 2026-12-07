import assert from "node:assert/strict";
import test from "node:test";
import { createRunRecommendation } from "../src/cli-convenience.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { projectVictories } from "../src/route.js";
import { runMonteCarlo } from "../src/combat.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { rankTargetFarms } from "../src/target-farm.js";
import { describeTargetFarm } from "../web/target-farm-summary.js";

const player = { maxHp: 100, attack: 1, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 };
const boss = { id: "boss", name: "Boss", stats: { maxHp: 30, attack: 0, attackSpeed: 10000 } };
const walletUpgrade = { id: "training", statName: "attack", currency: "Wax", baseCost: 10, maxLevel: 1, costMultiplier: 2, perLevel: 100 };
function analyze(rows, { state = {}, shop = {}, target = boss, useSteamCombat = false } = {}) {
  const sketches = { boss: target };
  const targets = rows.map(({ id, stats, rewards = [], currencyRewards = [], ...fight }) => {
    sketches[id] = { id, name: id, rarity: "rough", stats, rewards, currencyRewards };
    return { id, winRate: 1, avgSeconds: 5, trials: 100, ...fight };
  });
  const saved = { saveProfile: "steam", playerStats: player, availableSketches: Object.keys(sketches),
    fundamentals: { rewardDecay: 0 }, shopLevels: {}, currencies: {}, [STEAM_SHOP_CATALOG]: shop, ...state };
  const assumptions = useSteamCombat ? combatAssumptionsFromSave(saved) : undefined;
  for (const row of targets) {
    const stats = sketches[row.id].stats;
    if (stats) Object.assign(row, runMonteCarlo({ player, enemy: { ...stats, id: row.id }, seed: `paired:${row.id}`,
      trials: row.trials, maxSeconds: 5, assumptions }));
  }
  return createRunRecommendation({ targetId: "boss", currentRun: { targets },
    rewardContext: { sketches, baseStats: player, state: saved },
    targetFarmOptions: { seed: "paired:boss", boardSeed: "paired", trials: 32, maxSeconds: 5, assumptions } });
}
const damage = [{ statName: "attack", amount: 100 }];
const cash = [{ name: "Wax", amount: 3 }];

test("the saved reward cap stops target farming even with a profitable helper or purchase", () => {
  const helpers = [{ id: "helper", rewards: damage }];
  const state = { fundamentals: { maxVictories: 200 }, sketchRunVictories: { boss: 1 } };
  assert.equal(analyze(helpers, { state: { ...state, sketchVictories: { boss: 199 } } }).action, "finish_first");
  for (const victories of [200, 201]) {
    const result = analyze(helpers, { state: { ...state, sketchVictories: { boss: victories }, currencies: { Wax: 10 } },
      shop: { training: walletUpgrade } });
    assert.equal(result.action, "target_complete");
    assert.equal(result.targetId, "boss");
    assert.equal(result.victoryLimit, 200);
    assert.equal(result.farm, undefined);
    assert.equal(result.batch, undefined);
  }
});

test("recommends stopping as soon as a short farm reaches the best target odds", () => {
  const result = analyze([{ id: "helper", rewards: [{ statName: "attack", amount: 2.5 }] }]);
  assert.equal(result.farm.best.wins, 3);
  assert.equal(result.farm.best.seconds, 15);
  assert.equal(result.farm.best.afterWinRate, 1);
  assert.equal(result.farm.best.pointsPerMinute, 400);
});

test("reports the shop cost limit alongside short farm estimates for a large wallet", () => {
  const upgrade = { ...walletUpgrade, currency: "Photon", baseCost: 1e300, maxLevel: 3,
    costMultiplier: 1e10, perLevel: 1 };
  const { farm } = analyze([{ id: "helper", rewards: damage }], {
    state: { currencies: { Photon: "1e400" } }, shop: { training: upgrade },
  });
  assert.equal(farm.shopCoverage, "cost_range");
  assert.deepEqual(farm.rankedHelperIds, ["helper"]);
  assert.equal(farm.best.afterWinRate, 1);
});

test("compares short farm lengths against an exhaustive target-odds oracle", () => {
  const helper = { id: "helper", rarity: "rough", stats: { ...player, attack: 0, maxHp: 1 },
    rewards: [{ statName: "attack", amount: 1 }] };
  const target = { ...boss, stats: { ...boss.stats, maxHp: 32 } };
  const state = { saveProfile: "steam", playerStats: player, availableSketches: ["helper", "boss"],
    sketchVictories: {}, fundamentals: { maxVictories: 250, rewardDecay: 0 } };
  const assumptions = combatAssumptionsFromSave(state);
  const all = Array.from({ length: 25 }, (_, i) => {
    const wins = i + 1;
    const projected = projectVictories({ state, baseStats: player, sketches: { helper, boss: target }, ids: Array(wins).fill("helper") });
    const sample = runMonteCarlo({ player: projected.stats, enemy: { ...target.stats, id: "boss" }, assumptions,
      trials: 32, seed: "paired:boss", maxSeconds: 5 });
    return { wins, gainPerSecond: sample.winRate / wins };
  });
  const expected = all.sort((a, b) => b.gainPerSecond - a.gainPerSecond)[0];
  const { farm } = analyze([helper], { state, target, useSteamCombat: true });
  assert.equal(expected.wins, 7);
  assert.equal(farm.best.wins, expected.wins);
});

test("does not extend a farm after its own reward makes the helper unwinnable", () => {
  const result = analyze([{
    id: "helper", stats: { ...player, maxHp: 1, attack: 80, attackSpeed: 700 },
    rewards: [{ statName: "attack", amount: 3 }, { statName: "maxHp", amount: -30 }],
  }], { state: { fundamentals: { maxVictories: 4, rewardDecay: 0 } }, useSteamCombat: true });
  assert.equal(result.farm.best, null);
});

test("values later wins using their new duration and Overkill payout", () => {
  const result = analyze([{
    id: "helper", stats: { ...player, maxHp: 2, attack: 0, attackSpeed: 10000 },
    rewards: [{ statName: "attack", amount: 4 }],
  }], { state: { fundamentals: { maxVictories: 4, rewardDecay: 0, overkillMultiplier: 1 } }, useSteamCombat: true,
    target: { ...boss, stats: { ...boss.stats, maxHp: 39 } } });
  assert.equal(result.farm.best.wins, 2);
  assert.equal(result.farm.best.afterWinRate, 1);
  assert.ok(result.farm.best.seconds >= 3 && result.farm.best.seconds < 3.2);
});

test("chooses target odds per minute across all winnable fights, including losses and recovery", () => {
  const { farm, targetId } = analyze([
    { id: "rich", currencyRewards: [{ name: "Coffee", amount: 1e10 }] },
    { id: "safe", avgSeconds: 30, rewards: damage },
    { id: "risky", avgSeconds: 3, winRate: 0.5, rewards: damage },
    { id: "hidden", hidden: true, avgSeconds: 1, rewards: damage },
    { id: "maxed", remainingToMax: 0, avgSeconds: 1, rewards: damage },
  ]);
  assert.equal(targetId, "risky");
  assert.equal(farm.best.wins, 1);
  assert.equal(farm.best.seconds, 16);
  assert.equal(farm.best.pointsPerMinute, 375);
  assert.equal(farm.best.directWinRate, 1);
  assert.equal(farm.baseline.winRate, 0);
});

test("the same board switches farms when the selected encounter changes", () => {
  const helpers = [{ id: "blade", rewards: damage },
    { id: "shield", rewards: [{ statName: "maxHp", amount: 1000000 }] }];
  assert.equal(analyze(helpers).targetId, "blade");
  const ambush = { ...boss, stats: { maxHp: 1, attack: 1000, attackSpeed: 200, accuracy: 100, minDamage: 100, maxDamage: 100 } };
  assert.equal(analyze(helpers, { target: ambush }).targetId, "shield");
});

test("two wins fund a useful purchase, and current savings are credited to the baseline", () => {
  const helpers = [{ id: "income", rewards: [{ statName: "regen", amount: 2 }], currencyRewards: cash }];
  const available = wax => ({ state: { currencies: { Wax: wax } }, shop: { training: walletUpgrade } });
  const funded = analyze(helpers, available(4));
  assert.equal(funded.targetId, "income");
  assert.equal(funded.farm.best.wins, 2);
  assert.equal(funded.farm.best.directWinRate, 0);
  assert.equal(funded.farm.best.afterWinRate, 1);
  assert.equal(funded.farm.best.purchasePlans[0].purchases[0].id, "training");
  const already = analyze(helpers, available(10));
  assert.equal(already.action, "buy_upgrades");
  assert.equal(already.farm.baseline.winRate, 1);
  assert.equal(already.farm.best, null);
  assert.match(describeTargetFarm(already).detail, /against Boss is 0.0% now\. Upgrades you can buy now raise it to 100.0%/);
});

test("the displayed farm gain matches the rounded odds after currently affordable upgrades", () => {
  const recommendation = analyze([{ id: "helper", rewards: damage }]);
  const { farm } = recommendation;
  farm.currentWinRate = 0.08;
  farm.baseline = { winRate: 0.1076, purchases: [{ stat: "attack", currency: "Wax", from: 0, to: 1 }] };
  farm.best.afterWinRate = 0.1133;
  const { detail } = describeTargetFarm(recommendation);
  assert.match(detail, /8\.0% now\..*raise it to 10\.8%\..*reaches 11\.3%\. Farming adds 0\.5 percentage points/);
  farm.best.afterWinRate = 0.1077;
  assert.match(describeTargetFarm(recommendation).detail, /less than 0\.1 percentage points/);
});

test("per-win credit probabilities retain a conditional shop unlock at the victory cap", () => {
  const result = analyze([{ id: "income", currencyRewards: cash, winCreditCounts: { 1: 3, 4: 1 } }], {
    state: { currencies: { Wax: 4 }, sketchVictories: { income: 248 } }, shop: { training: walletUpgrade },
  });
  // One win has a 25% chance to reach the shop threshold. Two always do.
  assert.equal(result.farm.best.wins, 2);
  assert.equal(result.farm.best.afterWinRate, 1);
  assert.equal(result.farm.best.upTo, true);
  assert.ok(Math.abs(result.farm.best.seconds - 8.75) < 1e-8);
  const one = analyze([{ id: "income", currencyRewards: cash, winCreditCounts: { 1: 3, 4: 1 } }], {
    state: { currencies: { Wax: 4 }, fundamentals: { maxVictories: 2, rewardDecay: 0 }, sketchVictories: { income: 1 } },
    shop: { training: walletUpgrade },
  });
  assert.equal(one.farm.best, null);
});

test("a reward that removes the selected target or leaves its odds unchanged cannot win", () => {
  const removed = analyze([{ id: "helper", rewards: damage }], {
    target: { ...boss, rarity: "scrap" }, state: { multiverse: { currentUniverseId: "mv-medium-2" } },
  });
  assert.equal(removed.farm.best, null);
  const same = analyze([{ id: "helper", rewards: damage }], { target: { ...boss, stats: { ...boss.stats, maxHp: 1e15 } } });
  assert.equal(same.action, "no_target_farm");
  assert.equal(same.farm.maxBatchWins, 25);
  assert.match(describeTargetFarm(same).detail, /up to 25 winning fights against one helper at a time/);
});

test("meditation-assisted rare helper ranking measures gain above meditation alone", () => {
  const baseStats = { maxHp: 5, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, armor: 90 };
  const medHelper = {
    id: "med_helper", name: "Med Helper", rarity: "rough",
    stats: { maxHp: 10, attack: 100, attackSpeed: 600, minDamage: 100, maxDamage: 100, armor: 1 },
    rewards: [{ statName: "attack", amount: 1 }],
  };
  const plainHelper = {
    id: "plain_helper", name: "Plain Helper", rarity: "rough",
    stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    rewards: [{ statName: "attack", amount: 10 }],
  };
  const target = {
    id: "target", name: "Target", rarity: "rough",
    stats: { maxHp: 100, attack: 0, attackSpeed: 10000, minDamage: 100, maxDamage: 100 },
  };
  const state = {
    saveProfile: "steam",
    playerStats: baseStats,
    battleStats: { maxHp: 5, attack: 10, armor: 90 },
    availableSketches: ["med_helper", "plain_helper", "target"],
    sketchVictories: {},
    preBattleMeditationUnlocked: true,
    activeMeditationBuffs: [],
    fundamentals: { maxVictories: 1, rewardDecay: 0 },
  };
  const rows = [
    { id: "med_helper", name: "Med Helper", winRate: 0, avgSeconds: 1, trials: 100 },
    { id: "plain_helper", name: "Plain Helper", winRate: 1, avgSeconds: 1, trials: 100 },
  ];
  const ranked = rankTargetFarms({
    rows,
    state,
    sketches: { med_helper: medHelper, plain_helper: plainHelper, target },
    baseStats,
    targetId: "target",
    trials: 32,
    maxSeconds: 5,
    seed: "med-ppm",
    assumptions: combatAssumptionsFromSave(state),
    // Meditation raises target win rate from 0 to 0.80; beating med_helper adds +0.02 (0.82).
    // Plain helper raises target win rate from 0 to 0.40 (+0.40 gain) in 1s.
    forecastWinRate: ({ player: p }) => (p.armor > 100 ? (p.attack > 10 ? 0.82 : 0.80) : (p.attack > 10 ? 0.40 : 0)),
  });
  assert.equal(ranked.best.id, "plain_helper");
  assert.ok(ranked.runnerUp.pointsPerMinute < ranked.best.pointsPerMinute);
});

test("a favorable target can defer the farm search without changing the fight decision", () => {
  const sketches = { boss, helper: { id: "helper", name: "helper", rarity: "rough", stats: boss.stats, rewards: damage } };
  const state = { saveProfile: "steam", playerStats: player, availableSketches: ["boss", "helper"],
    fundamentals: { rewardDecay: 0 }, shopLevels: {}, currencies: {}, [STEAM_SHOP_CATALOG]: {} };
  const targets = ["boss", "helper"].map(id => ({ id, name: id, winRate: 1, winRateCi95: { lower: 0.96, upper: 1 },
    avgSeconds: 5, trials: 100 }));
  let forecasts = 0;
  const options = { targetId: "boss", currentRun: { targets }, rewardContext: { sketches, baseStats: player, state },
    targetFarmOptions: { seed: "paired:boss", boardSeed: "paired", trials: 32, maxSeconds: 5,
      forecastWinRate: () => { forecasts++; return 1; } } };

  const deferred = createRunRecommendation({ ...options, deferFavorableTargetFarm: true });
  assert.equal(forecasts, 0);
  assert.equal(deferred.action, "fight_target");
  assert.equal(deferred.farmDeferred, true);
  assert.equal(deferred.farm, undefined);

  const full = createRunRecommendation(options);
  assert.ok(forecasts > 0);
  const { farm, ...decision } = full;
  assert.ok(farm);
  assert.deepEqual({ ...decision, farmDeferred: true }, deferred);
});
