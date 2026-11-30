import assert from "node:assert/strict";
import test from "node:test";

import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { projectRouteEconomy } from "../src/route.js";
import { createTargetFarmShop } from "../src/target-farm-shop.js";

const player = Object.freeze({ maxHp: 100, attack: 10, attackSpeed: 1000 });
const attackForecast = ({ attack }) => attack / 100;

function projected(state, currencies, stats = player) {
  return { state: { ...state, currencies }, stats };
}

function steamState(currencies, upgrades, other = {}) {
  return { saveProfile: "steam", shopLevels: {}, currencies, [STEAM_SHOP_CATALOG]: upgrades, ...other };
}

function upgrade(id, statName, currency, baseCost, options = {}) {
  return { id, statName, currency, baseCost, maxLevel: 1, costMultiplier: 2, perLevel: 1, ...options };
}

test("values a currency reward only when it crosses a useful legacy purchase threshold", () => {
  const state = Object.freeze({ currencies: Object.freeze({ Graphite: 4 }), shopLevels: Object.freeze({}) });
  const shop = createTargetFarmShop({ state, baseStats: player, forecast: attackForecast });
  assert.deepEqual(shop.baseline, { winRate: 0.1, purchases: [] });
  assert.deepEqual(shop.evaluate(projected(state, { Graphite: 4.5 })), shop.baseline);
  const after = projected(state, Object.freeze({ Graphite: 5 }));
  const result = shop.evaluate(after);
  assert.ok(result.winRate > shop.baseline.winRate);
  assert.deepEqual(result.purchases, [{ id: "upgrade_atk_graphite", stat: "attack", currency: "Graphite", from: 0, to: 1 }]);
  assert.equal(after.state.currencies.Graphite, 5);
  assert.deepEqual(after.state.shopLevels, {});
});

test("reports changed checkout levels at the currency threshold without sampling the target", () => {
  const state = { currencies: { Graphite: 4 }, shopLevels: {} };
  let calls = 0;
  const shop = createTargetFarmShop({ state, baseStats: player, forecast(stats) { calls++; return attackForecast(stats); } });
  const baselineCalls = calls;
  const signature = shop.purchaseSignature(state);
  const below = projected(state, { Graphite: 4.99 }, { ...player, attack: 15 });
  const after = projected(state, { Graphite: 5 }, { ...player, attack: 20 });
  assert.equal(shop.purchaseSignature(below.state), signature);
  assert.notEqual(shop.purchaseSignature(after.state), signature);
  assert.equal(shop.purchaseSignature(projected(state, { Graphite: 5, Ink: 2 }).state), shop.purchaseSignature(after.state));
  assert.equal(calls, baselineCalls);
  assert.equal(shop.evaluate(after).winRate, 0.21);
});

test("charges the baseline for purchases already attainable from the saved wallet", () => {
  const state = { currencies: { Graphite: 5 }, shopLevels: {} };
  const shop = createTargetFarmShop({ state, baseStats: player, forecast: attackForecast });
  assert.deepEqual(shop.baseline.purchases, [{ id: "upgrade_atk_graphite", stat: "attack", currency: "Graphite", from: 0, to: 1 }]);
  assert.deepEqual(shop.evaluate(projected(state, { Graphite: 5.5 })), shop.baseline);
  assert.deepEqual(shop.evaluate(projected(state, { Graphite: 5.5 }, { ...player, attack: 20 })), {
    winRate: 0.21, purchases: shop.baseline.purchases,
  });
});

test("keeps a large Photon wallet through checkout and detects the first unsupported price", () => {
  const state = steamState({ Photon: { m: 1, e: 400 } }, {
    attack: upgrade("attack", "attack", "Photon", 1e300, { maxLevel: 3, costMultiplier: 1e10 }),
  });
  const shop = createTargetFarmShop({ state, baseStats: player, forecast: attackForecast });
  assert.deepEqual(shop.baseline.purchases, [{ id: "attack", stat: "attack", currency: "Photon", from: 0, to: 1 }]);
  assert.equal(shop.costRangeLimited, true);
  assert.deepEqual(shop.evaluate(projected(state, { Photon: "1e400" })), shop.baseline);
  const route = projectRouteEconomy({ state, baseStats: player, buyUpgradeIds: ["attack"] });
  assert.equal(route.state.shopLevels.attack, 1);
  assert.equal(route.state.currencies.Photon, "1e400");
  assert.equal(shop.baseline.winRate, attackForecast(route.stats));
});

test("keeps direct stats when either original shop map is missing and accepts explicit empty maps", () => {
  const afterState = { currencies: { Graphite: 5 }, shopLevels: {} };
  const moreAttack = { ...player, attack: 20 };
  for (const state of [{ currencies: { Graphite: 5 } }, { shopLevels: {} }, { currencies: [], shopLevels: {} }]) {
    const shop = createTargetFarmShop({ state, baseStats: player, forecast: attackForecast });
    assert.deepEqual(shop.baseline, { winRate: 0.1, purchases: [] });
    assert.deepEqual(shop.evaluate({ state: afterState, stats: moreAttack }), { winRate: 0.2, purchases: [] });
    assert.equal(shop.purchaseSignature(state), shop.purchaseSignature(afterState));
  }
  const shop = createTargetFarmShop({ state: { currencies: {}, shopLevels: {} }, baseStats: player, forecast: attackForecast });
  assert.deepEqual(shop.baseline, { winRate: 0.1, purchases: [] });
  assert.ok(shop.evaluate({ state: afterState, stats: moreAttack }).winRate > 0.2);
});

test("compares competing Steam purchases with shared spending and respects disabled and locked items", () => {
  const currencies = { Graphite: 3, Wax: 3 };
  const upgrades = {
    attack: upgrade("attack", "attack", "Graphite", 3),
    hp: upgrade("hp", "maxHp", "Wax", 3),
    locked: upgrade("locked", "attack", "Wax", 1, { requiredSkillId: "test-lock" }),
    capped: upgrade("capped", "maxHp", "Graphite", 1, { perLevel: 10 }),
  };
  const state = steamState(currencies, upgrades, { gameMode: "madman", shopLevels: { capped: 1 } });
  const forecast = ({ attack, maxHp }) => Math.min(1, (attack - 10) / 25 + (maxHp - 100) / 200);
  const shop = createTargetFarmShop({ state, baseStats: player, forecast });
  assert.deepEqual(shop.baseline, {
    winRate: 0.5, purchases: [{ id: "hp", stat: "maxHp", currency: "Wax", from: 0, to: 1 }],
  });
  const normal = { ...state, gameMode: "normal" };
  const normalShop = createTargetFarmShop({ state: normal, baseStats: player, forecast });
  assert.equal(normalShop.baseline.winRate, 0.9);
  assert.deepEqual(normalShop.baseline.purchases.map(({ id }) => id), ["attack", "hp"]);
  const disabled = { ...state, multiverse: { currentUniverseId: "mv-hard-1" } };
  assert.deepEqual(createTargetFarmShop({ state: disabled, baseStats: player, forecast }).baseline, { winRate: 0, purchases: [] });
});

test("honors Steam pricing discounts and free purchases without bypassing the price requirement", () => {
  const state = steamState({ Graphite: 3 }, {
    attack: upgrade("attack", "attack", "Graphite", 5, { maxLevel: 3 }),
    hp: upgrade("hp", "maxHp", "Graphite", 6),
    unaffordable: upgrade("unaffordable", "attack", "Graphite", 7),
  }, { graphiteDiscountUnlocked: true, skillLevels: { "shop-free-purchases": 1 } });
  const forecast = ({ attack, maxHp }) => Math.min(1, (attack - 10) / 25 + (maxHp - 100) / 200);
  const shop = createTargetFarmShop({ state, baseStats: player, forecast });
  assert.equal(shop.baseline.winRate, 0.9);
  assert.deepEqual(shop.baseline.purchases.map(({ id, to }) => [id, to]), [["attack", 1], ["hp", 1]]);
  const after = shop.evaluate(projected(state, { Graphite: 5 }));
  assert.equal(after.winRate, 1);
  assert.deepEqual(after.purchases.map(({ id, to }) => [id, to]), [["attack", 2], ["hp", 1], ["unaffordable", 1]]);
});

test("retains no purchase and the original basket when a bigger wallet makes greedy purchases worse", () => {
  const state = steamState({ Graphite: 2 }, { speed: upgrade("speed", "attackSpeed", "Graphite", 2, { maxLevel: 2, perLevel: 0.25 }) });
  const forecast = ({ attackSpeed }) => attackSpeed === 800 ? 0.8 : attackSpeed === 1000 ? 0.2 : 0.1;
  const shop = createTargetFarmShop({ state, baseStats: player, forecast });
  assert.deepEqual(shop.baseline, {
    winRate: 0.8, purchases: [{ id: "speed", stat: "attackSpeed", currency: "Graphite", from: 0, to: 1 }],
  });
  assert.deepEqual(shop.evaluate(projected(state, { Graphite: 6 })), shop.baseline);
  assert.deepEqual(createTargetFarmShop({ state: projected(state, { Graphite: 6 }).state, baseStats: player, forecast }).baseline,
    { winRate: 0.2, purchases: [] });
});

test("deduplicates checkout policies that produce the same build in a large catalog", () => {
  const entries = Array.from({ length: 100 }, (_, index) => [String(index), upgrade(String(index), "attack", `${index}`, 1, { perLevel: 0.002 })]);
  const state = steamState(Object.fromEntries(entries.map(([id]) => [id, 1])), Object.fromEntries(entries));
  let calls = 0;
  const shop = createTargetFarmShop({ state, baseStats: player, forecast(stats) { calls++; return attackForecast(stats); } });
  assert.equal(calls, 2);
  assert.equal(shop.baseline.purchases.length, 100);
  assert.ok(shop.baseline.winRate > 0.1);
});

test("prioritizes the target's vulnerability-linked stat in a large catalog", () => {
  const entries = Array.from({ length: 6 }, (_, index) => [`hp${index}`, upgrade(`hp${index}`, "maxHp", "Graphite", 1)]);
  const state = steamState({ Graphite: 5 }, {
    ...Object.fromEntries(entries),
    bleed: upgrade("bleed", "bleedChance", "Graphite", 5, { additive: true, perLevel: 0.25 }),
  });
  const forecast = ({ bleedChance = 0 }) => bleedChance;
  assert.deepEqual(createTargetFarmShop({ state, baseStats: player, forecast }).baseline.purchases, []);
  const targeted = createTargetFarmShop({ state, baseStats: player, forecast, targetStat: "bleedChance" });
  assert.deepEqual(targeted.baseline, {
    winRate: 0.25, purchases: [{ id: "bleed", stat: "bleedChance", currency: "Graphite", from: 0, to: 1 }],
  });
});
