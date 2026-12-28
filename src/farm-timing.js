// @ts-check
import { projectRouteEconomy } from "./route.js";
import { toNumber } from "./save.js";

// Repeated wins follow the Auto Challenge odds when the row has them: health and statuses carry over there.
export function expectedSecondsPerWin(row, state) {
  if (row.chained?.winRate > 0) row = row.chained;
  if (!(row.winRate > 0)) return Infinity;
  const fight = Math.max(0.033, row.avgSeconds ?? row.p90Seconds ?? Infinity);
  const timeout = row.timeoutRate ?? 0;
  const loss = Math.max(0, 1 - row.winRate - timeout);
  const recovery = loss * toNumber(state?.fundamentals?.deathRecovery, 10)
    + timeout * toNumber(state?.fundamentals?.fleePenalty, 5);
  return (fight + recovery) / row.winRate;
}

// Expected play time for `wins` victories at a sampled fight's odds. Unknown fight
// lengths count as no time, so they never add generator income.
export function farmSeconds(row, state, wins) {
  if (!(wins > 0) || !row) return 0;
  const timeoutRate = row.timeoutRate ?? (row.trials > 0 ? toNumber(row.timeouts) / row.trials : 0);
  const seconds = expectedSecondsPerWin({ ...row, timeoutRate }, state) * wins;
  return Number.isFinite(seconds) ? seconds : 0;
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
