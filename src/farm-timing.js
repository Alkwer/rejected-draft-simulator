// @ts-check
import { projectRouteEconomy } from "./route.js";
import { toNumber } from "./save.js";

/**
 * Seconds lost after a defeat or a timeout.
 * @param {any} state
 */
function penalties(state) {
  return { death: toNumber(state?.fundamentals?.deathRecovery, 10), flee: toNumber(state?.fundamentals?.fleePenalty, 5) };
}

/**
 * Battle Speedup runs out. Without it the same fight takes longer by the speedup's multiplier.
 * @param {number} sampled average seconds of fights that began with the whole saved speedup
 * @param {{ multiplier: number, remainingSeconds: number } | undefined} speedup
 */
function normalSeconds(sampled, speedup) {
  return speedup ? sampled + Math.min(sampled, speedup.remainingSeconds) * (speedup.multiplier - 1) : sampled;
}

/**
 * Expected play time for the next win. Repeated wins follow the Auto Challenge odds when the row has them:
 * health and statuses carry over there. The game halves the wait after a lost fight while Battle Speedup runs.
 * @param {any} row
 * @param {any} state
 * @param {number} [elapsed] seconds already spent of the speedup the row was sampled with
 */
export function expectedSecondsPerWin(row, state, elapsed = 0) {
  const speedup = row.battleSpeedup;
  if (row.chained?.winRate > 0) row = row.chained;
  if (!(row.winRate > 0)) return Infinity;
  const fight = Math.max(0.033, row.avgSeconds ?? row.p90Seconds ?? Infinity);
  const timeout = row.timeoutRate ?? 0;
  const { death, flee } = penalties(state);
  const recovery = Math.max(0, 1 - row.winRate - timeout) * death + timeout * flee;
  const normal = (normalSeconds(fight, speedup) + recovery) / row.winRate;
  const remaining = speedup ? speedup.remainingSeconds - elapsed : 0;
  if (!(remaining > 0) || !Number.isFinite(fight)) return normal;
  const boostedAttempt = fight + (fight < remaining ? recovery / 2 : recovery);
  // The chance that the win comes during the attempts that start before the speedup ends.
  const share = 1 - (1 - row.winRate) ** Math.max(1, remaining / boostedAttempt);
  return share * boostedAttempt / row.winRate + (1 - share) * normal;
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

/**
 * How long retrying one opponent takes to give a 50, 90 and 99% chance of a win. Every attempt starts at full
 * health, as after a defeat. Without a sampled win the times use the upper end of the win-rate interval, so they
 * are lower bounds.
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
  const timeouts = result.timeoutRate ?? 0;
  const losses = Math.max(0, 1 - result.winRate - timeouts);
  const failed = losses + timeouts;
  const lossFight = result.avgLossSeconds ?? 0;
  const timeoutFight = result.avgTimeoutSeconds ?? 0;
  const mean = (/** @type {number} */ loss, /** @type {number} */ timeout) => failed > 0 ? (losses * loss + timeouts * timeout) / failed : 0;
  const boosted = Math.max(0.033, mean(lossFight + (lossFight < speedupEnd ? death / 2 : death), timeoutFight + (timeoutFight < speedupEnd ? flee / 2 : flee)));
  // A timeout stays at the time limit at any speed.
  const normal = Math.max(0.033, mean(normalSeconds(lossFight, speedup) + death, timeoutFight + flee));
  const winFight = result.avgWinSeconds ?? 0;
  const at = (/** @type {number} */ goal) => {
    const attempts = chance >= 1 ? 1 : Math.max(1, Math.ceil(Math.log(1 - goal) / Math.log1p(-chance) - 1e-9));
    const early = Math.min(attempts - 1, speedupEnd / boosted);
    const elapsed = early * boosted + (attempts - 1 - early) * normal;
    return elapsed + (elapsed < speedupEnd ? winFight : normalSeconds(winFight, speedup));
  };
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
