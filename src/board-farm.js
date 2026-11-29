import { projectVictories } from "./route.js";
import { RewardProjectionError } from "./rewards.js";
import { toNumber } from "./save.js";
import { maxSketchVictories, remainingSketchVictories } from "./victory-limit.js";

const SIMILAR_WIN_RATE = 0.05;
// Fight odds and durations are sampled at the current build. Recheck long runs.
const RECHECK_AFTER_WINS = 25;

function secondsPerAttempt(row) {
  return Math.max(0.033, row.avgSeconds ?? row.p90Seconds ?? Infinity);
}

function relativeGain(amount, before) {
  return Math.sign(amount) * Math.log1p(Math.abs(amount) / Math.max(1, Math.abs(before)));
}

function projectWin(context, row, credits) {
  return projectVictories({ ...context, ids: [row.id], steamVictoriesPerFight: credits, requireAvailability: true });
}

function payoutValue(context, projected) {
  const reward = projected.lastReward;
  if (reward?.status !== "defeated") return null;
  let value = 0;
  for (const statName of new Set(reward.statRewards.map(reward => reward.statName))) {
    const before = toNumber(context.baseStats[statName]);
    const gain = projected.stats[statName] - before;
    const lowerIsBetter = statName === "attackSpeed"; // Milliseconds per attack.
    value += relativeGain(lowerIsBetter ? -gain : gain, before);
  }
  for (const { name, amount } of reward.currencyRewards) {
    if (!Number.isFinite(projected.state.currencies[name])) return null;
    value += relativeGain(amount, toNumber(context.state.currencies?.[name]));
  }
  return Number.isFinite(value) ? value : null;
}

function estimate(row, context) {
  const result = { row, rate: null, meanCredits: 1 };
  if (!context?.sketches?.[row.id] || !Number.isFinite(secondsPerAttempt(row))) return result;
  const remaining = remainingSketchVictories(context.state, row.id);
  if (remaining <= 0) return result;
  const distribution = new Map();
  for (const [credits, count] of Object.entries(row.winCreditCounts ?? { 1: 1 })) {
    const capped = Math.min(Number(credits), remaining);
    distribution.set(capped, (distribution.get(capped) ?? 0) + count);
  }
  let samples = 0;
  let totalCredits = 0;
  let totalValue = 0;
  try {
    for (const [credits, count] of distribution) {
      const value = payoutValue(context, projectWin(context, row, credits));
      if (value === null) return result;
      totalValue += count * value;
      totalCredits += count * credits;
      samples += count;
    }
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return result;
  }
  if (samples > 0) {
    result.rate = totalValue / samples * row.winRate / secondsPerAttempt(row);
    result.meanCredits = totalCredits / samples;
  }
  return result;
}

function compareOptions(a, b) {
  return (b.rate ?? -Infinity) - (a.rate ?? -Infinity)
    || secondsPerAttempt(a.row) - secondsPerAttempt(b.row)
    || b.row.winRate - a.row.winRate;
}

function planBatch(chosen, rivals, context) {
  const { row, rate } = chosen;
  if (!context || rate === null) return { wins: 1, reason: "unknown_rewards" };
  if (rate <= 0) return { wins: 1, reason: "board_progress" };
  const limit = maxSketchVictories(context.state);
  const start = toNumber(context.state.sketchVictories?.[row.id]);
  let expectedCredits = 0;
  let counter = start;
  let next = chosen;
  const plan = { wins: 0, counter, limit, reason: "recheck" };
  for (let win = 1; win <= RECHECK_AFTER_WINS; win++) {
    expectedCredits += next.meanCredits;
    const credits = Math.min(limit - counter, Math.max(1, Math.round(start + expectedCredits) - counter));
    let projected;
    try {
      projected = projectWin(context, row, credits);
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      return plan.wins ? plan : { wins: 1, reason: "unknown_rewards" };
    }
    if (projected.lastReward?.status !== "defeated") break;
    counter = toNumber(projected.state.sketchVictories?.[row.id]);
    Object.assign(plan, { wins: win, counter });
    if (counter >= limit) return { ...plan, reason: "victory_limit" };
    if (projected.lastReward.availabilityChanges?.length) return { ...plan, reason: "board_changed" };
    if (win === RECHECK_AFTER_WINS) break;
    context = { ...context, state: projected.state, baseStats: projected.stats };
    next = estimate(row, context);
    if (next.rate === null) break;
    if (next.rate <= rate / 2) return { ...plan, reason: "diminishing_rewards" };
    if (rivals.some(other => estimate(other, context).rate > next.rate)) {
      return { ...plan, reason: "better_alternative" };
    }
  }
  return plan.wins ? plan : { wins: 1, reason: "unknown_rewards" };
}

export function chooseBoardFight(rows, context, { preferred, risky = false } = {}) {
  const highest = Math.max(...rows.map(row => row.winRate));
  const peers = rows.filter(row => row.winRate >= highest - SIMILAR_WIN_RATE);
  const options = peers.map(row => estimate(row, context)).sort(compareOptions);
  const chosen = preferred ? options.find(option => option.row === preferred) ?? estimate(preferred, context) : options[0];
  const rivals = peers.filter(row => row !== chosen.row);
  return {
    row: chosen.row,
    batch: risky ? { wins: 1, reason: "risky_fight" } : planBatch(chosen, rivals, context),
    rankedByReward: chosen.rate > 0 && rivals.length > 0 && !preferred,
  };
}
