import { runMonteCarlo, runMonteCarloWinRate } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { projectVictories } from "./route.js";
import { createRng } from "./rng.js";
import { expectedSecondsPerWin } from "./farm-timing.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { createTargetFarmShop } from "./target-farm-shop.js";
import { remainingSketchVictories } from "./victory-limit.js";

const MAX_BATCH_WINS = 25;
const CREDIT_PATHS = 12;
const FINALIST_COUNT = 2;
const MAX_HELPER_TRIALS = 32;

// Compare the same target fights for every build. A replay of the same fight is
// especially useful when a reward changes just a handful of outcomes.
export function rankTargetFarms({ rows, state, sketches, baseStats, targetId, trials, currentTargetResult,
  maxSeconds, helperMaxSeconds = maxSeconds, seed, boardSeed = seed, assumptions }) {
  const target = sketches[targetId];
  const enemy = enemyFromSketch(target, targetId);
  const candidates = rows.filter(row => row.id !== targetId && !row.hidden && row.winRate > 0 && Number.isFinite(row.avgSeconds));
  const skipped = new Set();
  const helperFights = new Map();
  const openingKey = JSON.stringify(baseStats);
  function helperFight(row, player) {
    const sketch = sketches[row.id];
    if (player === baseStats || !sketch?.stats) return row;
    const key = JSON.stringify(player);
    if (key === openingKey) return row;
    const fights = helperFights.get(row.id) ?? new Map();
    helperFights.set(row.id, fights);
    if (!fights.has(key)) {
      fights.set(key, runMonteCarlo({ player, enemy: enemyFromSketch(sketch, row.id), maxSeconds: helperMaxSeconds, assumptions,
        seed: `${boardSeed}:${row.id}`, trials: Math.min(MAX_HELPER_TRIALS, row.trials ?? trials) }));
    }
    return fights.get(key);
  }
  function comparison(sampleSize, savedWinRate) {
    const cache = new Map();
    if (savedWinRate != null) cache.set(openingKey, savedWinRate);
    function forecast(player) {
      const key = JSON.stringify(player);
      if (!cache.has(key)) {
        cache.set(key, runMonteCarloWinRate({ player, enemy, seed, trials: sampleSize, assumptions, maxSeconds }));
      }
      return cache.get(key);
    }
    const shop = createTargetFarmShop({ state, baseStats, forecast, targetStat: target.vulnerability?.[0] });
    function rank(opponents) {
      const plans = [];
      if (shop.baseline.winRate === 1) return plans;
      for (const row of opponents) {
        try {
          const best = bestBatch({ row, state, sketches, baseStats, targetId, shop, forecast, helperFight,
            variableCredits: assumptions?.victoryCredits?.overkillMultiplier > 0 });
          if (best) plans.push(best);
        } catch (error) {
          if (!(error instanceof RewardProjectionError)) throw error;
          skipped.add(row.id);
        }
      }
      return plans.sort((a, b) => b.pointsPerMinute - a.pointsPerMinute || a.seconds - b.seconds || a.id.localeCompare(b.id));
    }
    return { currentWinRate: forecast(baseStats), baseline: shop.baseline, rank,
      get costRangeLimited() { return shop.costRangeLimited; } };
  }

  const finalTrials = currentTargetResult?.trials ?? trials;
  const final = comparison(finalTrials, currentTargetResult?.winRate);
  let finalists = candidates;
  if (final.baseline.winRate < 1 && finalTrials > trials && candidates.length > FINALIST_COUNT) {
    const screen = comparison(trials).rank(candidates);
    const ids = new Set(screen.slice(0, FINALIST_COUNT).map(plan => plan.id));
    if (ids.size) finalists = candidates.filter(row => ids.has(row.id));
  }
  let ranked = final.rank(finalists);
  // A screening gain can disappear on the full sample. Check the rest before reporting no gain.
  if (!ranked.length && finalists.length < candidates.length) {
    ranked = final.rank(candidates.filter(row => !finalists.includes(row)));
  }
  return { targetId, targetName: target.name ?? targetId, trials: finalTrials, maxBatchWins: MAX_BATCH_WINS, currentWinRate: final.currentWinRate,
    baseline: final.baseline, best: ranked[0] ?? null,
    runnerUp: ranked[1] ? { id: ranked[1].id, name: ranked[1].name, pointsPerMinute: ranked[1].pointsPerMinute,
      afterWinRate: ranked[1].afterWinRate } : null, rankedHelperIds: ranked.map(plan => plan.id), skipped: [...skipped],
    ...(final.costRangeLimited && final.baseline.winRate < 1 && { shopCoverage: "cost_range" }) };
}

function bestBatch({ row, state, sketches, baseStats, targetId, shop, forecast, helperFight, variableCredits }) {
  const { id } = row;
  const remaining = remainingSketchVictories(state, id);
  if (!remaining) return null;
  const credits = new Map();
  for (const [value, count] of Object.entries(row.winCreditCounts ?? { 1: 1 })) {
    const capped = Math.min(remaining, Number(value));
    credits.set(capped, (credits.get(capped) ?? 0) + count);
  }
  const samples = [...credits.values()].reduce((sum, count) => sum + count, 0);
  if (!samples) return null;
  const openingSeconds = expectedSecondsPerWin(row, state);
  let best = null;
  const builds = new WeakMap();
  const projections = new WeakMap();
  function project(previous, count) {
    let payouts = projections.get(previous);
    if (!payouts) {
      payouts = new Map();
      projections.set(previous, payouts);
    }
    if (!payouts.has(count)) {
      payouts.set(count, projectVictories({ state: previous.state, baseStats: previous.stats, sketches, ids: [id],
        steamVictoriesPerFight: count, requireAvailability: true }));
    }
    return payouts.get(count);
  }
  function assess(outcomes, wins) {
    let afterWinRate = 0;
    let directWinRate = 0;
    const carts = new Map();
    for (const { result, weight } of outcomes) {
      if (!builds.has(result)) builds.set(result, { ...shop.evaluate(result), direct: forecast(result.stats) });
      const offer = builds.get(result);
      afterWinRate += weight * offer.winRate;
      directWinRate += weight * offer.direct;
      if (offer.purchases.length) {
        const key = JSON.stringify(offer.purchases);
        const plan = carts.get(key) ?? { weight: 0, purchases: offer.purchases };
        plan.weight += weight;
        carts.set(key, plan);
      }
    }
    const expectedWins = outcomes.reduce((sum, outcome) => sum + outcome.weight * outcome.fights, 0);
    const seconds = outcomes.reduce((sum, outcome) => sum + outcome.weight * outcome.seconds, 0);
    const winRate = Math.min(...outcomes.map(outcome => outcome.winRate));
    const gainInPercentagePoints = (afterWinRate - shop.baseline.winRate) * 100;
    const pointsPerMinute = gainInPercentagePoints / (seconds / 60);
    if (afterWinRate > shop.baseline.winRate + 1e-12 && (!best || pointsPerMinute > best.pointsPerMinute)) {
      best = { id, name: row.name ?? sketches[id].name ?? id, wins, upTo: expectedWins < wins - 1e-9, seconds, winRate,
        afterWinRate: Math.min(1, afterWinRate), directWinRate: Math.min(1, directWinRate),
        pointsPerMinute, purchasePlans: [...carts.values()] };
    }
  }
  function alreadyOptimal(elapsed) {
    return best && best.pointsPerMinute * elapsed >= (1 - shop.baseline.winRate) * 6000;
  }
  const opening = { state, stats: baseStats };
  const first = new Map();
  function usable(result) {
    return result.lastReward?.status === "defeated" && !result.lastReward.availabilityChanges?.some(change => change.id === targetId);
  }
  for (const [count, frequency] of credits) {
    const result = project(opening, count);
    if (!usable(result)) return null;
    first.set(count, { result, weight: frequency / samples, fights: 1, seconds: openingSeconds, winRate: row.winRate });
  }
  assess([...first.values()], 1);
  if (alreadyOptimal(openingSeconds) || remaining <= Math.min(...credits.keys())) return best;
  // Stratify the observed payouts at each win. Paths only spend balances they
  // actually reached and stop accruing time once their own counter is full.
  const pathCount = credits.size > 1 || variableCredits ? CREDIT_PATHS : 1;
  const rng = createRng(`target-farm:credits:${id}`);
  const paths = Array.from({ length: pathCount }, () => ({ result: opening, fights: 0, seconds: 0, winRate: 1, weight: 1 / pathCount }));
  for (let wins = 1; wins <= MAX_BATCH_WINS; wins++) {
    const order = [...paths];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const offset = rng();
    for (const [index, path] of order.entries()) {
      if (!remainingSketchVictories(path.result.state, id)) continue;
      const fight = helperFight(row, path.result.stats);
      const duration = expectedSecondsPerWin(fight, path.result.state);
      if (!Number.isFinite(duration)) return best;
      const payouts = fight === row ? credits : payoutCounts(fight);
      const total = [...payouts.values()].reduce((sum, frequency) => sum + frequency, 0);
      let ticket = (index + offset) / pathCount * total;
      let payout;
      for (const [count, frequency] of payouts) {
        ticket -= frequency;
        if (ticket < 0) { payout = count; break; }
      }
      path.result = wins === 1 ? first.get(payout).result : project(path.result, payout);
      if (!usable(path.result)) return best;
      path.fights++;
      path.seconds += duration;
      path.winRate = Math.min(path.winRate, fight.winRate);
    }
    const done = paths.every(path => !remainingSketchVictories(path.result.state, id));
    const elapsed = paths.reduce((sum, path) => sum + path.weight * path.seconds, 0);
    if (alreadyOptimal(elapsed)) break;
    if (wins > 1) assess(paths, wins);
    if (done) break;
  }
  return best;
}

function payoutCounts(fight) {
  return new Map(Object.entries(fight.winCreditCounts ?? { 1: 1 }).map(([payout, count]) => [Number(payout), count]));
}
