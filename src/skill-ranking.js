import { artistFromState } from "./artist-plan.js";
import { runMonteCarloWinRate } from "./combat.js";
import { freshFarmAssumptions } from "./long-farm-plan.js";
import { pairedInterval } from "./paired-comparison.js";
import { readAmount } from "./quintessence-amount.js";
import { createRedrawBoardSampler } from "./redraw-boards.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { DEFAULT_Q_HORIZON_SECONDS, estimateFarmQuintessence, farmFreshBoard, presetFightPriorities, presetLoadout } from "./redraw-q-presets.js";
import { createRng } from "./rng.js";
import { isFullSteamSave, normalizeStats } from "./save.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { buyableSkillRanks, redrawCollectedQuintessence, withSkillRank } from "./steam-skill-tree.js";

export const DEFAULT_SKILL_BOARDS = 12;
/** Skills beyond the budget worth showing, cheapest first. */
const SAVE_UP_SKILLS = 10;
/** Below this share of the budget the price no longer matters for the order. */
const CHEAP_SHARE = 0.01;
/** Redraws tried for a board that meets the save's Targeted Redraw minimums. */
const MAX_DRAWS = 20_000;
const ARTIST_TRIALS = 32;
const ARTIST_SECONDS = 600;
const ARTIST_STEPS = 13;
/** Boosts worth measuring, as powers of ten: from far stronger than the Artist to a young save. */
const ARTIST_RANGE = [-6, 12];
/** Changes in log10 below this, about 0.002%, are rounding rather than a gain. */
const NEGLIGIBLE = 1e-5;

const log10 = amount => (amount.m > 0 ? amount.e + Math.log10(amount.m) : -Infinity);

/** What to simulate: the save as it is, then the save with one more rank of each candidate. */
export function prepareSkillRanking({ state, sketches, boards = DEFAULT_SKILL_BOARDS, qHorizonSeconds = DEFAULT_Q_HORIZON_SECONDS, seed = "skill-ranking" }) {
  if (!isFullSteamSave(state) || !state.skillLevels || typeof state.skillLevels !== "object" || !state[STEAM_SKILL_CATALOG]
      || readAmount(state.quintessence) == null || readAmount(state.pendingQuintessence ?? 0) == null) {
    return { plan: { status: "unavailable", message: "Load a full Steam save with a Q wallet and Skill Tree levels." } };
  }
  const budget = redrawCollectedQuintessence(state).totalBudget;
  const buyable = buyableSkillRanks(state, sketches);
  const beyond = buyable.filter(rank => !rank.affordable).sort((a, b) => readAmount(a.cost).compare(readAmount(b.cost)));
  const skills = [...buyable.filter(rank => rank.affordable), ...beyond.slice(0, SAVE_UP_SKILLS)];
  const plan = { status: "ok", budgetQ: budget.toString(), boards, qHorizonSeconds, skills };
  if (!skills.length) return { plan: { ...plan, status: "empty", rows: [] } };
  return { plan, tasks: [null, ...skills.map(({ id }) => id)].map(skill => ({ skill })),
    shared: { state, sketches, boards, qHorizonSeconds, seed } };
}

/**
 * Log10 of the boost to attack and max HP that makes the Artist an even fight. Unlike a win chance it still
 * moves when the fight is far out of reach, or already won. Null when no boost in range is enough.
 */
function artistGap(stats, enemy, assumptions, seed) {
  const wins = power => runMonteCarloWinRate({ player: { ...stats, attack: stats.attack * 10 ** power, maxHp: stats.maxHp * 10 ** power },
    enemy, assumptions, trials: ARTIST_TRIALS, maxSeconds: ARTIST_SECONDS, seed }) >= 0.5;
  let [low, high] = ARTIST_RANGE;
  if (!wins(high)) return null;
  for (let step = 0; step < ARTIST_STEPS; step++) {
    const middle = (low + high) / 2;
    if (wins(middle)) high = middle; else low = middle;
  }
  return high;
}

/** Q and the distance to the Artist after the next run, on the same drawn boards, with one more rank of `skill`. */
export function evaluateSkillRank({ state: saved, sketches, skill, boards, qHorizonSeconds, seed, trials = 12, maxSeconds = 120, waitSeconds = 3600 }) {
  const state = skill ? withSkillRank(saved, skill) : saved;
  const start = nextRedrawStart(state, normalizeStats(state.playerStats));
  const minimums = state.fundamentals?.targetedRedraw > 0 ? state.targetedRedrawMins : {};
  const sampler = createRedrawBoardSampler(sketches, state, { minimums });
  const priorities = state.portfolioPriorityUnlocked ? presetFightPriorities(state.sketchPriorities, sketches) : null;
  const artist = state.multiverse?.currentUniverseArtistDefeated === true && state.gameMode !== "easy" ? null : artistFromState(state)?.enemy;
  const assumptions = freshFarmAssumptions(state);
  const q = [], gaps = [];
  for (let index = 0; index < boards; index++) {
    // A generator per board keeps the later boards the same when a skill changes how many draws one takes.
    const rng = createRng(`${seed}:board:${index}`);
    let board = sampler.sample(rng);
    const misses = () => sampler.hasMinimums && !sampler.meetsMinimums(board);
    for (let draw = 1; draw < MAX_DRAWS && misses(); draw++) board = sampler.sample(rng);
    // The game would keep redrawing, so a board below the minimums says nothing about the run.
    if (misses()) return { skill, incomplete: true, q: [], gaps: [] };
    const farm = farmFreshBoard({ sketches, start, saved: state, loadout: presetLoadout(state), board, priorities,
      trials, maxSeconds, waitSeconds, deadlineSeconds: qHorizonSeconds, seed: `${seed}:${index}` });
    q.push(estimateFarmQuintessence(state, farm, { sketches, horizonSeconds: qHorizonSeconds })?.log10Q ?? null);
    if (artist) gaps.push(artistGap(farm.stats, artist, assumptions, `${seed}:artist:${index}`));
  }
  return { skill, q, gaps };
}

const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Compare every skill with the unchanged save, board by board. */
export function rankSkillRows({ skills, ...plan }, [base, ...results]) {
  if (base.incomplete) {
    return { ...plan, status: "unavailable", rows: [],
      message: "The sampled redraws almost never met your Targeted Redraw minimums. Lower them in the game, let it save, then rank again." };
  }
  const hasQ = base.q.every(value => value != null);
  const hasArtist = base.gaps.length > 0 && base.gaps.every(value => value != null);
  const budget = log10(readAmount(plan.budgetQ));
  const change = (after, before) => {
    const interval = pairedInterval(after, before, { comparisons: skills.length });
    return interval && { gain: interval.mean, lower: interval.lower, upper: interval.upper,
      verdict: Math.max(Math.abs(interval.lower), Math.abs(interval.upper)) < NEGLIGIBLE ? "same"
        : interval.lower > 0 && interval.mean >= NEGLIGIBLE ? "better" : interval.upper < 0 ? "worse" : "unclear" };
  };
  const logCheapShare = Math.log10(CHEAP_SHARE);
  const rows = skills.map((skill, index) => {
    const logCost = log10(readAmount(skill.cost));
    const costShare = Number.isFinite(budget) ? 10 ** (logCost - budget) : Infinity;
    const { incomplete } = results[index];
    const q = hasQ && !incomplete ? change(results[index].q, base.q) : null;
    // A smaller gap is better, so turn it around.
    const artist = hasArtist && !incomplete ? change(base.gaps, results[index].gaps) : null;
    return { ...skill, costShare, q, artist };
  });
  const logValue = (row, goal) => {
    const logCost = log10(readAmount(row.cost));
    const logShare = Number.isFinite(budget) ? Math.max(logCheapShare, logCost - budget) : logCost;
    return Math.log10(row[goal].gain) - logShare;
  };
  // Gain for the part of the budget it takes, so an expensive skill has to earn its price.
  const best = goal => rows.filter(row => row[goal]?.verdict === "better")
    .sort((a, b) => logValue(b, goal) - logValue(a, goal)).map(({ id }) => id);
  return { ...plan, hasQ, artistBoost: hasArtist ? 10 ** average(base.gaps) : null, rows, forQ: best("q"), forArtist: best("artist") };
}
