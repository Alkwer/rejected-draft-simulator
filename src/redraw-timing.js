// @ts-check
import { Amount, TIME_SKIP_DEFAULTS, averageSteamQuintessence, estimateSteamQuintessence } from "./steam-quintessence.js";
import { brushAssumption } from "./brush-plan.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { estimateFarmQuintessence, farmFreshBoard, presetFightPriorities, presetLoadout } from "./redraw-q-presets.js";
import { isFullSteamSave, sketchIds, toNumber } from "./save.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { projectPostRedrawSkillPurchases, redrawCollectedQuintessence } from "./steam-skill-tree.js";

const HOUR = 3600;
const HORIZONS = [0, 60, 180, 300, 600, 900, 1800, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR, 12 * HOUR, 18 * HOUR, 24 * HOUR, 36 * HOUR, 48 * HOUR, 72 * HOUR];
const NEXT_RUN_HORIZONS = [1800, HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR, 24 * HOUR];
const MAX_HORIZON = HORIZONS[HORIZONS.length - 1];
/** Waiting for less than this relative gain is not worth a recommendation. */
const MIN_GAIN = 1.02;
/** Next-run Q per hour after buying skills must beat this run's peak by this factor to advise redrawing early. */
const MIN_SKILL_JUMP_GAIN = 1.5;
/** Ready Temporal Skips are saved for the next run when they add at least this much more Q there. */
const MIN_SKIP_SAVE_GAIN = 1.25;
export const DEFAULT_REDRAW_OVERHEAD_SECONDS = 300;

/** Q of this board at several run lengths with its wins, or null. @typedef {{ seconds: number, log10Q: number | null }[] | null | undefined} BoardForecast */

/** Holding charges must beat using them at once by more than rounding. */
const HOLD_GAIN_LOG10 = 1e-9;

/** Whether the save has a Temporal Skip charge that could be used now or kept for later. @param {Record<string, any>} state */
export const canHoldTimeSkips = state => toNumber(state?.fundamentals?.timeSkipsUnlocked) > 0 && toNumber(state?.timeSkipCharges) >= 1;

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

/** A board forecast is rough, so it must promise this much more Q per hour before it overrules the best moment. */
const MIN_BOARD_GAIN = 1.25;

/**
 * A run that has not regained a Concept earlier runs had, and that earns more once it has won more fights.
 * Its next wins change the forecast far more than waiting does, so its best moment means nothing yet.
 * The forecast of the board with its wins decides. Without one, the average payout so far stands in. That average
 * is low after many short runs or while payouts grow quickly.
 * @param {Record<string, any>} state
 * @param {{ logQ: number, logRate: number, seconds: number }} top the best moment without further wins
 * @param {{ elapsedSeconds: number, overheadSeconds: number, boardForecast: BoardForecast }} run
 */
function earlyRun(state, top, { elapsedSeconds, overheadSeconds, boardForecast }) {
  const missing = Object.keys(state.maxReachedConceptMilestones ?? {})
    .find(currency => toNumber(state.maxReachedConceptMilestones[currency]) > 0 && !(toNumber(state.conceptMilestones?.[currency]) > 0));
  if (!missing) return null;
  const forecast = (boardForecast ?? []).flatMap(({ seconds, log10Q }) => (log10Q != null && Number.isFinite(log10Q)
    ? [{ seconds, logQ: log10Q, logRate: log10Q - Math.log10((seconds + overheadSeconds) / HOUR) }] : []));
  if (forecast.length) {
    const later = forecast.filter(item => item.seconds > elapsedSeconds + top.seconds);
    if (!later.length) return null;
    const best = later.reduce((a, b) => (b.logRate > a.logRate ? b : a));
    return 10 ** (best.logRate - top.logRate) >= MIN_BOARD_GAIN
      ? { missing, board: { seconds: best.seconds, quintessence: fromLog10(best.logQ), perHour: fromLog10(best.logRate) } } : null;
  }
  const redraws = toNumber(state.redrawCount);
  if (!(redraws > 0)) return null;
  const average = log10(Amount.from(state.totalQuintessenceGained ?? 0)) - Math.log10(redraws);
  return average > top.logQ ? { missing, averageQuintessence: fromLog10(average) } : null;
}

/** Whether earlier runs reached a Concept milestone that this run has not regained yet. @param {Record<string, any>} state */
const hasMissingPriorConcept = state => Object.keys(state.maxReachedConceptMilestones ?? {})
  .some(currency => toNumber(state.maxReachedConceptMilestones[currency]) > 0 && !(toNumber(state.conceptMilestones?.[currency]) > 0));

/** The sketches rolled on this board: still open, already beaten or removed by a first win. @param {Record<string, any>} state */
function rolledBoardIds(state) {
  const beaten = Object.keys(state.sketchRunVictories ?? {}).filter(id => state.sketchRunVictories[id] > 0);
  return [...new Set([...(sketchIds(state.availableSketches) ?? []), ...beaten, ...(sketchIds(state.sketchesRemovedByFirstVictory) ?? [])])];
}

/**
 * Forecasts replaying the current board right after redrawing and buying the cheapest skills, so
 * a large skill jump can overrule waiting in a weak run and keep ready Temporal Skips for the next one.
 * @param {Record<string, any>} state
 * @param {{ sketches: Record<string, any> | null, overheadSeconds: number, readyTimeSkips: number, nowNoSkipQ: string, nowWithSkipQ: string }} options
 */
function evaluatePostRedrawSkillJump(state, { sketches, overheadSeconds, readyTimeSkips, nowNoSkipQ, nowWithSkipQ }) {
  if (!sketches || !/** @type {any} */ (state)?.[STEAM_SKILL_CATALOG] || !isFullSteamSave(state)) return null;
  const purchased = projectPostRedrawSkillPurchases(state, { sketches: /** @type {any} */ (sketches), strategy: "cheapest" });
  if (!purchased?.summary?.applied || !(purchased.summary.totalLevels > 0)) return null;
  const board = rolledBoardIds(state);
  if (!board.length) return null;
  /** @param {Record<string, any>} sourceState @param {string} seed */
  const bestNextRun = (sourceState, seed) => {
    const start = nextRedrawStart(sourceState);
    const farm = farmFreshBoard({
      sketches, start, saved: sourceState, loadout: presetLoadout(sourceState), board,
      priorities: /** @type {any} */ (presetFightPriorities(sourceState.sketchPriorities ?? {}, sketches)),
      trials: 8, maxSeconds: 60, waitSeconds: HOUR, seed,
    });
    /** @param {number} seconds @param {string} pending */
    const nextCollected = (seconds, pending) => redrawCollectedQuintessence(
      { ...start.state, pendingQuintessence: "0", activeTime: seconds, offlineTime: 0 },
      { extraPendingQuintessence: /** @type {any} */ (pending) },
    ).collectedQuintessence;

    /** @type {{ seconds: number, logQ: number, logRate: number, collected: Amount } | null} */
    let best = null;
    for (const seconds of NEXT_RUN_HORIZONS) {
      const estimate = /** @type {any} */ (estimateFarmQuintessence(sourceState, farm, { sketches: /** @type {any} */ (sketches), horizonSeconds: seconds, timeSkips: false }));
      if (!estimate || estimate.projectedPendingQuintessence == null) continue;
      const collected = nextCollected(seconds, estimate.projectedPendingQuintessence);
      const logQ = log10(collected);
      if (!Number.isFinite(logQ)) continue;
      const logRate = logQ - Math.log10((seconds + overheadSeconds) / HOUR);
      if (!best || logRate > best.logRate) best = { seconds, logQ, logRate, collected };
    }
    return best ? { best, farm, nextCollected } : null;
  };

  const upgraded = bestNextRun(purchased.state, "redraw-timing-skill-jump");
  if (!upgraded) return null;
  const { best, farm, nextCollected } = upgraded;

  let saveTimeSkips = 0;
  if (readyTimeSkips > 0) {
    const withCarried = /** @type {any} */ (estimateFarmQuintessence(purchased.state, farm, {
      sketches: /** @type {any} */ (sketches), horizonSeconds: best.seconds, timeSkips: /** @type {any} */ ("hold"), carryTimeSkipCharges: true,
    }));
    const remainingCharges = Math.max(0, toNumber(purchased.state.timeSkipCharges) - readyTimeSkips);
    const withoutCarried = /** @type {any} */ (estimateFarmQuintessence({ ...purchased.state, timeSkipCharges: remainingCharges }, farm, {
      sketches: /** @type {any} */ (sketches), horizonSeconds: best.seconds, timeSkips: /** @type {any} */ ("hold"), carryTimeSkipCharges: true,
    }));
    if (withCarried?.projectedPendingQuintessence != null && withoutCarried?.projectedPendingQuintessence != null) {
      const nextWith = nextCollected(best.seconds, withCarried.projectedPendingQuintessence);
      const nextWithout = nextCollected(best.seconds, withoutCarried.projectedPendingQuintessence);
      const nowDelta = Amount.from(nowWithSkipQ).minus(Amount.from(nowNoSkipQ));
      const nextDelta = nextWith.minus(nextWithout);
      if (nextDelta.m > 0 && (nowDelta.m <= 0 || log10(nextDelta) - log10(nowDelta) >= Math.log10(MIN_SKIP_SAVE_GAIN))) {
        saveTimeSkips = readyTimeSkips;
      }
    }
  }
  return {
    levels: purchased.summary.totalLevels,
    skills: purchased.summary.skillsPurchased,
    nextRun: best,
    saveTimeSkips,
    beatsUnupgraded: () => {
      const baseline = bestNextRun(state, "redraw-timing-skill-jump");
      return !baseline || best.logRate - baseline.best.logRate >= Math.log10(MIN_SKILL_JUMP_GAIN);
    },
  };
}

/**
 * When to redraw for the most Quintessence per hour of the whole run, including the time spent
 * finding the next board. The forecast covers synthesis, the milestones Steam buys by itself,
 * Temporal Skips and softcap, and applies the redraw payout rules of the mode and universe.
 * It assumes no further wins or purchases, so an active run can only be better than shown.
 * Ready Temporal Skips are used at once, or held until the redraw where that pays more. `timeSkips: false`
 * leaves every charge unused. `boardForecast` only tells whether the run is still early.
 * When `sketches` is provided, also checks whether buying skills after redrawing beats waiting in this run.
 * @param {Record<string, any>} state
 * @param {{ overheadSeconds?: number, timeSkips?: boolean, boardForecast?: BoardForecast, sketches?: Record<string, any> | null }} [options]
 */
export function planRedrawTiming(state, { overheadSeconds = DEFAULT_REDRAW_OVERHEAD_SECONDS, timeSkips = true, boardForecast = null, sketches = null } = {}) {
  const elapsedSeconds = toNumber(state.activeTime) + toNumber(state.offlineTime);
  /** @param {number} seconds @param {boolean} [useSkips] */
  const point = (seconds, useSkips = timeSkips) => {
    const project = (/** @type {boolean | "hold"} */ order) =>
      estimateSteamQuintessence(state, { horizonSeconds: seconds, timeSkips: order, milestonePolicy: "bridge" });
    let forecast = project(useSkips);
    if (forecast.status === "unsupported") return null;
    let logQ = collectedLog10(state, seconds, forecast.projectedPendingQuintessence);
    if (useSkips && seconds > 0 && canHoldTimeSkips(state)) {
      const held = project("hold");
      const heldLogQ = held.status === "unsupported" ? -Infinity : collectedLog10(state, seconds, held.projectedPendingQuintessence);
      if (heldLogQ > logQ + HOLD_GAIN_LOG10) [forecast, logQ] = [held, heldLogQ];
    }
    const pending = forecast.projectedPendingQuintessence;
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
  const skipAt = timeSkips ? nextTimeSkipSeconds(state) : null;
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
  let status = !(gain >= MIN_GAIN) ? "now" : top.seconds >= MAX_HORIZON ? "rising" : "wait";
  const early = status === "rising" ? null : earlyRun(state, top, { elapsedSeconds, overheadSeconds, boardForecast });

  let finalReadyTimeSkips = readyTimeSkips;
  let saveTimeSkips = 0;
  let currentPoint = now;
  /** @type {{ levels: number, skills: number, nextRun: { seconds: number, quintessence: string, perHour: string }, gain: number | null } | null} */
  let skillUpgrades = null;
  const canOverrideWait = (status === "wait" || status === "rising") && !hasMissingPriorConcept(state);
  if (!early && sketches && (canOverrideWait || (status === "now" && readyTimeSkips > 0))) {
    const nowNoSkip = readyTimeSkips > 0 ? (point(0, false) ?? now) : now;
    const jump = evaluatePostRedrawSkillJump(state, {
      sketches, overheadSeconds, readyTimeSkips,
      nowNoSkipQ: fromLog10(nowNoSkip.logQ), nowWithSkipQ: fromLog10(now.logQ),
    });
    if (jump) {
      if (canOverrideWait
        && jump.nextRun.logRate - top.logRate >= Math.log10(MIN_SKILL_JUMP_GAIN)
        && jump.beatsUnupgraded()) {
        const jumpGain = 10 ** (jump.nextRun.logRate - top.logRate);
        status = "now";
        skillUpgrades = {
          levels: jump.levels, skills: jump.skills,
          nextRun: { seconds: jump.nextRun.seconds, quintessence: fromLog10(jump.nextRun.logQ), perHour: fromLog10(jump.nextRun.logRate) },
          gain: Number.isFinite(jumpGain) ? jumpGain : null,
        };
      }
      if (status === "now" && jump.saveTimeSkips > 0) {
        saveTimeSkips = jump.saveTimeSkips;
        finalReadyTimeSkips = 0;
        currentPoint = nowNoSkip;
      }
    }
  }

  let plottedPoints = points;
  if (saveTimeSkips > 0) {
    plottedPoints = points.map(item => point(item.seconds, false) ?? item);
  }

  return {
    ...base, readyTimeSkips: finalReadyTimeSkips,
    ...(saveTimeSkips > 0 && { saveTimeSkips }),
    ...(skillUpgrades && { skillUpgrades }),
    ...(early && { early }),
    ...(status !== "now" && top.forecast.timeSkipsHeld && { holdTimeSkips: true }),
    status, current: present(currentPoint), best: present(status === "now" ? currentPoint : top),
    gain: status === "now" ? 1 : Number.isFinite(gain) ? gain : null, points: plottedPoints.map(present),
  };
}

const POST_FIGHT_HORIZONS = [2 * HOUR, 6 * HOUR, 24 * HOUR, MAX_HORIZON];

/**
 * Whether a fight route improves whole-run Q per hour by at least MIN_GAIN compared to redrawing
 * right now and compared to synthesis alone at the same horizon under the same milestone policy —
 * at fight completion, at `horizonSeconds`, or at a later horizon.
 * Returns the winning `{ horizonSeconds, pendingQuintessence, baselinePendingQuintessence, logRate, forecast }`,
 * the same without a rate or forecast when there is no current rate to beat, `{ ..., unsupported: true }`
 * if a forecast was unsupported, or `null` when no horizon beats redrawing now.
 * @param {Record<string, any>} state
 * @param {ReturnType<typeof planRedrawTiming> | null | undefined} timing
 * @param {{ horizonSeconds: number, pendingQuintessence: string | number | null | undefined,
 *   baselinePendingQuintessence?: string | number | null, fightSeconds?: number,
 *   pathPhases?: { weight: number, preparationSeconds: number, phases: Record<string, any>[] }[],
 *   checkpoints?: number[],
 *   projectPhases?: (seconds: number, phases: Record<string, any>[], timeSkips?: boolean | "hold") => Record<string, any> }} projection
 *   `projectPhases` forecasts pending Q for one fight history, or synthesis alone without phases.
 *   `checkpoints` are earlier moments at which the route could stop. Ready Temporal Skips may be used
 *   before or after the fights, whichever pays more. Synthesis alone gets the same choice.
 */
export function improvesRedrawRate(state, timing, {
  horizonSeconds, pendingQuintessence, baselinePendingQuintessence = null, fightSeconds = horizonSeconds, pathPhases = [],
  checkpoints = [],
  projectPhases = (seconds, phases, timeSkips = true) => estimateSteamQuintessence(state, { horizonSeconds: seconds, timeSkips, phases }),
}) {
  if (!timing || timing.status !== "now" || !("current" in timing) || pendingQuintessence == null) return null;
  const projected = { horizonSeconds, pendingQuintessence: String(pendingQuintessence),
    baselinePendingQuintessence: baselinePendingQuintessence == null ? null : String(baselinePendingQuintessence) };
  const currentRate = log10(Amount.from(timing.current.perHour ?? 0));
  if (!Number.isFinite(currentRate)) return projected;
  const nextRunRate = timing.skillUpgrades?.nextRun?.perHour
    ? log10(Amount.from(timing.skillUpgrades.nextRun.perHour))
    : -Infinity;
  const rateToBeat = Number.isFinite(nextRunRate) ? Math.max(currentRate, nextRunRate) : currentRate;

  /** @type {{ horizonSeconds: number, pendingQuintessence: string, baselinePendingQuintessence: string, logRate: number, forecast?: Record<string, any> } | null} */
  let best = null;
  let sawUnsupported = false;

  /**
   * @param {number} seconds
   * @param {string | null | undefined} pending
   * @param {string | null | undefined} baseline
   * @param {Record<string, any>} [forecast]
   */
  const check = (seconds, pending, baseline, forecast) => {
    if (pending == null || baseline == null) {
      sawUnsupported = true;
      return;
    }
    const totalHours = (timing.elapsedSeconds + seconds + timing.overheadSeconds) / HOUR;
    const projectedLogQ = collectedLog10(state, seconds, pending);
    if (!Number.isFinite(projectedLogQ) || !(totalHours > 0)) return;
    const logRate = projectedLogQ - Math.log10(totalHours);
    const baseLogRate = collectedLog10(state, seconds, baseline) - Math.log10(totalHours);
    if (!(10 ** (logRate - Math.max(rateToBeat, baseLogRate)) >= MIN_GAIN)) return;
    if (!best || logRate > best.logRate) {
      best = { horizonSeconds: seconds, pendingQuintessence: pending, baselinePendingQuintessence: baseline, logRate,
        ...(forecast && { forecast }) };
    }
  };

  /** @param {Record<string, any>} forecast */
  const pendingOf = forecast => forecast.status === "unsupported" ? null : forecast.projectedPendingQuintessence;

  /** @type {(true | "hold")[]} */
  const orders = canHoldTimeSkips(state) ? [true, "hold"] : [true];
  /** Pending Q of synthesis alone with the better use of the ready skips. @param {number} seconds */
  const baselineAt = seconds => orders.map(order => pendingOf(projectPhases(seconds, [], order)))
    .reduce((top, pending) => (top == null || pending == null ? null
      : log10(Amount.from(pending)) > log10(Amount.from(top)) ? pending : top));

  check(horizonSeconds, projected.pendingQuintessence, projected.baselinePendingQuintessence ?? baselineAt(horizonSeconds));

  const fought = pathPhases.filter(path => path.phases.length);
  if (fought.length) {
    const lastCompletion = fought.reduce((max, path) => Math.max(max, path.preparationSeconds), 0);
    const horizons = new Set([
      ...[fightSeconds, lastCompletion, ...checkpoints].filter(seconds => seconds >= 0 && seconds < horizonSeconds),
      ...POST_FIGHT_HORIZONS.filter(seconds => seconds > horizonSeconds),
    ]);
    for (const seconds of horizons) {
      const baseline = baselineAt(seconds);
      if (baseline == null) {
        sawUnsupported = true;
        continue;
      }
      for (const order of orders) {
        const forecast = averageSteamQuintessence(pathPhases.map(path => ({
          weight: path.weight, result: projectPhases(seconds, path.phases, order) })));
        check(seconds, pendingOf(forecast), baseline, forecast);
      }
    }
  }

  return best ?? (sawUnsupported ? { ...projected, unsupported: true } : null);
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
