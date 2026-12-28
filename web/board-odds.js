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
