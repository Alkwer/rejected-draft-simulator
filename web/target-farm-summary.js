// @ts-check
const percentage = value => (value * 100).toFixed(1);
const percent = value => `${percentage(value)}%`;
const statLabel = stat => stat.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/\bhp\b/g, "HP").replace(/\bdmg\b/g, "damage");

function approximateTime(seconds) {
  if (seconds >= 3600) return `${Number((seconds / 3600).toFixed(1))} h`;
  if (seconds >= 60) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds)} s`;
}

export function describeFarmOpening(name, opening) {
  const { meditation, winRate, seconds, afterFirstWinRate } = opening;
  const gold = meditation ? `Hit gold on ${meditation.name} for ${meditation.stats.map(statLabel).join(" and ")}. ` : "";
  const first = `The first win against ${name} has a ${percent(winRate)} chance per attempt and takes about ${approximateTime(seconds)} on average.`;
  const next = afterFirstWinRate == null ? "" : opening.rematchAvailability < 1 - 1e-9
    ? ` If another fight is available after that win, its win chance is ${percent(afterFirstWinRate)}.`
    : ` After that win, the next attempt has a ${percent(afterFirstWinRate)} chance.`;
  return gold + first + next;
}

export function describeTargetFarm(recommendation) {
  const { farm } = recommendation;
  const { best, targetName, baseline } = farm;
  const notes = [`${farm.trials} paired target trials per build. Farm time includes failed attempts and recovery at the current fight pace.`];
  const purchaseList = purchases => purchases.map(({ stat, currency, from, to }) => {
    const name = statLabel(stat);
    return `${name} (${currency}), level ${from} → ${to}`;
  }).join(" · ");
  if (baseline.purchases.length) notes.push(`Available now: ${purchaseList(baseline.purchases)}.`);
  if (farm.shopCoverage === "cost_range") notes.push("Some higher shop levels exceeded the supported price range and could not be compared.");
  if (farm.skipped.length) notes.push(`Reward projection unavailable for ${farm.skipped.join(", ")}.`);
  let detail = recommendation.action === "no_target_farm" && farm.currentWinRate === 0
    ? `No wins against ${targetName} in ${farm.trials} current-build trials.`
    : `Win chance against ${targetName} is ${percent(farm.currentWinRate)} now.`;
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
  notes.unshift(best.opening ? `The full batch takes about ${approximateTime(best.seconds)} on average.`
    : `${best.name}: ${percent(best.winRate)} win chance, about ${duration} s for ${batch}.`,
    `Without purchases: ${percent(farm.currentWinRate)} now, ${percent(best.directWinRate)} after farming.`);
  for (const { weight, purchases } of best.purchasePlans) {
    const condition = weight < 1 - 1e-9 ? ` (estimated for ${percent(weight)} of batches)` : "";
    notes.push(`Buy after farming${condition}: ${purchaseList(purchases)}.`);
  }
  if (best.opening) {
    const opening = best.opening;
    notes.unshift(`First-win estimate from ${opening.trials} simulated attempts.`);
    if (opening.meditation?.cooldownSeconds > 0) {
      notes.unshift(`Meditation is available in about ${approximateTime(opening.meditation.cooldownSeconds)}. This wait is included in the estimate.`);
    }
    return { detail: describeFarmOpening(best.name, opening)
      + ` After ${batch}${best.purchasePlans.length ? " and the planned purchases" : ""}, the chance against ${targetName} reaches ${percent(best.afterWinRate)}.`, notes };
  }
  return { detail, notes };
}
