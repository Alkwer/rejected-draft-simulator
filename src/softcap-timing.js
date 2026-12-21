// @ts-check
import { forecastQuintessence } from "./quintessence-amount.js";
import { toNumber } from "./save.js";

export function resolveSoftcapSeconds(state, override, referenceTimeMs) {
  const direct = override ?? state.secondsToSoftcap ?? state.softcapSeconds ?? state.nextSoftcapSeconds;
  if (direct != null) {
    const seconds = toNumber(direct, NaN);
    return Number.isFinite(seconds) ? Math.max(0, seconds) : null;
  }
  const timestamp = state.nextSoftcapAt ?? state.softcapAt;
  const deadlineMs = toNumber(timestamp, NaN);
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(referenceTimeMs)) return null;
  return Math.max(0, (deadlineMs - referenceTimeMs) / 1000);
}

export function forecastSoftcapTiming({ state, override, referenceTimeMs, windowSeconds, pendingGoal }) {
  const fallback = resolveSoftcapSeconds(state, override, referenceTimeMs);
  const projection = forecastQuintessence(state, Math.max(windowSeconds, fallback ?? 0), pendingGoal).projection;
  if (override != null && fallback != null) return { secondsToSoftcap: fallback, timeSource: "manual", projection };
  if (projection && projection.status !== "unsupported") {
    return { secondsToSoftcap: projection.secondsToSoftcap, timeSource: "steam_projection", projection };
  }
  return { secondsToSoftcap: fallback, timeSource: fallback == null ? "missing" : "save", projection };
}
