// @ts-check
import { Amount, TIME_SKIP_DEFAULTS, averageSteamQuintessence, estimateSteamQuintessence } from "./steam-quintessence.js";
import { brushAssumption } from "./brush-plan.js";
import { toNumber } from "./save.js";
import { redrawCollectedQuintessence } from "./steam-skill-tree.js";

const HOUR = 3600;
const HORIZONS = [0, 60, 180, 300, 600, 900, 1800, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR, 12 * HOUR, 18 * HOUR, 24 * HOUR, 36 * HOUR, 48 * HOUR, 72 * HOUR];
const MAX_HORIZON = HORIZONS[HORIZONS.length - 1];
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
 * Seconds until the next whole Temporal Skip charge finishes refilling, after any ready charges are used.
 * @param {Record<string, any>} state
 */
function nextTimeSkipSeconds(state) {
  const fundamentals = state?.fundamentals;
  if (!(toNumber(fundamentals?.timeSkipsUnlocked) > 0)) return null;
  const charges = Math.max(0, toNumber(state?.timeSkipCharges));
  const cap = toNumber(fundamentals?.maxTimeSkips) || TIME_SKIP_DEFAULTS.cap;
  if (!(cap >= 1)) return null;
  const recharge = (toNumber(fundamentals?.timeSkipChargeHours) || TIME_SKIP_DEFAULTS.chargeHours) * HOUR;
  const seconds = Math.ceil((1 - (charges - Math.floor(charges))) * recharge);
  return seconds > 0 && seconds < MAX_HORIZON ? seconds : null;
}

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
    const forecast = estimateSteamQuintessence(state, { horizonSeconds: seconds, timeSkips: true, milestonePolicy: "bridge" });
    if (forecast.status === "unsupported") return null;
    const pending = forecast.projectedPendingQuintessence;
    const logQ = collectedLog10(state, seconds, pending);
    return { seconds, empty: log10(Amount.from(pending)) === -Infinity, logQ, logRate: logQ - Math.log10((elapsedSeconds + seconds + overheadSeconds) / HOUR), forecast };
  };
  /** @param {{ seconds: number, logQ: number, logRate: number }} item */
  const present = ({ seconds, logQ, logRate }) => ({ seconds, quintessence: fromLog10(logQ), perHour: fromLog10(logRate) });
  const base = { elapsedSeconds, overheadSeconds, brushes: brushAssumption(state) };

  const seen = new Set();
  /** @type {NonNullable<ReturnType<typeof point>>[]} */
  const points = [];
  /** @param {number} seconds */
  const sample = seconds => {
    if (seen.has(seconds)) return true;
    seen.add(seconds);
    const item = point(seconds);
    if (!item) return false;
    points.push(item);
    return true;
  };
  for (const seconds of HORIZONS) {
    if (!sample(seconds)) return { ...base, status: "unsupported" };
  }
  const now = points[0];
  const horizon = points[points.length - 1];
  const readyTimeSkips = now.forecast.timeSkipsUsed ?? 0;
  const skipAt = nextTimeSkipSeconds(state);
  if (skipAt != null) sample(skipAt);
  for (const milestone of horizon.forecast.automaticMilestones ?? []) {
    const at = Math.ceil(milestone.seconds);
    if (at > 0 && at < MAX_HORIZON) sample(at);
  }
  points.sort((a, b) => a.seconds - b.seconds);
  if (points.every(item => item.empty)) return { ...base, readyTimeSkips, status: "no_q" };
  const best = () => points.reduce((top, item) => (item.logRate > top.logRate ? item : top));
  // Sample the interval around the coarse peak once more, so the advice is not tied to the grid.
  const peak = points.indexOf(best());
  if (peak < points.length - 1) {
    const [from, to] = [points[Math.max(0, peak - 1)].seconds, points[peak + 1].seconds];
    for (let step = 1; step < 8; step++) sample(Math.round(from + (to - from) * step / 8));
    points.sort((a, b) => a.seconds - b.seconds);
  }
  const top = best();
  const gain = 10 ** (top.logRate - now.logRate);
  const status = !(gain >= MIN_GAIN) ? "now" : top.seconds >= MAX_HORIZON ? "rising" : "wait";
  return { ...base, readyTimeSkips, status, current: present(now), best: present(status === "now" ? now : top),
    gain: status === "now" ? 1 : Number.isFinite(gain) ? gain : null, points: points.map(present) };
}

const POST_FIGHT_HORIZONS = [2 * HOUR, 6 * HOUR, 24 * HOUR, MAX_HORIZON];

/**
 * Project weighted per-path integer phases (or a single phase list) at `horizonSeconds`.
 * @param {Record<string, any>} state
 * @param {number} horizonSeconds
 * @param {Record<string, any>[] | null | undefined} phases
 * @param {{ weight: number, preparationSeconds?: number, phases: Record<string, any>[] }[] | null | undefined} pathPhases
 * @param {Record<string, any>} baseline
 */
function projectPhasesAtHorizon(state, horizonSeconds, phases, pathPhases, baseline) {
  if (pathPhases?.length) {
    const projections = pathPhases.map(path => ({
      weight: path.weight,
      result: path.phases.length
        ? estimateSteamQuintessence(state, { horizonSeconds, timeSkips: true, phases: path.phases })
        : baseline,
    }));
    if (projections.some(({ result }) => result.status === "unsupported" || result.projectedPendingQuintessence == null)) {
      return { status: "unsupported" };
    }
    return averageSteamQuintessence(projections);
  }
  if (phases) {
    return estimateSteamQuintessence(state, { horizonSeconds, timeSkips: true, phases });
  }
  return null;
}

/**
 * Whether a fight route improves whole-run Q per hour by at least MIN_GAIN compared to redrawing
 * right now and compared to synthesis alone at the same horizon under the same milestone policy —
 * at fight completion, at `horizonSeconds`, or at a later horizon.
 * Returns the winning `{ horizonSeconds, pendingQuintessence, baselinePendingQuintessence, logRate, forecast }`,
 * `{ horizonSeconds, pendingQuintessence, baselinePendingQuintessence, unsupported: true }` if a forecast
 * was unsupported, or `null` when no horizon beats redrawing now.
 * @param {Record<string, any>} state
 * @param {ReturnType<typeof planRedrawTiming> | null | undefined} timing
 * @param {{ horizonSeconds: number, pendingQuintessence: string | number | null | undefined,
 *   baselinePendingQuintessence?: string | number | null, fightSeconds?: number,
 *   phases?: Record<string, any>[] | null,
 *   pathPhases?: { weight: number, preparationSeconds?: number, phases: Record<string, any>[] }[] | null,
 *   baselineCache?: Map<number, Record<string, any>> | null }} projection
 */
export function improvesRedrawRate(state, timing, {
  horizonSeconds, pendingQuintessence, baselinePendingQuintessence = null,
  fightSeconds = horizonSeconds, phases = null, pathPhases = null, baselineCache = null,
}) {
  if (!timing || timing.status !== "now" || !("current" in timing)) {
    return pendingQuintessence != null
      ? { horizonSeconds, pendingQuintessence: String(pendingQuintessence),
        baselinePendingQuintessence: baselinePendingQuintessence == null ? null : String(baselinePendingQuintessence) }
      : null;
  }
  if (pendingQuintessence == null) return null;
  const currentRate = log10(Amount.from(timing.current.perHour ?? 0));
  if (!Number.isFinite(currentRate)) {
    return { horizonSeconds, pendingQuintessence: String(pendingQuintessence),
      baselinePendingQuintessence: baselinePendingQuintessence == null ? null : String(baselinePendingQuintessence) };
  }

  const baselines = baselineCache ?? new Map();
  /** @param {number} seconds */
  const getBaseline = seconds => {
    if (seconds === horizonSeconds && baselinePendingQuintessence != null) {
      return { status: "not_reached", projectedPendingQuintessence: String(baselinePendingQuintessence) };
    }
    if (!baselines.has(seconds)) {
      baselines.set(seconds, estimateSteamQuintessence(state, { horizonSeconds: seconds, timeSkips: true }));
    }
    return baselines.get(seconds);
  };

  /** @type {{ horizonSeconds: number, pendingQuintessence: string, baselinePendingQuintessence: string, logRate: number, forecast?: Record<string, any> } | null} */
  let best = null;
  let sawUnsupported = false;

  /**
   * @param {number} seconds
   * @param {string | number | null | undefined} pending
   * @param {Record<string, any> | null} [forecast]
   * @param {Record<string, any> | null} [baseline]
   */
  const check = (seconds, pending, forecast = null, baseline = null) => {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    if (forecast?.status === "unsupported" || pending == null) {
      sawUnsupported = true;
      return;
    }
    const base = baseline ?? getBaseline(seconds);
    if (base?.status === "unsupported" || base?.projectedPendingQuintessence == null) {
      sawUnsupported = true;
      return;
    }
    const projectedLogQ = collectedLog10(state, seconds, String(pending));
    const totalHours = (timing.elapsedSeconds + seconds + timing.overheadSeconds) / HOUR;
    if (!Number.isFinite(projectedLogQ) || !(totalHours > 0)) return;
    const logRate = projectedLogQ - Math.log10(totalHours);
    const baseLogQ = collectedLog10(state, seconds, String(base.projectedPendingQuintessence));
    const baseLogRate = Number.isFinite(baseLogQ) ? baseLogQ - Math.log10(totalHours) : -Infinity;
    const requiredRate = Math.max(currentRate, baseLogRate);
    if (!(10 ** (logRate - requiredRate) >= MIN_GAIN)) return;
    if (!best || logRate > best.logRate) {
      best = {
        horizonSeconds: seconds,
        pendingQuintessence: String(pending),
        baselinePendingQuintessence: String(base.projectedPendingQuintessence),
        logRate,
        ...(forecast && { forecast }),
      };
    }
  };

  check(horizonSeconds, pendingQuintessence);

  const hasPhases = Boolean(pathPhases?.some(path => path.phases.length) || phases?.length);
  if (hasPhases) {
    /** @type {number[]} */
    const completionCandidates = [];
    if (Number.isFinite(fightSeconds) && fightSeconds >= 0 && fightSeconds < horizonSeconds) {
      completionCandidates.push(fightSeconds);
    }
    if (pathPhases?.length) {
      const maxPrep = pathPhases.reduce((max, path) =>
        path.phases.length && Number.isFinite(path.preparationSeconds)
          ? Math.max(max, /** @type {number} */ (path.preparationSeconds))
          : max, -1);
      if (maxPrep >= 0 && maxPrep < horizonSeconds && !completionCandidates.includes(maxPrep)) {
        completionCandidates.push(maxPrep);
      }
    }
    const horizons = [
      ...completionCandidates,
      ...POST_FIGHT_HORIZONS.filter(seconds => seconds > horizonSeconds),
    ];
    for (const seconds of horizons) {
      const base = getBaseline(seconds);
      if (base.status === "unsupported" || base.projectedPendingQuintessence == null) {
        sawUnsupported = true;
        continue;
      }
      const forecast = projectPhasesAtHorizon(state, seconds, phases, pathPhases, base);
      if (!forecast || forecast.status === "unsupported" || forecast.projectedPendingQuintessence == null) {
        sawUnsupported = true;
        continue;
      }
      check(seconds, forecast.projectedPendingQuintessence, forecast, base);
    }
  }

  if (best) return best;
  if (sawUnsupported) {
    return {
      horizonSeconds,
      pendingQuintessence: String(pendingQuintessence),
      baselinePendingQuintessence: baselinePendingQuintessence == null ? null : String(baselinePendingQuintessence),
      unsupported: true,
    };
  }
  return null;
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
