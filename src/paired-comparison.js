// @ts-check

/**
 * Change in a success rate between two runs of the same seeded trials, with a 95% interval. Half a trial is added to
 * each of the four outcome pairs (Agresti-Min), so a small sample without a single difference still reports some doubt.
 * @param {ReadonlyArray<boolean>} before
 * @param {ReadonlyArray<boolean>} after
 * @param {number} [z] Normal quantile of the interval. Raise it when many changes are compared at once.
 */
export function pairedRateChange(before, after, z = 1.96) {
  const trials = Math.min(before.length, after.length);
  if (!trials) return { change: 0, lower: -1, upper: 1 };
  let gained = 0;
  let lost = 0;
  for (let i = 0; i < trials; i++) {
    if (after[i] && !before[i]) gained++;
    else if (before[i] && !after[i]) lost++;
  }
  const net = gained - lost;
  const center = net / (trials + 2);
  const margin = z * Math.sqrt(gained + lost + 1 - net ** 2 / (trials + 2)) / (trials + 2);
  return { change: net / trials, lower: Math.max(-1, center - margin), upper: Math.min(1, center + margin) };
}

/**
 * Mean change between two runs of the same seeded trials, with a normal interval.
 * @param {ReadonlyArray<number>} before
 * @param {ReadonlyArray<number>} after
 * @param {number} [z]
 */
export function pairedMeanChange(before, after, z = 1.96) {
  const trials = Math.min(before.length, after.length);
  if (trials < 2) return { change: 0, lower: -Infinity, upper: Infinity };
  const changes = Array.from({ length: trials }, (_, index) => after[index] - before[index]);
  const change = changes.reduce((sum, value) => sum + value, 0) / trials;
  const variance = changes.reduce((sum, value) => sum + (value - change) ** 2, 0) / (trials - 1);
  const margin = z * Math.sqrt(variance / trials);
  return { change, lower: change - margin, upper: change + margin };
}

/**
 * Two-sided Student t probability that |T| is below t for a whole number of degrees of freedom.
 * @param {number} t
 * @param {number} df
 */
function centralProbability(t, df) {
  const angle = Math.atan(t / Math.sqrt(df));
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const odd = df % 2 === 1;
  let term = odd ? cos : 1;
  let sum = df === 1 ? 0 : term;
  for (let k = odd ? 3 : 2; k <= df - 2; k += 2) {
    term *= ((k - 1) / k) * cos * cos;
    sum += term;
  }
  return odd ? (2 / Math.PI) * (angle + sin * sum) : sin * sum;
}

/**
 * @param {number} confidence
 * @param {number} df
 */
export function studentQuantile(confidence, df) {
  let low = 0;
  let high = 1;
  while (centralProbability(high, df) < confidence && high < 1e12) high *= 2;
  for (let i = 0; i < 80; i++) {
    const middle = (low + high) / 2;
    if (centralProbability(middle, df) < confidence) low = middle;
    else high = middle;
  }
  return high;
}

/**
 * Confidence interval for the mean difference `left - right` over samples paired by index.
 * With several comparisons against one leader, each interval widens (Bonferroni) so the
 * stated confidence covers all of them.
 *
 * Settings with different minimums can accept the same drawn board at different positions.
 * That adds positive correlation the pairing ignores, which makes the interval wider, not narrower.
 * @param {ReadonlyArray<number | null> | null | undefined} left
 * @param {ReadonlyArray<number | null> | null | undefined} right
 * @param {{ confidence?: number, comparisons?: number }} [options]
 * @returns {{ mean: number, lower: number, upper: number, pairs: number } | null}
 */
export function pairedInterval(left, right, { confidence = 0.95, comparisons = 1 } = {}) {
  const pairs = Math.min(left?.length ?? 0, right?.length ?? 0);
  if (!left || !right || pairs < 2) return null;
  /** @type {number[]} */
  const differences = [];
  for (let i = 0; i < pairs; i++) {
    const a = left[i];
    const b = right[i];
    if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return null;
    differences.push(a - b);
  }
  const mean = differences.reduce((sum, value) => sum + value, 0) / pairs;
  const variance = differences.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (pairs - 1);
  const margin = studentQuantile(1 - (1 - confidence) / Math.max(1, comparisons), pairs - 1) * Math.sqrt(variance / pairs);
  return { mean, lower: mean - margin, upper: mean + margin, pairs };
}
