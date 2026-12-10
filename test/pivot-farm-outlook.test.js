import assert from "node:assert/strict";
import test from "node:test";
import { createPivotFarmOutlook, PIVOT_FARM_WINS } from "../src/pivot-farm-outlook.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";

const player = { maxHp: 100, attack: 1, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 };
const wall = { id: "wall", name: "Wall", rarity: "opus", stats: { maxHp: 30, attack: 0, attackSpeed: 10000 } };
const helperStats = { maxHp: 1, attack: 0, attackSpeed: 10000 };
const training = { id: "training", statName: "attack", currency: "Wax", baseCost: 10, maxLevel: 1, costMultiplier: 2, perLevel: 100 };

function outlook(helpers, { shop = {}, currencies = {}, extraState = {} } = {}) {
  const sketches = { wall };
  for (const { id, rewards = [], currencyRewards = [], vulnerability } of helpers) {
    sketches[id] = { id, name: id, rarity: "rough", stats: helperStats, rewards, currencyRewards, ...(vulnerability && { vulnerability }) };
  }
  const state = { saveProfile: "steam", playerStats: player, availableSketches: Object.keys(sketches),
    fundamentals: { rewardDecay: 0 }, shopLevels: {}, currencies, [STEAM_SHOP_CATALOG]: shop, ...extraState };
  const rows = helpers.map(({ id, winRate = 1, hidden = false, avgSeconds }) => ({ id, winRate, hidden, avgSeconds }));
  return createPivotFarmOutlook({ state, baseStats: player, sketches, rows, maxSeconds: 5, seed: "outlook" });
}

test("projects the board farm before judging whether a sketch is beatable", () => {
  const result = outlook([{ id: "helper", rewards: [{ statName: "attack", amount: 2.5 }] }]);
  assert.deepEqual(result.helperIds, ["helper"]);
  assert.equal(result.winsPerHelper, PIVOT_FARM_WINS);
  const wallOutlook = result.evaluate("wall");
  assert.ok(wallOutlook.winRate < 0.5, `expected the wall to be hard now, got ${wallOutlook.winRate}`);
  assert.equal(wallOutlook.farmWinRate, 1);
  assert.deepEqual(wallOutlook.purchases, []);
  assert.equal(result.evaluate("wall"), wallOutlook);
});

test("spends currency from the projected farm on the best affordable shop cart", () => {
  const result = outlook([{ id: "earner", currencyRewards: [{ name: "Wax", amount: 3 }] }],
    { shop: { training }, currencies: { Wax: 0 } });
  const wallOutlook = result.evaluate("wall");
  assert.ok(wallOutlook.winRate < 0.5);
  assert.equal(wallOutlook.farmWinRate, 1);
  assert.deepEqual(wallOutlook.purchases.map(({ id, from, to }) => [id, from, to]), [["training", 0, 1]]);
});

test("credits generator income earned while the projected farm runs", () => {
  // 25 wins at 2 s each give the 0.5 Wax/s generator 50 s, enough for the 10 Wax upgrade.
  const options = { shop: { training }, currencies: { Wax: 0 }, extraState: { waxGeneratorUnlocked: true } };
  const timed = outlook([{ id: "helper", avgSeconds: 2 }], options).evaluate("wall");
  assert.ok(timed.winRate < 0.5);
  assert.equal(timed.farmWinRate, 1);
  assert.deepEqual(timed.purchases.map(({ id, from, to }) => [id, from, to]), [["training", 0, 1]]);
  // Without a fight length the farm time is unknown, so no generator income is assumed.
  const untimed = outlook([{ id: "helper" }], options).evaluate("wall");
  assert.deepEqual(untimed.purchases, []);
  assert.equal(untimed.farmWinRate, untimed.winRate);
});

test("farms only visible sketches the build usually beats and whose rewards do not lower a stat", () => {
  const attack = [{ statName: "attack", amount: 2.5 }];
  assert.equal(outlook([
    { id: "hidden", rewards: attack, hidden: true },
    { id: "hard", rewards: attack, winRate: 0.4 },
    { id: "cursed", rewards: [...attack, { statName: "armor", amount: -1 }] },
  ]), null);
});

test("judges a replacement without farming the slot it replaces", () => {
  const result = outlook([{ id: "helper", rewards: [{ statName: "attack", amount: 2.5 }] }]);
  const withHelper = result.evaluate("wall");
  const withoutHelper = result.evaluate("wall", { excludeId: "helper" });
  assert.equal(withHelper.farmWinRate, 1);
  assert.equal(withoutHelper.farmWinRate, withoutHelper.winRate);
  assert.ok(withoutHelper.farmWinRate < 0.5);
  // Excluding a sketch outside the farm reuses the full projection.
  assert.equal(result.evaluate("wall", { excludeId: "wall" }), withHelper);
});

test("skips helpers whose victory resets a stat in the current universe", () => {
  // mv-hard-2 resets the accumulated reward for the defeated sketch's vulnerability.
  const result = outlook([{ id: "resetter", rewards: [{ statName: "regen", amount: 1 }], vulnerability: ["attack"] }],
    { extraState: { multiverse: { currentUniverseId: "mv-hard-2" }, battleStats: { attack: 5 } } });
  assert.equal(result, null);
});
