// @ts-check
import { remainingSketchVictories, victoryCreditRules } from "./victory-limit.js";

// Each outcome represents credits from one winning fight, clamped to the
// remaining reward limit. Without observed wins only the base payout is known.
export function victoryPayouts(state, id, winCreditCounts, rules = victoryCreditRules(state)) {
  const remaining = remainingSketchVictories(state, id);
  if (!remaining) return [];
  const counts = new Map();
  for (const [amount, samples] of Object.entries(winCreditCounts ?? {})) {
    const credits = Math.min(remaining, Number(amount));
    if (credits > 0 && Number.isSafeInteger(credits) && samples > 0 && Number.isFinite(samples)) {
      counts.set(credits, (counts.get(credits) ?? 0) + samples);
    }
  }
  if (!counts.size) return [{ credits: Math.min(remaining, rules?.baseCredits ?? 1), probability: 1 }];
  const total = [...counts.values()].reduce((sum, samples) => sum + samples, 0);
  return [...counts].sort(([a], [b]) => a - b).map(([credits, samples]) => ({ credits, probability: samples / total }));
}

export function sampleVictoryPayout(payouts, random) {
  if (payouts.length === 1) return payouts[0].credits;
  let ticket = random();
  for (const { credits, probability } of payouts) {
    ticket -= probability;
    if (ticket < 0) return credits;
  }
  return payouts.at(-1)?.credits ?? 0;
}
