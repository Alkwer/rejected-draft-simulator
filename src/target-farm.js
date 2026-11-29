import { runMonteCarloWinRate } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { projectVictories } from "./route.js";
import { createRng } from "./rng.js";
import { toNumber } from "./save.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { createTargetFarmShop } from "./target-farm-shop.js";
import { remainingSketchVictories } from "./victory-limit.js";

const CHECKPOINTS = [1, 2, 3, 4, 5, 25];
const CREDIT_PATHS = 12;

// Compare the same target fights for every build. A replay of the same fight is
// especially useful when a reward changes just a handful of outcomes.
export function rankTargetFarms({ rows, state, sketches, baseStats, targetId, trials, maxSeconds, seed, assumptions }) {
  const target = sketches[targetId];
  const enemy = enemyFromSketch(target, targetId);
  const cache = new Map();
  function forecast(player) {
    const key = JSON.stringify(player);
    if (!cache.has(key)) {
      cache.set(key, runMonteCarloWinRate({ player, enemy, seed, trials, assumptions, maxSeconds }));
    }
    return cache.get(key);
  }
  const currentWinRate = forecast(baseStats);
  const shop = createTargetFarmShop({ state, baseStats, forecast, targetStat: target.vulnerability?.[0] });
  const plans = [];
  const skipped = [];
  for (const row of rows) {
    if (shop.baseline.winRate === 1) break;
    if (row.id === targetId || row.hidden || !(row.winRate > 0) || !Number.isFinite(row.avgSeconds)) continue;
    try {
      const best = bestBatch({ row, state, sketches, baseStats, targetId, shop, forecast });
      if (best) plans.push(best);
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      skipped.push(row.id);
    }
  }
  plans.sort((a, b) => b.pointsPerMinute - a.pointsPerMinute || a.seconds - b.seconds || a.id.localeCompare(b.id));
  return { targetId, targetName: target.name ?? targetId, trials, currentWinRate, baseline: shop.baseline, best: plans[0] ?? null, skipped };
}

function bestBatch({ row, state, sketches, baseStats, targetId, shop, forecast }) {
  const { id, winRate } = row;
  const remaining = remainingSketchVictories(state, id);
  if (!remaining) return null;
  const credits = new Map();
  for (const [value, count] of Object.entries(row.winCreditCounts ?? { 1: 1 })) {
    const capped = Math.min(remaining, Number(value));
    credits.set(capped, (credits.get(capped) ?? 0) + count);
  }
  const samples = [...credits.values()].reduce((sum, count) => sum + count, 0);
  if (!samples) return null;
  const timeout = row.timeoutRate ?? 0;
  const secondsPerWin = (Math.max(0.033, row.avgSeconds)
    + Math.max(0, 1 - winRate - timeout) * toNumber(state.fundamentals?.deathRecovery, 10)
    + timeout * toNumber(state.fundamentals?.fleePenalty, 5)) / winRate;
  let best = null;
  const builds = new WeakMap();
  function project(previous, count) {
    return projectVictories({ state: previous.state, baseStats: previous.stats, sketches, ids: [id],
      steamVictoriesPerFight: count, requireAvailability: true });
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
    const seconds = secondsPerWin * expectedWins;
    const gainInPercentagePoints = (afterWinRate - shop.baseline.winRate) * 100;
    const pointsPerMinute = gainInPercentagePoints / (seconds / 60);
    if (afterWinRate > shop.baseline.winRate + 1e-12 && (!best || pointsPerMinute > best.pointsPerMinute)) {
      best = { id, name: row.name ?? sketches[id].name ?? id, wins, upTo: expectedWins < wins - 1e-9, seconds, winRate,
        afterWinRate: Math.min(1, afterWinRate), directWinRate: Math.min(1, directWinRate),
        pointsPerMinute, purchasePlans: [...carts.values()] };
    }
  }
  const opening = { state, stats: baseStats };
  const first = new Map();
  function usable(result) {
    return result.lastReward?.status === "defeated" && !result.lastReward.availabilityChanges?.some(change => change.id === targetId);
  }
  for (const [count, frequency] of credits) {
    const result = project(opening, count);
    if (!usable(result)) return null;
    first.set(count, { result, weight: frequency / samples, fights: 1 });
  }
  assess([...first.values()], 1);
  if (remaining <= Math.min(...credits.keys())) return best;
  // Stratify the observed payouts at each win. Paths only spend balances they
  // actually reached and stop accruing time once their own counter is full.
  const pathCount = credits.size === 1 ? 1 : CREDIT_PATHS;
  const rng = createRng(`target-farm:credits:${id}`);
  const paths = Array.from({ length: pathCount }, () => ({ result: opening, fights: 0, weight: 1 / pathCount }));
  let lastCarts;
  for (let wins = 1; wins <= CHECKPOINTS.at(-1); wins++) {
    const order = [...paths];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const offset = rng();
    for (const [index, path] of order.entries()) {
      if (!remainingSketchVictories(path.result.state, id)) continue;
      let ticket = (index + offset) / pathCount * samples;
      let payout;
      for (const [count, frequency] of credits) {
        ticket -= frequency;
        if (ticket < 0) { payout = count; break; }
      }
      path.result = wins === 1 ? first.get(payout).result : project(path.result, payout);
      if (!usable(path.result)) return best;
      path.fights++;
    }
    const done = paths.every(path => !remainingSketchVictories(path.result.state, id));
    const elapsed = paths.reduce((sum, path) => sum + path.weight * path.fights * secondsPerWin, 0);
    if (best && best.pointsPerMinute * elapsed >= (1 - shop.baseline.winRate) * 6000) break;
    const carts = paths[0].result.lastReward.currencyRewards.length
      ? JSON.stringify(paths.map(path => shop.purchaseSignature(path.result.state)).sort()) : "";
    if (wins > 1 && (CHECKPOINTS.includes(wins) || done || carts !== lastCarts)) assess(paths, wins);
    lastCarts = carts;
    if (done) break;
  }
  return best;
}
