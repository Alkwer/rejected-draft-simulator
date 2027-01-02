import test from "node:test";
import assert from "node:assert/strict";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { steamCurrencyPerkWinsRemaining, steamSketchRewards } from "../src/reward-amounts.js";
import { projectVictories, simulateRoute } from "../src/route.js";
import { prepareFarmTools } from "../src/long-farm-plan.js";
import { farmFreshBoard } from "../src/redraw-q-presets.js";
import { projectPostRedrawSkillPurchases } from "../src/steam-skill-tree.js";
import { planMeditation, projectGoldMeditation } from "../src/meditation-plan.js";
import { compareWhatIf } from "../src/what-if.js";
import { rankOpusStrategicValue, createStrategyPlan } from "../src/strategy-planner.js";
import { RewardProjectionError } from "../src/steam-stat-projection.js";
import { Amount } from "../src/steam-quintessence.js";

function baseSteamState(overrides = {}) {
  return {
    saveProfile: "steam",
    gameMode: "normal",
    fundamentals: {
      maxVictories: 10,
      rewardDecay: 1,
      rewardBoosterEffect: 50,
      meditationCooldownMax: 600,
      meditationCooldownReduction: 10,
      ...(overrides.fundamentals ?? {}),
    },
    multiverse: {
      currentUniverseId: "mv-original",
      firstClearPerkIds: [],
      resolvedEffects: {},
      ...(overrides.multiverse ?? {}),
    },
    battleStats: {
      maxHp: 100,
      attack: 50,
      attackSpeed: 0,
      dodge: 0,
      ...(overrides.battleStats ?? {}),
    },
    playerStats: {
      maxHp: 110,
      attack: 51,
      attackSpeed: 3000,
      dodge: 0,
      ...(overrides.playerStats ?? {}),
    },
    currencies: { Graphite: 0, Wax: 0, ...(overrides.currencies ?? {}) },
    totalEarnedCurrencies: { Graphite: 0, Wax: 0, ...(overrides.totalEarnedCurrencies ?? {}) },
    totalBattleEarnedCurrencies: { Graphite: 0, Wax: 0, ...(overrides.totalBattleEarnedCurrencies ?? {}) },
    shopLevels: {},
    skillLevels: {},
    sketchVictories: {},
    sketchRunVictories: {},
    activeMeditationBuffs: [],
    glossaryUnlocks: [],
    glossaryMultiplier: 1,
    availableSketches: [],
    ...overrides,
  };
}

test("1. [P1] nextRedrawStart preserves currentUniverseBoostedCurrencyWins for first-ten-wins-currency perk", () => {
  const saved = baseSteamState({
    multiverse: {
      currentUniverseId: "mv-original",
      firstClearPerkIds: ["first-ten-wins-currency"],
      resolvedEffects: {},
    },
    currentUniverseBoostedCurrencyWins: 10,
  });

  const { state } = nextRedrawStart(saved, saved.playerStats);
  assert.equal(state.currentUniverseBoostedCurrencyWins, 10);
  assert.equal(steamCurrencyPerkWinsRemaining(state), 0);

  const partial = baseSteamState({
    multiverse: {
      currentUniverseId: "mv-original",
      firstClearPerkIds: ["first-ten-wins-currency"],
      resolvedEffects: {},
    },
    currentUniverseBoostedCurrencyWins: 7,
  });
  const nextPartial = nextRedrawStart(partial, partial.playerStats);
  assert.equal(nextPartial.state.currentUniverseBoostedCurrencyWins, 7);
  assert.equal(steamCurrencyPerkWinsRemaining(nextPartial.state), 3);
});

test("2a. [P1] Steam currency reward exponent overflow uses Amount instead of corrupting balance to null", () => {
  const sketch = {
    id: "huge_payout",
    name: "Huge Payout",
    rarity: "opus",
    stats: { maxHp: 10, attack: 1, attackSpeed: 3000 },
    rewards: [],
    currencyRewards: [{ name: "Graphite", amount: 1e200 }],
  };
  const state = baseSteamState({
    fundamentals: { maxVictories: 10, rewardDecay: 1, graphiteRewardExponent: 1 },
    availableSketches: ["huge_payout"],
    currencies: { Graphite: 100 },
  });

  const rewards = steamSketchRewards({ state, id: "huge_payout", sketch, victoriesBefore: 0 });
  assert.equal(rewards.currencyGain({ name: "Graphite", amount: 1e200 }), Infinity);
  const amountObj = rewards.currencyGainAmount({ name: "Graphite", amount: 1e200 });
  assert.ok(amountObj instanceof Amount);
  assert.equal(amountObj.e, 400);

  const projected = projectVictories({
    state,
    baseStats: state.playerStats,
    sketches: { huge_payout: sketch },
    ids: ["huge_payout"],
    requireAvailability: true,
  });
  assert.notEqual(projected.state.currencies.Graphite, null);
  const finalAmount = Amount.from(projected.state.currencies.Graphite);
  assert.equal(finalAmount.e, 400);
  assert.ok(Math.abs(finalAmount.m - 1) < 1e-9);
});

test("2b. [P1] Non-Steam currency reward exponent overflow uses Amount and never writes null", () => {
  const sketch = {
    id: "huge_non_steam",
    name: "Huge Non Steam",
    rarity: "opus",
    stats: { maxHp: 10, attack: 1, attackSpeed: 3000 },
    rewards: [],
    currencyRewards: [{ name: "Graphite", amount: 1e200 }],
  };
  const state = {
    fundamentals: { maxVictories: 10, rewardDecay: 1, graphiteRewardExponent: 1 },
    currencies: { Graphite: 50 },
    availableSketches: ["huge_non_steam"],
    sketchVictories: {},
  };

  const route = simulateRoute({
    sketches: { huge_non_steam: sketch },
    state,
    baseStats: { maxHp: 100, attack: 50, attackSpeed: 1000 },
    routeIds: ["huge_non_steam"],
    includeProjectedState: true,
  });

  assert.notEqual(route.currencies.Graphite, null);
  assert.equal(Amount.from(route.currencies.Graphite).e, 400);
});

test("2c. [P1] Unrepresentable currency exponent throws RewardProjectionError instead of writing null", () => {
  const sketch = {
    id: "unrepresentable",
    name: "Unrepresentable",
    rarity: "opus",
    stats: { maxHp: 10, attack: 1, attackSpeed: 3000 },
    rewards: [],
    currencyRewards: [{ name: "Graphite", amount: 1e200 }],
  };
  const state = baseSteamState({
    fundamentals: { maxVictories: 10, rewardDecay: 1, graphiteRewardExponent: Number.MAX_SAFE_INTEGER },
    availableSketches: ["unrepresentable"],
  });

  assert.throws(
    () => projectVictories({
      state,
      baseStats: state.playerStats,
      sketches: { unrepresentable: sketch },
      ids: ["unrepresentable"],
      requireAvailability: true,
    }),
    RewardProjectionError,
  );
});

test("2d. [P1] strategy-planner handles currency rewards > 1e308 without NaN or string concatenation", () => {
  const sketch = {
    id: "huge_opus",
    name: "Huge Opus",
    rarity: "opus",
    stats: { maxHp: 10, attack: 1, attackSpeed: 3000 },
    rewards: [],
    currencyRewards: [{ name: "Graphite", amount: 1e200 }],
  };
  const state = baseSteamState({
    fundamentals: { maxVictories: 10, rewardDecay: 1, graphiteRewardExponent: 1 },
    availableSketches: ["huge_opus"],
  });

  const ranked = rankOpusStrategicValue({
    sketches: { huge_opus: sketch },
    state,
    baseStats: state.playerStats,
  });
  assert.equal(ranked.length, 1);
  assert.ok(Number.isFinite(ranked[0].currencyScore) && ranked[0].currencyScore > 0);
  assert.equal(ranked[0].bestCurrency.name, "Graphite");
  assert.equal(Amount.from(ranked[0].bestCurrency.amount).e, 400);

  const plan = createStrategyPlan({
    sketches: { huge_opus: sketch },
    state,
    targetId: "huge_opus",
    baseStats: state.playerStats,
    currentRun: {
      targets: [{ id: "huge_opus", winRate: 1, p90Seconds: 5, remainingToMax: 10 }],
    },
    trials: 10,
  });
  const graphiteEV = plan.runEV.currencies.Graphite;
  assert.ok(graphiteEV);
  assert.equal(Amount.from(graphiteEV.battleExpectedPerRun).e, 400);
  assert.equal(Amount.from(plan.runEV.sketches[0].expectedCurrencies.Graphite).e, 400);
});

test("3. [P2] steamToolCost accounts for multiverse.resolvedEffects.toolCostMultiplier", () => {
  // GRAPHITE_PUMP costs 5 Wax. With toolCostMultiplier = 4, effective cost is 5 / (1 + 4) = 1 Wax.
  const stateWithEffect = baseSteamState({
    graphiteGeneratorUnlocked: false,
    currencies: { Wax: 1 },
    multiverse: {
      currentUniverseId: "mv-original",
      firstClearPerkIds: [],
      resolvedEffects: { toolCostMultiplier: 4 },
    },
  });
  const bought = prepareFarmTools(stateWithEffect, stateWithEffect.playerStats, {}, []);
  assert.equal(bought.state.graphiteGeneratorUnlocked, true);
  assert.equal(bought.unlocked.some((tool) => tool.id === "GRAPHITE_PUMP"), true);
  assert.equal(bought.state.currencies.Wax, 0);

  // Without toolCostMultiplier, 1 Wax is not enough to buy GRAPHITE_PUMP (cost 5).
  const stateWithoutEffect = baseSteamState({
    graphiteGeneratorUnlocked: false,
    currencies: { Wax: 1 },
  });
  const notBought = prepareFarmTools(stateWithoutEffect, stateWithoutEffect.playerStats, {}, []);
  assert.equal(notBought.state.graphiteGeneratorUnlocked, false);
  assert.equal(notBought.unlocked.length, 0);
});

test("4. [P2] applyMeditation in route.js does not double-reduce meditationCooldownMax for Full Steam saves", () => {
  const sketch = {
    id: "med_target",
    name: "Med Target",
    rarity: "rough",
    stats: { maxHp: 10, attack: 1, attackSpeed: 3000, bleedChance: 15 },
    rewards: [],
  };
  const steamState = baseSteamState({
    preBattleMeditationUnlocked: true,
    fundamentals: {
      maxVictories: 10,
      meditationCooldownMax: 600,
      meditationCooldownReduction: 10,
    },
    availableSketches: ["med_target"],
  });

  const steamRoute = simulateRoute({
    sketches: { med_target: sketch },
    state: steamState,
    baseStats: { ...steamState.playerStats, bleedChance: 20 },
    meditation: { sketchId: "med_target", zone: "gold", stats: ["bleedChance"] },
  });
  assert.equal(steamRoute.meditation.applied, true);
  assert.equal(steamRoute.meditation.cooldownSeconds, 600);

  // Non-Steam save still applies percentage reduction.
  const nonSteamRoute = simulateRoute({
    sketches: { med_target: sketch },
    state: {
      fundamentals: { maxVictories: 10, meditationCooldownMax: 300, meditationCooldownReduction: 10 },
      sketchVictories: {},
    },
    baseStats: { maxHp: 100, attack: 50, attackSpeed: 3000, bleedChance: 10 },
    meditation: { sketchId: "med_target", zone: "normal", stats: ["bleedChance"] },
  });
  assert.equal(nonSteamRoute.meditation.applied, true);
  assert.equal(nonSteamRoute.meditation.cooldownSeconds, 270);
});

test("5. [P3] farmFreshBoard keeps free Clean Slate switch when freeTools covers cleanSlateUnlocked", () => {
  const sketch = {
    id: "easy_scrap",
    name: "Easy Scrap",
    rarity: "scrap",
    stats: { maxHp: 1, attack: 0, attackSpeed: 3000 },
    rewards: [],
    currencyRewards: [],
  };
  const saved = baseSteamState({
    fundamentals: { maxVictories: 1, freeTools: 41 },
    cleanSlateUnlocked: true,
    cleanSlateActive: true,
    autoChallengeUnlocked: true,
    autoChallengeActive: true,
    availableSketches: ["easy_scrap"],
  });
  const start = nextRedrawStart(saved, saved.playerStats);
  const farm = farmFreshBoard({
    sketches: { easy_scrap: sketch },
    start,
    saved,
    board: ["easy_scrap"],
    trials: 4,
    waitSeconds: 0,
  });
  assert.deepEqual(farm.maxed, ["easy_scrap"]);
});

test("6. [P3] runBuyAllMode enables priority filtering immediately after purchasing fund-buy-all-filter", () => {
  const skillTree = {
    root: {
      id: "root",
      name: "Root",
      parentId: null,
      baseCost: 1,
      costMultiplier: 10,
      maxLevel: 1,
      effectType: "ATK_PERCENT",
      effectPerLevel: 10,
    },
    "fund-buy-all-filter": {
      id: "fund-buy-all-filter",
      name: "Selective Study",
      parentId: "root",
      baseCost: 10,
      costMultiplier: 1,
      maxLevel: 1,
      effectType: "BUY_ALL_FILTER",
      effectPerLevel: 1,
    },
    "skipped-sibling": {
      id: "skipped-sibling",
      name: "Skipped Sibling",
      parentId: "root",
      baseCost: 10,
      costMultiplier: 1,
      maxLevel: 1,
      effectType: "HP_PERCENT",
      effectPerLevel: 10,
    },
    "low-priority": {
      id: "low-priority",
      name: "Low Priority",
      parentId: "fund-buy-all-filter",
      baseCost: 100,
      costMultiplier: 1,
      maxLevel: 1,
      effectType: "ARMOR_PERCENT",
      effectPerLevel: 10,
    },
    "high-priority": {
      id: "high-priority",
      name: "High Priority",
      parentId: "fund-buy-all-filter",
      baseCost: 100,
      costMultiplier: 1,
      maxLevel: 1,
      effectType: "REGEN_PERCENT",
      effectPerLevel: 10,
    },
  };

  const state = baseSteamState({
    quintessence: "110",
    pendingQuintessence: "0",
    redrawCount: 1,
    skillLevels: { root: 1 },
    skillTreeAllPurchasePriorities: {
      "skipped-sibling": 0,
      "low-priority": 3,
      "high-priority": 1,
    },
    [Symbol.for("steamSkillCatalog")]: undefined,
  });

  // Pass custom catalog via STEAM_SKILL_CATALOG symbol by importing it dynamically.
  return import("../src/steam-skill-catalog.js").then(({ STEAM_SKILL_CATALOG }) => {
    state[STEAM_SKILL_CATALOG] = skillTree;
    const result = projectPostRedrawSkillPurchases(state, {
      strategy: "buy-all-max",
      alreadyRedrawn: true,
      budgetQuintessence: "110",
    });
    const boughtIds = result.summary.entries.map((entry) => entry.id);
    assert.ok(boughtIds.includes("fund-buy-all-filter"), "Selective Study should be bought");
    assert.ok(!boughtIds.includes("skipped-sibling"), "Priority 0 sibling queued before Selective Study must be skipped");
    assert.ok(boughtIds.includes("high-priority"), "Priority 1 child should be bought before Priority 3 child");
    assert.ok(!boughtIds.includes("low-priority"), "Priority 3 child should not steal budget from Priority 1 child");
  });
});

test("7. [P3] planMeditation and what-if preserve PARTIAL_REWARDS across clearMeditation + addMeditation", () => {
  const sketch = {
    id: "bleed_sketch",
    name: "Bleed Sketch",
    rarity: "scrap",
    stats: { maxHp: 50, attack: 5, attackSpeed: 3000, bleedChance: 10 },
    rewards: [],
  };
  const state = baseSteamState({
    preBattleMeditationUnlocked: true,
    fundamentals: { maxVictories: 10, meditationCooldownMax: 600, meditationGoldZoneBonus: 20 },
    battleStats: { maxHp: 100, attack: 50, attackSpeed: 0, armor: 10 },
    playerStats: { maxHp: 110, attack: 51, attackSpeed: 3000, armor: 15, bleedChance: 40 },
    activeMeditationBuffs: [{ stat: "armor", multiplier: 1.5 }],
    availableSketches: ["bleed_sketch"],
  });

  const med = planMeditation({
    save: { state, meta: { savedAt: 1000 } },
    sketches: { bleed_sketch: sketch },
    targetId: "bleed_sketch",
    trials: 16,
  });
  assert.equal(med.status, "ranked");
  assert.equal(med.candidates.length, 1);

  const goldProj = projectGoldMeditation({
    state,
    baseStats: state.playerStats,
    meditation: { id: "bleed_sketch", stats: ["bleedChance"], multiplier: med.multiplier },
  });

  const whatIf = compareWhatIf({
    save: { state, meta: { savedAt: 1000 } },
    sketches: { bleed_sketch: sketch },
    targetId: "bleed_sketch",
    trials: 16,
    redrawTrials: 10,
    loadouts: [{ name: "Gold Bleed", meditation: { sketchId: "bleed_sketch", zone: "gold", stats: ["bleedChance"] } }],
  });
  assert.equal(whatIf.status, "ok");
  const medRow = whatIf.rows.find((row) => row.loadout.name === "Gold Bleed");
  assert.equal(medRow.fight.status, "ok");
  assert.equal(medRow.fight.stats.bleedChance, goldProj.stats.bleedChance);
  assert.equal(medRow.fight.stats.armor, goldProj.stats.armor);
});
