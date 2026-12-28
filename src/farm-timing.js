// @ts-check
import { createRng } from "./rng.js";
import { projectRouteEconomy } from "./route.js";
import { toNumber } from "./save.js";

/**
 * Seconds lost after a defeat or a timeout.
 * @param {any} state
 */
function penalties(state) {
  return { death: toNumber(state?.fundamentals?.deathRecovery, 10), flee: toNumber(state?.fundamentals?.fleePenalty, 5) };
}

/** @typedef {{ multiplier: number, remainingSeconds: number }} Speedup */

/**
 * The length of a decided fight that starts with `remaining` seconds of Battle Speedup left. The sample began with
 * the whole saved speedup. A fight takes the speedup's multiplier longer once it runs out.
 * @param {number} sampled
 * @param {Speedup | undefined} speedup
 * @param {number} remaining
 */
function fightSeconds(sampled, speedup, remaining) {
  if (!speedup) return sampled;
  const { multiplier, remainingSeconds } = speedup;
  const normal = sampled + Math.min(sampled, remainingSeconds) * (multiplier - 1);
  const left = Math.max(0, remaining);
  return normal <= left * multiplier ? normal / multiplier : normal - left * (multiplier - 1);
}

/**
 * The fight and the wait after it. The game halves the wait while Battle Speedup runs.
 * @param {number} fight
 * @param {number} wait
 * @param {number} remaining
 */
function lostAttempt(fight, wait, remaining) {
  return fight + (fight < remaining ? wait / 2 : wait);
}

/**
 * Expected play time for the next win. Repeated wins follow the Auto Challenge odds when the row has them:
 * health and statuses carry over there.
 * @param {any} row
 * @param {any} state
 * @param {number} [elapsed] seconds already spent of the speedup the row was sampled with
 */
export function expectedSecondsPerWin(row, state, elapsed = 0) {
  const speedup = row.battleSpeedup;
  if (row.chained?.winRate > 0) row = row.chained;
  if (!(row.winRate > 0)) return Infinity;
  const average = Math.max(0.033, row.avgSeconds ?? row.p90Seconds ?? Infinity);
  if (!Number.isFinite(average)) return Infinity;
  const timeouts = row.timeoutRate ?? 0;
  const decided = 1 - timeouts;
  const losses = Math.max(0, decided - row.winRate);
  // A timeout ends at the time limit at any speed. Only the decided fights change length.
  const timeoutFight = row.timeoutSeconds ?? average;
  const decidedFight = Math.max(0, average - timeouts * timeoutFight) / decided;
  const { death, flee } = penalties(state);
  const attempt = (/** @type {number} */ remaining) => {
    const fight = fightSeconds(decidedFight, speedup, remaining);
    return row.winRate * fight + losses * lostAttempt(fight, death, remaining) + timeouts * lostAttempt(timeoutFight, flee, remaining);
  };
  let remaining = speedup ? speedup.remainingSeconds - elapsed : 0;
  let seconds = 0;
  let unbeaten = 1;
  while (remaining > 0 && unbeaten > 1e-12) {
    const spent = attempt(remaining);
    seconds += unbeaten * spent;
    unbeaten *= 1 - row.winRate;
    remaining -= spent;
  }
  return seconds + unbeaten * attempt(0) / row.winRate;
}

// Expected play time for `wins` victories at a sampled fight's odds. Unknown fight
// lengths count as no time, so they never add generator income.
export function farmSeconds(row, state, wins, elapsed = 0) {
  if (!(wins > 0) || !row) return 0;
  const timeoutRate = row.timeoutRate ?? (row.trials > 0 ? toNumber(row.timeouts) / row.trials : 0);
  const timed = { ...row, timeoutRate };
  const speedupEnd = row.battleSpeedup?.remainingSeconds ?? 0;
  let seconds = 0;
  let left = wins;
  while (left > 0 && elapsed + seconds < speedupEnd) {
    const step = Math.min(1, left);
    seconds += step * expectedSecondsPerWin(timed, state, elapsed + seconds);
    left -= step;
  }
  if (left > 0) seconds += left * expectedSecondsPerWin(timed, state, elapsed + seconds);
  return Number.isFinite(seconds) ? seconds : 0;
}

const RETRY_SERIES = 2000;
/** Beyond this many failed attempts their average length is accurate enough. */
const SAMPLED_FAILURES = 64;

/**
 * How long retrying one opponent takes to give a 50, 90 and 99% chance of a win. Every attempt starts at full
 * health, as after a defeat. The times come from series of attempts redrawn from the sampled fights. Without a
 * sampled win they use the upper end of the win-rate interval and an instant win, so they are lower bounds.
 * @param {any} result one opponent's sampled fights
 * @param {any} state
 * @returns {{ p50: number, p90: number, p99: number, lowerBound: boolean } | null}
 */
export function timeToWin(result, state) {
  const lowerBound = result.winRate === 0;
  const chance = lowerBound ? result.winRateCi95?.upper : result.winRate;
  if (!(chance > 0)) return null;
  const { death, flee } = penalties(state);
  const speedup = result.battleSpeedup;
  const speedupEnd = speedup?.remainingSeconds ?? 0;
  const wins = result.winSeconds?.length ? result.winSeconds : [0];
  const losses = result.lossSeconds?.length ? result.lossSeconds : [0];
  const timeouts = result.timeoutRate ?? 0;
  const timeoutShare = result.winRate < 1 ? timeouts / (1 - result.winRate) : 0;
  const rng = createRng("time-to-win");
  const draw = (/** @type {number[]} */ values) => values[Math.floor(rng() * values.length)];
  const averageLoss = losses.reduce((/** @type {number} */ sum, /** @type {number} */ value) => sum + fightSeconds(value, speedup, 0), 0) / losses.length;
  const averageFailure = timeoutShare * ((result.timeoutSeconds ?? 0) + flee) + (1 - timeoutShare) * (averageLoss + death);
  const times = Array.from({ length: RETRY_SERIES }, (_, index) => {
    // Evenly spaced chances for the number of failures keep the quantiles steady.
    const failures = chance >= 1 ? 0 : Math.floor(Math.log((index + 0.5) / RETRY_SERIES) / Math.log1p(-chance));
    let seconds = 0;
    let failure = 0;
    for (; failure < failures && (failure < SAMPLED_FAILURES || seconds < speedupEnd); failure++) {
      const remaining = speedupEnd - seconds;
      const timeout = rng() < timeoutShare;
      const fight = timeout ? result.timeoutSeconds ?? 0 : fightSeconds(draw(losses), speedup, remaining);
      seconds += Math.max(0.033, lostAttempt(fight, timeout ? flee : death, remaining));
    }
    seconds += (failures - failure) * averageFailure;
    return seconds + fightSeconds(draw(wins), speedup, speedupEnd - seconds);
  }).sort((a, b) => a - b);
  const at = (/** @type {number} */ goal) => times[Math.ceil(goal * RETRY_SERIES) - 1];
  return { p50: at(0.5), p90: at(0.9), p99: at(0.99), lowerBound };
}

// Generators keep producing while farm fights run. Income-based generators grow with the
// battle income those fights add, so the income is priced at the rates from `ratesFrom`, the
// state before the fights, which keeps the estimate a lower bound.
export function addFarmGeneratorIncome({ state, stats, seconds, ratesFrom = state }) {
  if (!(seconds > 0)) return { state, stats };
  const wallet = projectRouteEconomy({
    state: { ...state, totalBattleEarnedCurrencies: ratesFrom.totalBattleEarnedCurrencies },
    baseStats: stats, waitSeconds: seconds,
  });
  return { state: { ...wallet.state, totalBattleEarnedCurrencies: state.totalBattleEarnedCurrencies }, stats };
}
