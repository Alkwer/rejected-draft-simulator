const OUTCOMES = ["win", "loss", "timeout"];
// The suite compares several scenarios, so only a strong mismatch asks for a review.
const REVIEW_P = 0.01;

/** Exact two-sided binomial probability of a result at most as likely as the observed one. */
export function binomialP(hits, trials, probability) {
  if (!(trials > 0)) return 1;
  if (probability <= 0) return hits === 0 ? 1 : 0;
  if (probability >= 1) return hits === trials ? 1 : 0;
  const masses = [];
  let logChoose = 0;
  for (let k = 0; k <= trials; k++) {
    if (k) logChoose += Math.log(trials - k + 1) - Math.log(k);
    masses.push(Math.exp(logChoose + k * Math.log(probability) + (trials - k) * Math.log1p(-probability)));
  }
  const limit = masses[hits] * (1 + 1e-9);
  return Math.min(1, masses.filter(mass => mass <= limit).reduce((sum, mass) => sum + mass, 0));
}

// A forecast from N simulated fights cannot tell a zero probability from a rare one.
const smoothed = (probability, trials) => (probability * trials + 0.5) / (trials + 1);

/** Compare native fights with the forecasts written before them, one row per scenario. */
export function summarizeNativeSeries(records) {
  const groups = new Map();
  for (const record of records) {
    const { forecast, observed } = record;
    const key = [record.scenario ?? "", forecast.modelVersion, forecast.dataMetadata.buildId, forecast.target.id, record.setupHash, forecast.maxSeconds].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ scenario: record.scenario ?? null, forecast, observed });
  }
  return [...groups.values()].map(group => {
    const { forecast } = group[0];
    const fights = group.length;
    const observed = [0, 0, 0];
    let within = 0, terminal = 0;
    for (const { forecast: { duration, maxSeconds }, observed: fight } of group) {
      const censored = fight.seconds >= maxSeconds;
      observed[censored ? 2 : fight.outcome === "victory" ? 0 : 1]++;
      if (censored || duration.p90Censored) continue;
      terminal++;
      if (fight.seconds >= duration.p10Seconds && fight.seconds <= duration.p90Seconds) within++;
    }
    const expected = OUTCOMES.map(outcome => group.reduce((sum, item) => sum + item.forecast.probabilities[outcome], 0) / fights);
    // Three correlated outcome tests per scenario.
    const outcomeP = Math.min(1, 3 * Math.min(...expected.map((p, i) => binomialP(observed[i], fights, smoothed(p, forecast.trials * fights)))));
    const durationP = terminal ? binomialP(within, terminal, 0.8) : null;
    return {
      scenario: group[0].scenario, targetId: forecast.target.id, modelVersion: forecast.modelVersion,
      buildId: forecast.dataMetadata.buildId, maxSeconds: forecast.maxSeconds, fights, expected, observed, outcomeP,
      within, terminal, durationP,
      verdict: outcomeP < REVIEW_P || (durationP != null && durationP < REVIEW_P) ? "review" : "consistent",
    };
  });
}
