// @ts-check
import { Amount, estimateSteamQuintessence, InvalidProjection } from "./steam-quintessence.js";
import { isFullSteamSave } from "./save.js";

const ZERO = Amount.from(0);

export function readAmount(value) {
  try {
    return Amount.from(value);
  } catch (error) {
    if (error instanceof InvalidProjection) return null;
    throw error;
  }
}

export function reportAmount(amount, round = (value) => value) {
  if (amount == null) return null;
  const number = amount.asNumber();
  if (!Number.isFinite(number) || (number === 0 && amount.m !== 0)) return amount.toString();
  const rounded = round(number);
  return Number.isFinite(rounded) && (rounded !== 0 || number === 0) ? rounded : number;
}

export function quintessenceGap(balance, target, round = value => value, required = false) {
  const current = readAmount(balance);
  const goal = readAmount(target);
  const noGoal = (target == null && !required) || goal?.m === 0;
  const missing = noGoal ? ZERO : subtractAmounts(goal, current);
  return {
    current: reportAmount(current, round),
    goal: reportAmount(goal, round),
    missing: reportAmount(missing, round),
    ready: missing == null ? null : missing.m === 0,
    progress: goal?.m && missing != null ? (missing.m === 0 ? 1 : round(amountRatio(current, goal) ?? 0)) : null,
  };
}

export function currencyGap(balance, target, round, required = false) {
  return quintessenceGap(balance ?? 0, target, round, required);
}

export function subtractAmounts(left, right) {
  if (left == null || right == null) return null;
  try {
    return left.minus(right);
  } catch (error) {
    if (error instanceof InvalidProjection) return null;
    throw error;
  }
}

export function addAmounts(left, right) {
  if (left == null || right == null) return null;
  try {
    return left.plus(right);
  } catch (error) {
    if (error instanceof InvalidProjection) return null;
    throw error;
  }
}

export function quintessencePerSecond(state) {
  return readAmount(state.quintessencePerSecond ?? state.quintessenceGeneratorRate
    ?? state.pendingQuintessencePerSecond ?? state.conceptualSynthesis?.quintessencePerSecond ?? 0);
}

// Planner forecasts assume the player spends Temporal Skip charges as they refill.
export function forecastQuintessence(state, seconds, pendingGoal) {
  if (isFullSteamSave(state)) {
    const projection = estimateSteamQuintessence(state, { horizonSeconds: seconds, pendingGoal, timeSkips: true });
    return { projection, rate: readAmount(projection.quintessencePerSecond),
      accrued: subtractAmounts(readAmount(projection.projectedPendingQuintessence), readAmount(projection.pendingQuintessence)) };
  }
  const rate = quintessencePerSecond(state);
  return { rate, accrued: scaleAmount(rate, seconds) };
}

export function scaleAmount(amount, factor) {
  const multiplier = readAmount(factor);
  if (multiplier?.m === 0) return ZERO;
  if (amount == null || multiplier == null) return null;
  try {
    return amount.times(multiplier);
  } catch (error) {
    if (error instanceof InvalidProjection) return null;
    throw error;
  }
}

export function amountRatio(numerator, denominator) {
  const left = readAmount(numerator);
  const right = readAmount(denominator);
  if (left?.m === 0) return 0;
  if (left == null || !right?.m) return null;
  const ratio = Number(`${left.m / right.m}e${left.e - right.e}`);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

export function amountLogValue(value) {
  const amount = readAmount(value);
  if (amount == null) return null;
  return amount.e > 16 ? amount.e + Math.log10(amount.m) : Math.log10(1 + amount.asNumber());
}
