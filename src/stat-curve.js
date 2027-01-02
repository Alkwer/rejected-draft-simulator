// @ts-check
import { createSeededFight, createWinTrial } from "./combat.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { confidenceInterval95 } from "./combat/math.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { pairedMeanChange, pairedRateChange } from "./paired-comparison.js";
import { isFullSteamSave, normalizeStats, toNumber } from "./save.js";
import { CURVE_STATS } from "../web/curve-stats.js";
import { START_BUFFS } from "../web/start-buffs.js";

/** Half to thirty-two times the saved value, in steps of the square root of two. Stats grow by multiples in this game. */
const FACTORS = Array.from({ length: 13 }, (_, index) => 2 ** ((index - 2) / 2));
const TRIALS_PER_ROUND = 50;
const ROUNDS = 6;
const TIME_BUDGET_MS = 12_000;
const GOALS = [0.5, 0.9];
const RANKING_BOOST = 1.1;
const RANKING_TRIALS_PER_ROUND = 40;
const RANKING_ROUNDS = 10;
/** About 25 stats are compared at once, so each interval is wider than 95% to keep false finds near one ranking in twenty. */
const RANKING_Z = 3.1;
const NEEDED_TRIALS = 200;
const NEEDED_CHECK_TRIALS = 400;
/** The search stops once the multiple is known to within 5%. */
const NEEDED_PRECISION = 1.05;
const MAX_NEEDED_FACTOR = 1e30;
const NEEDED_GROUPS = [["attack", "maxHp"], ["attack"], ["maxHp"]];

/**
 * The stacks to start every fight with, or null for a fresh start.
 * @param {any} value
 * @returns {Record<string, number> | null}
 */
export function readStartBuffs(value) {
  if (value == null) return null;
  const invalid = () => Object.assign(new Error("Choose starting buffs from the list, within the game's limits."), { status: 400 });
  if (typeof value !== "object" || Array.isArray(value)) throw invalid();
  const buffs = Object.entries(value).map(([name, stacks]) => {
    if (!Object.hasOwn(START_BUFFS, name) || !Number.isInteger(stacks) || stacks < 0 || stacks > START_BUFFS[/** @type {keyof typeof START_BUFFS} */ (name)]) throw invalid();
    return [name, stacks];
  }).filter(([, stacks]) => stacks > 0);
  return buffs.length ? Object.fromEntries(buffs) : null;
}

/** The checks and fight setup every comparison here shares. @param {{ save: any, sketches: Record<string, any>, targetId: string, maxSeconds: number, seed: string, startBuffs: any }} input */
function prepareTarget({ save, sketches, targetId, maxSeconds, seed, startBuffs }) {
  if (!Object.hasOwn(sketches, targetId)) throw Object.assign(new Error("Choose a target from this save's catalog."), { status: 400 });
  const startStatuses = readStartBuffs(startBuffs);
  const target = { targetId, targetName: sketches[targetId].name ?? targetId, ...(startStatuses && { startBuffs: startStatuses }) };
  if (!isFullSteamSave(save)) return { target, reason: "Load a full Steam save to compare stats." };
  const player = /** @type {Record<string, any>} */ (normalizeStats(save.state.playerStats));
  if (!(toNumber(player.maxHp) > 0 && toNumber(player.attackSpeed) > 0)) return { target, reason: "The save has incomplete player stats." };
  return { target, player, fight: { enemy: enemyFromSketch(sketches[targetId], targetId), assumptions: combatAssumptionsFromSave(save), maxSeconds,
    seed: `${seed}:${targetId}`, startStatuses } };
}

/**
 * Win chance against one opponent as a single stat grows and the rest of the saved build stays the same.
 * Every point fights with the same seeds. Rounds cover all points, so a stopped run still compares equal samples.
 * @param {{ save: any, sketches: Record<string, any>, targetId: string, stat: string, maxSeconds?: number, seed?: string, budgetMs?: number, startBuffs?: any }} input
 */
export function planStatCurve({ save, sketches, targetId, stat, maxSeconds = 300, seed = "stat-curve", budgetMs = TIME_BUDGET_MS, startBuffs = null }) {
  const { target: opponent, player, fight, reason } = prepareTarget({ save, sketches, targetId, maxSeconds, seed, startBuffs });
  if (!CURVE_STATS.includes(stat)) throw Object.assign(new Error("Choose a stat from the list."), { status: 400 });
  const target = { ...opponent, stat };
  if (!player) return { status: "unavailable", reason, ...target };
  const current = toNumber(player[stat]);
  if (!(current > 0)) return { status: "unavailable", reason: "This stat is 0 in your build, so multiplying it changes nothing.", ...target };
  const points = FACTORS.filter(factor => Number.isFinite(current * factor)).map(factor => ({ factor, wins: 0,
    wonTrial: createWinTrial({ ...fight, player: { ...player, [stat]: current * factor } }) }));
  const deadline = performance.now() + budgetMs;
  let trials = 0;
  for (let round = 0; round < ROUNDS && (round === 0 || performance.now() < deadline); round += 1) {
    for (const point of points) for (let trial = trials; trial < trials + TRIALS_PER_ROUND; trial += 1) if (point.wonTrial(trial)) point.wins += 1;
    trials += TRIALS_PER_ROUND;
  }
  const curve = points.map(({ factor, wins }) => {
    const { lower, upper } = confidenceInterval95(wins / trials, trials);
    return { factor, value: current * factor, winRate: wins / trials, lower, upper };
  });
  return { status: "ok", ...target, current, trials, maxSeconds, points: curve,
    goals: GOALS.map(goal => {
      // More of a stat can also hurt, so the goal counts only when every larger tested value keeps it.
      const missed = curve.findLastIndex(({ winRate }) => winRate < goal);
      return { goal, factor: curve[missed + 1]?.factor ?? null };
    }) };
}

/**
 * What 10% more of each stat does against one opponent, best first. Every build fights with the same seeds.
 * Against an opponent the build never beats, the win chance cannot tell stats apart, so the health the opponent
 * keeps decides. A won fight counts as none left.
 * @param {{ save: any, sketches: Record<string, any>, targetId: string, maxSeconds?: number, seed?: string, budgetMs?: number, startBuffs?: any }} input
 */
export function rankStats({ save, sketches, targetId, maxSeconds = 300, seed = "stat-ranking", budgetMs = TIME_BUDGET_MS, startBuffs = null }) {
  const { target, player, fight, reason } = prepareTarget({ save, sketches, targetId, maxSeconds, seed, startBuffs });
  if (!player) return { status: "unavailable", reason, ...target };
  /** @param {string | null} stat @param {Record<string, any>} build */
  const entry = (stat, build) => ({ stat, trial: createSeededFight({ ...fight, player: build }), won: /** @type {boolean[]} */ ([]), left: /** @type {number[]} */ ([]) });
  const stats = CURVE_STATS.filter(stat => toNumber(player[stat]) > 0 && Number.isFinite(toNumber(player[stat]) * RANKING_BOOST));
  const saved = entry(null, player);
  const builds = stats.map(stat => entry(stat, { ...player, [stat]: toNumber(player[stat]) * RANKING_BOOST }));
  const deadline = performance.now() + budgetMs;
  let trials = 0;
  for (let round = 0; round < RANKING_ROUNDS && (round === 0 || performance.now() < deadline); round += 1) {
    for (const build of [saved, ...builds]) {
      for (let trial = trials; trial < trials + RANKING_TRIALS_PER_ROUND; trial += 1) {
        const result = build.trial(trial);
        build.won.push(result.winner === "player");
        build.left.push(result.winner === "player" ? 0 : result.enemyHpShare);
      }
    }
    trials += RANKING_TRIALS_PER_ROUND;
  }
  const winRate = saved.won.filter(Boolean).length / trials;
  const rows = builds.map(({ stat, won, left }) => ({ stat: /** @type {string} */ (stat), value: toNumber(player[/** @type {string} */ (stat)]),
    win: pairedRateChange(saved.won, won, RANKING_Z), enemyHp: pairedMeanChange(saved.left, left, RANKING_Z) }));
  const measure = rows.some(({ win }) => win.lower > 0) ? "win" : "enemyHp";
  const gain = (/** @type {typeof rows[number]} */ row) => (measure === "win" ? row.win.change : -row.enemyHp.change);
  return { status: "ok", ...target, trials, maxSeconds, winRate, measure,
    enemyHpLeft: saved.left.reduce((sum, share) => sum + share, 0) / trials,
    rows: rows.map(row => ({ ...row, clear: measure === "win" ? row.win.lower > 0 : row.enemyHp.upper < 0 }))
      .sort((a, b) => Number(b.clear) - Number(a.clear) || gain(b) - gain(a)) };
}

/**
 * How much more attack and health reach a win chance against one opponent: both together, and each alone. Also the
 * win chance now, and from a fresh start when the fight begins with buffs. The search reuses its seeds, then the
 * multiple it finds fights on new ones, so the reported chance is not the lucky sample that ended the search.
 * @param {{ save: any, sketches: Record<string, any>, targetId: string, goal: number, maxSeconds?: number, seed?: string, budgetMs?: number, startBuffs?: any }} input
 */
export function planNeededStats({ save, sketches, targetId, goal, maxSeconds = 300, seed = "needed-stats", budgetMs = TIME_BUDGET_MS, startBuffs = null }) {
  const { target, player, fight, reason } = prepareTarget({ save, sketches, targetId, maxSeconds, seed, startBuffs });
  if (!(typeof goal === "number" && goal > 0 && goal < 1)) throw Object.assign(new Error("Choose a win chance between 0 and 100%."), { status: 400 });
  if (!player) return { status: "unavailable", reason, ...target };
  const saved = player;
  const deadline = performance.now() + budgetMs;
  const raise = (/** @type {string[]} */ stats, /** @type {number} */ factor) => ({ ...saved, ...Object.fromEntries(stats.map(stat => [stat, toNumber(saved[stat]) * factor])) });
  const sample = (/** @type {Record<string, any>} */ build, startStatuses = fight.startStatuses) => {
    const won = createWinTrial({ ...fight, startStatuses, player: build, seed: `${fight.seed}:check` });
    let wins = 0;
    for (let trial = 0; trial < NEEDED_CHECK_TRIALS; trial += 1) if (won(trial)) wins += 1;
    return { winRate: wins / NEEDED_CHECK_TRIALS, ...confidenceInterval95(wins / NEEDED_CHECK_TRIALS, NEEDED_CHECK_TRIALS) };
  };
  /** Stops as soon as the goal is certain or out of reach. Null when time runs out. */
  const reaches = (/** @type {Record<string, any>} */ build) => {
    const won = createWinTrial({ ...fight, player: build });
    const needed = Math.ceil(goal * NEEDED_TRIALS - 1e-9);
    for (let trial = 0, wins = 0; ; trial += 1) {
      if (wins >= needed) return true;
      if (wins + NEEDED_TRIALS - trial < needed) return false;
      if (performance.now() > deadline) return null;
      if (won(trial)) wins += 1;
    }
  };
  /** @param {string[]} stats */
  const search = stats => {
    if (!stats.every(stat => toNumber(saved[stat]) > 0)) return { stats, status: "zero" };
    let low = 1;
    let high = 2;
    for (let result = reaches(raise(stats, high)); result !== true; result = reaches(raise(stats, high))) {
      if (result === null) return { stats, status: "out_of_time" };
      low = high;
      high *= high;
      if (high > MAX_NEEDED_FACTOR || !stats.every(stat => Number.isFinite(toNumber(saved[stat]) * high))) return { stats, status: "unreachable" };
    }
    while (high / low > NEEDED_PRECISION) {
      const middle = Math.sqrt(low * high);
      const result = reaches(raise(stats, middle));
      // `high` already reaches the goal, so running out of time only makes the answer less exact.
      if (result === null) break;
      if (result) high = middle;
      else low = middle;
    }
    return { stats, status: "ok", factor: high, exact: high / low <= NEEDED_PRECISION, values: stats.map(stat => ({ stat, now: toNumber(saved[stat]), needed: toNumber(saved[stat]) * high })), ...sample(raise(stats, high)) };
  };
  const reached = reaches(saved);
  return { status: "ok", ...target, goal, maxSeconds, trials: NEEDED_CHECK_TRIALS, now: sample(saved),
    ...(fight.startStatuses && { fresh: sample(saved, null) }),
    reached: reached === true, groups: reached === true ? [] : NEEDED_GROUPS.map(search) };
}
