import { runMonteCarloWinRate } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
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

// Creative Pivot asks whether a slot or a known replacement becomes beatable once the player
// farms the rest of the board. This projects one such farm: up to PIVOT_FARM_WINS wins against
// each visible sketch the current build beats at least half the time and whose rewards do not
// lower a stat, then the best affordable shop cart for the sketch being evaluated.
export function createPivotFarmOutlook({
  state, baseStats, sketches, rows, maxSeconds, seed, assumptions, trials = OUTLOOK_TRIALS,
}) {
  const helpers = (rows ?? []).filter(row => !row.hidden
    && toNumber(row.winRate) >= PIVOT_FARM_MIN_WIN_RATE
    && Object.hasOwn(sketches, row.id)
    && !hasDetrimentalReward(sketches[row.id])
    && remainingSketchVictories(state, row.id) > 0);
  if (!helpers.length) return null;
  const ids = helpers.flatMap(row => Array(Math.min(PIVOT_FARM_WINS, remainingSketchVictories(state, row.id))).fill(row.id));
  // Project lazily: the planner may stop before it evaluates anything.
  let projected;
  function projectFarm() {
    if (projected === undefined) {
      try {
        projected = projectVictories({ state, baseStats, sketches, ids, requireAvailability: true });
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        projected = null;
      }
    }
    return projected;
  }
  const cache = new Map();
  function evaluate(id) {
    if (cache.has(id)) return cache.get(id);
    const sketch = Object.hasOwn(sketches, id) ? sketches[id] : null;
    let result = null;
    if (sketch?.stats && projectFarm()) {
      const enemy = enemyFromSketch(sketch, id);
      const forecast = player => runMonteCarloWinRate({ player, enemy, maxSeconds, assumptions, trials,
        seed: `${seed}:pivot-outlook:${id}` });
      try {
        const now = forecast(baseStats);
        const after = bestProjectedCart({ state, projected: { state: projected.state, stats: projected.stats }, forecast,
          targetStat: sketch.vulnerability?.[0] });
        result = { winRate: now, farmWinRate: after.winRate, purchases: after.purchases, trials };
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
      }
    }
    cache.set(id, result);
    return result;
  }
  return {
    helperIds: helpers.map(row => row.id),
    winsPerHelper: PIVOT_FARM_WINS,
    evaluate,
  };
}
