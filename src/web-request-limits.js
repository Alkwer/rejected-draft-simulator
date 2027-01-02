// @ts-check
import { readAmount } from "./quintessence-amount.js";
import { parseRouteSpecs } from "./route-options.js";
import { validateStrategyInputs } from "./strategy-inputs.js";

const MIB = 1024 * 1024;
// A local Steam slot measured about 132 KiB. The fixture endpoint also accepts
// up to 12 companion save snapshots and the browser's combat log data.
export const DEFAULT_REQUEST_LIMITS = {
  jsonBytes: MIB,
  fixtureJsonBytes: 16 * MIB,
  assumedWins: 512,
  routeSteps: 32,
};

export const MAX_Q_PRESET_CANDIDATE_CHARS = 4096;
export const MAX_Q_PRESET_CANDIDATES = 32;

export function requestError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function validateTrials(trials, max, { allowAuto = false, allowText = false } = {}) {
  if (allowAuto && typeof trials === "string" && trials.toLowerCase() === "auto") return;
  const count = allowText && typeof trials === "string" && /^\d{1,4}$/.test(trials) ? Number(trials) : trials;
  if (!Number.isInteger(count) || count < 1 || count > max) {
    throw requestError(`Choose a whole number of trials from 1 to ${max}${allowAuto ? ' or "auto"' : ""}.`);
  }
}

export function validateRequestIdentity(body) {
  for (const name of ["targetId", "boosterId", "helperId", "seed"]) {
    const value = body[name];
    if (value != null && !isShortText(value)) throw requestError(`${name} must be text of at most 256 characters.`);
  }
}

export function validateFightSettings({ maxSeconds, traceSeconds }, { minSeconds = 1, step = 1 } = {}) {
  if (maxSeconds !== undefined && (!Number.isInteger(maxSeconds) || maxSeconds < minSeconds
    || maxSeconds > 1800 || maxSeconds % step !== 0)) {
    throw requestError(`Choose a fight limit from ${minSeconds} to 1800 seconds${step === 1 ? "" : ` in steps of ${step}`}.`);
  }
  if (traceSeconds != null && (!Number.isInteger(traceSeconds) || traceSeconds < 1 || traceSeconds > 120)) {
    throw requestError("Choose a trace duration from 1 to 120 seconds.");
  }
}

function validateRedrawContext(context) {
  if (context == null) return;
  const { overheadSeconds, boardForecast } = context;
  const amount = value => typeof value === "number" && Number.isFinite(value);
  if (!amount(overheadSeconds) || overheadSeconds < 0 || (boardForecast != null && (!Array.isArray(boardForecast) || boardForecast.length > 50
    || !boardForecast.every(point => amount(point?.seconds) && point.seconds > 0 && (point.log10Q == null || amount(point.log10Q)))))) {
    throw requestError("The saved redraw forecast is not valid.");
  }
}

export function validateAnalysisSettings(body, { assumedWins, routeSteps }) {
  validateRedrawContext(body.redrawContext);
  validateTrials(body.trials ?? "auto", 4000, { allowAuto: true, allowText: true });
  validateIdList(body.routeIds, "routeIds", routeSteps);
  validateAssumedWins(body, assumedWins);
  if (body.referenceTimeMs != null && (!Number.isInteger(body.referenceTimeMs) || Math.abs(body.referenceTimeMs) > 8.64e15)) {
    throw requestError("Choose a valid reference timestamp.");
  }
  if (body.redrawInSeconds != null && (!Number.isFinite(body.redrawInSeconds) || body.redrawInSeconds < 0 || body.redrawInSeconds > 86400)) {
    throw requestError("Choose a redraw window from 0 to 86,400 seconds.");
  }
  if ((body.nextMoveGoal === "pending_q" || body.nextMoveGoal === "board") && body.redrawInSeconds != null && !(body.redrawInSeconds > 0)) {
    throw requestError("Choose a positive redraw time to compare pending Q.");
  }
  if (body.pendingQGoal != null && body.pendingQGoal !== "" &&
      (!isShortText(body.pendingQGoal) || !readAmount(body.pendingQGoal)?.m)) {
    throw requestError("Enter a positive pending Q goal, such as 1e400.");
  }
  validateStrategyOptions(body.strategyOptions, routeSteps);
}

export function validateIdList(value, name, max = 512) {
  if (value == null) return;
  const ids = typeof value === "string" ? value.split(",", max + 1)
    : Array.isArray(value) ? value : typeof value === "object" ? Object.values(value) : null;
  if (ids && ids.length > max) throw requestError(`${name} supports up to ${max} entries.`);
  if (!ids || !ids.every(isShortText)) throw requestError(`${name} must contain sketch or profile IDs.`);
}

function isShortText(value) {
  return typeof value === "string" && value.length <= 256;
}

function validateAssumedWins({ assumedVictories, assumedVictoryIds }, max) {
  if (assumedVictories == null) {
    validateIdList(assumedVictoryIds, "assumedVictoryIds", max);
    return;
  }
  if (typeof assumedVictories !== "object") throw requestError("assumedVictories must contain sketch IDs and victory counts.");
  const limitError = () => requestError(`Choose up to ${max} assumed victories in total.`);
  if (Array.isArray(assumedVictories) && assumedVictories.length > max) throw limitError();
  const entries = Array.isArray(assumedVictories)
    ? assumedVictories.map(item => typeof item === "string" ? [item, 1] : [item?.id, item?.count ?? item?.victories ?? 1])
    : Object.entries(assumedVictories);
  if (entries.length > max) throw limitError();
  let total = 0;
  for (const [id, value] of entries) {
    const count = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    if (!id || !isShortText(id) || !Number.isInteger(count) || count < 0) {
      throw requestError("Assumed victories require sketch IDs and non-negative whole counts.");
    }
    total += count;
    if (total > max) throw limitError();
  }
}

function validateStrategyOptions(options, routeSteps) {
  if (options === undefined) return;
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw requestError("strategyOptions must be an object.");
  }
  const { boosterCandidates, farmSeconds, riskTolerance } = options;
  if (riskTolerance != null && riskTolerance !== "" && (!["string", "number"].includes(typeof riskTolerance)
      || !String(riskTolerance).trim() || !Number.isFinite(Number(riskTolerance)) || Number(riskTolerance) < 0 || Number(riskTolerance) > 1)) {
    throw requestError("Choose a risk tolerance from 0 to 1.");
  }
  if (farmSeconds != null && farmSeconds !== "") {
    const seconds = typeof farmSeconds === "number" || typeof farmSeconds === "string" ? Number(farmSeconds) : NaN;
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400) {
      throw requestError("Choose a strategy farm window from 0 to 86,400 seconds.");
    }
  }
  if (boosterCandidates != null) {
    if (typeof boosterCandidates !== "string" || boosterCandidates.length > 4096) {
      throw requestError("Booster candidates must be a list of routes of at most 4,096 characters.");
    }
    const routes = parseRouteSpecs(boosterCandidates);
    if (routes.length > 8 || routes.reduce((total, route) => total + route.ids.length, 0) > routeSteps) {
      throw requestError(`Choose up to 8 booster routes with at most ${routeSteps} steps in total.`);
    }
  }
  validateIdList(options.compareProfiles ?? options.profileIds, "compareProfiles", 16);
  validateIdList(options.masterpieceTargetIds ?? options.masterpieceTargets, "masterpieceTargetIds", 32);
  try {
    validateStrategyInputs(options);
  } catch (/** @type {any} */ error) {
    throw requestError(error?.message ?? String(error));
  }
}
