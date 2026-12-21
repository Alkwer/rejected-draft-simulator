// @ts-check
import { steamUniverse } from "./combat/steam-encounter.js";
import { isFullSteamSave, toNumber } from "./save.js";

export const RARITIES = ["rough", "framed", "opus", "masterpiece"];
export const DEFAULT_RARITY_WEIGHTS = {
  rough: 65,
  framed: 25,
  opus: 8,
  masterpiece: 2,
};
export const PARAGONS = ["nascent_paragon", "awakened_paragon", "transcendent_paragon", "the_false_paragon"];
export const PARAGON_IDS = new Set(PARAGONS);
export const RARITY_DECAY = {
  rough: 1.1,
  framed: 1.15,
  opus: 1.05,
  masterpiece: 2,
};

export function isRedrawRarityEnabled(state, rarity) {
  return !isFullSteamSave(state)
    || !steamUniverse(state.multiverse?.currentUniverseId).disabledRarities?.includes(rarity);
}

export function getSteamScrapChance(state) {
  const universe = steamUniverse(state.multiverse?.currentUniverseId);
  return Math.max(0, Math.min(100, universe.scrapRarityChance ?? toNumber(state.rarityChances?.scrap, 100)));
}

export function getSavedRarityChances(state) {
  const steam = isFullSteamSave(state);
  const chances = {};
  for (const rarity of RARITIES) {
    if (!isRedrawRarityEnabled(state, rarity)) {
      chances[rarity] = 0;
      continue;
    }
    const fundamental = state.fundamentals?.[`${rarity}Rarity`];
    const effective = state.rarityChances?.[rarity];
    const preferred = toNumber(steam ? effective : fundamental, NaN);
    const value = Number.isFinite(preferred) ? preferred : toNumber(steam ? fundamental : effective, NaN);
    if (Number.isFinite(value)) chances[rarity] = value;
  }
  return chances;
}

export function getSavedSketchChances({ sketches, state, pool, rarityChances = getSavedRarityChances(state) }) {
  if (Object.keys(rarityChances).length === 0) return null;

  const glossary = getGlossaryUnlocks(state);
  const decayById = new Map();
  for (const rarity of RARITIES) {
    const ids = Object.values(sketches)
      .filter((sketch) => sketch.rarity === rarity && !sketch.id.startsWith("training_dummy_") && !PARAGON_IDS.has(sketch.id))
      .map((sketch) => sketch.id);
    const lastUnlockedIndex = ids.findLastIndex((id) => glossary?.has(id));
    for (const [index, id] of ids.entries()) {
      decayById.set(id, RARITY_DECAY[rarity] ** Math.max(0, index - lastUnlockedIndex - 1));
    }
  }

  // Game rarity is the inclusion chance for each sketch. Special sketches retain planner weights.
  return new Map(pool.items.map(({ id, rarity, weight }) => {
    const chance = (rarityChances[rarity] ?? DEFAULT_RARITY_WEIGHTS[rarity]) / 100;
    return [id, Math.max(0, Math.min(1, chance / (decayById.get(id) ?? 1))) * weight];
  }));
}

export function getGlossaryUnlocks(state) {
  const glossary = state.glossaryUnlocks ?? state.glossarySketchIds ?? state.unlockedSketchIds;
  return glossary == null ? null : new Set(normalizeList(glossary));
}

export function poissonBinomialAtLeast(probabilities, required) {
  if (required <= 0) return 1;
  if (required > probabilities.length) return 0;
  const dp = new Float64Array(probabilities.length + 1);
  dp[0] = 1;
  for (let index = 0; index < probabilities.length; index += 1) {
    const probability = Math.max(0, Math.min(1, toNumber(probabilities[index])));
    for (let count = index + 1; count >= 1; count -= 1) {
      dp[count] = dp[count] * (1 - probability) + dp[count - 1] * probability;
    }
    dp[0] *= 1 - probability;
  }
  let total = 0;
  for (let count = required; count <= probabilities.length; count += 1) total += dp[count];
  return Math.max(0, Math.min(1, total));
}

export function normalizeList(value) {
  if (Array.isArray(value) || value instanceof Set) return [...value].filter(Boolean);
  if (typeof value === "string") return value.split(",").map((id) => id.trim()).filter(Boolean);
  return value && typeof value === "object" ? Object.values(value).filter(Boolean) : [];
}
