// @ts-check
/** Buffs a fight can start with, and the most stacks Steam lets the player hold. */
export const START_BUFFS = Object.freeze({ Haste: 1000, Inspiration: 100, Leap: 1000, EnergyWave: 1000 });

/**
 * The stacks this save can hold: skills and universes raise some limits.
 * @param {Record<string, number>} [bonuses]
 * @returns {Record<string, number>}
 */
export function startBuffLimits(bonuses = {}) {
  return Object.fromEntries(Object.entries(START_BUFFS).map(([name, cap]) => [name, Math.floor(cap + Math.max(0, bonuses[name] ?? 0))]));
}
