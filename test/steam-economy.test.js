import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createEconomyPlan } from "../src/economy.js";
import { applySketchRewards, projectSketchRewards } from "../src/rewards.js";
import { projectVictories, simulateRoute } from "../src/route.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { createStrategyPlan } from "../src/strategy-planner.js";
import { analyzeBuildAdvice } from "../src/build-advisor.js";

test("pre-target rewards use the route's booster limits, retroactive credits and skipped IDs", () => {
  const sketch = { rarity: "rough", rewards: [{ statName: "attack", amount: 10 }] };
  const sketches = { first: sketch, second: sketch };
  const state = { saveProfile: "steam", playerStats: { attack: 10, attackSpeed: 1000, maxHp: 100 },
    rewardBoosterUnlocked: true,
    sketchVictories: { first: 1 }, fundamentals: { rewardBoosterRetroactive: 1, rewardBoosterEffect: 100 } };
  const ids = ["first", "second"];
  const boostedIds = ["typo", "first", "first", "second"];
  const projected = projectSketchRewards({ state, baseStats: state.playerStats, sketches, defeatedIds: ids, boostedIds });
  const route = simulateRoute({ state, sketches, routeIds: ids, boostedIds });
  assert.equal(route.finalStats.attack, 40);
  assert.deepEqual(projected.stats, route.finalStats);
  assert.deepEqual(projected.tools.boostedApplied, ["first"]);
  assert.deepEqual(projected.tools.boostedSkipped, [
    { id: "typo", reason: "unknown_sketch" }, { id: "second", reason: "no_booster_uses" },
  ]);
  assert.deepEqual(projected.tools.boostedSkipped, route.tools.boostedSkipped);
  assert.deepEqual(projected.state.boostedSketchIds, ["first"]);
});

test("Steam reward projections use actual attack gains after the Glossary multiplier", () => {
  const catalog = JSON.parse(readFileSync(new URL("../data/steam-catalog.json", import.meta.url), "utf8"));
  const id = "rorschach_bat";
  const sketches = { [id]: catalog.sketches[id] };
  const state = {
    saveProfile: "steam",
    glossaryMultiplier: 2,
    glossaryUnlocks: [id],
    battleStats: { attack: 2, attackSpeed: 0 },
    playerStats: { attack: 6, attackSpeed: 3000 },
  };
  const first = projectVictories({ state, baseStats: state.playerStats, sketches, ids: [id] });
  assert.equal(first.lastReward.statRewards.find(({ statName }) => statName === "attack").amount, 1.5);
  assert.equal(first.state.battleStats.attack, 2.75);
  assert.equal(first.stats.attack, 7.5);

  const second = projectVictories({ state: first.state, baseStats: first.stats, sketches, ids: [id] });
  const direct = applySketchRewards({ state, baseStats: state.playerStats, sketches, defeatedIds: [id, id] });
  assert.equal(second.stats.attack, 8.25);
  assert.deepEqual(second.stats, direct);
  assert.deepEqual(simulateRoute({ state, sketches, routeIds: [id, id] }).finalStats, direct);
  assert.equal(state.battleStats.attack, 2);
});

test("Steam projections handle a positive imported delay in place of a raw speed offset", () => {
  const state = { saveProfile: "steam", playerStats: { attackSpeed: 1000 }, battleStats: { attackSpeed: 1000 } };
  const sketches = { faster: { rewards: [{ statName: "attackSpeed", amount: -200 }] } };
  const first = projectVictories({ state, baseStats: state.playerStats, sketches, ids: ["faster"] });
  assert.equal(first.stats.attackSpeed, 800);
  const second = projectVictories({ state: first.state, baseStats: first.stats, sketches, ids: ["faster"] });
  assert.equal(second.stats.attackSpeed, 700);
});

test("Steam raw caps preserve hidden excess and floor detrimental rewards at the base stat", () => {
  const state = {
    saveProfile: "steam",
    glossaryMultiplier: 2,
    battleStats: { maxHp: 5, attackSpeed: -2600, dodge: 100 },
    playerStats: { maxHp: 30, attackSpeed: 500, dodge: 90 },
  };
  const sketches = {
    penalty: { rewards: [{ statName: "attackSpeed", amount: 75 }, { statName: "maxHp", amount: -50 }] },
    again: { rewards: [{ statName: "attackSpeed", amount: 75 }, { statName: "dodge", amount: -15 }] },
  };
  const first = projectVictories({ state, baseStats: state.playerStats, sketches, ids: ["penalty"] });
  assert.deepEqual(first.stats, { maxHp: 20, attackSpeed: 500, dodge: 90 });
  assert.equal(first.state.battleStats.attackSpeed, -2525);
  const second = projectVictories({ state: first.state, baseStats: first.stats, sketches, ids: ["again"] });
  assert.deepEqual(second.stats, { maxHp: 20, attackSpeed: 550, dodge: 85 });
});

test("Steam first clears add Glossary power once and project stat resets in applicable universes", () => {
  const state = {
    saveProfile: "steam",
    gameMode: "easy",
    multiverse: { currentUniverseId: "mv-medium-4", resolvedEffects: { glossaryRarityContributionBonus: 0.02 } },
    glossaryUnlocks: [],
    glossaryMultiplier: 1,
    battleStats: { maxHp: 0, attack: 9, dodge: 20 },
    playerStats: { maxHp: 10, attack: 10, dodge: 20 },
  };
  const sketches = { first: { rarity: "rough", immunities: ["dodge"], rewards: [] } };
  const first = projectVictories({ state, baseStats: state.playerStats, sketches, ids: ["first"] });
  assert.deepEqual(first.stats, { maxHp: 11, attack: 11, dodge: 0 });
  assert.deepEqual(first.state.glossaryUnlocks, ["first"]);
  const second = projectVictories({ state: first.state, baseStats: first.stats, sketches, ids: ["first"] });
  assert.deepEqual(second.stats, first.stats);
});

test("universe resets remove new Steam rewards from effective-only stats in a route and across projections", () => {
  const sketches = {
    gain: { rewards: [{ statName: "dodge", amount: 10 }] },
    reset: { immunities: ["dodge"], rewards: [] },
  };
  for (const initial of [0, 85]) {
    const state = { saveProfile: "steam", multiverse: { currentUniverseId: "mv-medium-4" },
      battleStats: { attack: 0 }, playerStats: { attack: 1, dodge: initial } };
    const project = (snapshot, ids) => projectVictories({ state: snapshot, baseStats: snapshot.playerStats, sketches, ids });
    const first = project(state, ["gain"]);
    assert.equal(first.stats.dodge, Math.min(90, initial + 10));
    assert.equal(project(first.state, ["reset"]).stats.dodge, initial);
    assert.equal(project(state, ["gain", "reset"]).stats.dodge, initial);
    assert.equal(simulateRoute({ state, sketches, routeIds: ["gain", "reset"] }).finalStats.dodge, initial);
    assert.equal(state.playerStats.dodge, initial);
  }
});

test("Steam flat and battle-income generators fund the route and both strategy forecasts", () => {
  const state = {
    saveProfile: "steam",
    playerStats: { maxHp: 10, attack: 1, attackSpeed: 3000 },
    graphiteGeneratorUnlocked: true,
    graphitePlusUnlocked: true,
    waxGeneratorUnlocked: false,
    photonGeneratorUnlocked: true,
    photonOverdriveUnlocked: true,
    currencyGeneratorRates: { Wax: 9999 },
    totalBattleEarnedCurrencies: { Graphite: 20000, Photon: 40000 },
    totalEarnedCurrencies: { Graphite: 1e12 },
    fundamentals: { generatorMultiplier: 2, graphiteGeneratorMultiplier: 3, timeAcceleration: 2 },
    multiverse: { resolvedEffects: { generatorMultiplier: 0.5 } },
  };
  const route = simulateRoute({ state, routeSeconds: 4 });
  assert.deepEqual(route.generatedCurrencies, { Graphite: 180, Photon: 120 });
  assert.equal(route.totalBattleEarnedCurrencies.Graphite, 20000);
  const strategy = createStrategyPlan({ state, farmSeconds: 4, softcapSeconds: 4, goalCurrencies: { Graphite: 180 } });
  assert.deepEqual(strategy.economy.generatorEV.currencies.Graphite, { baseRate: 2.5, multiplier: 18, perSecond: 45, windowExpected: 180 });
  assert.equal(strategy.economy.generatorEV.currencies.Wax, undefined);
  assert.equal(strategy.economy.currencyForecasts.find(({ currency }) => currency === "Graphite").secondsToGoal, 4);
  assert.equal(strategy.economy.softcapEV.waitCurrencies.Graphite.expected, 180);
});

test("Steam shop includes native definitions, precise cost discounts and unlock requirements", () => {
  const state = {
    saveProfile: "steam",
    battleStats: { attack: 9 },
    playerStats: { attack: 10 },
    waxDiscountUnlocked: true,
    fundamentals: { waxUpgradeCost: 50 },
    currencies: { Wax: 0.3, Graphite: 1e120 },
    skillLevels: { "stats-hidden-upgrades": 1 },
  };
  const buyUpgradeIds = ["upgrade_atk_wax", "upgrade_masterpiece_thorns_graphite"];
  const economy = createEconomyPlan({ state });
  const shop = economy.shopUpgrades;
  assert.equal(shop.length, 53);
  assert.equal(shop.find(({ id }) => id === "upgrade_atk_wax").cost, 0.2);
  assert.equal(shop.find(({ id }) => id === "upgrade_secret_energywave_spray").cost, 1e45);
  assert.equal(shop.find(({ id }) => id === "upgrade_masterpiece_thorns_graphite").requiredSkillId, "stats-masterpiece-hunter");
  const route = simulateRoute({ state, buyUpgrades: true, buyUpgradeIds });
  assert.equal(route.finalStats.attack, 10.8);
  assert.equal(route.currencies.Wax, 0.1);
  assert.deepEqual(route.shop.skipped, [{
    id: "upgrade_masterpiece_thorns_graphite", reason: "required_skill_locked", requiredSkillId: "stats-masterpiece-hunter",
  }]);
});

test("Steam catalog additive upgrades increase a previously zero effective stat", () => {
  const id = "upgrade_armor_example";
  const state = {
    saveProfile: "steam",
    [STEAM_SHOP_CATALOG]: { [id]: { id, statName: "armor", currency: "Graphite", baseCost: 1, costMultiplier: 3, perLevel: 1.5, additive: true } },
    battleStats: { armor: 0 },
    playerStats: { armor: 0 },
    currencies: { Graphite: 1 },
    fundamentals: { armorIncrease: 10 },
    multiverse: { resolvedEffects: { defenseStatMultiplier: 1 } },
  };
  const economy = createEconomyPlan({ state });
  assert.equal(economy.shopUpgrades[0].marginalStatGain, 3.3);
  const route = simulateRoute({ state, buyUpgrades: true, buyUpgradeIds: [id] });
  assert.equal(route.finalStats.armor, 3.3);
});

test("Steam route skips explicitly locked tools and strategy omits locked booster choices", () => {
  const state = {
    saveProfile: "steam",
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 3000 },
    preciseEraserUnlocked: false,
    rewardBoosterUnlocked: false,
  };
  const sketches = { small: { id: "small", rarity: "scrap", rewards: [{ statName: "attack", amount: 1 }] } };
  const route = simulateRoute({ state, sketches, routeIds: ["small"], boostedIds: ["small"], erasedIds: ["small"] });
  assert.equal(route.finalStats.attack, 11);
  assert.deepEqual(route.tools.boostedSkipped, [{ id: "small", reason: "booster_locked" }]);
  assert.deepEqual(route.tools.erasedSkipped, [{ id: "small", reason: "eraser_locked" }]);
  const strategy = createStrategyPlan({ state, sketches, boosterCandidates: [{ ids: ["small"] }] });
  assert.deepEqual(strategy.boosters, { recommendation: null, choices: [], availability: "locked" });
  const { rewardBoosterUnlocked, preciseEraserUnlocked, ...partial } = state;
  const incomplete = simulateRoute({ state: partial, sketches, boostedIds: ["small"], erasedIds: ["small"] });
  assert.deepEqual(incomplete.tools.boostedSkipped, [{ id: "small", reason: "booster_unlock_unknown" }]);
  assert.deepEqual(incomplete.tools.erasedSkipped, [{ id: "small", reason: "eraser_unlock_unknown" }]);
  assert.equal(createStrategyPlan({ state: partial, sketches, boosterCandidates: [{ ids: ["small"] }] }).boosters.availability, "unknown");
});

test("Steam booster and eraser recommendations respect the unlocked rarities", () => {
  const stats = { maxHp: 100, attack: 10, attackSpeed: 1000 };
  const rarities = ["scrap", "rough", "framed", "opus", "masterpiece"];
  const sketches = Object.fromEntries(rarities.map((id) => [id, { id, name: id, rarity: id, stats,
    rewards: [{ statName: "attack", amount: 10 }] }]));
  const state = { saveProfile: "steam", availableSketches: rarities, playerStats: stats,
    rewardBoosterUnlocked: true, preciseEraserUnlocked: true,
    fundamentals: { rewardBoosterUses: 4, preciseEraserUses: 4 } };
  for (const unlocked of [false, true]) {
    if (unlocked) Object.assign(state.fundamentals, {
      boosterFramed: 1, boosterOpus: 1, boosterMasterpiece: 1, opusEraser: 1, masterpieceEraser: 1,
    });
    const route = simulateRoute({ state, sketches, boostedIds: rarities, erasedIds: rarities });
    const boostable = unlocked ? rarities : ["scrap", "rough"];
    assert.deepEqual(route.tools.boostedApplied, boostable);
    assert.deepEqual(route.tools.erasedApplied, unlocked ? rarities : ["scrap", "rough", "framed"]);
    const advice = analyzeBuildAdvice({ state, sketches, targetId: "scrap" });
    assert.deepEqual(new Set(advice.tools.booster.map(({ id }) => id)), new Set(boostable.filter((id) => id !== "scrap")));
    const plan = createStrategyPlan({ state, sketches, targetId: "rough", trials: 2, maxSeconds: 2,
      boosterCandidates: rarities.map((id) => ({ name: id, ids: [id] })) });
    assert.deepEqual(new Set(plan.boosters.choices.map(({ name }) => name)), new Set(boostable));
  }
});

test("Photon Overdrive preserves large historical earnings and reports malformed rates as unknown", () => {
  const state = { saveProfile: "steam", photonOverdriveUnlocked: true, totalBattleEarnedCurrencies: { Photon: "1e400" } };
  const route = simulateRoute({ state, routeSeconds: 4 });
  assert.equal(route.generatedCurrencies.Photon, "4e396");
  assert.equal(route.currencies.Photon, "4e396");
  assert.equal(route.totalBattleEarnedCurrencies.Photon, "1e400");
  const strategy = createStrategyPlan({ state, farmSeconds: 4, goalCurrencies: { Photon: "2e396" } });
  assert.equal(strategy.economy.generatorEV.currencies.Photon.perSecond, "1e396");
  assert.equal(strategy.runEV.currencies.Photon.expected, "4e396");
  assert.equal(strategy.economy.specialCurrencies.Photon.secondsToGoal, 2);
  const unknown = createStrategyPlan({ state: { ...state, totalBattleEarnedCurrencies: { Photon: "invalid" } }, farmSeconds: 4 });
  assert.equal(unknown.economy.generatorEV.currencies.Photon.perSecond, null);
  assert.equal(unknown.runEV.currencies.Photon.expected, null);
  assert.equal(unknown.economy.specialCurrencies.Photon.generatorPerSecond, null);
});
