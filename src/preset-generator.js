import { runMonteCarlo } from "./combat.js";
import { buildSteamEnemy, enemyFromSketch } from "./combat/steam-encounter.js";
import { freshFarmAssumptions } from "./long-farm-plan.js";
import { getGlossaryUnlocks, isRedrawRarityEnabled, PARAGON_IDS } from "./redraw-chances.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { analyzeTargetedRedrawLimits, formatMinimums } from "./redraw-planner.js";
import { allowedMinimumFrontier } from "./redraw-q-presets.js";
import { isFullSteamSave, sketchIds, toNumber } from "./save.js";
import { projectPostRedrawSkillPurchases } from "./steam-skill-tree.js";
import { targetProfile } from "./target-profile.js";
import { boosterRestriction, getPreciseEraserEligibility } from "./tool-rules.js";

const RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];
const CURRENCY_TIERS = new Map([
  ["Graphite", 1], ["Wax", 2], ["Charcoal", 3], ["Coffee", 4], ["Ink", 5],
  ["Marker", 6], ["Acrylic", 7], ["Spray", 8], ["Photon", 9], ["Gold Leaf", 10],
]);
const Q_PRIORITY_IDS = new Set(["art_istotle", "marie_blur_ie"]);

function isAttackSlowing(sketch) {
  return (sketch?.rewards ?? []).some(reward => reward?.statName === "attackSpeed" && toNumber(reward.amount) > 0);
}

function currencyScore(sketch) {
  let score = Q_PRIORITY_IDS.has(sketch.id) ? 14 : 0;
  for (const reward of sketch.currencyRewards ?? []) {
    const tier = CURRENCY_TIERS.get(reward?.name) ?? 0;
    const amount = toNumber(reward?.amount);
    if (tier > 0 && amount > 0) {
      score += tier * 0.9 + Math.min(4, Math.log10(1 + amount) * 0.25);
    }
  }
  return score;
}

function statScore(sketch, profile) {
  let score = 0;
  for (const reward of sketch.rewards ?? []) {
    const amount = toNumber(reward?.amount);
    if (!amount) continue;
    const magnitude = Math.log10(1 + Math.abs(amount));
    const detrimental = reward.statName === "attackSpeed" ? amount > 0 : amount < 0;
    const weight = profile ? toNumber(profile.statWeights?.[reward.statName], 0.5) : 1;
    score += detrimental ? -magnitude * Math.max(1.5, weight * 1.5) : magnitude * weight;
  }
  return score;
}

function banishLimitForRarity(state, rarity) {
  if (rarity === "scrap") return 0;
  return Math.max(0, Math.min(3, toNumber(state.fundamentals?.[`${rarity}BanishSlots`], 0)));
}

/** Score every sketch of the next redraw's pool for a loadout, with its odds against the starting build. */
export function rankPresetSketches({ sketches, state, start, target = null, profile = null, trials = 12, maxSeconds = 60, seed = "preset-gen" }) {
  const assumptions = freshFarmAssumptions(start.state);
  const glossary = getGlossaryUnlocks(state);
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds) ?? []);
  const unscrambled = new Set(sketchIds(state.unscrambledGlossaryItems) ?? []);
  const evaluated = [];
  for (const sketch of Object.values(sketches)) {
    if (!sketch?.id || sketch.id.startsWith("training_dummy_") || !RARITIES.includes(sketch.rarity)) continue;
    const isRetired = retired.has(sketch.id);
    const known = !glossary || glossary.has(sketch.id) || unscrambled.has(sketch.id);
    const slowing = isAttackSlowing(sketch);
    let winRate = 0;
    let avgSeconds = maxSeconds;
    if (!isRetired && sketch.stats) {
      const enemy = buildSteamEnemy(enemyFromSketch(sketch), assumptions.steam);
      const result = runMonteCarlo({
        player: start.stats,
        enemy,
        assumptions,
        trials,
        maxSeconds,
        seed: `${seed}:${sketch.id}`,
      });
      winRate = result.winRate;
      avgSeconds = result.avgSeconds ?? maxSeconds;
    }
    const cScore = currencyScore(sketch);
    const sScore = statScore(sketch, profile);
    const speedBonus = winRate >= 0.5 ? Math.max(0, 3 - Math.log10(1 + avgSeconds)) : -3;
    const rarityFactor = RARITIES.indexOf(sketch.rarity);
    let score = target
      ? (sketch.id === target?.id ? 1000 : sScore * 1.4 + cScore * 0.35 + speedBonus)
      : (cScore * 1.5 + sScore * 0.45 + speedBonus + (winRate >= 0.5 ? 4 + rarityFactor * 1.2 : -4));
    if (slowing) score -= 8;
    evaluated.push({
      id: sketch.id,
      name: sketch.name ?? sketch.id,
      rarity: sketch.rarity,
      score,
      winRate,
      avgSeconds,
      slowing,
      known,
      isRetired,
      isParagon: PARAGON_IDS.has(sketch.id),
      sketch,
    });
  }
  return evaluated;
}

/** How many sketches each loadout list holds for this save. */
export function presetSlots(state, sketches) {
  const { guaranteeCapacity } = analyzeTargetedRedrawLimits({ sketches, state, minimums: {} });
  return {
    guarantees: Object.fromEntries(RARITIES.map(rarity => [rarity,
      isRedrawRarityEnabled(state, rarity) ? toNumber(guaranteeCapacity?.[rarity], 0) : 0])),
    banishes: Object.fromEntries(RARITIES.map(rarity => [rarity, isRedrawRarityEnabled(state, rarity) ? banishLimitForRarity(state, rarity) : 0])),
    boosters: 1 + toNumber(state.fundamentals?.rewardBoosterUses),
    erasers: 1 + toNumber(state.fundamentals?.preciseEraserUses),
    swappers: 1 + toNumber(state.fundamentals?.swapperUses),
  };
}

/** The next run buys its tools again, so a preset may plan for a tool still locked in this run. */
export function nextRunToolState(state) {
  return { ...state, rewardBoosterUnlocked: true, preciseEraserUnlocked: true };
}

/**
 * Generate a game-compatible Auto-*.json loadout preset (guarantees, banishes,
 * auto boosters/erasers/swappers and per-sketch fight priorities) for Most Q
 * or a chosen target sketch.
 */
export function generateAutoPreset({
  sketches = {},
  state = {},
  baseStats = state.playerStats,
  goal = "most_q",
  targetId = null,
  seed = "preset-gen",
  trials = 12,
  maxSeconds = 60,
  buySkills = true,
  skillStrategy = "cheapest",
} = {}) {
  if (!isFullSteamSave(state)) {
    return { status: "steam_only", reason: "Preset generation requires a full Steam save." };
  }
  const purchased = projectPostRedrawSkillPurchases(state, {
    sketches, strategy: buySkills ? skillStrategy : "none",
  });
  const effectiveState = purchased.state;
  const normalizedGoal = goal === "target" && targetId && Object.hasOwn(sketches, targetId) ? "target" : "most_q";
  const target = normalizedGoal === "target" ? sketches[targetId] : null;
  const profile = target ? targetProfile(target, target.id) : null;
  const start = nextRedrawStart(effectiveState, baseStats);
  const slots = presetSlots(effectiveState, sketches);
  const toolState = nextRunToolState(effectiveState);

  const evaluated = rankPresetSketches({ sketches, state: effectiveState, start, target, profile, trials, maxSeconds, seed });

  const guaranteedSketchSelections = Object.fromEntries(RARITIES.map(rarity => [rarity, []]));
  const banishedSketchSelections = Object.fromEntries(RARITIES.map(rarity => [rarity, []]));

  for (const rarity of RARITIES) {
    if (!isRedrawRarityEnabled(effectiveState, rarity)) continue;
    const pool = evaluated.filter(item => item.rarity === rarity && !item.isRetired && item.known);
    const guaranteeCap = slots.guarantees[rarity];
    if (guaranteeCap > 0) {
      const picks = pool
        .filter(item => item.id === target?.id || (!item.slowing && (item.winRate >= 0.5 || item.score > 4)))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, guaranteeCap)
        .map(item => item.id);
      guaranteedSketchSelections[rarity] = picks;
    }
    const banishCap = slots.banishes[rarity];
    if (banishCap > 0) {
      const guaranteedSet = new Set(guaranteedSketchSelections[rarity]);
      const badPicks = pool
        .filter(item => !guaranteedSet.has(item.id) && item.id !== target?.id && !item.isParagon
          && (item.slowing || item.winRate < 0.25))
        .sort((a, b) => a.score - b.score || a.id.localeCompare(b.id))
        .slice(0, banishCap)
        .map(item => item.id);
      banishedSketchSelections[rarity] = badPicks;
    }
  }

  const guaranteedAll = new Set(Object.values(guaranteedSketchSelections).flat());
  const banishedAll = new Set(Object.values(banishedSketchSelections).flat());

  const autoBoosterSketches = evaluated
    .filter(item => !item.isRetired && !banishedAll.has(item.id) && item.known && !item.slowing
      && item.score > 0 && !boosterRestriction(item.sketch, toolState))
    .sort((a, b) => Number(guaranteedAll.has(b.id)) - Number(guaranteedAll.has(a.id))
      || b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, slots.boosters)
    .map(item => item.id);

  const autoEraserSketches = evaluated
    .filter(item => !item.isRetired && !banishedAll.has(item.id) && item.known
      && (item.id === target?.id || (item.score > 2 && item.winRate < 0.9))
      && getPreciseEraserEligibility(item.sketch, toolState).eligible)
    .sort((a, b) => Number(b.id === target?.id) - Number(a.id === target?.id)
      || Number(guaranteedAll.has(b.id)) - Number(guaranteedAll.has(a.id))
      || b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, slots.erasers)
    .map(item => item.id);

  const autoSwapperSketches = evaluated
    .filter(item => !item.isRetired && !banishedAll.has(item.id) && !guaranteedAll.has(item.id)
      && item.id !== target?.id && !item.isParagon && item.known && (item.slowing || item.winRate === 0))
    .sort((a, b) => a.score - b.score || a.id.localeCompare(b.id))
    .slice(0, slots.swappers)
    .map(item => item.id);

  const preset = {};
  let skippedCount = 0;
  for (const item of evaluated) {
    let priority;
    if (item.id === target?.id) {
      priority = 5;
    } else if (banishedAll.has(item.id) || item.slowing) {
      priority = 0;
      skippedCount++;
    } else if (Q_PRIORITY_IDS.has(item.id) || guaranteedAll.has(item.id)) {
      priority = 5;
    } else if (item.score >= 8) {
      priority = 4;
    } else if (item.score >= 4) {
      priority = 3;
    } else if (item.score >= 1) {
      priority = 2;
    } else {
      priority = 1;
    }
    preset[item.id] = priority;
  }
  preset.guaranteedSketchSelections = guaranteedSketchSelections;
  preset.banishedSketchSelections = banishedSketchSelections;
  preset.autoBoosterSketches = autoBoosterSketches;
  preset.autoEraserSketches = autoEraserSketches;
  preset.autoSwapperSketches = autoSwapperSketches;

  const configuredState = {
    ...effectiveState,
    guaranteedSketchSelections,
    banishedSketchSelections,
    autoBoosterSketches,
    autoEraserSketches,
    autoSwapperSketches,
  };
  const frontier = allowedMinimumFrontier({ sketches, state: configuredState });
  const recommendedMinimums = frontier.length
    ? frontier.map(point => ({ minimums: point, label: formatMinimums(point) }))
    : [];

  return {
    status: "ok",
    goal: normalizedGoal,
    targetId: target?.id ?? null,
    targetName: target?.name ?? null,
    preset,
    summary: {
      guarantees: guaranteedSketchSelections,
      banished: banishedSketchSelections,
      boosters: autoBoosterSketches,
      erasers: autoEraserSketches,
      swappers: autoSwapperSketches,
      skippedCount,
      recommendedMinimums,
      ...(purchased.summary.applied && { skillPurchases: purchased.summary }),
    },
  };
}
