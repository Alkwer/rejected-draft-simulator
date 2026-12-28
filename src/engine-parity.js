// @ts-check
// Compare fights and synthesis from the game's own code with this simulator.
import { Amount } from "./steam-quintessence.js";

/** A finished or cut-off fight: outcome code, seconds, and player HP share minus enemy HP share at the end.
 * For Auto Challenge chains one entry is a whole chain: its last outcome and margin, its total seconds and its wins.
 * @typedef {{ outcomes: number[], seconds: number[], margins: number[], wins?: number[] }} FightSample */

export const OUTCOMES = ["win", "loss", "timeout"];
// The whole run may raise a false alarm once in a hundred runs.
export const REVIEW_LEVEL = 0.01;
// Both engines add up the same delays in a different order, so equal times can differ in the last digits.
const SAME_VALUE = 1e-6;

/**
 * Join the consecutive fights of each chain into one entry. Fights in a chain depend on each other, and the
 * tests below need independent values.
 * @param {FightSample} sample @param {number} [length] @returns {FightSample}
 */
export function joinChains({ outcomes, seconds, margins }, length) {
  if (!length) return { outcomes, seconds, margins };
  const chains = Array.from({ length: Math.floor(outcomes.length / length) }, (_, index) => index * length);
  const last = (/** @type {number[]} */ values) => chains.map(start => values[start + length - 1]);
  return {
    outcomes: last(outcomes), margins: last(margins),
    seconds: chains.map(start => seconds.slice(start, start + length).reduce((sum, value) => sum + value, 0)),
    wins: chains.map(start => outcomes.slice(start, start + length).filter(code => code === 0).length),
  };
}

/** Largest gap between two samples' distributions and its asymptotic two-sided p-value.
 * @param {number[]} a @param {number[]} b */
export function kolmogorovSmirnov(a, b) {
  if (!a.length || !b.length) return { distance: 0, p: 1 };
  const left = Float64Array.from(a).sort(), right = Float64Array.from(b).sort();
  let i = 0, j = 0, distance = 0;
  while (i < left.length && j < right.length) {
    // Values within the tolerance of the lowest one count as one step.
    const edge = Math.min(left[i], right[j]) + SAME_VALUE;
    while (i < left.length && left[i] <= edge) i++;
    while (j < right.length && right[j] <= edge) j++;
    distance = Math.max(distance, Math.abs(i / left.length - j / right.length));
  }
  const root = Math.sqrt(left.length * right.length / (left.length + right.length));
  const lambda = (root + 0.12 + 0.11 / root) * distance;
  if (lambda < 0.2) return { distance, p: 1 };
  let p = 0;
  for (let k = 1; k <= 100; k++) p += (k % 2 ? 2 : -2) * Math.exp(-2 * k * k * lambda * lambda);
  return { distance, p: Math.min(1, Math.max(0, p)) };
}

/** Two-sided p-value for two shares being equal, with a continuity correction.
 * @param {number} hitsA @param {number} totalA @param {number} hitsB @param {number} totalB */
export function twoShareP(hitsA, totalA, hitsB, totalB) {
  const pooled = (hitsA + hitsB) / (totalA + totalB);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / totalA + 1 / totalB));
  if (!(error > 0)) return 1;
  const gap = Math.max(0, Math.abs(hitsA / totalA - hitsB / totalB) - (1 / totalA + 1 / totalB) / 2);
  return Math.min(1, 2 * normalTail(gap / error));
}

/** Upper normal tail (Numerical Recipes erfcc, relative error below 1.2e-7). @param {number} z */
function normalTail(z) {
  const x = z / Math.SQRT2, t = 1 / (1 + x / 2);
  return t / 2 * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
}

/** @param {FightSample} sample */
function describe({ outcomes, seconds }) {
  const sorted = Float64Array.from(seconds).sort();
  const at = (/** @type {number} */ q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    fights: outcomes.length,
    shares: OUTCOMES.map((_, code) => outcomes.filter(value => value === code).length / outcomes.length),
    meanSeconds: seconds.reduce((sum, value) => sum + value, 0) / seconds.length,
    p10: at(0.1), median: at(0.5), p90: at(0.9),
  };
}

/** Compare one scenario. @param {FightSample} game @param {FightSample} model */
export function compareFights(game, model) {
  const count = (/** @type {FightSample} */ sample, /** @type {number} */ code) => sample.outcomes.filter(value => value === code).length;
  const seconds = kolmogorovSmirnov(game.seconds, model.seconds);
  const margin = kolmogorovSmirnov(game.margins, model.margins);
  return {
    game: describe(game), model: describe(model),
    secondsDistance: seconds.distance, marginDistance: margin.distance,
    tests: {
      ...Object.fromEntries(OUTCOMES.map((name, code) =>
        [name, twoShareP(count(game, code), game.outcomes.length, count(model, code), model.outcomes.length)])),
      seconds: seconds.p, margin: margin.p,
      ...(game.wins && model.wins && { wins: kolmogorovSmirnov(game.wins, model.wins).p }),
    },
  };
}

/**
 * Mark the scenarios that differ, with Holm's correction over every test in the run.
 * @template {{ tests: Record<string, number> }} T
 * @param {T[]} rows @param {number} [level]
 * @returns {(T & { differs: string[], verdict: "review" | "consistent" })[]}
 */
export function judgeParity(rows, level = REVIEW_LEVEL) {
  const tests = rows.flatMap((row, index) => Object.entries(row.tests).map(([name, p]) => ({ index, name, p })))
    .sort((a, b) => a.p - b.p);
  const differs = rows.map(() => /** @type {string[]} */ ([]));
  for (const [rank, { index, name, p }] of tests.entries()) {
    if (p > level / (tests.length - rank)) break;
    differs[index].push(name);
  }
  return rows.map((row, index) => ({ ...row, differs: differs[index], verdict: differs[index].length ? "review" : "consistent" }));
}

/** Amounts after the same stretch of synthesis.
 * @typedef {{ pending: string, concepts: Record<string, string>, earned: Record<string, string>, milestones: Record<string, number> }} Synthesis */

// A Temporal Skip and the forecast solve the same equations. The game finds softcap crossings by bisection, so allow for that.
export const SKIP_TOLERANCE = 1e-6;
// While it is open, the game adds up steps of half a second instead of solving the equations.
export const LIVE_TOLERANCE = 0.01;

/** Gap between two amounts as a share of the larger one. @param {string} a @param {string} b */
export function relativeGap(a, b) {
  const left = Amount.from(a), right = Amount.from(b);
  const [low, high] = left.compare(right) < 0 ? [left, right] : [right, left];
  return high.m ? high.minus(low).div(high).asNumber() : 0;
}

/**
 * Compare the game's synthesis with the forecast's. Milestone levels must match exactly.
 * @param {Synthesis} game @param {Synthesis | { unsupported: string }} model @param {{ live?: boolean }} [options]
 */
export function compareProduction(game, model, { live = false } = {}) {
  if ("unsupported" in model) return { unsupported: model.unsupported, differs: [], worst: null, verdict: "review" };
  const flat = (/** @type {Synthesis} */ { pending, concepts, earned, milestones }) => ({ "pending Q": pending,
    ...Object.fromEntries([["Concepts", concepts], ["earned", earned], ["milestone", milestones]].flatMap(([label, values]) =>
      Object.entries(values).map(([currency, value]) => [`${currency} ${label}`, String(value)]))) });
  const ours = /** @type {Record<string, string>} */ (flat(model));
  const gaps = Object.entries(flat(game)).map(([key, value]) => ({ key, game: value, model: ours[key] ?? "0", gap: relativeGap(value, ours[key] ?? "0") }));
  const limit = live ? LIVE_TOLERANCE : SKIP_TOLERANCE;
  const differs = gaps.filter(({ key, gap }) => gap > (key.endsWith("milestone") ? 0 : limit)).map(({ key }) => key);
  return { differs, worst: gaps.reduce((worst, entry) => (entry.gap > worst.gap ? entry : worst)), verdict: differs.length ? "review" : "consistent" };
}
