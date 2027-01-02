import { isFullSteamSave, toNumber } from "./save.js";
import { steamSkillTree } from "./steam-economy-data.js";
import { Amount, InvalidProjection } from "./steam-quintessence.js";

const CURRENCIES = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
const MEDAL_CAP = 120;

// Multiverse skill-level cap bonuses (`Vs` in Steam data-skill-tree).
const SKILL_MAX_LEVEL_EFFECTS = Object.freeze({
  root: "roughBeginningsMaxLevelBonus",
  "rarity-1": "refinedLinesMaxLevelBonus",
  "rarity-2": "divineInspirationMaxLevelBonus",
  "fund-time-skip-duration": "skipAmplificationMaxLevelBonus",
  "archive-1": "essenceRefinementMaxLevelBonus",
  "fund-overoverkill": "overoverkillMaxLevelBonus",
  "fund-less-decay": "lessDecayMaxLevelBonus",
  "shop-6-exp": "graphiteResonanceMaxLevelBonus",
  "shop-7-exp": "waxResonanceMaxLevelBonus",
  "shop-10-exp": "charcoalResonanceMaxLevelBonus",
  "shop-9-exp": "coffeeResonanceMaxLevelBonus",
  "shop-12-exp": "inkResonanceMaxLevelBonus",
  "shop-14-exp": "markerResonanceMaxLevelBonus",
  "shop-16-exp": "acrylicResonanceMaxLevelBonus",
  "shop-18-exp": "sprayResonanceMaxLevelBonus",
  "shop-20-exp": "photonResonanceMaxLevelBonus",
  "shop-22-exp": "goldLeafResonanceMaxLevelBonus",
});

// Multiverse universe constraints affecting skill purchases, redraw Q payout, and fundamentals.
const UNIVERSE_CONSTRAINTS = Object.freeze({
  "mv-original": {},
  "mv-easy-1": { currencyRewardOnly: ["Graphite", "Wax", "Charcoal", "Coffee", "Ink"], disabledRarities: ["framed", "opus", "masterpiece"], featMedalBaseMultiplier: 1.1 },
  "mv-easy-2": { rarityOddsMultiplier: 2, disabledRarities: ["masterpiece"] },
  "mv-easy-3": { rarityOddsMultiplier: 0.25, disabledRarities: ["framed", "opus", "masterpiece"] },
  "mv-easy-4": { conceptCurrencyOnly: ["Graphite"], disabledRarities: ["opus", "masterpiece"] },
  "mv-easy-5": { currencyRewardOnly: ["Graphite", "Wax"], quintessenceRedrawMinutesDivisor: true },
  "mv-medium-1": { currencyRewardDisabled: ["Coffee"] },
  "mv-medium-2": {},
  "mv-medium-3": {},
  "mv-medium-4": { disabledRarities: ["masterpiece"] },
  "mv-medium-5": { rarityOddsMultiplier: 2, guaranteedSketchSlotMultiplier: 2 },
  "mv-hard-1": { statUpgradesDisabled: true },
  "mv-hard-2": { currencyRewardDisabled: ["Photon"], disableFreeTools: true },
  "mv-hard-3": { rarityOddsMultiplier: 0.25 },
  "mv-hard-4": { disabledRarities: ["masterpiece"] },
  "mv-hard-5": { rarityOddsMultiplier: 0.1, guaranteedSketchSlotDivisor: 4 },
  "mv-brutal-1": {},
  "mv-brutal-2": {},
  "mv-brutal-3": { randomPendingQuintessencePayout: true },
});

const RARITY_EFFECT_MAP = Object.freeze({
  ROUGH_CHANCE: "rough", FRAMED_CHANCE: "framed", OPUS_CHANCE: "opus", MASTERPIECE_CHANCE: "masterpiece",
  ROUGH_SKETCHES: "rough", FRAMED_SKETCHES: "framed", OPUS_SKETCHES: "opus", MASTERPIECE_SKETCHES: "masterpiece",
  ROUGH_BANISH_SLOTS: "rough", FRAMED_BANISH_SLOTS: "framed", OPUS_BANISH_SLOTS: "opus", MASTERPIECE_BANISH_SLOTS: "masterpiece",
  SHOWDOWN_OPUS: "opus", SHOWDOWN_MASTERPIECE: "masterpiece",
  REWARD_BOOSTER_FRAMED: "framed", REWARD_BOOSTER_OPUS: "opus", REWARD_BOOSTER_OPUS_DIVIDER: "opus", REWARD_BOOSTER_MASTERPIECE: "masterpiece",
  OPUS_ERASER: "opus", MASTERPIECE_ERASER: "masterpiece", MASTERPIECE_SWAPPER: "masterpiece",
});

const MULTI_RARITY_EFFECT_MAP = Object.freeze({
  MEDITATION_FRAMED: ["framed", "opus", "masterpiece"],
  MEDITATION_OPUS: ["opus", "masterpiece"],
  MEDITATION_MASTERPIECE: ["masterpiece"],
});

const CONCEPT_EFFECT_CURRENCY = Object.freeze({
  WAX_CONCEPT_PRODUCTION: "Wax", CHARCOAL_CONCEPT_PRODUCTION: "Charcoal", COFFEE_CONCEPT_PRODUCTION: "Coffee",
  INK_CONCEPT_PRODUCTION: "Ink", MARKER_CONCEPT_PRODUCTION: "Marker", ACRYLIC_CONCEPT_PRODUCTION: "Acrylic",
  SPRAY_CONCEPT_PRODUCTION: "Spray", PHOTON_CONCEPT_PRODUCTION: "Photon", GOLD_LEAF_CONCEPT_PRODUCTION: "Gold Leaf",
});

const REWARD_EFFECT_CURRENCY = Object.freeze({
  GRAPHITE_REWARD: "Graphite", WAX_REWARD: "Wax", CHARCOAL_REWARD: "Charcoal", COFFEE_REWARD: "Coffee",
  INK_REWARD: "Ink", MARKER_REWARD: "Marker", ACRYLIC_REWARD: "Acrylic", SPRAY_REWARD: "Spray",
  PHOTON_REWARD: "Photon", GOLD_LEAF_REWARD: "Gold Leaf",
  GRAPHITE_REWARD_EXPONENT: "Graphite", WAX_REWARD_EXPONENT: "Wax", CHARCOAL_REWARD_EXPONENT: "Charcoal",
  COFFEE_REWARD_EXPONENT: "Coffee", INK_REWARD_EXPONENT: "Ink", MARKER_REWARD_EXPONENT: "Marker",
  ACRYLIC_REWARD_EXPONENT: "Acrylic", SPRAY_REWARD_EXPONENT: "Spray", PHOTON_REWARD_EXPONENT: "Photon",
  GOLD_LEAF_REWARD_EXPONENT: "Gold Leaf",
});

const RARITY_VICTORY_CONCEPT_EFFECTS = Object.freeze({
  WAX_RARITY_VICTORY_CONCEPT_PRODUCTION: { currency: "Wax", rarity: "rough" },
  CHARCOAL_RARITY_VICTORY_CONCEPT_PRODUCTION: { currency: "Charcoal", rarity: "framed" },
  COFFEE_RARITY_VICTORY_CONCEPT_PRODUCTION: { currency: "Coffee", rarity: "opus" },
  INK_RARITY_VICTORY_CONCEPT_PRODUCTION: { currency: "Ink", rarity: "masterpiece" },
});

const STAT_UNLOCK_EFFECTS = new Set(["UNLOCK_HIDDEN_UPGRADES", "UNLOCK_MASTERPIECE_UPGRADES"]);

// Direct additive fundamental keys (effectPerLevel * deltaLevels added to key).
const ADDITIVE_FUNDAMENTAL_KEYS = Object.freeze({
  REGEN_PERCENT: "regenIncrease", ARMOR_PERCENT: "armorIncrease", DODGE_PERCENT: "dodgeIncrease",
  ATK_PERCENT: "attackIncrease", HP_PERCENT: "hpIncrease", QUINTESSENCE_GAIN: "quintessenceGain",
  LOOKAHEAD_BONUS: "lookahead", TIME_SKIP_DURATION: "timeSkipDurationMinutes", TIME_SKIP_CAP_BONUS: "maxTimeSkips",
  BATTLE_SPEEDUP_CAP: "maxBattleSpeedup", TIME_ACCELERATION_BONUS: "timeAcceleration",
  GRAPHITE_REWARD: "graphiteRewardMultiplier", WAX_REWARD: "waxRewardMultiplier", CHARCOAL_REWARD: "charcoalRewardMultiplier",
  COFFEE_REWARD: "coffeeRewardMultiplier", INK_REWARD: "inkRewardMultiplier", MARKER_REWARD: "markerRewardMultiplier",
  ACRYLIC_REWARD: "acrylicRewardMultiplier", SPRAY_REWARD: "sprayRewardMultiplier", PHOTON_REWARD: "photonRewardMultiplier",
  GOLD_LEAF_REWARD: "goldLeafRewardMultiplier",
  GRAPHITE_REWARD_EXPONENT: "graphiteRewardExponent", WAX_REWARD_EXPONENT: "waxRewardExponent",
  CHARCOAL_REWARD_EXPONENT: "charcoalRewardExponent", COFFEE_REWARD_EXPONENT: "coffeeRewardExponent",
  INK_REWARD_EXPONENT: "inkRewardExponent", MARKER_REWARD_EXPONENT: "markerRewardExponent",
  ACRYLIC_REWARD_EXPONENT: "acrylicRewardExponent", SPRAY_REWARD_EXPONENT: "sprayRewardExponent",
  PHOTON_REWARD_EXPONENT: "photonRewardExponent", GOLD_LEAF_REWARD_EXPONENT: "goldLeafRewardExponent",
  CRIT_CHANCE_PERCENT: "critChanceIncrease", CRIT_DAMAGE_PERCENT: "critDmgIncrease",
  GLANCING_BLOW_PERCENT: "glancingBlowIncrease", COUNTER_PERCENT: "counterIncrease",
  OPACITY_PERCENT: "opacityIncrease", POISON_CHANCE_PERCENT: "poisonChanceIncrease",
  THORNS_CHANCE_PERCENT: "thornsChanceIncrease", MULTI_STRIKE_CHANCE_PERCENT: "multiStrikeChanceIncrease",
  FREEZE_CHANCE_PERCENT: "freezeChanceIncrease", REMEDY_PERCENT: "remedyIncrease",
  PRECISE_ERASER_USE: "preciseEraserUses", REWARD_BOOSTER_USE: "rewardBoosterUses",
  REWARD_BOOSTER_POTENCY: "rewardBoosterEffect", SHOWDOWN_SKIP_CHANCE: "showdownSkipChance",
  SHOWDOWN_COOLDOWN: "showdownCooldownReduction", MEDITATION_GOLD_ZONE_EFFECT: "meditationGoldZoneBonus",
  MEDITATION_TEAL_ZONE_EFFECT: "meditationTealZoneBonus", MEDITATION_SKIP_GOLD_CHANCE: "meditationSkipGoldChance",
  MAX_VICTORIES: "maxVictories", QUINTESSENCE_PINNACLE: "quintessencePinnacle",
  OVERKILL_BONUS: "overkillMultiplier", EXTRA_VICTORIES_PER_WIN: "extraVictoriesPerWin",
  MIN_DAMAGE_PERCENT: "minDamageIncrease", FLOW_STATE: "flowStateLevel", MAX_DAMAGE_PERCENT: "maxDamageIncrease",
  ARMOR_PEN_PERCENT: "armorPenIncrease", LIFESTEAL_PERCENT: "lifestealIncrease", EXECUTE_PERCENT: "executeIncrease",
  BLOCK_CHANCE_PERCENT: "blockChanceIncrease", BLOCK_AMOUNT_PERCENT: "blockAmountIncrease",
  ROUGH_BANISH_SLOTS: "roughBanishSlots", FRAMED_BANISH_SLOTS: "framedBanishSlots",
  OPUS_BANISH_SLOTS: "opusBanishSlots", MASTERPIECE_BANISH_SLOTS: "masterpieceBanishSlots",
  ACCURACY_PERCENT: "accuracyIncrease", BLEED_CHANCE_PERCENT: "bleedChanceIncrease",
  PLAGUE_CHANCE_PERCENT: "plagueChanceIncrease", BURN_CHANCE_PERCENT: "burnChanceIncrease",
  BURN_DAMAGE_PERCENT: "burnDamageIncrease", ELECTROCUTE_CHANCE_PERCENT: "electrocuteChanceIncrease",
  CURSE_CHANCE_PERCENT: "curseChanceIncrease", ABSORB_PERCENT: "absorbIncrease",
  IRRADIATE_CHANCE_PERCENT: "irradiateChanceIncrease", PARRY_PERCENT: "parryIncrease",
  PARRY_DAMAGE_PERCENT: "parryDmgIncrease", SKETCH_SWAPPER_USE: "swapperUses",
  WAX_CONCEPT_PRODUCTION: "waxConceptBoost", CHARCOAL_CONCEPT_PRODUCTION: "charcoalConceptBoost",
  COFFEE_CONCEPT_PRODUCTION: "coffeeConceptBoost", INK_CONCEPT_PRODUCTION: "inkConceptBoost",
  MARKER_CONCEPT_PRODUCTION: "markerConceptBoost", ACRYLIC_CONCEPT_PRODUCTION: "acrylicConceptBoost",
  SPRAY_CONCEPT_PRODUCTION: "sprayConceptBoost", PHOTON_CONCEPT_PRODUCTION: "photonConceptBoost",
  GOLD_LEAF_CONCEPT_PRODUCTION: "goldLeafConceptBoost",
  HINDER_CHANCE_PERCENT: "hinderChanceIncrease", HYPNOTIZE_CHANCE_PERCENT: "hypnotizeChanceIncrease",
  SLOW_CHANCE_PERCENT: "slowChanceIncrease", FRAILTY_CHANCE_PERCENT: "frailtyChanceIncrease",
  HASTE_CHANCE_PERCENT: "hasteChanceIncrease", ENERGY_WAVE_CHANCE_PERCENT: "energyWaveChanceIncrease",
  INSPIRATION_CAP_BONUS: "inspirationCapBonus",
});

const UPGRADE_COST_KEYS = Object.freeze({
  GRAPHITE_UPGRADE_COST: "graphiteUpgradeCost", WAX_UPGRADE_COST: "waxUpgradeCost",
  CHARCOAL_UPGRADE_COST: "charcoalUpgradeCost", COFFEE_UPGRADE_COST: "coffeeUpgradeCost",
  INK_UPGRADE_COST: "inkUpgradeCost", MARKER_UPGRADE_COST: "markerUpgradeCost",
  ACRYLIC_UPGRADE_COST: "acrylicUpgradeCost", SPRAY_UPGRADE_COST: "sprayUpgradeCost",
  PHOTON_UPGRADE_COST: "photonUpgradeCost", GOLD_LEAF_UPGRADE_COST: "goldLeafUpgradeCost",
});

const POWER10_GENERATOR_KEYS = Object.freeze({
  GRAPHITE_GENERATOR_MULTIPLIER: "graphiteGeneratorMultiplier",
  WAX_GENERATOR_MULTIPLIER: "waxGeneratorMultiplier",
  CHARCOAL_GENERATOR_MULTIPLIER: "charcoalGeneratorMultiplier",
  COFFEE_GENERATOR_MULTIPLIER: "coffeeGeneratorMultiplier",
  INK_GENERATOR_MULTIPLIER: "inkGeneratorMultiplier",
  MARKER_GENERATOR_MULTIPLIER: "markerGeneratorMultiplier",
  ACRYLIC_GENERATOR_MULTIPLIER: "acrylicGeneratorMultiplier",
  SPRAY_GENERATOR_MULTIPLIER: "sprayGeneratorMultiplier",
  PHOTON_GENERATOR_MULTIPLIER: "photonGeneratorMultiplier",
  GOLD_LEAF_GENERATOR_MULTIPLIER: "goldLeafGeneratorMultiplier",
});

const FLAG_FUNDAMENTAL_KEYS = Object.freeze({
  RARITY_INSIGHT: "rarityInsight", NEGATIVE_REWARD_FILTER: "negativeRewardFilter",
  CUSTOM_CULL: "customCull", CULLED_MOMENTUM: "culledMomentum",
  CHALLENGE_QUEUE: "challengeQueueUnlocked", TARGETED_REDRAW: "targetedRedraw",
  BATTLE_SPEEDUP_UNLOCK: "battleSpeedupUnlocked", TIME_SKIP_UNLOCK: "timeSkipsUnlocked",
  AUTO_START_ON_REDRAW: "autoStartOnRedraw", BUY_ALL_SKILL_TREE: "buyAllSkills",
  REWARD_BOOSTER_FRAMED: "boosterFramed", REWARD_BOOSTER_OPUS: "boosterOpus",
  REWARD_BOOSTER_OPUS_DIVIDER: "boosterOpusDivider", REWARD_BOOSTER_MASTERPIECE: "boosterMasterpiece",
  OPUS_ERASER: "opusEraser", MASTERPIECE_ERASER: "masterpieceEraser",
  WAX_RARITY_VICTORY_CONCEPT_PRODUCTION: "waxRarityVictoryConceptBoost",
  CHARCOAL_RARITY_VICTORY_CONCEPT_PRODUCTION: "charcoalRarityVictoryConceptBoost",
  COFFEE_RARITY_VICTORY_CONCEPT_PRODUCTION: "coffeeRarityVictoryConceptBoost",
  INK_RARITY_VICTORY_CONCEPT_PRODUCTION: "inkRarityVictoryConceptBoost",
  TOOL_AUTOBUY: "toolAutoBuy", MASTERPIECE_SWAPPER: "masterpieceSwapper",
  TARGETED_REDRAW_INSTANT: "targetedRedrawInstant", TARGETED_REDRAW_SHORTCUTS: "targetedRedrawShortcuts",
  TARGETED_REDRAW_EXPLORATORY: "targetedRedrawExploratory",
  PORTFOLIO_PRIORITIZATION: "portfolioPriorityUnlocked", RANDOMIZER_PRIORITIZATION: "randomizerPriority",
  BOOSTER_AUTOMATION: "boosterAutomation", UNDERDOG_COMMISSION_PHOTON: "underdogCommissionPhoton",
  UNDERDOG_COMMISSION_SPRAY: "underdogCommissionSpray", EXPLORATORY_EXCLUSION: "exploratoryExclusion",
  REWARD_BOOSTER_RETROACTIVE: "rewardBoosterRetroactive",
});

const LEVEL_ASSIGN_KEYS = Object.freeze({
  SHOWDOWN_OPUS: "showdownOpusUnlocked", SHOWDOWN_MASTERPIECE: "showdownMasterpieceUnlocked",
  MEDITATION_PRIME: "meditationPrimeUnlocked", MEDITATION_FRAMED: "meditationFramedUnlocked",
  MEDITATION_OPUS: "meditationOpusUnlocked", MEDITATION_MASTERPIECE: "meditationMasterpieceUnlocked",
  MEDITATION_SKIP: "meditationSkipUnlocked", MEDITATION_CHOICE: "meditationChoiceUnlocked",
  MEDITATION_DEFENSE: "meditationDefenseUnlocked", MEDITATION_OFFENSE: "meditationOffenseUnlocked",
  BEYOND_MAX_VICTORIES: "beyondMaxVictories", PARAGON_GUARANTEE: "paragonGuarantee",
});

const RARITY_CHANCE_KEYS = Object.freeze({
  ROUGH_CHANCE: { key: "roughRarity", rarity: "rough" },
  FRAMED_CHANCE: { key: "framedRarity", rarity: "framed" },
  OPUS_CHANCE: { key: "opusRarity", rarity: "opus" },
  MASTERPIECE_CHANCE: { key: "masterpieceRarity", rarity: "masterpiece" },
});

const RARITY_SLOT_KEYS = Object.freeze({
  ROUGH_SKETCHES: "roughSketches",
  FRAMED_SKETCHES: "framedSketches",
  OPUS_SKETCHES: "opusSketches",
  MASTERPIECE_SKETCHES: "masterpieceSketches",
});

const ZERO = Amount.from(0);
const ONE = Amount.from(1);
export const VALID_SKILL_BUY_STRATEGIES = Object.freeze(["cheapest", "buy-all-max", "buy-all-percent", "none"]);

function amountPow(base, exponent) {
  if (exponent <= 0) return ONE;
  if (exponent === 1) return base;
  let result = ONE;
  let factor = base;
  let n = exponent;
  while (n > 0) {
    if (n & 1) result = result.times(factor);
    n >>= 1;
    if (n > 0) factor = factor.times(factor);
  }
  return result;
}

function amountLog10(amount) {
  return amount.m > 0 ? Math.log10(amount.m) + amount.e : -Infinity;
}

function safeAmount(value) {
  if (value == null) return ZERO;
  try {
    return Amount.from(value);
  } catch (error) {
    if (error instanceof InvalidProjection) return ZERO;
    throw error;
  }
}

function bulkBuySkill(budget, firstCost, multiplier, remainingCap) {
  if (remainingCap <= 0 || budget.compare(firstCost) < 0) return { levels: 0, totalCost: ZERO };
  if (multiplier.compare(ONE) <= 0) {
    const affordable = budget.div(firstCost).asNumber();
    const levels = Number.isFinite(affordable) ? Math.min(remainingCap, Math.floor(affordable)) : remainingCap;
    return levels > 0 ? { levels, totalCost: firstCost.times(Amount.from(levels)) } : { levels: 0, totalCost: ZERO };
  }
  const mMinus1 = multiplier.minus(ONE);
  const ratio = budget.times(mMinus1).div(firstCost).plus(ONE);
  const logMult = amountLog10(multiplier);
  let levels = logMult > 0 ? Math.min(remainingCap, Math.floor(amountLog10(ratio) / logMult)) : 0;
  const sumCost = k => (k > 0 ? firstCost.times(amountPow(multiplier, k).minus(ONE)).div(mMinus1) : ZERO);
  let totalCost = sumCost(levels);
  while (levels > 0 && totalCost.compare(budget) > 0) {
    levels--;
    totalCost = sumCost(levels);
  }
  while (levels < remainingCap) {
    const nextCost = sumCost(levels + 1);
    if (nextCost.compare(budget) <= 0) {
      levels++;
      totalCost = nextCost;
    } else {
      break;
    }
  }
  return { levels, totalCost };
}

function universeConstraints(state) {
  return UNIVERSE_CONSTRAINTS[state.multiverse?.currentUniverseId ?? "mv-original"] ?? {};
}

function disabledCurrenciesForConstraints(constraints) {
  const disabled = new Set(constraints.currencyRewardDisabled ?? []);
  if (constraints.currencyRewardOnly) {
    const allowed = new Set(constraints.currencyRewardOnly);
    for (const currency of CURRENCIES) {
      if (!allowed.has(currency)) disabled.add(currency);
    }
  }
  return disabled;
}

function noEffectSkillIds(state, nodes) {
  const constraints = universeConstraints(state);
  const disabledRarities = new Set(constraints.disabledRarities ?? []);
  const disabledCurrencies = disabledCurrenciesForConstraints(constraints);
  const conceptOnly = constraints.conceptCurrencyOnly ? new Set(constraints.conceptCurrencyOnly) : null;
  const noEffect = new Set();
  for (const node of nodes) {
    const type = node.effectType;
    const study = RARITY_VICTORY_CONCEPT_EFFECTS[type];
    if (study) {
      if (conceptOnly && !conceptOnly.has(study.currency)) {
        noEffect.add(node.id);
      } else if (disabledRarities.has(study.rarity) && !(toNumber(state.conceptVictoryBoostCounts?.[study.currency]) > 0)) {
        noEffect.add(node.id);
      }
      continue;
    }
    if (RARITY_EFFECT_MAP[type] && disabledRarities.has(RARITY_EFFECT_MAP[type])) {
      noEffect.add(node.id);
      continue;
    }
    if (MULTI_RARITY_EFFECT_MAP[type]?.every(rarity => disabledRarities.has(rarity))) {
      noEffect.add(node.id);
      continue;
    }
    if (CONCEPT_EFFECT_CURRENCY[type] && conceptOnly && !conceptOnly.has(CONCEPT_EFFECT_CURRENCY[type])) {
      noEffect.add(node.id);
      continue;
    }
    if (REWARD_EFFECT_CURRENCY[type] && disabledCurrencies.has(REWARD_EFFECT_CURRENCY[type])) {
      noEffect.add(node.id);
      continue;
    }
    if ((type === "UNDERDOG_COMMISSION_PHOTON" && disabledCurrencies.has("Photon"))
      || (type === "UNDERDOG_COMMISSION_SPRAY" && disabledCurrencies.has("Spray"))
      || (constraints.statUpgradesDisabled && STAT_UNLOCK_EFFECTS.has(type))
      || (constraints.disableFreeTools && type === "FREE_TOOLS")) {
      noEffect.add(node.id);
    }
  }
  return noEffect;
}

function skillMaxLevel(node, state) {
  const bonusKey = SKILL_MAX_LEVEL_EFFECTS[node.id];
  const bonus = bonusKey ? Math.max(0, Math.floor(toNumber(state.multiverse?.resolvedEffects?.[bonusKey]))) : 0;
  return node.maxLevel + bonus;
}

function skillCostScale(state) {
  const reduction = Math.max(0, toNumber(state.multiverse?.resolvedEffects?.skillCostMultiplier));
  return ONE.div(Amount.from(1 + reduction));
}

function toList(value) {
  if (Array.isArray(value)) return value;
  if (value instanceof Set) return [...value];
  return [];
}

function glossaryCountsForState(state, sketches) {
  if (state.glossaryRarityCounts && typeof state.glossaryRarityCounts === "object") {
    return state.glossaryRarityCounts;
  }
  const counts = { scrap: 0, rough: 0, framed: 0, opus: 0, masterpiece: 0 };
  if (sketches) {
    for (const id of toList(state.glossaryUnlocks)) {
      const rarity = sketches[id]?.rarity;
      if (rarity && Object.hasOwn(counts, rarity)) counts[rarity]++;
    }
  }
  return counts;
}

function featMedalMultiplier(featBase, state) {
  const purchased = new Set(toList(state.purchasedMedals));
  const achieved = toList(state.achievedMedals);
  let unenhanced = 0;
  for (const id of achieved) {
    if (!purchased.has(id)) unenhanced++;
  }
  const enhanced = Math.min(Math.max(0, purchased.size), MEDAL_CAP);
  const clampedUnenhanced = Math.min(Math.max(0, unenhanced), MEDAL_CAP - enhanced);
  const base = Number.isFinite(featBase) ? featBase : 1;
  const unenhancedBase = 1 + (base - 1) / 10;
  const total = (base ** enhanced) * (unenhancedBase ** clampedUnenhanced);
  return Number.isFinite(total) ? total : 1;
}

function applyPurchasedSkillDeltas(state, skillTree, beforeLevels, afterLevels) {
  const fundamentals = { ...(state.fundamentals ?? {}) };
  const disabled = state.disabledSkills ?? {};
  const constraints = universeConstraints(state);
  const disabledRarities = new Set(constraints.disabledRarities ?? []);
  const rarityOddsMultiplier = Math.max(0, constraints.rarityOddsMultiplier ?? 1);
  const slotMult = Math.max(0, constraints.guaranteedSketchSlotMultiplier ?? 1);
  const slotDiv = constraints.guaranteedSketchSlotDivisor ?? 1;
  const featBaseMult = Math.max(0, constraints.featMedalBaseMultiplier ?? 1);
  const disableFreeTools = constraints.disableFreeTools === true;
  const sideEffects = {};
  const slotGainsByType = {};
  let featBaseChanged = false;
  let rarityChanged = false;

  for (const [id, afterLevel] of Object.entries(afterLevels)) {
    const beforeLevel = beforeLevels[id] ?? 0;
    const delta = afterLevel - beforeLevel;
    if (!(delta > 0) || disabled[id]) continue;
    const node = skillTree[id];
    if (!node) continue;
    const type = node.effectType;
    const gain = node.effectPerLevel * delta;

    if (Object.hasOwn(ADDITIVE_FUNDAMENTAL_KEYS, type)) {
      const key = ADDITIVE_FUNDAMENTAL_KEYS[type];
      fundamentals[key] = toNumber(fundamentals[key]) + gain;
      continue;
    }
    if (Object.hasOwn(UPGRADE_COST_KEYS, type)) {
      const key = UPGRADE_COST_KEYS[type];
      fundamentals[key] = Math.min(99, toNumber(fundamentals[key]) + gain);
      continue;
    }
    if (Object.hasOwn(POWER10_GENERATOR_KEYS, type)) {
      const key = POWER10_GENERATOR_KEYS[type];
      fundamentals[key] = (toNumber(fundamentals[key], 1) || 1) * (10 ** delta);
      continue;
    }
    if (Object.hasOwn(FLAG_FUNDAMENTAL_KEYS, type)) {
      const key = FLAG_FUNDAMENTAL_KEYS[type];
      fundamentals[key] = 1;
      if (type === "PORTFOLIO_PRIORITIZATION") sideEffects.portfolioPriorityUnlocked = true;
      if (type === "BUY_ALL_SKILL_TREE") sideEffects.skillTreeBuyAllUnlocked = true;
      continue;
    }
    if (Object.hasOwn(LEVEL_ASSIGN_KEYS, type)) {
      fundamentals[LEVEL_ASSIGN_KEYS[type]] = afterLevel;
      continue;
    }
    if (Object.hasOwn(RARITY_CHANCE_KEYS, type)) {
      const { key, rarity } = RARITY_CHANCE_KEYS[type];
      if (!disabledRarities.has(rarity)) {
        fundamentals[key] = Math.min(100, toNumber(fundamentals[key]) + gain * rarityOddsMultiplier);
        rarityChanged = true;
      }
      continue;
    }
    if (Object.hasOwn(RARITY_SLOT_KEYS, type)) {
      slotGainsByType[type] = (slotGainsByType[type] ?? 0) + gain;
      continue;
    }
    switch (type) {
      case "FREE_TOOLS":
        if (!disableFreeTools) fundamentals.freeTools = toNumber(fundamentals.freeTools) + gain;
        break;
      case "ATK_SPEED":
        fundamentals.attackDelay = Math.min(90, toNumber(fundamentals.attackDelay) + gain);
        break;
      case "DECAY_FACTOR":
        fundamentals.rewardDecay = Math.max(0.01, toNumber(fundamentals.rewardDecay, 1) - gain);
        break;
      case "FLEE_PENALTY":
        fundamentals.fleePenalty = Math.max(0, toNumber(fundamentals.fleePenalty, 5) - gain);
        break;
      case "DEATH_PENALTY":
        fundamentals.deathRecovery = Math.max(0, toNumber(fundamentals.deathRecovery, 10) - gain);
        break;
      case "TIME_SKIP_CHARGE_REDUCTION":
        fundamentals.timeSkipChargeHours = Math.max(1, toNumber(fundamentals.timeSkipChargeHours, 6) - gain / 60);
        break;
      case "REDRAW_DELAY":
        fundamentals.redrawDelay = Math.max(2, toNumber(fundamentals.redrawDelay, 5) - gain);
        break;
      case "TARGETED_REDRAW_MIN_CHANCE":
        fundamentals.targetedRedrawMinChance = Math.max(0.01, toNumber(fundamentals.targetedRedrawMinChance, 0.1) - gain / 100);
        break;
      case "MEDITATION_COOLDOWN": {
        fundamentals.meditationCooldownReduction = toNumber(fundamentals.meditationCooldownReduction) + gain;
        fundamentals.meditationCooldownMax = Math.max(60, 1200 - fundamentals.meditationCooldownReduction * 60);
        break;
      }
      case "BATTLE_SPEEDUP_CHARGE": {
        const prevMult = Math.max(1, toNumber(fundamentals.battleSpeedupChargeMultiplier, 1));
        const prevReduction = 60 - 60 / prevMult;
        fundamentals.battleSpeedupChargeMultiplier = 60 / Math.max(1, 60 - (prevReduction + gain));
        break;
      }
      case "GENERATOR_MULTIPLIER_EXPONENT":
        fundamentals.generatorMultiplier = (toNumber(fundamentals.generatorMultiplier, 1) || 1) * (2 ** delta);
        break;
      case "AUTOBUY_SPEED":
        fundamentals.autoBuySpeed = (toNumber(fundamentals.autoBuySpeed, 1) || 1) * (2 ** delta);
        break;
      case "FEAT_BASE":
        fundamentals.featBase = toNumber(fundamentals.featBase, 1.01) + gain * featBaseMult;
        featBaseChanged = true;
        break;
      case "PARAGON_SLOT_REDUCTION":
        fundamentals.paragonSlots = Math.min(toNumber(fundamentals.paragonSlots, 3), 2);
        break;
      case "PARAGON_SINGLE_SLOT":
        fundamentals.paragonSlots = 1;
        break;
      case "CLEAN_SLATE_BUFF_RETENTION":
        fundamentals.cleanSlateBuffLoss = Math.min(toNumber(fundamentals.cleanSlateBuffLoss, 25), 10);
        break;
      case "CLEAN_SLATE_BUFF_PRESERVATION":
        fundamentals.cleanSlateBuffLoss = 0;
        break;
      case "CLEAN_SLATE_DEBUFF_REMOVAL":
        fundamentals.cleanSlateDebuffRemoval = Math.max(toNumber(fundamentals.cleanSlateDebuffRemoval, 25), 50);
        break;
      case "CLEAN_SLATE_DEBUFF_REMOVAL_2":
        fundamentals.cleanSlateDebuffRemoval = Math.max(toNumber(fundamentals.cleanSlateDebuffRemoval, 25), 75);
        break;
      case "CLEAN_SLATE_PROC_CHANCE":
        fundamentals.cleanSlateProcChance = Math.max(toNumber(fundamentals.cleanSlateProcChance, 25), 50);
        break;
      case "CLEAN_SLATE_PROC_CHANCE_2":
        fundamentals.cleanSlateProcChance = Math.max(toNumber(fundamentals.cleanSlateProcChance, 25), 75);
        break;
      case "PORTFOLIO_PRIORITIZATION_2":
        fundamentals.portfolioPriorityMax = Math.max(toNumber(fundamentals.portfolioPriorityMax, 3), 4);
        break;
      case "PORTFOLIO_PRIORITIZATION_3":
        fundamentals.portfolioPriorityMax = Math.max(toNumber(fundamentals.portfolioPriorityMax, 3), 5);
        break;
      case "PORTFOLIO_PRIORITIZATION_4":
        fundamentals.portfolioPriorityMax = Math.max(toNumber(fundamentals.portfolioPriorityMax, 3), 6);
        break;
      case "PORTFOLIO_PRIORITIZATION_5":
        fundamentals.portfolioPriorityMax = Math.max(toNumber(fundamentals.portfolioPriorityMax, 3), 9);
        break;
      case "BUY_MAX_SKILL_TREE":
        sideEffects.skillTreeBuyMaxUnlocked = true;
        break;
      case "BUY_PERCENT_SKILL_TREE":
        sideEffects.skillTreeBuyPercentUnlocked = true;
        break;
      default:
        // Skill-level-gated effects (Secret Stash, Masterpiece Hunter, Free Market, Seppuku,
        // Selective Study) read state.skillLevels directly.
        break;
    }
  }

  for (const [type, totalGain] of Object.entries(slotGainsByType)) {
    const key = RARITY_SLOT_KEYS[type];
    if (slotDiv === 1) {
      fundamentals[key] = toNumber(fundamentals[key]) + totalGain * slotMult;
    } else {
      // With a divisor (mv-hard-5), aggregate all purchased skills of this rarity before ceiling.
      const totalBefore = Object.values(skillTree)
        .filter(item => item.effectType === type && !disabled[item.id])
        .reduce((sum, item) => sum + (beforeLevels[item.id] ?? 0) * item.effectPerLevel, 0);
      const totalAfter = totalBefore + totalGain;
      const beforeVal = Math.ceil((totalBefore * slotMult) / slotDiv);
      const afterVal = Math.ceil((totalAfter * slotMult) / slotDiv);
      fundamentals[key] = toNumber(fundamentals[key]) + (afterVal - beforeVal);
    }
  }

  if (rarityChanged && state.rarityChances && typeof state.rarityChances === "object") {
    sideEffects.rarityChances = {
      ...state.rarityChances,
      rough: disabledRarities.has("rough") ? 0 : toNumber(fundamentals.roughRarity, toNumber(state.rarityChances.rough)),
      framed: disabledRarities.has("framed") ? 0 : toNumber(fundamentals.framedRarity, toNumber(state.rarityChances.framed)),
      opus: disabledRarities.has("opus") ? 0 : toNumber(fundamentals.opusRarity, toNumber(state.rarityChances.opus)),
      masterpiece: disabledRarities.has("masterpiece") ? 0 : toNumber(fundamentals.masterpieceRarity, toNumber(state.rarityChances.masterpiece)),
    };
  }

  if (featBaseChanged && (state.achievedMedals != null || state.purchasedMedals != null)) {
    fundamentals.featMedalMultiplier = featMedalMultiplier(fundamentals.featBase, state);
  }

  // Unlocking Temporal Skips for the first time in a clean Original Canvas run fills its charges.
  if (toNumber(state.fundamentals?.timeSkipsUnlocked) === 0 && toNumber(fundamentals.timeSkipsUnlocked) === 1
    && (state.multiverse?.currentUniverseId ?? "mv-original") === "mv-original"
    && toNumber(state.multiverse?.totalArtistClears) === 0
    && !(state.multiverse?.completedUniverseIds?.length > 0)) {
    const cap = toNumber(fundamentals.maxTimeSkips, 4) || 4;
    sideEffects.timeSkipCharges = Math.max(toNumber(state.timeSkipCharges), cap);
  }

  return { fundamentals, sideEffects };
}

/**
 * Compute the Q collected when redrawing from `state`, following Steam's redraw payout
 * rules (first-redraw bonus, speedrun / madman / mv-easy-5 minutes divisor, and expected 50.5%
 * payout for mv-brutal-3).
 */
export function redrawCollectedQuintessence(state, { extraPendingQuintessence = null } = {}) {
  const startingQ = safeAmount(state?.quintessence);
  let collected = safeAmount(extraPendingQuintessence ?? state?.pendingQuintessence);
  const constraints = universeConstraints(state ?? {});
  const runSeconds = Math.max(0, toNumber(state?.activeTime) + toNumber(state?.offlineTime));
  if (constraints.quintessenceRedrawMinutesDivisor || ["speedrun", "madman"].includes(state?.gameMode)) {
    collected = collected.div(Amount.from(Math.max(1, runSeconds / 60)));
  }
  if (constraints.randomPendingQuintessencePayout) {
    collected = collected.times(Amount.from(0.505));
  }
  if (toNumber(state?.redrawCount) === 0) {
    const bonus = Math.max(0, toNumber(state?.multiverse?.resolvedEffects?.firstSoftcapAndRedrawQuintessenceBonus));
    collected = collected.plus(Amount.from(1000)).plus(Amount.from(bonus));
  }
  const lifetimeBefore = safeAmount(state?.totalQuintessenceGained);
  return {
    startingQuintessence: startingQ,
    collectedQuintessence: collected,
    totalBudget: startingQ.plus(collected),
    nextLifetimeQuintessence: lifetimeBefore.plus(collected),
  };
}

function buildAncestorGraph(nodes, noEffect) {
  const byId = Object.fromEntries(nodes.map(node => [node.id, node]));
  const requiredAncestor = new Map();
  const dependents = new Map();
  for (const node of nodes) {
    let ancestor = node.parentId ?? null;
    while (ancestor && noEffect.has(ancestor)) ancestor = byId[ancestor]?.parentId ?? null;
    requiredAncestor.set(node.id, ancestor);
    if (ancestor) {
      if (!dependents.has(ancestor)) dependents.set(ancestor, []);
      dependents.get(ancestor).push(node.id);
    }
  }
  return { byId, requiredAncestor, dependents };
}

function nodePriority(priorities, id, filterEnabled) {
  if (!filterEnabled) return 1;
  const value = priorities?.[id];
  return value === 0 || value === 2 || value === 3 ? value : 1;
}

function runCheapestFirst({ nodes, requiredAncestor, noEffect, levels, maxLevels, costScale, budget, priorities, filterEnabled, eligible }) {
  let remaining = budget;
  const bought = new Map();
  const isUnlocked = id => {
    const ancestor = requiredAncestor.get(id);
    return ancestor == null || (levels[ancestor] ?? 0) >= 1;
  };
  const nextCostFor = node => {
    const cur = levels[node.id] ?? 0;
    return Amount.from(node.baseCost).times(amountPow(Amount.from(node.costMultiplier), cur)).times(costScale);
  };

  while (remaining.m > 0) {
    let selectedTier = null;
    let cheapest = null;
    let secondCost = null;
    for (const tier of [1, 2, 3]) {
      let tierCheapest = null;
      let tierSecond = null;
      for (const node of nodes) {
        if (noEffect.has(node.id) || !eligible(node) || !isUnlocked(node.id)) continue;
        if (nodePriority(priorities, node.id, filterEnabled) !== tier) continue;
        const cur = levels[node.id] ?? 0;
        if (cur >= maxLevels.get(node.id)) continue;
        const cost = nextCostFor(node);
        if (!tierCheapest || cost.compare(tierCheapest.cost) < 0) {
          if (tierCheapest) tierSecond = tierCheapest.cost;
          tierCheapest = { node, cost };
        } else if (!tierSecond || cost.compare(tierSecond) < 0) {
          tierSecond = cost;
        }
      }
      if (tierCheapest && tierCheapest.cost.compare(remaining) <= 0) {
        selectedTier = tier;
        cheapest = tierCheapest;
        secondCost = tierSecond;
        break;
      }
    }
    if (!cheapest) break;

    const { node, cost } = cheapest;
    const cur = levels[node.id] ?? 0;
    const cap = maxLevels.get(node.id) - cur;
    const mult = Amount.from(node.costMultiplier);
    let maxBatch = cap;
    // Moving 0 -> 1 can unlock cheaper or higher-priority child nodes, so buy one level first.
    if (cur === 0) {
      maxBatch = 1;
    } else if (secondCost && mult.compare(ONE) > 0) {
      const logRatio = amountLog10(secondCost) - amountLog10(cost);
      const logMult = amountLog10(mult);
      maxBatch = Math.min(cap, Math.max(1, Math.ceil(logRatio / logMult)));
    }
    const purchase = bulkBuySkill(remaining, cost, mult, maxBatch);
    if (purchase.levels <= 0) break;

    remaining = remaining.minus(purchase.totalCost);
    levels[node.id] = cur + purchase.levels;
    const prev = bought.get(node.id);
    if (prev) {
      prev.levels += purchase.levels;
      prev.afterLevel = levels[node.id];
      prev.cost = prev.cost.plus(purchase.totalCost);
    } else {
      bought.set(node.id, {
        id: node.id,
        name: node.name,
        effectType: node.effectType,
        beforeLevel: cur,
        afterLevel: levels[node.id],
        levels: purchase.levels,
        cost: purchase.totalCost,
        priority: selectedTier,
      });
    }
    // Re-evaluate priority filtering if Selective Study was just purchased.
    if (node.id === "fund-buy-all-filter") filterEnabled = true;
  }
  return { remaining, entries: [...bought.values()].map(entry => ({ ...entry, cost: entry.cost.toString() })) };
}

function runBuyAllMode({ mode, percentBuyAmount, nodes, byId, requiredAncestor, dependents, noEffect, levels, maxLevels, costScale, budget, priorities, filterEnabled, eligible }) {
  let remaining = budget;
  const percentCap = budget.times(Amount.from(Math.max(0, percentBuyAmount) / 100));
  const queues = { 1: [], 2: [], 3: [] };
  const heads = { 1: 0, 2: 0, 3: 0 };
  const seen = new Set();
  const isUnlocked = id => {
    const ancestor = requiredAncestor.get(id);
    return ancestor == null || (levels[ancestor] ?? 0) >= 1;
  };
  const enqueue = node => {
    if (!node || seen.has(node.id) || noEffect.has(node.id) || !isUnlocked(node.id)) return;
    const priority = nodePriority(priorities, node.id, filterEnabled);
    if (priority === 0) return;
    seen.add(node.id);
    queues[priority].push(node);
  };
  for (const node of nodes) enqueue(node);
  const nextNode = () => {
    for (const priority of [1, 2, 3]) {
      if (heads[priority] < queues[priority].length) return queues[priority][heads[priority]++];
    }
    return null;
  };

  const entries = [];
  let node;
  while ((node = nextNode())) {
    if (!eligible(node)) continue;
    const cur = levels[node.id] ?? 0;
    const cap = maxLevels.get(node.id) - cur;
    if (cap <= 0) continue;
    const mult = Amount.from(node.costMultiplier);
    const firstCost = Amount.from(node.baseCost).times(amountPow(mult, cur)).times(costScale);
    const spendLimit = mode === "buy-all-max"
      ? remaining
      : (percentCap.compare(remaining) < 0 ? percentCap : remaining);
    const purchase = bulkBuySkill(spendLimit, firstCost, mult, cap);
    if (purchase.levels <= 0) continue;
    remaining = remaining.minus(purchase.totalCost);
    levels[node.id] = cur + purchase.levels;
    entries.push({
      id: node.id,
      name: node.name,
      effectType: node.effectType,
      beforeLevel: cur,
      afterLevel: levels[node.id],
      levels: purchase.levels,
      cost: purchase.totalCost.toString(),
      priority: nodePriority(priorities, node.id, filterEnabled),
    });
    if (node.id === "fund-buy-all-filter" && !filterEnabled) {
      filterEnabled = true;
      const pending = [];
      for (const priority of [1, 2, 3]) {
        while (heads[priority] < queues[priority].length) pending.push(queues[priority][heads[priority]++]);
        queues[priority] = [];
        heads[priority] = 0;
      }
      for (const pendingNode of pending) {
        const priority = nodePriority(priorities, pendingNode.id, filterEnabled);
        if (priority !== 0) queues[priority].push(pendingNode);
      }
    }
    for (const depId of dependents.get(node.id) ?? []) enqueue(byId[depId]);
  }
  return { remaining, entries };
}

/**
 * Next rank of each listed skill: its price, whether the wallet covers it now or after a redraw, and what still locks it.
 * Skills missing from the catalog are left out.
 * @param {any} state @param {string[]} ids @param {Record<string, any> | null} [sketches]
 */
export function nextSkillRanks(state, ids, sketches = null) {
  const nodes = Object.values(steamSkillTree(state) ?? {});
  const { byId, requiredAncestor } = buildAncestorGraph(nodes, noEffectSkillIds(state, nodes));
  const costScale = skillCostScale(state);
  const wallet = safeAmount(state.quintessence);
  const afterRedraw = redrawCollectedQuintessence(state).totalBudget;
  const known = new Set(toList(state.glossaryUnlocks));
  const counts = glossaryCountsForState(state, sketches);
  const levelOf = id => Math.max(0, Math.floor(toNumber(state.skillLevels?.[id])));
  return ids.filter(id => byId[id]?.baseCost != null).map(id => {
    const node = byId[id];
    const level = levelOf(id);
    if (level >= skillMaxLevel(node, state)) return { id, maxed: true, cost: null, affordable: null, lock: null };
    const cost = Amount.from(node.baseCost).times(amountPow(Amount.from(node.costMultiplier), level)).times(costScale);
    const ancestor = requiredAncestor.get(id);
    const lock = ancestor && levelOf(ancestor) < 1 ? { skill: byId[ancestor].name }
      : node.rarityLock && toNumber(counts[node.rarityLock.rarity]) < node.rarityLock.count ? { ...node.rarityLock }
        : node.sketchLockId && !known.has(node.sketchLockId) ? { sketch: sketches?.[node.sketchLockId]?.name ?? node.sketchLockId } : null;
    const affordable = wallet.compare(cost) >= 0 ? "now" : afterRedraw.compare(cost) >= 0 ? "redraw" : null;
    return { id, maxed: false, cost: cost.toString(), affordable, lock };
  });
}

/**
 * Skills whose next rank can be bought at some price: unlocked, below their cap, switched on and useful in this universe.
 * @param {any} state @param {Record<string, any> | null} [sketches]
 */
export function buyableSkillRanks(state, sketches = null) {
  const nodes = Object.values(steamSkillTree(state) ?? {}).filter(node => node.baseCost != null);
  const useless = noEffectSkillIds(state, nodes);
  const names = new Map(nodes.map(node => [node.id, node.name]));
  const ids = nodes.map(node => node.id).filter(id => !useless.has(id) && !state.disabledSkills?.[id]);
  return nextSkillRanks(state, ids, sketches).filter(rank => !rank.maxed && !rank.lock)
    .map(({ id, cost, affordable }) => ({ id, name: names.get(id), level: Math.max(0, Math.floor(toNumber(state.skillLevels?.[id]))), cost, affordable }));
}

/** The save with one more rank of a skill, without charging for it. @param {any} state @param {string} id */
export function withSkillRank(state, id) {
  const before = Object.fromEntries(Object.entries(state.skillLevels ?? {}).map(([key, value]) => [key, Math.max(0, Math.floor(toNumber(value)))]));
  const levels = { ...before, [id]: (before[id] ?? 0) + 1 };
  const { fundamentals, sideEffects } = applyPurchasedSkillDeltas(state, steamSkillTree(state), before, levels);
  return { ...state, ...sideEffects, fundamentals, skillLevels: { ...state.skillLevels, [id]: String(levels[id]) } };
}

// Prepare the fixed purchase rules once. Each ALL % click starts with its own wallet and levels.
export function prepareSkillPurchases(state, sketches, nodes) {
  const beforeLevels = Object.fromEntries(
    Object.entries(state.skillLevels).map(([id, value]) => [id, Math.max(0, Math.floor(toNumber(value)))]),
  );
  const noEffect = noEffectSkillIds(state, nodes);
  const { byId, requiredAncestor, dependents } = buildAncestorGraph(nodes, noEffect);
  const maxLevels = new Map(nodes.map(node => [node.id, skillMaxLevel(node, state)]));
  const costScale = skillCostScale(state);
  const glossarySet = new Set(toList(state.glossaryUnlocks));
  const glossaryCounts = glossaryCountsForState(state, sketches);
  const eligible = node => {
    if (node.rarityLock && (toNumber(glossaryCounts[node.rarityLock.rarity]) < node.rarityLock.count)) return false;
    if (node.sketchLockId && !glossarySet.has(node.sketchLockId)) return false;
    return true;
  };
  const priorities = state.skillTreeAllPurchasePriorities ?? {};
  const rules = { nodes, byId, requiredAncestor, dependents, noEffect, maxLevels, costScale, priorities, eligible };
  function purchase(initialLevels, budget, strategy, percentBuyAmount) {
    const levels = { ...initialLevels };
    const filterEnabled = (levels["fund-buy-all-filter"] ?? 0) > 0;
    const options = { ...rules, levels, budget, filterEnabled };
    const result = strategy === "cheapest"
      ? runCheapestFirst(options)
      : runBuyAllMode({ ...options, mode: strategy, percentBuyAmount });
    return { ...result, levels };
  }
  return { beforeLevels, purchase };
}

function summarizeFundamentalChanges(before = {}, after = {}) {
  const changes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const oldVal = toNumber(before[key]);
    const newVal = toNumber(after[key]);
    if (Math.abs(newVal - oldVal) > 1e-12) {
      changes[key] = { before: oldVal, after: newVal };
    }
  }
  return changes;
}

/**
 * Model buying Steam Skill Tree upgrades with the Q available after redrawing.
 *
 * When `alreadyRedrawn` is true, pending Q was already collected into the save and
 * no purchases are simulated unless `budgetQuintessence` is supplied explicitly.
 * Returns `{ state, summary }` where `state` has updated `skillLevels`, `fundamentals`,
 * `quintessence`, and (for future redraws) `totalQuintessenceGained` / `pendingQuintessence: "0"`.
 */
export function projectPostRedrawSkillPurchases(state, {
  sketches = null,
  skillTree = null,
  alreadyRedrawn = false,
  strategy = "cheapest",
  budgetQuintessence = null,
  extraPendingQuintessence = null,
  percentBuyAmount = null,
} = {}) {
  if (!VALID_SKILL_BUY_STRATEGIES.includes(strategy)) {
    throw new Error(`Unsupported skill purchase strategy: ${strategy}`);
  }
  const emptySummary = (budget = ZERO, collected = ZERO, starting = ZERO) => ({
    applied: false,
    strategy,
    startingQuintessence: starting.toString(),
    collectedQuintessence: collected.toString(),
    budgetQuintessence: budget.toString(),
    spentQuintessence: "0",
    remainingQuintessence: budget.toString(),
    totalLevels: 0,
    skillsPurchased: 0,
    entries: [],
    fundamentalChanges: {},
  });

  if (!isFullSteamSave(state) || strategy === "none") {
    return { state, summary: emptySummary() };
  }
  if (alreadyRedrawn && budgetQuintessence == null) {
    const current = safeAmount(state.quintessence);
    return { state, summary: emptySummary(current, ZERO, current) };
  }

  const catalog = skillTree ?? steamSkillTree(state);
  const nodes = Object.values(catalog ?? {});
  if (!nodes.length || !state.skillLevels || typeof state.skillLevels !== "object") {
    return { state, summary: emptySummary() };
  }

  const redrawQ = alreadyRedrawn
    ? {
      startingQuintessence: safeAmount(state.quintessence),
      collectedQuintessence: ZERO,
      totalBudget: safeAmount(budgetQuintessence),
      nextLifetimeQuintessence: safeAmount(state.totalQuintessenceGained),
    }
    : redrawCollectedQuintessence(state, { extraPendingQuintessence });
  const budget = budgetQuintessence != null ? safeAmount(budgetQuintessence) : redrawQ.totalBudget;

  const hasLifetimeQ = state.totalQuintessenceGained != null || state.pendingQuintessence != null;
  if (budget.m === 0) {
    const nextState = alreadyRedrawn ? state : {
      ...state,
      quintessence: "0",
      pendingQuintessence: "0",
      redrawPayoutCollected: true,
      ...(hasLifetimeQ && { totalQuintessenceGained: redrawQ.nextLifetimeQuintessence.toString() }),
    };
    return {
      state: nextState,
      summary: emptySummary(ZERO, redrawQ.collectedQuintessence, redrawQ.startingQuintessence),
    };
  }

  const { beforeLevels, purchase } = prepareSkillPurchases(state, sketches, nodes);
  const pct = percentBuyAmount ?? toNumber(state.percentBuyAmount, 5);
  const runResult = purchase(beforeLevels, budget, strategy, pct);
  const { levels } = runResult;
  const totalLevels = runResult.entries.reduce((sum, entry) => sum + entry.levels, 0);
  const spent = budget.minus(runResult.remaining);
  const { fundamentals, sideEffects } = totalLevels > 0
    ? applyPurchasedSkillDeltas(state, catalog, beforeLevels, levels)
    : { fundamentals: state.fundamentals, sideEffects: {} };
  const fundamentalChanges = totalLevels > 0 ? summarizeFundamentalChanges(state.fundamentals, fundamentals) : {};

  const nextSkillLevels = { ...state.skillLevels };
  for (const entry of runResult.entries) {
    nextSkillLevels[entry.id] = String(entry.afterLevel);
  }

  const nextState = {
    ...state,
    ...sideEffects,
    fundamentals,
    skillLevels: nextSkillLevels,
    quintessence: runResult.remaining.toString(),
    // The redraw count still describes the old run, so mark that its payout, with any first-redraw bonus, is in.
    ...(!alreadyRedrawn && {
      pendingQuintessence: "0",
      redrawPayoutCollected: true,
      ...(hasLifetimeQ && { totalQuintessenceGained: redrawQ.nextLifetimeQuintessence.toString() }),
    }),
  };

  return {
    state: nextState,
    summary: {
      applied: totalLevels > 0,
      strategy,
      startingQuintessence: redrawQ.startingQuintessence.toString(),
      collectedQuintessence: redrawQ.collectedQuintessence.toString(),
      budgetQuintessence: budget.toString(),
      spentQuintessence: spent.toString(),
      remainingQuintessence: runResult.remaining.toString(),
      totalLevels,
      skillsPurchased: runResult.entries.length,
      entries: runResult.entries,
      fundamentalChanges,
    },
  };
}
