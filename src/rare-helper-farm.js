// @ts-check
import { chainedFightOdds } from "./fight-chain.js";
import { remainingSketchVictories } from "./victory-limit.js";
import { runMonteCarlo } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { expectedSecondsPerWin } from "./farm-timing.js";
import { guaranteedGoldMeditations, projectGoldMeditation } from "./meditation-plan.js";
import { sketchIds } from "./save.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility } from "./tool-rules.js";

export const MAX_RARE_HELPER_RATE = 0.15;
const MAX_HELPERS = 12;
const MAX_PROBES = 48;
const MAX_FINALISTS = 4;
const SCREEN_TRIALS = 32;
const REFINE_TRIALS = 512;
const TRIAL_BUDGET = MAX_PROBES * SCREEN_TRIALS + MAX_FINALISTS * REFINE_TRIALS;

export function screenRareHelperOpenings({
  rows, state, sketches, baseStats, targetId, maxSeconds, boardSeed, assumptions, maxTrials = TRIAL_BUDGET, reportCoverage = false, maxOpeningRate = MAX_RARE_HELPER_RATE,
}) {
  const budget = Math.min(TRIAL_BUDGET, Math.floor(maxTrials));
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds) ?? []);
  const candidates = rows.filter(row => row.id !== targetId && !row.hidden && row.remainingToMax !== 0 &&
    row.winRate <= maxOpeningRate && !retired.has(row.id) && sketches[row.id]?.stats &&
    getSketchFightEligibility({ ...sketches[row.id], id: row.id }, state).eligible)
    .sort((a, b) => b.winRate - a.winRate || (b.avgSeconds ?? 0) - (a.avgSeconds ?? 0) || a.id.localeCompare(b.id));
  const helpers = candidates.slice(0, MAX_HELPERS);
  if (!helpers.length || budget < 2) return { variants: [], trialsUsed: 0,
    ...(reportCoverage && { candidates: candidates.length, trialBudget: budget, limited: candidates.length > 0 }) };

  const saved = { state, stats: baseStats };
  const setups = meditationSetups(state, baseStats, sketches, helpers);
  const pairsByHelper = helpers.map(row => {
    const self = setups.find(setup => setup.meditation.id === row.id);
    return [saved, ...(self ? [self] : []), ...setups.filter(setup => setup !== self)].map(setup => ({ ...setup, row }));
  });
  const pairs = [];
  const maxProbes = Math.min(MAX_PROBES, Math.max(1, Math.floor(budget / 12)));
  // Give each helper its saved build and self-meditation ahead of the remaining sources.
  for (let i = 0; i <= setups.length && pairs.length < maxProbes; i++) {
    for (const choices of pairsByHelper) {
      if (choices[i]) pairs.push(choices[i]);
      if (pairs.length === maxProbes) break;
    }
  }
  const screenTrials = Math.max(1, Math.min(SCREEN_TRIALS, Math.floor(budget / (3 * pairs.length))));
  let trialsUsed = 0;
  function simulate(pair, trials, phase) {
    const { row, stats } = pair;
    trialsUsed += trials;
    return runMonteCarlo({ player: stats, enemy: enemyFromSketch(sketches[row.id], row.id), maxSeconds, assumptions,
      seed: `${boardSeed}:${row.id}:rare-opening:${phase}`, trials });
  }
  const screened = pairs.map(pair => ({ ...pair, sample: simulate(pair, screenTrials, "screen") })).sort(compareOpenings);
  const finalists = screened.slice(0, MAX_FINALISTS);
  // Reserve a deeper probe for the saved build. Its first win can be too rare
  // to appear in the small screen even when the subsequent farm is viable.
  const savedFinalist = screened.find(pair => pair.stats === baseStats);
  if (savedFinalist && !finalists.includes(savedFinalist)) finalists[finalists.length - 1] = savedFinalist;
  const refineTrials = Math.min(REFINE_TRIALS, Math.floor((budget - trialsUsed) / finalists.length));
  const variants = finalists.map(pair => ({ ...pair, sample: simulate(pair, refineTrials, "refine") }))
    .filter(({ sample }) => sample.wins > 0).sort(compareOpenings)
    .map(({ row, state: build, stats, meditation, sample }) => {
      // The board's chained odds describe the saved build, not this one.
      const chained = chainedFightOdds({ state: build, row: sample, remaining: remainingSketchVictories(build, row.id), player: stats,
        enemy: enemyFromSketch(sketches[row.id], row.id), maxSeconds, assumptions, seed: `${boardSeed}:${row.id}:rare-opening` });
      return { row: { ...row, ...sample, chained: chained ?? undefined }, state: build, stats, meditation };
    });
  const limited = candidates.length > helpers.length || pairs.length < pairsByHelper.reduce((sum, choices) => sum + choices.length, 0)
    || finalists.length < pairs.length || refineTrials < REFINE_TRIALS;
  return { variants, trialsUsed, ...(reportCoverage && { candidates: candidates.length, trialBudget: budget, limited }) };
}

function meditationSetups(state, baseStats, sketches, helpers) {
  const choices = guaranteedGoldMeditations(state, sketches);
  const helperIds = new Set(helpers.map(row => row.id));
  choices.sort((a, b) => Number(helperIds.has(b.id)) - Number(helperIds.has(a.id)) || a.id.localeCompare(b.id));
  const statsKey = stats => JSON.stringify(Object.entries(stats).filter(([, value]) => value !== 0).sort());
  const seen = new Set([statsKey(baseStats)]);
  const setups = [];
  // The number of projected builds is bounded too, including builds that are
  // identical after applying capped or zero-value stats.
  for (const meditation of choices.slice(0, MAX_PROBES)) {
    const buffs = state.activeMeditationBuffs ?? [];
    if (buffs.length === meditation.stats.length && meditation.stats.every(stat =>
      buffs.some(buff => buff.stat === stat && Number(buff.multiplier) === meditation.multiplier))) continue;
    let projected;
    try {
      projected = projectGoldMeditation({ state, baseStats, meditation });
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      continue;
    }
    const key = statsKey(projected.stats);
    if (seen.has(key)) continue;
    seen.add(key);
    setups.push({ ...projected, meditation });
  }
  return setups;
}

function compareOpenings(a, b) {
  const time = pair => {
    const setup = pair.meditation?.cooldownSeconds ?? 0;
    return setup + expectedSecondsPerWin(pair.sample, pair.state, setup);
  };
  return time(a) - time(b) || b.sample.avgSeconds - a.sample.avgSeconds;
}
