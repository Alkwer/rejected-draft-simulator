// @ts-check
import { readFileSync } from "node:fs";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";

let bundledShopUpgrades;
let bundledSkillTree;

export function steamShopUpgrades(state) {
  if (state[STEAM_SHOP_CATALOG]) return state[STEAM_SHOP_CATALOG];
  bundledShopUpgrades ??= JSON.parse(readFileSync(new URL("../data/steam-catalog.json", import.meta.url), "utf8")).shopUpgrades;
  return bundledShopUpgrades;
}

export function steamSkillTree(state) {
  if (state?.[STEAM_SKILL_CATALOG]) return state[STEAM_SKILL_CATALOG];
  bundledSkillTree ??= JSON.parse(readFileSync(new URL("../data/steam-catalog.json", import.meta.url), "utf8")).skillTree ?? {};
  return bundledSkillTree;
}

// Player stat definitions verified in Steam build 26885190.
export const STEAM_PLAYER_BASE_STATS = {
  maxHp: 10,
  attack: 1,
  minDamage: 75,
  maxDamage: 125,
  attackSpeed: 3e3,
  critDmg: 150,
  execute: 100,
  berserk: 100,
  parryDmg: 5,
  burnDamage: 1,
  goldenLuckDamage: 150,
};

export const STEAM_PLAYER_STAT_GROUPS = {
  buff: "hasteChance leapChance energyWaveChance inspirationChance thornsChance resonanceChance".split(" "),
  debuff: "bleedChance burnChance burnDamage hinderChance plagueChance poisonChance hypnotizeChance slowChance frailtyChance freezeChance electrocuteChance curseChance blackFlameChance bananaPeelChance balloonChance hotPotatoChance brittleChance irradiateChance exacerbateChance woundChance paralysisChance".split(" "),
  utility: "attackSpeed lifesteal parry hinderChance hypnotizeChance slowChance frailtyChance freezeChance hasteChance opacity remedy bananaPeelChance balloonChance brittleChance thornsChance isolation purgeChance interceptChance grappleChance elementalManipulationChance diseaseSpreadChance".split(" "),
  offense: "attack minDamage maxDamage attackSpeed lifesteal critChance critDmg accuracy armorPen execute berserk parryDmg counter bleedChance burnChance burnDamage plagueChance poisonChance hypnotizeChance multiStrikeChance energyWaveChance electrocuteChance curseChance blackFlameChance surrealism inspirationChance hotPotatoChance goldenLuckChance goldenLuckDamage irradiateChance purgeChance woundChance paralysisChance grappleChance elementalManipulationChance diseaseSpreadChance".split(" "),
  defense: "maxHp regen dodge lifesteal armor parry glancingBlow counter blockChance blockAmount leapChance absorb opacity varnish isolation interceptChance".split(" "),
  chance: "dodge critChance accuracy parry glancingBlow counter bleedChance burnChance hinderChance plagueChance poisonChance hypnotizeChance slowChance frailtyChance freezeChance multiStrikeChance blockChance hasteChance leapChance energyWaveChance electrocuteChance curseChance blackFlameChance bananaPeelChance varnish surrealism inspirationChance balloonChance hotPotatoChance brittleChance thornsChance goldenLuckChance irradiateChance exacerbateChance resonanceChance purgeChance interceptChance woundChance paralysisChance grappleChance elementalManipulationChance diseaseSpreadChance".split(" "),
};

export const STEAM_PLAYER_STAT_FUNDAMENTALS = new Set("attack maxHp regen armor armorPen dodge minDamage maxDamage lifesteal execute blockChance blockAmount accuracy bleedChance plagueChance burnChance burnDamage electrocuteChance curseChance absorb irradiateChance parry parryDmg critChance critDmg glancingBlow counter opacity poisonChance thornsChance multiStrikeChance freezeChance remedy hinderChance hypnotizeChance slowChance frailtyChance hasteChance energyWaveChance".split(" "));

// Flat and battle-income based Steam generators in build 26885190.
export const STEAM_GENERATORS = [
  ["graphiteGeneratorUnlocked", "Graphite", 0.5],
  ["waxGeneratorUnlocked", "Wax", 0.5],
  ["photonGeneratorUnlocked", "Photon", 1],
  ["graphitePlusUnlocked", "Graphite"],
  ["waxOverdriveUnlocked", "Wax"],
  ["charcoalOverdriveUnlocked", "Charcoal"],
  ["coffeeGeneratorUnlocked", "Coffee"],
  ["markerGeneratorUnlocked", "Marker"],
  ["inkGeneratorUnlocked", "Ink"],
  ["acrylicGeneratorUnlocked", "Acrylic"],
  ["sprayGeneratorUnlocked", "Spray"],
  ["photonOverdriveUnlocked", "Photon"],
];

// Shop tools that affect combat, generators, or upgrade prices in Steam build 27080706.
export const STEAM_RUN_TOOLS = [
  { id: "GRAPHITE_PUMP", flag: "graphiteGeneratorUnlocked", name: "Graphite Pump", cost: 5, currency: "Wax" },
  { id: "SOFT_ERASER", flag: "graphiteDiscountUnlocked", name: "Soft Eraser", cost: 5, currency: "Charcoal" },
  { id: "REWARD_BOOSTER", flag: "rewardBoosterUnlocked", name: "Reward Booster", cost: 50, currency: "Coffee" },
  { id: "WAX_GENERATOR", flag: "waxGeneratorUnlocked", name: "Wax Generator", cost: 500, currency: "Wax" },
  { id: "GRAPHITE_PLUS", flag: "graphitePlusUnlocked", name: "Graphite Plus", cost: 1e3, currency: "Charcoal" },
  { id: "CHARCOAL_OVERDRIVE", flag: "charcoalOverdriveUnlocked", name: "Charcoal Overdrive", cost: 1e6, currency: "Graphite" },
  { id: "WAX_OVERDRIVE", flag: "waxOverdriveUnlocked", name: "Wax Overdrive", cost: 1e3, currency: "Marker" },
  { id: "COFFEE_GENERATOR", flag: "coffeeGeneratorUnlocked", name: "Coffee Generator", cost: 1e6, currency: "Wax" },
  { id: "INK_GENERATOR", flag: "inkGeneratorUnlocked", name: "Ink Generator", cost: 1e6, currency: "Coffee" },
  { id: "MARKER_GENERATOR", flag: "markerGeneratorUnlocked", name: "Marker Generator", cost: 1e6, currency: "Ink" },
  { id: "COFFEE_DISCOUNT", flag: "coffeeDiscountUnlocked", name: "Coffee Discount", cost: 1e6, currency: "Marker" },
  { id: "WAX_DISCOUNT", flag: "waxDiscountUnlocked", name: "Wax Discount", cost: 50, currency: "Acrylic" },
  // Buying an active protocol switches it on. Victory Lap adds 1 + extraVictoriesPerWin credits to each win.
  { id: "VICTORY_LAP", flag: "victoryLapUnlocked", activeFlag: "victoryLapActive", name: "Victory Lap", cost: 1e12, currency: "Ink" },
  { id: "CHARCOAL_DISCOUNT", flag: "charcoalDiscountUnlocked", name: "Charcoal Discount", cost: 1e9, currency: "Coffee" },
  { id: "INK_DISCOUNT", flag: "inkDiscountUnlocked", name: "Ink Discount", cost: 5e5, currency: "Acrylic" },
  { id: "PRE_BATTLE_MEDITATION", flag: "preBattleMeditationUnlocked", name: "Pre-Battle Meditation", cost: 10, currency: "Spray" },
  { id: "MARKER_DISCOUNT", flag: "markerDiscountUnlocked", name: "Marker Discount", cost: 1e3, currency: "Spray" },
  { id: "PRECISE_ERASER", flag: "preciseEraserUnlocked", name: "Precise Eraser", cost: 5e12, currency: "Coffee" },
  { id: "ACRYLIC_DISCOUNT", flag: "acrylicDiscountUnlocked", name: "Acrylic Discount", cost: 1e6, currency: "Spray" },
  { id: "ACRYLIC_GENERATOR", flag: "acrylicGeneratorUnlocked", name: "Acrylic Generator", cost: 1e16, currency: "Marker" },
  { id: "SPRAY_GENERATOR", flag: "sprayGeneratorUnlocked", name: "Spray Generator", cost: 1e18, currency: "Acrylic" },
  // Auto Swapper waits for Sketch Swapper, which Tool Auto-Buy purchases during the run.
  { id: "SKETCH_SWAPPER", flag: "sketchSwapperUnlocked", name: "Sketch Swapper", cost: 1e33, currency: "Wax" },
  { id: "PHOTON_GENERATOR", flag: "photonGeneratorUnlocked", name: "Photon Generator", cost: 200, currency: "Photon" },
  { id: "SPRAY_DISCOUNT", flag: "sprayDiscountUnlocked", name: "Spray Discount", cost: 1e7, currency: "Photon" },
  { id: "PHOTON_OVERDRIVE", flag: "photonOverdriveUnlocked", name: "Photon Overdrive", cost: 1e20, currency: "Spray" },
  { id: "GRAPHITE_SUPER_DISCOUNT", flag: "graphiteSuperDiscountUnlocked", name: "Graphite Super Discount", cost: 1e21, currency: "Photon" },
  { id: "CHARCOAL_SUPER_DISCOUNT", flag: "charcoalSuperDiscountUnlocked", name: "Charcoal Super Discount", cost: 5, currency: "Gold Leaf" },
  { id: "PHOTON_DISCOUNT", flag: "photonDiscountUnlocked", name: "Photon Discount", cost: 100, currency: "Gold Leaf" },
];

// Every Steam shop tool in the game's catalog order (build 27222381). A redraw unlocks the
// first `fundamentals.freeTools` of them for free and keeps a free active protocol's switch.
export const STEAM_TOOL_ORDER = [
  "autoChallengeUnlocked", "autoRetryUnlocked", "graphiteGeneratorUnlocked", "sketchHidingUnlocked",
  "graphiteDiscountUnlocked", "autoAdvanceUnlocked", "rewardBoosterUnlocked", "waxGeneratorUnlocked",
  "graphitePlusUnlocked", "reviewAuditUnlocked", "buyMaxUnlocked", "autoBuyUnlocked", "charcoalOverdriveUnlocked",
  "autoHideMaxedUnlocked", "waxOverdriveUnlocked", "coffeeGeneratorUnlocked", "rewardsFilterUnlocked",
  "conceptualBridgeUnlocked", "inkGeneratorUnlocked", "masterAutoBuyUnlocked", "randomizerUnlocked",
  "markerGeneratorUnlocked", "showdownUnlocked", "coffeeDiscountUnlocked", "waxDiscountUnlocked",
  "rarityFiltersUnlocked", "victoryLapUnlocked", "charcoalDiscountUnlocked", "popCritiqueUnlocked",
  "inkDiscountUnlocked", "preBattleMeditationUnlocked", "markerDiscountUnlocked", "preciseEraserUnlocked",
  "acrylicDiscountUnlocked", "acrylicGeneratorUnlocked", "sprayGeneratorUnlocked", "sketchSwapperUnlocked",
  "photonGeneratorUnlocked", "sprayDiscountUnlocked", "photonOverdriveUnlocked", "cleanSlateUnlocked",
  "buddhaModeUnlocked", "graphiteSuperDiscountUnlocked", "charcoalSuperDiscountUnlocked", "photonDiscountUnlocked",
  "underdogCommissionUnlocked", "medalXRayUnlocked",
];

/** Generator tools a redraw keeps with the preserve-generator-tools perk. The Photon Generator always locks again. */
export function steamKeptGeneratorFlags(state) {
  // Only mv-hard-2 limits tool purchases, which turns the perk off there.
  if (!state?.multiverse?.firstClearPerkIds?.includes("preserve-generator-tools")
    || state.multiverse.currentUniverseId === "mv-hard-2") return new Set();
  return new Set(STEAM_GENERATORS.map(([flag]) => flag)
    .filter(flag => flag !== "photonGeneratorUnlocked" && state[flag] === true));
}

/** The balance a redraw keeps with the preserve-redraw-currency perk: the chosen currency, or Graphite before any choice. */
export function steamCarriedCurrencies(state) {
  if (!state?.multiverse?.firstClearPerkIds?.includes("preserve-redraw-currency")) return {};
  const currency = state.hasChosenRedrawCarryCurrency ? state.redrawCarryCurrency : "Graphite";
  const balance = currency ? state.currencies?.[currency] : null;
  return balance == null ? {} : { [currency]: balance };
}

export function steamFreeToolFlags(fundamentals = {}) {
  const count = Math.max(0, Math.floor(Number(fundamentals?.freeTools) || 0));
  return new Set(STEAM_TOOL_ORDER.slice(0, count));
}
