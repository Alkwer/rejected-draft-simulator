import assert from "node:assert/strict";
import test from "node:test";
import { createRunRecommendation } from "../src/cli-convenience.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { describeTargetFarm } from "../web/target-farm-summary.js";

const player = { maxHp: 100, attack: 1, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 };
const boss = { id: "boss", name: "Boss", stats: { maxHp: 30, attack: 0, attackSpeed: 10000 } };
const walletUpgrade = { id: "training", statName: "attack", currency: "Wax", baseCost: 10, maxLevel: 1, costMultiplier: 2, perLevel: 100 };
function analyze(rows, { state = {}, shop = {}, target = boss } = {}) {
  const sketches = { boss: target };
  const targets = rows.map(({ id, rewards = [], currencyRewards = [], ...fight }) => {
    sketches[id] = { id, name: id, rarity: "rough", rewards, currencyRewards };
    return { id, winRate: 1, avgSeconds: 5, trials: 100, ...fight };
  });
  return createRunRecommendation({ targetId: "boss", currentRun: { targets },
    rewardContext: { sketches, baseStats: player, state: {
      saveProfile: "steam", playerStats: player, availableSketches: [...Object.keys(sketches)],
      fundamentals: { rewardDecay: 0 }, shopLevels: {}, currencies: {}, [STEAM_SHOP_CATALOG]: shop, ...state,
    } }, targetFarmOptions: { seed: "paired", trials: 32, maxSeconds: 5 } });
}
const damage = [{ statName: "attack", amount: 100 }];
const cash = [{ name: "Wax", amount: 3 }];

test("recommends stopping as soon as a short farm reaches the best target odds", () => {
  const result = analyze([{ id: "helper", rewards: [{ statName: "attack", amount: 2.5 }] }]);
  assert.equal(result.farm.best.wins, 3);
  assert.equal(result.farm.best.seconds, 15);
  assert.equal(result.farm.best.afterWinRate, 1);
  assert.equal(result.farm.best.pointsPerMinute, 400);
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
