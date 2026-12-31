import { runMonteCarloWinRate } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { addFarmGeneratorIncome, farmSeconds } from "./farm-timing.js";
import { projectVictories } from "./route.js";
import { toNumber } from "./save.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { bestProjectedCart } from "./target-farm-shop.js";
import { remainingSketchVictories } from "./victory-limit.js";

export const PIVOT_FARM_WINS = 25;
export const PIVOT_FARM_MIN_WIN_RATE = 0.5;
const OUTLOOK_TRIALS = 128;

function hasDetrimentalReward(sketch) {
  return (sketch?.rewards ?? []).some(reward => {
    const amount = toNumber(reward?.amount);
    return reward?.statName === "attackSpeed" ? amount > 0 : amount < 0;
  });
}

function lowersAnyStat(before, after) {
  return Object.entries(after).some(([stat, value]) => {
    if (typeof value !== "number") return false;
    const previous = toNumber(before[stat]);
    return stat === "attackSpeed" ? value > previous : value < previous;
  });
}

function project(args) {
  try {
    return projectVictories({ ...args, requireAvailability: true });
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return null;
  }
}

// Creative Pivot asks whether a slot or a known replacement becomes beatable once the player
// farms the rest of the board. This projects one such farm: up to PIVOT_FARM_WINS wins against
// each visible sketch the current build beats at least half the time and whose victory lowers no
// stat (listed rewards and universe resets alike), then the best affordable shop cart for the
// sketch being evaluated. Farming stays optional, so the estimate never falls below "now".
export function createPivotFarmOutlook({
  state, baseStats, sketches, rows, maxSeconds, seed, assumptions, trials = OUTLOOK_TRIALS,
}) {
  const helpers = (rows ?? []).filter(row => {
    if (row.hidden || toNumber(row.winRate) < PIVOT_FARM_MIN_WIN_RATE || !Object.hasOwn(sketches, row.id)) return false;
    if (remainingSketchVictories(state, row.id) <= 0 || hasDetrimentalReward(sketches[row.id])) return false;
    const single = project({ state, baseStats, sketches, ids: [row.id], fights: { [row.id]: row } });
    return Boolean(single?.appliedIds.length) && !lowersAnyStat(baseStats, single.stats);
  });
  if (!helpers.length) return null;
  const helperIds = helpers.map(row => row.id);
  const helperSet = new Set(helperIds);

  // A pivot removes its slot, so a replacement is judged without farming the slot it replaces.
  // Project lazily: the planner may stop before it evaluates anything.
  const projections = new Map();
  function projectFarm(excludeId) {
    if (!projections.has(excludeId)) {
      const farmed = helpers.filter(row => row.id !== excludeId)
        .map(row => ({ row, wins: Math.min(PIVOT_FARM_WINS, remainingSketchVictories(state, row.id)) }));
      const ids = farmed.flatMap(({ row, wins }) => Array(wins).fill(row.id));
      const projected = ids.length ? project({ state, baseStats, sketches, ids,
        fights: Object.fromEntries(farmed.map(({ row }) => [row.id, row])) }) : { state, stats: baseStats };
      projections.set(excludeId, projected && withGeneratorIncome(projected, farmed));
    }
    return projections.get(excludeId);
  }

  // Generators keep producing while those fights run, at the odds and fight length sampled now.
  function withGeneratorIncome(projected, farmed) {
    const seconds = farmed.reduce((total, { row, wins }) => total + farmSeconds(row, state, wins, total), 0);
    try {
      return addFarmGeneratorIncome({ state: projected.state, stats: projected.stats, seconds, ratesFrom: state });
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      return projected;
    }
  }

  const cache = new Map();
  function evaluate(id, { excludeId = null } = {}) {
    const excluded = helperSet.has(excludeId) ? excludeId : null;
    const key = `${id}\u0000${excluded ?? ""}`;
    if (cache.has(key)) return cache.get(key);
    const sketch = Object.hasOwn(sketches, id) ? sketches[id] : null;
    const projected = sketch?.stats ? projectFarm(excluded) : null;
    let result = null;
    if (projected) {
      const enemy = enemyFromSketch(sketch, id);
      const forecast = player => runMonteCarloWinRate({ player, enemy, maxSeconds, assumptions, trials,
        seed: `${seed}:pivot-outlook:${id}` });
      try {
        const now = forecast(baseStats);
        const after = bestProjectedCart({ state, projected: { state: projected.state, stats: projected.stats }, forecast,
          targetStat: sketch.vulnerability?.[0] });
        result = after.winRate > now
          ? { winRate: now, farmWinRate: after.winRate, purchases: after.purchases, trials }
          : { winRate: now, farmWinRate: now, purchases: [], trials };
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
      }
    }
    cache.set(key, result);
    return result;
  }
  return { helperIds, winsPerHelper: PIVOT_FARM_WINS, evaluate };
}
