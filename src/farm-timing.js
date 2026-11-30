import { toNumber } from "./save.js";

export function expectedSecondsPerWin(row, state) {
  if (!(row.winRate > 0)) return Infinity;
  const fight = Math.max(0.033, row.avgSeconds ?? row.p90Seconds ?? Infinity);
  const timeout = row.timeoutRate ?? 0;
  const loss = Math.max(0, 1 - row.winRate - timeout);
  const recovery = loss * toNumber(state?.fundamentals?.deathRecovery, 10)
    + timeout * toNumber(state?.fundamentals?.fleePenalty, 5);
  return (fight + recovery) / row.winRate;
}
