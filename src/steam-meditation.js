// @ts-check
import { STEAM_DECAY_IMMUNE_STATS } from "./combat/steam-universes.js";
import { toNumber } from "./save.js";

const excluded = new Set(["maxHp", "attack", "attackSpeed", "minDamage", "maxDamage", "vulnerability", "immunities"]);
const defense = new Set(["opacity", "absorb", "blockChance", "glancingBlow"]);
const offense = new Set(["accuracy", "critChance", "woundChance", "counter"]);

export function meditationStatPool(stats, fundamentals = {}) {
  return stats.filter(stat => {
    if (defense.has(stat)) return toNumber(fundamentals.meditationDefenseUnlocked) > 0;
    if (offense.has(stat)) return toNumber(fundamentals.meditationOffenseUnlocked) > 0;
    return !excluded.has(stat) && !STEAM_DECAY_IMMUNE_STATS.has(stat);
  });
}

export function steamMeditationMultiplier(state, zone = "gold") {
  const effect = 1 + toNumber(state.multiverse?.resolvedEffects?.meditationEffectMultiplier);
  if (zone === "gold") {
    return 1 + (15 + toNumber(state.fundamentals?.meditationGoldZoneBonus)) * effect / 100;
  }
  const basePercent = toNumber(state.fundamentals?.meditationRewardMax, 0.1) * 100
    + (zone === "teal" ? toNumber(state.fundamentals?.meditationTealZoneBonus) : 0);
  return 1 + basePercent * effect / 100;
}

export function goldMeditationMultiplier(state) {
  return steamMeditationMultiplier(state, "gold");
}

export function hasPermanentMeditation(state) {
  const mv = state.multiverse;
  return Boolean(mv?.currentUniverseArtistDefeated && (mv.currentUniverseId !== "mv-original" || state.gameMode === "easy"));
}
