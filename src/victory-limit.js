// @ts-check
import { toNumber } from "./save.js";

const MAX_OVERKILL_CREDITS = 1000;

export function maxSketchVictories(state) {
  return Math.max(1, toNumber(state?.fundamentals?.maxVictories, 250));
}

export function remainingSketchVictories(state, id, victories = state?.sketchVictories?.[id]) {
  return Math.max(0, maxSketchVictories(state) - toNumber(victories));
}

export function victoryCreditRules(state) {
  const extraVictories = Math.max(0, Math.floor(toNumber(state?.fundamentals?.extraVictoriesPerWin)));
  const baseCredits = state?.victoryLapActive
    ? Math.min(Number.MAX_SAFE_INTEGER - MAX_OVERKILL_CREDITS, 2 + extraVictories)
    : 1;
  const overkillMultiplier = Math.max(0, toNumber(state?.fundamentals?.overkillMultiplier));
  if (baseCredits > 1 || overkillMultiplier > 0) return { baseCredits, overkillMultiplier };
}

// The caller applies the target's remaining victory limit when awarding rewards.
export function creditsForVictory(overkillRatio, rules) {
  if (!rules) return 1;
  const { baseCredits, overkillMultiplier } = rules;
  const bonus = Math.min(MAX_OVERKILL_CREDITS, Math.floor(overkillRatio * overkillMultiplier) || 0);
  return baseCredits + bonus;
}
