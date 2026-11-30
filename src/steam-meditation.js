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

export function goldMeditationMultiplier(state) {
  return 1 + (15 + toNumber(state.fundamentals?.meditationGoldZoneBonus))
    * (1 + toNumber(state.multiverse?.resolvedEffects?.meditationEffectMultiplier)) / 100;
}

export function hasPermanentMeditation(state) {
  const mv = state.multiverse;
  return Boolean(mv?.currentUniverseArtistDefeated && (mv.currentUniverseId !== "mv-original" || state.gameMode === "easy"));
}
