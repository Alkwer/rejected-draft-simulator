// @ts-check
import { runFightSeries } from "./combat.js";
import { isFullSteamSave, toNumber } from "./save.js";

const MAX_CHAIN_TRIALS = 400;
/** Only the fight after a win is chained, so for rare wins the effect is smaller than the sampling noise. */
const MIN_CHAIN_WIN_RATE = 0.1;

/**
 * Steam's Auto Challenge starts the fight after a win with the health and statuses left from it.
 * Manual, queued and retried fights start at full health.
 * @param {any} state
 */
export function chainsFights(state) {
  return state?.autoChallengeActive === true && state.autoChallengeUnlocked === true && isFullSteamSave({ state });
}

/** Clean Slate's shares for the carried statuses, or null while it is off. @param {any} state */
export function cleanSlateRules(state) {
  if (state?.cleanSlateActive !== true) return null;
  const share = (/** @type {string} */ key) => toNumber(state.fundamentals?.[key], 25) / 100;
  return { chance: share("cleanSlateProcChance"), buffLoss: share("cleanSlateBuffLoss"), debuffRemoval: share("cleanSlateDebuffRemoval") };
}

/**
 * Win chance and fight length across consecutive Auto Challenge fights, for farm time. Null when
 * the save starts every fight fresh or there is nothing to repeat.
 * @param {{ state: any, row: any, remaining?: number, player: any, enemy: any, maxSeconds?: number, seed?: string, assumptions?: any }} options
 */
export function chainedFightOdds({ state, row, remaining = Infinity, player, enemy, maxSeconds, seed, assumptions }) {
  if (!chainsFights(state) || !(remaining > 1) || !(row?.winRate >= MIN_CHAIN_WIN_RATE)) return null;
  const trials = Math.min(MAX_CHAIN_TRIALS, Math.max(1, row.trials ?? MAX_CHAIN_TRIALS));
  const { winRate, avgSeconds, timeouts } = runFightSeries({ player, enemy, seed: `${seed}:chain`, trials, maxSeconds, assumptions,
    cleanSlate: cleanSlateRules(state) });
  return { winRate, avgSeconds, timeoutRate: timeouts / trials, trials, ...(timeouts && { timeoutSeconds: maxSeconds ?? 300 }) };
}
