const percent = value => `${(value * 100).toFixed(1)}%`;

export function describeTargetFarm(recommendation) {
  const { farm, action } = recommendation;
  const { best, targetName, baseline } = farm;
  const notes = [`${farm.trials} paired target trials per build. Farm time includes failed attempts and recovery at the current fight pace.`];
  const purchaseList = purchases => purchases.map(({ stat, currency, from, to }) => {
    const name = stat.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/\bhp\b/, "HP");
    return `${name} (${currency}), level ${from} → ${to}`;
  }).join(" · ");
  if (baseline.purchases.length) notes.push(`Available now: ${purchaseList(baseline.purchases)}.`);
  if (farm.skipped.length) notes.push(`Reward projection unavailable for ${farm.skipped.join(", ")}.`);
  const buyNow = `Upgrades within your current balance raise the estimated chance against ${targetName} from ${percent(farm.currentWinRate)} to ${percent(baseline.winRate)}.`;
  if (baseline.purchases.length && !best) return { detail: buyNow, notes };
  if (!best) return {
    detail: `No tested farm batch raised the estimated win chance against ${targetName} above ${percent(baseline.winRate)}.`, notes,
  };
  const rate = Number(best.pointsPerMinute.toPrecision(3));
  let detail = `${targetName} win chance: ${percent(baseline.winRate)} → ${percent(best.afterWinRate)}. Estimated gain: +${rate} percentage points per minute of farming.`;
  if ((best.afterWinRate - baseline.winRate) * farm.trials < 5) detail += " A larger sample may change this ranking.";
  const batch = `${best.upTo ? "up to " : ""}${best.wins} ${best.wins === 1 ? "win" : "wins"}`;
  if (action === "fight_target" || action === "buy_upgrades") detail = `To improve your odds further, farm ${best.name} for ${batch}. ${detail}`;
  if (baseline.purchases.length) detail = `${buyNow} ${detail}`;
  const duration = best.seconds < 10 ? Number(best.seconds.toFixed(1)) : Math.round(best.seconds);
  notes.unshift(`${best.name}: ${percent(best.winRate)} win chance, about ${duration} s for ${batch}.`,
    `Without purchases: ${percent(farm.currentWinRate)} now, ${percent(best.directWinRate)} after farming.`);
  for (const { weight, purchases } of best.purchasePlans) {
    const condition = weight < 1 - 1e-9 ? ` (estimated for ${percent(weight)} of batches)` : "";
    notes.push(`Buy after farming${condition}: ${purchaseList(purchases)}.`);
  }
  return { detail, notes };
}
