// @ts-check
import { runMonteCarlo, runMonteCarloWinRate } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { expectedSecondsPerWin } from "./farm-timing.js";
import { guaranteedGoldMeditations, projectGoldMeditation } from "./meditation-plan.js";
import { projectVictories } from "./route.js";
import { sketchIds, toNumber } from "./save.js";
import { getSketchFightEligibility, visibleFarmSketchIds } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

const HELPER_TRIALS = 60;
const HELPER_SECONDS = 120;
/** A slower or riskier opponent is a plan of its own, not a routine farm. */
const MIN_HELPER_WIN_RATE = 0.5;
const ARTIST_TRIALS = 200;
const COMPARED = 6;
const SHOWN = 5;
/** Smaller cuts are within the noise of the sampled fights. */
const MIN_CUT = 0.03;
/** The needed boost is found to within 1%. */
const PRECISION = 1.01;
const CEILING_STEPS = 8;

/** @typedef {{ id: string, name: string, kind: "farm" | "meditation", stats: Record<string, any>, wins?: number, seconds?: number, cooldownSeconds?: number, credits?: number, row?: any }} Candidate */

/**
 * What brings this universe's Artist closest: maxing one opponent of the current board, or a gold Meditation whose
 * stats are certain. The measure is the boost to attack and max HP still needed afterwards. A plain win chance would
 * read 0% before and after for any build that is far from ready.
 * @param {{ state: any, baseStats: Record<string, any>, sketches: Record<string, any>, assumptions: any, needed: number, goal: number,
 *   fight: { enemy: any, assumptions: any, maxSeconds: number, seed: string } }} options
 */
export function rankArtistGains({ state, baseStats, sketches, assumptions, needed, goal, fight }) {
  /** @param {Record<string, any>} stats @param {number} factor @param {number} trials */
  const winRate = (stats, factor, trials = ARTIST_TRIALS) => runMonteCarloWinRate({ ...fight, trials,
    player: { ...stats, attack: toNumber(stats.attack) * factor, maxHp: toNumber(stats.maxHp) * factor } });
  /** Smallest boost that reaches the goal, up to `high`, which is known to reach it. @param {Record<string, any>} stats @param {number} high */
  const boostNeeded = (stats, high) => {
    if (winRate(stats, 1) >= goal) return 1;
    let low = 1;
    while (high / low > PRECISION) {
      const middle = Math.sqrt(low * high);
      if (winRate(stats, middle) >= goal) high = middle; else low = middle;
    }
    return high;
  };
  // The caller's search uses other trials, so measure the starting point the same way as the candidates.
  let ceiling = needed;
  // A larger build can also lose more often, for example to its own reflected damage, so give up at some point.
  for (let step = 0; winRate(baseStats, ceiling) < goal; step += 1) {
    if (step >= CEILING_STEPS) return null;
    ceiling *= 1.25;
  }
  const from = boostNeeded(baseStats, ceiling);

  const farms = reliableFarms({ state, baseStats, sketches, assumptions });
  /** @type {Candidate[]} */
  const candidates = [...farms];
  for (const meditation of guaranteedGoldMeditations(state, sketches)) {
    const { stats } = projectGoldMeditation({ state, baseStats, meditation });
    candidates.push({ id: meditation.id, name: meditation.name, kind: "meditation", stats, cooldownSeconds: meditation.cooldownSeconds });
  }
  // Rank everyone at a build that is halfway there, where a change in stats moves the odds the most.
  let even = from;
  while (even > 1 && winRate(baseStats, even) > 0.5) even /= 1.05;
  const evenRate = winRate(baseStats, even);
  const shortlist = candidates.map(candidate => ({ candidate, rate: winRate(candidate.stats, even) }))
    .filter(({ rate }) => rate > evenRate).sort((a, b) => b.rate - a.rate).slice(0, COMPARED);
  const options = shortlist.map(({ candidate: { stats, credits, row, ...option } }) => ({ ...option, needed: boostNeeded(stats, from) }))
    .filter(option => option.needed <= from * (1 - MIN_CUT)).sort((a, b) => a.needed - b.needed).slice(0, SHOWN);

  /** @type {{ count: number, seconds: number, needed: number } | null} */
  let board = null;
  if (farms.length > 1) {
    const { stats } = farms.reduce((farmed, { id, credits, row }) => projectFarm({ ...farmed, sketches, id, credits, row }), { state, stats: baseStats });
    // Win chances grow along the way, so the time is an upper estimate.
    if (winRate(stats, from) >= goal) board = { count: farms.length, seconds: farms.reduce((sum, { seconds }) => sum + seconds, 0), needed: boostNeeded(stats, from) };
  }
  return { from, options, board };
}

/**
 * State and stats after every remaining victory over one opponent, fight by fight: some universes pay less after the first win.
 * @param {{ state: any, stats: Record<string, any>, sketches: Record<string, any>, id: string, credits: number, row: any }} options credits: victories per won fight
 */
function projectFarm({ state, stats, sketches, id, credits, row }) {
  const fights = Math.ceil(remainingSketchVictories(state, id) / credits);
  return projectVictories({ state, baseStats: stats, sketches, ids: Array(fights).fill(id), requireAvailability: true, steamVictoriesPerFight: credits,
    fights: { [id]: row } });
}

/** Visible opponents the current build beats often enough, with their stats after the last rewarded win. */
function reliableFarms({ state, baseStats, sketches, assumptions }) {
  if (!sketchIds(state.availableSketches)) return [];
  return [...visibleFarmSketchIds(state, sketches)].flatMap(id => {
    const sketch = sketches[id];
    if (!sketch?.stats || !getSketchFightEligibility(sketch, state).eligible) return [];
    const row = runMonteCarlo({ player: baseStats, enemy: enemyFromSketch(sketch, id), assumptions, trials: HELPER_TRIALS,
      maxSeconds: HELPER_SECONDS, seed: `artist-helper:${id}` });
    if (row.winRate < MIN_HELPER_WIN_RATE) return [];
    const remaining = remainingSketchVictories(state, id);
    const payouts = Object.entries(row.winCreditCounts ?? { 1: 1 });
    const perWin = payouts.reduce((sum, [amount, count]) => sum + Number(amount) * count, 0) / payouts.reduce((sum, [, count]) => sum + count, 0);
    const perFight = Math.max(1, Math.round(perWin));
    const { stats, appliedIds } = projectFarm({ state, stats: baseStats, sketches, id, credits: perFight, row });
    if (!appliedIds.length) return [];
    const wins = Math.max(1, Math.ceil(remaining / perWin));
    return [{ id, name: sketch.name ?? id, kind: /** @type {const} */ ("farm"), stats, row, credits: perFight, wins: remaining, seconds: wins * expectedSecondsPerWin(row, state) }];
  });
}
