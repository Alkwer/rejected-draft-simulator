import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readGameBundle } from "../src/sketch-data.js";
import { STEAM_SKILL_CATALOG, parseSteamSkillTree } from "../src/steam-skill-catalog.js";
import { projectPostRedrawSkillPurchases, redrawCollectedQuintessence } from "../src/steam-skill-tree.js";

const BUNDLED_CATALOG = new URL("../data/steam-catalog.json", import.meta.url);

function sampleSkillTree() {
  return {
    root: {
      id: "root", name: "Rough Beginnings", maxLevel: 33, effectPerLevel: 1, effectType: "ROUGH_CHANCE",
      baseCost: "1e0", costMultiplier: "1e1", parentId: null, category: "rarities",
    },
    "rarity-2": {
      id: "rarity-2", name: "Divine Inspiration", maxLevel: 10, effectPerLevel: 0.15, effectType: "OPUS_CHANCE",
      baseCost: "1e2", costMultiplier: "1e1", parentId: "root", category: "rarities",
      rarityLock: { rarity: "framed", count: 2 },
    },
    "archive-targeted-redraw-min-chance": {
      id: "archive-targeted-redraw-min-chance", name: "Higher Expectations", maxLevel: 7, effectPerLevel: 1,
      effectType: "TARGETED_REDRAW_MIN_CHANCE", baseCost: "1e3", costMultiplier: "1e2",
      parentId: "root", category: "archive",
    },
    "stats-1": {
      id: "stats-1", name: "Thick Canvas", maxLevel: 10, effectPerLevel: 25, effectType: "HP_PERCENT",
      baseCost: "1e1", costMultiplier: "1e1", parentId: "root", category: "stats",
    },
    "stats-2": {
      id: "stats-2", name: "Bold Strokes", maxLevel: 10, effectPerLevel: 20, effectType: "ATK_PERCENT",
      baseCost: "2e1", costMultiplier: "1e1", parentId: "stats-1", category: "stats",
    },
    "gen-over-2": {
      id: "gen-over-2", name: "Wax Overclock", maxLevel: 5, effectPerLevel: 1, effectType: "WAX_GENERATOR_MULTIPLIER",
      baseCost: "1e2", costMultiplier: "1e2", parentId: "root", category: "generators",
    },
    "fund-gen-double": {
      id: "fund-gen-double", name: "Industrial Overclock", maxLevel: 5, effectPerLevel: 1,
      effectType: "GENERATOR_MULTIPLIER_EXPONENT", baseCost: "5e2", costMultiplier: "1e2",
      parentId: "root", category: "fundamentals",
    },
    "fund-winning": {
      id: "fund-winning", name: "Winning", maxLevel: 5, effectPerLevel: 10, effectType: "MAX_VICTORIES",
      baseCost: "1e2", costMultiplier: "1e3", parentId: "root", category: "fundamentals",
    },
    "fund-feat-base": {
      id: "fund-feat-base", name: "Medal Mastery", maxLevel: 5, effectPerLevel: 0.001, effectType: "FEAT_BASE",
      baseCost: "1e2", costMultiplier: "1e2", parentId: "root", category: "fundamentals",
      sketchLockId: "froyd",
    },
    "shop-time-skip": {
      id: "shop-time-skip", name: "Temporal Skips", maxLevel: 1, effectPerLevel: 1, effectType: "TIME_SKIP_UNLOCK",
      baseCost: "1e1", costMultiplier: "1e0", parentId: "root", category: "shop",
    },
  };
}

function baseSteamState(overrides = {}) {
  return {
    saveProfile: "steam",
    gameMode: "standard",
    redrawCount: 10,
    activeTime: 1200,
    offlineTime: 0,
    quintessence: "0",
    pendingQuintessence: "0",
    totalQuintessenceGained: "1e3",
    skillLevels: { root: "1" },
    disabledSkills: {},
    skillTreeAllPurchasePriorities: {},
    percentBuyAmount: 5,
    glossaryUnlocks: ["r1", "f1", "f2"],
    glossaryRarityCounts: { scrap: 1, rough: 1, framed: 2, opus: 0, masterpiece: 0 },
    rarityChances: { scrap: 100, rough: 1, framed: 0, opus: 0, masterpiece: 0 },
    achievedMedals: ["m1", "m2", "m3"],
    purchasedMedals: ["m1", "m2"],
    multiverse: { currentUniverseId: "mv-original", totalArtistClears: 0, completedUniverseIds: [], resolvedEffects: {} },
    fundamentals: {
      roughRarity: 1, framedRarity: 0, opusRarity: 0, masterpieceRarity: 0,
      hpIncrease: 0, attackIncrease: 0, maxVictories: 10,
      generatorMultiplier: 1, waxGeneratorMultiplier: 1,
      targetedRedrawMinChance: 0.1, featBase: 1.01, featMedalMultiplier: 1.02112101,
      timeSkipsUnlocked: 0, maxTimeSkips: 4,
    },
    [STEAM_SKILL_CATALOG]: sampleSkillTree(),
    ...overrides,
  };
}

test("bundled Steam catalog contains the complete Steam skill tree", () => {
  const bundle = readGameBundle(fileURLToPath(BUNDLED_CATALOG));
  assert.ok(bundle.skillTree);
  assert.equal(Object.keys(bundle.skillTree).length, 238);
  assert.equal(bundle.skillTree.root.effectType, "ROUGH_CHANCE");
  assert.equal(bundle.skillTree["rarity-2"].effectType, "OPUS_CHANCE");
  assert.equal(bundle.skillTree["archive-targeted-redraw-min-chance"].effectType, "TARGETED_REDRAW_MIN_CHANCE");
  assert.equal(bundle.skillTree["stats-hidden-upgrades"].baseCost, "1e222");
  assert.equal(bundle.skillTree["archive-targeted-redraw-instant"].sketchLockId, "froyd");
});

test("parseSteamSkillTree rejects missing or malformed definitions", () => {
  assert.throws(() => parseSteamSkillTree("const x = 1;"), /Missing Steam skill tree/);
  assert.throws(
    () => parseSteamSkillTree('const di=[{id:"root",name:"Bad",maxLevel:0,effectPerLevel:1,effectType:"ROUGH_CHANCE",baseCost:new r(1),costMultiplier:new r(2),parentId:null}];'),
    /Unsupported Steam skill tree node: root/,
  );
});

test("redrawCollectedQuintessence applies first-redraw bonus, minutes divisor, and mv-brutal-3 expected payout", () => {
  const first = redrawCollectedQuintessence(baseSteamState({
    redrawCount: 0,
    quintessence: "50",
    pendingQuintessence: "500",
    totalQuintessenceGained: "0",
    multiverse: { currentUniverseId: "mv-original", resolvedEffects: { firstSoftcapAndRedrawQuintessenceBonus: 2000 } },
  }));
  assert.equal(Number(first.collectedQuintessence), 3500);
  assert.equal(Number(first.totalBudget), 3550);

  const easy5 = redrawCollectedQuintessence(baseSteamState({
    activeTime: 600,
    offlineTime: 0,
    pendingQuintessence: "1000",
    multiverse: { currentUniverseId: "mv-easy-5", resolvedEffects: {} },
  }));
  assert.equal(Number(easy5.collectedQuintessence), 100);

  const brutal3 = redrawCollectedQuintessence(baseSteamState({
    pendingQuintessence: "1000",
    multiverse: { currentUniverseId: "mv-brutal-3", resolvedEffects: {} },
  }));
  assert.equal(Number(brutal3.collectedQuintessence), 505);
});

test("cheapest-first unlocks children, respects locks and priorities, and updates fundamentals and rarityChances", () => {
  const state = baseSteamState({
    pendingQuintessence: "1e4",
    skillLevels: { root: "1", "fund-buy-all-filter": "1" },
    skillTreeAllPurchasePriorities: {
      "archive-targeted-redraw-min-chance": 1,
      "rarity-2": 1,
      "stats-1": 2,
      "stats-2": 2,
      "fund-winning": 0, // skipped by priority 0
      "gen-over-2": 2,
      "fund-gen-double": 2,
      "shop-time-skip": 2,
    },
  });
  const { state: after, summary } = projectPostRedrawSkillPurchases(state);
  assert.equal(summary.applied, true);
  assert.equal(after.pendingQuintessence, "0");
  assert.equal(Number(after.totalQuintessenceGained), 11000);
  // Priority 1 skills bought first: rarity-2 (cost 100 + 1000) and archive-targeted-redraw-min-chance (cost 1000).
  assert.ok(Number(after.skillLevels["rarity-2"]) >= 2);
  assert.equal(Number(after.skillLevels["archive-targeted-redraw-min-chance"]), 1);
  assert.ok(Math.abs(after.fundamentals.targetedRedrawMinChance - 0.09) < 1e-12);
  assert.ok(Math.abs(after.fundamentals.opusRarity - Number(after.skillLevels["rarity-2"]) * 0.15) < 1e-12);
  assert.equal(after.rarityChances.opus, after.fundamentals.opusRarity);
  // Priority 0 skill skipped.
  assert.equal(after.skillLevels["fund-winning"], undefined);
  assert.equal(after.fundamentals.maxVictories, 10);
  // Sketch-locked skill ("froyd" not in glossaryUnlocks) stays unbought.
  assert.equal(after.skillLevels["fund-feat-base"], undefined);
  // Child stats-2 unlocked once stats-1 reached level 1.
  assert.ok(Number(after.skillLevels["stats-1"]) >= 1);
  assert.ok(Number(after.skillLevels["stats-2"]) >= 1);
  // Generator multipliers and Temporal Skips charge refill applied.
  assert.equal(after.fundamentals.waxGeneratorMultiplier, 10 ** Number(after.skillLevels["gen-over-2"]));
  assert.equal(after.fundamentals.generatorMultiplier, 2 ** Number(after.skillLevels["fund-gen-double"]));
  assert.equal(after.fundamentals.timeSkipsUnlocked, 1);
  assert.equal(after.timeSkipCharges, 4);
});

test("buy-all-max and buy-all-percent follow catalog order while cheapest spreads across skills", () => {
  const state = baseSteamState({
    pendingQuintessence: "2e3",
    skillLevels: { root: "1" },
  });
  const cheapest = projectPostRedrawSkillPurchases(state, { strategy: "cheapest" });
  const buyMax = projectPostRedrawSkillPurchases(state, { strategy: "buy-all-max" });
  const buyPct = projectPostRedrawSkillPurchases(state, { strategy: "buy-all-percent", percentBuyAmount: 10 });

  // buy-all-max spends into root (first in catalog: 10 + 100 + 1000 = 1110) before later nodes.
  assert.equal(Number(buyMax.state.skillLevels.root), 4);
  // buy-all-percent caps each node at 10% of starting budget (200 Q), so root only buys 10 + 100 = 110.
  assert.equal(Number(buyPct.state.skillLevels.root), 3);
  assert.ok(cheapest.summary.skillsPurchased >= buyMax.summary.skillsPurchased);
  assert.equal(projectPostRedrawSkillPurchases(state, { strategy: "none" }).summary.applied, false);
  assert.equal(projectPostRedrawSkillPurchases(state, { alreadyRedrawn: true }).summary.applied, false);
});

test("featBase updates featMedalMultiplier, multiverse caps and discounts apply, and disabled skills skip fundamentals", () => {
  const state = baseSteamState({
    pendingQuintessence: "5e4",
    glossaryUnlocks: ["r1", "f1", "f2", "froyd"],
    disabledSkills: { "stats-1": true },
    multiverse: {
      currentUniverseId: "mv-original",
      totalArtistClears: 0,
      completedUniverseIds: [],
      resolvedEffects: { skillCostMultiplier: 1, roughBeginningsMaxLevelBonus: 5 },
    },
  });
  const { state: after } = projectPostRedrawSkillPurchases(state);
  // Disabled stats-1 still levels up, but its HP bonus does not apply.
  assert.ok(Number(after.skillLevels["stats-1"]) > 0);
  assert.equal(after.fundamentals.hpIncrease, 0);
  // Medal mastery bought and recomputed featMedalMultiplier with 2 purchased + 1 unenhanced medals.
  const featLv = Number(after.skillLevels["fund-feat-base"]);
  assert.ok(featLv >= 1);
  const expectedBase = 1.01 + featLv * 0.001;
  const expectedMult = (expectedBase ** 2) * (1 + (expectedBase - 1) / 10);
  assert.ok(Math.abs(after.fundamentals.featMedalMultiplier - expectedMult) < 1e-12);
});

test("multiverse no-effect skills are skipped and their children inherit the active ancestor", () => {
  const tree = {
    root: {
      id: "root", name: "Rough Beginnings", maxLevel: 5, effectPerLevel: 1, effectType: "ROUGH_CHANCE",
      baseCost: "1e0", costMultiplier: "1e1", parentId: null,
    },
    "opus-only": {
      id: "opus-only", name: "Opus Chance", maxLevel: 5, effectPerLevel: 1, effectType: "OPUS_CHANCE",
      baseCost: "1e1", costMultiplier: "1e1", parentId: "root",
    },
    "child-atk": {
      id: "child-atk", name: "Child ATK", maxLevel: 5, effectPerLevel: 20, effectType: "ATK_PERCENT",
      baseCost: "1e1", costMultiplier: "1e1", parentId: "opus-only",
    },
  };
  const state = baseSteamState({
    pendingQuintessence: "1e3",
    skillLevels: { root: "1" },
    multiverse: { currentUniverseId: "mv-easy-4", resolvedEffects: {} }, // opus disabled
    [STEAM_SKILL_CATALOG]: tree,
  });
  const { state: after } = projectPostRedrawSkillPurchases(state);
  assert.equal(after.skillLevels["opus-only"], undefined);
  assert.ok(Number(after.skillLevels["child-atk"]) >= 1);
  assert.ok(after.fundamentals.attackIncrease > 0);
});

test("mv-hard-5 aggregates guarantee-slot gains across multiple skills of the same rarity before dividing", () => {
  const tree = {
    "rough-a": {
      id: "rough-a", name: "Rough Abundance", maxLevel: 10, effectPerLevel: 1, effectType: "ROUGH_SKETCHES",
      baseCost: "1e0", costMultiplier: "1e0", parentId: null,
    },
    "rough-b": {
      id: "rough-b", name: "Rough Overload", maxLevel: 1, effectPerLevel: 1, effectType: "ROUGH_SKETCHES",
      baseCost: "1e0", costMultiplier: "1e0", parentId: null,
    },
  };
  // Starting at 8 + 0 = 8 -> ceil(8/4) = 2 slots. Buying +2 and +1 -> 11 -> ceil(11/4) = 3 slots (not 4).
  const state = baseSteamState({
    pendingQuintessence: "10",
    skillLevels: { "rough-a": "8" },
    multiverse: { currentUniverseId: "mv-hard-5", resolvedEffects: {} },
    fundamentals: { roughSketches: 2 },
    [STEAM_SKILL_CATALOG]: tree,
  });
  const { state: after } = projectPostRedrawSkillPurchases(state);
  assert.equal(Number(after.skillLevels["rough-a"]), 10);
  assert.equal(Number(after.skillLevels["rough-b"]), 1);
  assert.equal(after.fundamentals.roughSketches, 3);
});

test("cheapest-first revisits higher-priority children immediately after a lower-priority parent unlocks them", () => {
  const tree = {
    "archive-1": {
      id: "archive-1", name: "Essence Refinement", maxLevel: 1, effectPerLevel: 10, effectType: "QUINTESSENCE_GAIN",
      baseCost: "1e0", costMultiplier: "1e0", parentId: null,
    },
    "stats-1": {
      id: "stats-1", name: "Thick Canvas", maxLevel: 10, effectPerLevel: 25, effectType: "HP_PERCENT",
      baseCost: "2e0", costMultiplier: "2e0", parentId: "archive-1",
    },
    "stats-2": {
      id: "stats-2", name: "Bold Strokes", maxLevel: 10, effectPerLevel: 20, effectType: "ATK_PERCENT",
      baseCost: "2e0", costMultiplier: "2e0", parentId: "stats-1",
    },
  };
  const state = baseSteamState({
    pendingQuintessence: "100",
    skillLevels: { "archive-1": "1", "fund-buy-all-filter": "1" },
    skillTreeAllPurchasePriorities: { "stats-1": 2, "stats-2": 1 },
    fundamentals: { hpIncrease: 0, attackIncrease: 0 },
    [STEAM_SKILL_CATALOG]: tree,
  });
  const { state: after } = projectPostRedrawSkillPurchases(state);
  // stats-1 buys level 1 (2 Q), unlocking priority-1 stats-2 which buys 5 levels (2+4+8+16+32 = 62 Q)
  // before priority-2 stats-1 spends the leftover 36 Q on levels 2-4 (4+8+16 = 28 Q).
  assert.equal(Number(after.skillLevels["stats-2"]), 5);
  assert.equal(Number(after.skillLevels["stats-1"]), 4);
  assert.equal(after.fundamentals.attackIncrease, 100);
});
