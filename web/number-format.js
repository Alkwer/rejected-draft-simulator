import { formatReportedNumber } from "./framed-q-summary.js";

export function percent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return `${(number * 100).toFixed(1)}%`;
}

export function seconds(value, censored = false) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return `${censored ? "≥" : ""}${number.toFixed(1)}s`;
}

export function formatNumber(value) {
  return formatReportedNumber(value, formatFiniteNumber);
}

function formatFiniteNumber(number) {
  if (Math.abs(number) >= 1e9 || Math.abs(number) < 0.001 && number !== 0) return number.toExponential(2);
  if (Math.abs(number) >= 1e6) return `${(number / 1e6).toFixed(2)}M`;
  if (Math.abs(number) >= 1e3) return `${(number / 1e3).toFixed(2)}K`;
  return `${Math.round(number * 1000) / 1000}`;
}
