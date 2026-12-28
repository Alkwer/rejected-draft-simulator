// @ts-check
import { createSeededFight, createWinTrial } from "./combat.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { confidenceInterval95 } from "./combat/math.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { pairedMeanChange, pairedRateChange } from "./paired-comparison.js";
import { isFullSteamSave, normalizeStats, toNumber } from "./save.js";
import { CURVE_STATS } from "../web/curve-stats.js";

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

/**
 * Win chance against one opponent as a single stat grows and the rest of the saved build stays the same.
 * Every point fights with the same seeds. Rounds cover all points, so a stopped run still compares equal samples.
 * @param {{ save: any, sketches: Record<string, any>, targetId: string, stat: string, maxSeconds?: number, seed?: string, budgetMs?: number }} input
 */
export function planStatCurve({ save, sketches, targetId, stat, maxSeconds = 300, seed = "stat-curve", budgetMs = TIME_BUDGET_MS }) {
  if (!Object.hasOwn(sketches, targetId)) throw Object.assign(new Error("Choose a target from this save's catalog."), { status: 400 });
  if (!CURVE_STATS.includes(stat)) throw Object.assign(new Error("Choose a stat from the list."), { status: 400 });
  const target = { targetId, targetName: sketches[targetId].name ?? targetId, stat };
  if (!isFullSteamSave(save)) return { status: "unavailable", reason: "Load a full Steam save to see how a stat changes the odds.", ...target };
  const player = /** @type {Record<string, any>} */ (normalizeStats(save.state.playerStats));
  const current = toNumber(player[stat]);
  if (!(toNumber(player.maxHp) > 0 && toNumber(player.attackSpeed) > 0)) return { status: "unavailable", reason: "The save has incomplete player stats.", ...target };
  if (!(current > 0)) return { status: "unavailable", reason: "This stat is 0 in your build, so multiplying it changes nothing.", ...target };
  const enemy = enemyFromSketch(sketches[targetId], targetId);
  const assumptions = combatAssumptionsFromSave(save);
  const points = FACTORS.filter(factor => Number.isFinite(current * factor)).map(factor => ({ factor, wins: 0,
    wonTrial: createWinTrial({ player: { ...player, [stat]: current * factor }, enemy, assumptions, maxSeconds, seed: `${seed}:${targetId}` }) }));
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
 * @param {{ save: any, sketches: Record<string, any>, targetId: string, maxSeconds?: number, seed?: string, budgetMs?: number }} input
 */
export function rankStats({ save, sketches, targetId, maxSeconds = 300, seed = "stat-ranking", budgetMs = TIME_BUDGET_MS }) {
  if (!Object.hasOwn(sketches, targetId)) throw Object.assign(new Error("Choose a target from this save's catalog."), { status: 400 });
  const target = { targetId, targetName: sketches[targetId].name ?? targetId };
  if (!isFullSteamSave(save)) return { status: "unavailable", reason: "Load a full Steam save to compare stats.", ...target };
  const player = /** @type {Record<string, any>} */ (normalizeStats(save.state.playerStats));
  if (!(toNumber(player.maxHp) > 0 && toNumber(player.attackSpeed) > 0)) return { status: "unavailable", reason: "The save has incomplete player stats.", ...target };
  const fight = { enemy: enemyFromSketch(sketches[targetId], targetId), assumptions: combatAssumptionsFromSave(save), maxSeconds, seed: `${seed}:${targetId}` };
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
