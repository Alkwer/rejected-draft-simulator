export const COMBAT_DURATIONS = Symbol("Target combat durations");

export function routeOutcome({ target, steps }) {
  const routeComplete = steps.every(step => step.status === "defeated" && step.fightSimulation?.wins !== 0);
  const reason = target?.availabilityReasonAfterRoute ?? (!target ? "unknown_sketch" : null);
  const available = routeComplete && Boolean(target?.availableAfterRoute);
  return {
    routeComplete,
    available,
    reason: reason ?? (routeComplete ? null : "route_incomplete"),
    simulation: available ? target.simulation : null,
    durations: available ? target[COMBAT_DURATIONS] : null,
  };
}

export function summarizeRouteOutcomes(branches, unexaminedProbability = 0, knownUnavailableReason = null) {
  const clampProbability = rate => Math.max(0, Math.min(1, rate));
  const availableProbability = clampProbability(branches.reduce((total, branch) =>
    total + (branch.available ? branch.probability : 0), 0));
  const availabilityReasons = {};
  const totals = { winRate: 0, lossRate: 0, timeoutRate: 0 };
  const samples = [];
  let observed = 0;
  let avgSeconds = 0;
  for (const { probability, reason, simulation, durations } of branches) {
    if (reason) availabilityReasons[reason] = (availabilityReasons[reason] ?? 0) + probability;
    if (!simulation?.trials) continue;
    observed += probability;
    totals.winRate += probability * simulation.winRate;
    totals.lossRate += probability * simulation.losses / simulation.trials;
    totals.timeoutRate += probability * simulation.timeoutRate;
    avgSeconds += probability * simulation.avgSeconds;
    if (branches.length > 1) {
      for (const sample of durations ?? []) samples.push({ ...sample, weight: probability / durations.length });
    }
  }
  const complete = unexaminedProbability === 0;
  const possibleAvailability = knownUnavailableReason ? 0 : unexaminedProbability;
  if (knownUnavailableReason) {
    availabilityReasons[knownUnavailableReason] = (availabilityReasons[knownUnavailableReason] ?? 0) + unexaminedProbability;
  }
  const totalPotential = observed + possibleAvailability;
  const outcomeBounds = Object.fromEntries(Object.entries(totals).map(([outcome, rate]) => [outcome,
    totalPotential > 0 ? {
      lower: clampProbability(rate / totalPotential),
      upper: clampProbability((rate + possibleAvailability) / totalPotential),
    } : null,
  ]));
  const canReport = complete && observed > 0;
  const rates = Object.fromEntries(Object.entries(totals).map(([name, rate]) => [name,
    canReport ? clampProbability(rate / observed) : null,
  ]));
  return {
    ...rates,
    winRateCi95: canReport && branches.length === 1 ? branches[0].simulation.winRateCi95 : null,
    avgSeconds: canReport ? avgSeconds / observed : null,
    avgCensored: canReport && totals.timeoutRate > 0,
    ...weightedQuantiles(canReport ? samples : [], observed,
      canReport && branches.length === 1 ? branches[0].simulation : null),
    outcomeBounds,
    availabilityReasons,
    availableProbability,
    availableProbabilityUpper: clampProbability(availableProbability + possibleAvailability),
    unexaminedProbability,
  };
}

function weightedQuantiles(samples, total, singleSimulation) {
  samples.sort((a, b) => a.seconds - b.seconds || Number(a.censored) - Number(b.censored));
  let index = 0;
  let cumulative = samples[0]?.weight ?? 0;
  const tolerance = Number.EPSILON * 16 * total;
  const quantiles = {};
  for (const [label, probability] of [["p10", 0.1], ["median", 0.5], ["p90", 0.9]]) {
    while (index < samples.length - 1 && cumulative + tolerance < probability * total) {
      cumulative += samples[++index].weight;
    }
    quantiles[`${label}Seconds`] = samples[index]?.seconds ?? singleSimulation?.[`${label}Seconds`] ?? null;
    quantiles[`${label}Censored`] = samples[index]?.censored ?? singleSimulation?.[`${label}Censored`] ?? false;
  }
  return quantiles;
}
