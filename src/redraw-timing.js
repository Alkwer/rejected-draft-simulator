// @ts-check
import { Amount, estimateSteamQuintessence } from "./steam-quintessence.js";
import { brushAssumption } from "./brush-plan.js";
import { toNumber } from "./save.js";
import { redrawCollectedQuintessence } from "./steam-skill-tree.js";

const HOUR = 3600;
const HORIZONS = [0, 0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48, 72].map(hours => hours * HOUR);
/** Waiting for less than this relative gain is not worth a recommendation. */
const MIN_GAIN = 1.02;
export const DEFAULT_REDRAW_OVERHEAD_SECONDS = 300;

/** @param {Amount} amount */
const log10 = amount => (amount.m > 0 ? amount.e + Math.log10(amount.m) : -Infinity);
/** @param {number} value */
const fromLog10 = value => (Number.isFinite(value) ? new Amount(10 ** (value - Math.floor(value)), Math.floor(value)).toString() : "0");

/**
 * Q a redraw would pay after `seconds` more, by the payout rules of the mode and universe.
 * @param {Record<string, any>} state
 * @param {number} seconds
 * @param {string} pending
 */
const collectedLog10 = (state, seconds, pending) => log10(redrawCollectedQuintessence(
  { ...state, offlineTime: toNumber(state.offlineTime) + seconds }, { extraPendingQuintessence: /** @type {any} */ (pending) }).collectedQuintessence);

/**
 * When to redraw for the most Quintessence per hour of the whole run, including the time spent
 * finding the next board. The forecast covers synthesis, the milestones Steam buys by itself,
 * Temporal Skips and softcap, and applies the redraw payout rules of the mode and universe.
 * It assumes no further wins or purchases, so an active run can only be better than shown.
 * @param {Record<string, any>} state
 * @param {{ overheadSeconds?: number }} [options]
 */
export function planRedrawTiming(state, { overheadSeconds = DEFAULT_REDRAW_OVERHEAD_SECONDS } = {}) {
  const elapsedSeconds = toNumber(state.activeTime) + toNumber(state.offlineTime);
  /** @param {number} seconds */
  const point = seconds => {
    const forecast = estimateSteamQuintessence(state, { horizonSeconds: seconds, timeSkips: seconds > 0, milestonePolicy: "bridge" });
    if (forecast.status === "unsupported") return null;
    const pending = seconds > 0 ? forecast.projectedPendingQuintessence : forecast.pendingQuintessence;
    const logQ = collectedLog10(state, seconds, pending);
    return { seconds, empty: log10(Amount.from(pending)) === -Infinity, logQ, logRate: logQ - Math.log10((elapsedSeconds + seconds + overheadSeconds) / HOUR) };
  };
  /** @param {{ seconds: number, logQ: number, logRate: number }} item */
  const present = ({ seconds, logQ, logRate }) => ({ seconds, quintessence: fromLog10(logQ), perHour: fromLog10(logRate) });
  const base = { elapsedSeconds, overheadSeconds, brushes: brushAssumption(state) };

  const sampled = HORIZONS.map(point);
  const points = sampled.flatMap(item => (item ? [item] : []));
  if (points.length !== sampled.length) return { ...base, status: "unsupported" };
  if (points.every(item => item.empty)) return { ...base, status: "no_q" };
  const now = points[0];
  const best = () => points.reduce((top, item) => (item.logRate > top.logRate ? item : top));
  // Sample the interval around the coarse peak once more, so the advice is not tied to the grid.
  const peak = points.indexOf(best());
  if (peak > 0 && peak < points.length - 1) {
    const [from, to] = [points[peak - 1].seconds, points[peak + 1].seconds];
    for (let step = 1; step < 8; step++) {
      const extra = point(Math.round(from + (to - from) * step / 8));
      if (extra) points.push(extra);
    }
    points.sort((a, b) => a.seconds - b.seconds);
  }
  const top = best();
  const gain = 10 ** (top.logRate - now.logRate);
  const status = !(gain >= MIN_GAIN) ? "now" : top.seconds >= HORIZONS[HORIZONS.length - 1] ? "rising" : "wait";
  return { ...base, status, current: present(now), best: present(status === "now" ? now : top),
    gain: status === "now" ? 1 : Number.isFinite(gain) ? gain : null, points: points.map(present) };
}

/** Longest closed time the forecast accepts, in hours. */
export const MAX_CLOSED_HOURS = 24 * 60;
export const DEFAULT_CLOSED_HOURS = 8;

/** @param {unknown} hours */
export const isClosedHours = hours => typeof hours === "number" && hours > 0 && hours <= MAX_CLOSED_HOURS;

/**
 * Q after the game has been closed for some hours, counted from the save. Steam credits a closed game
 * with synthesis at the milestones it was closed with: it buys none until it runs again. The same time
 * with the game left running buys the milestones Steam autosynthesizes, listed as `missed`. Neither side
 * uses Temporal Skips, wins fights or buys upgrades.
 * @param {Record<string, any>} state
 * @param {{ hours?: number }} [options]
 */
export function planClosedGame(state, { hours = DEFAULT_CLOSED_HOURS } = {}) {
  const seconds = hours * HOUR;
  const [closed, running] = ["fixed", "bridge"].map(milestonePolicy =>
    estimateSteamQuintessence(state, { horizonSeconds: seconds, milestonePolicy: /** @type {"fixed" | "bridge"} */ (milestonePolicy) }));
  if (closed.status === "unsupported" || running.status === "unsupported") return { status: "unsupported", seconds };
  const [closedLog, runningLog] = [closed, running].map(forecast => collectedLog10(state, seconds, forecast.projectedPendingQuintessence));
  const gain = 10 ** (runningLog - closedLog);
  return { status: runningLog === -Infinity ? "no_q" : "ok", seconds, quintessence: fromLog10(closedLog), runningQuintessence: fromLog10(runningLog),
    gain: Number.isFinite(gain) ? gain : null, missed: running.automaticMilestones };
}
