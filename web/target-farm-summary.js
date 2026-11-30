const percentage = value => (value * 100).toFixed(1);
const percent = value => `${percentage(value)}%`;

export function describeTargetFarm(recommendation) {
  const { farm } = recommendation;
  const { best, targetName, baseline } = farm;
  const notes = [`${farm.trials} paired target trials per build. Farm time includes failed attempts and recovery at the current fight pace.`];
  const purchaseList = purchases => purchases.map(({ stat, currency, from, to }) => {
    const name = stat.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/\bhp\b/, "HP");
    return `${name} (${currency}), level ${from} → ${to}`;
  }).join(" · ");
  if (baseline.purchases.length) notes.push(`Available now: ${purchaseList(baseline.purchases)}.`);
  if (farm.shopCoverage === "cost_range") notes.push("Some higher shop levels exceeded the supported price range and could not be compared.");
  if (farm.skipped.length) notes.push(`Reward projection unavailable for ${farm.skipped.join(", ")}.`);
  let detail = `Win chance against ${targetName} is ${percent(farm.currentWinRate)} now.`;
  if (baseline.purchases.length) detail += ` Upgrades you can buy now raise it to ${percent(baseline.winRate)}.`;
  if (baseline.purchases.length && !best) return { detail, notes };
  if (!best) return {
    detail: `${detail} The short search tests up to ${farm.maxBatchWins} winning fights against one helper at a time. Farming several helpers in sequence may still improve your odds.`, notes,
  };
  const rate = Number(best.pointsPerMinute.toPrecision(3));
  const batch = `${best.upTo ? "up to " : ""}${best.wins} ${best.wins === 1 ? "win" : "wins"}`;
  // Match the displayed endpoints. Ranking and gain per minute retain full precision.
  const points = Number(percentage(best.afterWinRate)) - Number(percentage(baseline.winRate));
  const gain = points === 0 ? "less than 0.1" : points.toFixed(1);
  detail += ` After ${batch} against ${best.name}${best.purchasePlans.length ? " and the planned purchases" : ""}, it reaches ${percent(best.afterWinRate)}.`;
  detail += ` Farming adds ${gain} percentage ${gain === "1.0" ? "point" : "points"} (${rate} per minute).`;
  if ((best.afterWinRate - baseline.winRate) * farm.trials < 5) detail += " A larger sample may change this ranking.";
  const duration = best.seconds < 10 ? Number(best.seconds.toFixed(1)) : Math.round(best.seconds);
  notes.unshift(`${best.name}: ${percent(best.winRate)} win chance, about ${duration} s for ${batch}.`,
    `Without purchases: ${percent(farm.currentWinRate)} now, ${percent(best.directWinRate)} after farming.`);
  for (const { weight, purchases } of best.purchasePlans) {
    const condition = weight < 1 - 1e-9 ? ` (estimated for ${percent(weight)} of batches)` : "";
    notes.push(`Buy after farming${condition}: ${purchaseList(purchases)}.`);
  }
  return { detail, notes };
}
