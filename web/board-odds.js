// One win-chance format for every screen width. A zero sample shows how high the odds could still be.
const percent = value => `${(value * 100).toFixed(1)}%`;

function zeroSample({ winRate, trials }) {
  return winRate === 0 && Number.isSafeInteger(trials) && trials > 0;
}

export function boardWinChance(item = {}) {
  const { winRate, winRateCi95 } = item;
  if (winRate == null || !Number.isFinite(Number(winRate))) return "—";
  if (zeroSample(item)) return Number.isFinite(winRateCi95?.upper) ? `0% · ≤${percent(winRateCi95.upper)}` : "0%";
  return winRate > 0 && winRate < 0.0005 ? "<0.1%" : percent(winRate);
}

export function boardWinLabel(item = {}) {
  const { winRateCi95, trials } = item;
  const interval = Number.isFinite(winRateCi95?.lower) && Number.isFinite(winRateCi95?.upper);
  if (zeroSample(item)) {
    return `0 wins in ${trials} trials` + (interval ? `. The 95% interval reaches ${percent(winRateCi95.upper)}.` : ".");
  }
  const chance = boardWinChance(item);
  if (chance === "—") return "Win chance unavailable.";
  return `${chance} win chance` + (interval ? `, 95% interval ${percent(winRateCi95.lower)}–${percent(winRateCi95.upper)}.` : ".");
}

export function boardWinMeter(item = {}) {
  const value = item.winRate == null ? NaN : Number(item.winRate);
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value * 100)) : null;
}

// Shown only when carried-over health changes the odds by more than sampling noise.
export function boardChainNote({ winRate, chained } = {}) {
  return chained && Math.abs(winRate - chained.winRate) >= 0.05 ? `Auto Challenge ${percent(chained.winRate)}` : "";
}

// Shown when stacking the build's capped buffs meaningfully opens up a difficult opponent.
export function boardBuffedNote({ winRate, buffed } = {}) {
  return buffed && buffed.winRate - winRate >= 0.15 ? `Buffed ${percent(buffed.winRate)}` : "";
}

// Rounds up, so a near miss never reads as an enemy without health.
export function healthShare(value) {
  if (value > 0 && value <= 0.001) return "<0.1%";
  const digits = value < 0.1 ? 1 : 0;
  return `${(Math.ceil(value * 100 * 10 ** digits - 1e-9) / 10 ** digits).toFixed(digits)}%`;
}

export function boardTime(seconds) {
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  if (seconds < 3570) return `${Math.round(seconds / 60)} min`;
  if (seconds < 171_000) return `${(seconds / 3600).toFixed(1)} h`;
  const days = seconds / 86_400;
  return days > 365 ? "over a year" : `${days.toFixed(days < 10 ? 1 : 0)} days`;
}

// The one extra number worth a glance: how close losses come, or how long a likely win takes.
export function boardAttemptNote({ winRate, enemyHpLeft, timeToWin } = {}) {
  if (winRate === 0) return enemyHpLeft ? `Enemy left at ${healthShare(enemyHpLeft.median)} HP` : "";
  return winRate < 0.9 && timeToWin ? `50% within ${boardTime(timeToWin.p50)}` : "";
}

const FEW_WINS = 12;

export function boardAttemptDetails({ timeToWin, enemyHpLeft, wins, trials, timeoutRate } = {}) {
  const rows = [];
  const notes = [];
  // An opponent beaten on every attempt needs only the fight times above.
  if (timeToWin && wins < trials) {
    for (const [chance, seconds] of [["50%", timeToWin.p50], ["90%", timeToWin.p90], ["99%", timeToWin.p99]]) {
      const time = boardTime(seconds);
      rows.push([`${chance} to win within`, timeToWin.lowerBound && time !== "over a year" ? `≥ ${time}` : time]);
    }
    notes.push("Win times cover repeated attempts, with the wait after each loss.");
    if (timeToWin.lowerBound) notes.push("With no sampled win, they are the shortest times the sample allows.");
    else if (wins < FEW_WINS) notes.push(`With ${wins} sampled ${wins === 1 ? "win" : "wins"}, they are rough.`);
  }
  if (enemyHpLeft) {
    rows.push(["Enemy HP left after a typical loss", healthShare(enemyHpLeft.median)], ["Enemy HP left in the closest loss", healthShare(enemyHpLeft.closest)]);
    if (timeoutRate > 0) notes.push("Fights that reach the time limit count as losses.");
  }
  return { rows, note: notes.join(" ") };
}
