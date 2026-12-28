// @ts-check
import { runFightSeries } from "./combat.js";
import { isFullSteamSave, sketchIds } from "./save.js";

const MAX_CHAIN_TRIALS = 400;

/**
 * Steam's Auto Challenge starts the fight after a win with the health and statuses left from it.
 * Manual, queued and retried fights start at full health.
 * @param {any} state
 */
export function chainsFights(state) {
  return state?.autoChallengeActive === true && state.autoChallengeUnlocked === true && isFullSteamSave({ state });
}

/**
 * Win chance and fight length across consecutive Auto Challenge fights, for farm time. Null when
 * the save starts every fight fresh or there is nothing to repeat.
 * @param {{ state: any, row: any, remaining?: number, player: any, enemy: any, maxSeconds?: number, seed?: string, assumptions?: any }} options
 */
export function chainedFightOdds({ state, row, remaining = Infinity, player, enemy, maxSeconds, seed, assumptions }) {
  if (!chainsFights(state) || !(remaining > 1) || !(row?.winRate > 0)) return null;
  const trials = Math.min(MAX_CHAIN_TRIALS, Math.max(1, row.trials ?? MAX_CHAIN_TRIALS));
  const { winRate, avgSeconds, timeouts } = runFightSeries({ player, enemy, seed: `${seed}:chain`, trials, maxSeconds,
    assumptions: { ...assumptions, flowStateKnownTargetIds: sketchIds(state.glossaryUnlocks) ?? [] } });
  return { winRate, avgSeconds, timeoutRate: timeouts / trials, trials };
}
