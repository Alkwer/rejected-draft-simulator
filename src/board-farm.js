import { projectVictories } from "./route.js";
import { expectedSecondsPerWin } from "./farm-timing.js";
import { amountRatio, readAmount } from "./quintessence-amount.js";
import { RewardProjectionError } from "./rewards.js";
import { toNumber } from "./save.js";
import { maxSketchVictories, remainingSketchVictories } from "./victory-limit.js";
import { victoryPayouts } from "./victory-payout.js";

const SIMILAR_WIN_RATE = 0.05;
// Fight odds and durations are sampled at the current build. Recheck long runs.
const RECHECK_AFTER_WINS = 25;

function relativeGain(amount, before) {
  return Math.sign(amount) * Math.log1p(Math.abs(amount) / Math.max(1, Math.abs(before)));
}

function projectWin(context, row, credits) {
  return projectVictories({ ...context, ids: [row.id], steamVictoriesPerFight: credits, requireAvailability: true,
    fights: { [row.id]: row } });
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
  const losses = (reward.currencyLosses ?? []).map(({ name, amount }) => ({ name, amount: -Number(amount) }));
  for (const { name, amount } of [...reward.currencyRewards, ...losses]) {
    const balance = readAmount(context.state.currencies?.[name] ?? 0);
    if (!balance || !Number.isFinite(amount)) return null;
    const ratio = balance.e < 0 || !balance.m ? Math.abs(amount) : amountRatio(Math.abs(amount), balance) ?? 0;
    value += Math.sign(amount) * Math.log1p(ratio);
  }
  return Number.isFinite(value) ? value : null;
}

function estimate(row, context) {
  const secondsPerWin = expectedSecondsPerWin(row, context?.state);
  const result = { row, rate: null, meanCredits: 1, secondsPerWin };
  if (!context?.sketches?.[row.id] || !Number.isFinite(secondsPerWin)) return result;
  const remaining = remainingSketchVictories(context.state, row.id);
  if (remaining <= 0) return result;
  const distribution = victoryPayouts(context.state, row.id, row.winCreditCounts);
  let totalCredits = 0;
  let totalValue = 0;
  try {
    for (const { credits, probability } of distribution) {
      const value = payoutValue(context, projectWin(context, row, credits));
      if (value === null) return result;
      totalValue += probability * value;
      totalCredits += probability * credits;
    }
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return result;
  }
  if (distribution.length) {
    result.rate = totalValue / secondsPerWin;
    result.meanCredits = totalCredits;
  }
  return result;
}

function compareOptions(a, b) {
  return (b.rate ?? -Infinity) - (a.rate ?? -Infinity)
    || a.secondsPerWin - b.secondsPerWin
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

function victoryLimitOdds(chosen, state, wins) {
  const remaining = remainingSketchVictories(state, chosen.row.id);
  const payouts = victoryPayouts(state, chosen.row.id, chosen.row.winCreditCounts);
  if (payouts.length < 2) return null;
  const earliestWins = Math.ceil(remaining / payouts.at(-1).credits);
  const latestWins = Math.ceil(remaining / payouts[0].credits);
  let chanceByWins = 0;
  if (wins >= latestWins) chanceByWins = 1;
  else if (wins >= earliestWins) {
    let totals = new Map([[0, 1]]);
    for (let win = 0; win < wins; win++) {
      const next = new Map();
      for (const [earned, chance] of totals) {
        for (const { credits, probability } of payouts) {
          const total = earned + credits;
          if (total >= remaining) chanceByWins += chance * probability;
          else next.set(total, (next.get(total) ?? 0) + chance * probability);
        }
      }
      totals = next;
    }
  }
  return { chanceByWins: Math.min(1, chanceByWins), earliestWins, latestWins, wins };
}

export function chooseBoardFight(rows, context, { preferred, risky = false } = {}) {
  const highest = Math.max(...rows.map(row => row.winRate));
  const peers = rows.filter(row => row.winRate >= highest - SIMILAR_WIN_RATE);
  const options = peers.map(row => estimate(row, context)).sort(compareOptions);
  const chosen = preferred ? options.find(option => option.row === preferred) ?? estimate(preferred, context) : options[0];
  const rivals = peers.filter(row => row !== chosen.row);
  const batch = risky ? { wins: 1, reason: "risky_fight" } : planBatch(chosen, rivals, context);
  const odds = context?.state && victoryLimitOdds(chosen, context.state, batch.wins);
  return {
    row: chosen.row,
    batch: odds ? { ...batch, victoryLimitOdds: odds } : batch,
    rankedByReward: chosen.rate > 0 && rivals.length > 0 && !preferred,
  };
}
