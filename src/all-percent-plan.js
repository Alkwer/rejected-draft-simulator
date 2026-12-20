import { isFullSteamSave } from "./save.js";
import { steamSkillTree } from "./steam-economy-data.js";
import { Amount, InvalidProjection } from "./steam-quintessence.js";
import { prepareSkillPurchases, redrawCollectedQuintessence } from "./steam-skill-tree.js";

// Keep the first states in breadth-first order, even when the frontier exceeds the limit.
const MAX_EXPANSIONS = 1500;

export function planAllPercent({ state, sketches, afterRedraw = false, maxExpansions = MAX_EXPANSIONS }) {
  if (!isFullSteamSave(state) || !state.skillLevels || typeof state.skillLevels !== "object"
      || Array.isArray(state.skillLevels) || state.quintessence == null) {
    return { status: "unavailable", message: "Load a full Steam save with a Q wallet and Skill Tree levels." };
  }
  if (!state.skillTreeBuyAllUnlocked || !state.skillTreeBuyPercentUnlocked) {
    return { status: "locked", message: "Unlock both Buy All and percentage purchases in the Skill Tree first." };
  }
  const nodes = Object.values(steamSkillTree(state));
  if (!nodes.length) return { status: "unavailable", message: "The Steam skill catalog is empty." };
  let budget;
  try {
    budget = Amount.from(state.quintessence);
    if (afterRedraw) {
      Amount.from(state.pendingQuintessence);
      budget = redrawCollectedQuintessence(state).totalBudget;
    }
  } catch (error) {
    if (!(error instanceof InvalidProjection)) throw error;
    return { status: "unavailable", message: "Invalid Q balance. Load a fresh Steam save." };
  }
  const { beforeLevels, purchase } = prepareSkillPurchases(state, sketches, nodes);
  const target = purchase(beforeLevels, budget, "cheapest");
  const targetLevels = target.entries.reduce((sum, entry) => sum + entry.levels, 0);
  const initial = { levels: beforeLevels, remaining: budget, bought: 0, steps: [] };
  const queue = [initial];
  const seen = new Set();
  let best = initial;
  let limited = false;

  // Levels never decrease. Reject overspending on any skill, so a partial plan can
  // always be completed manually. BFS breaks ties in favour of fewer clicks.
  search: for (let i = 0; i < queue.length && targetLevels; i++) {
    const current = queue[i];
    for (let percent = 1; percent <= 9; percent++) {
      const { entries, levels, remaining } = purchase(current.levels, current.remaining, "buy-all-percent", percent);
      if (!entries.length || entries.some(e => e.afterLevel > (target.levels[e.id] ?? 0))) continue;
      const added = entries.reduce((sum, entry) => sum + entry.levels, 0);
      const step = { percent, added, remainingQ: remaining.toString() };
      const next = { levels, remaining, bought: current.bought + added, steps: [...current.steps, step] };
      if (next.bought > best.bought) best = next;
      if (best.bought === targetLevels) break search;
      // Only target skills can have changed. Include the balance to preserve
      // differences at the affordability boundary after rounding.
      const key = step.remainingQ + ":" + target.entries.map(e => levels[e.id] ?? 0).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      if (queue.length < maxExpansions) queue.push(next);
      else limited = true;
    }
  }

  const manual = target.entries.flatMap(({ id, name, afterLevel }) => {
    const levels = afterLevel - (best.levels[id] ?? 0);
    return levels > 0 ? [{ id, name, levels, afterLevel }] : [];
  });
  return {
    status: !targetLevels ? "empty" : !manual.length ? "exact" : limited ? "limited" : "partial",
    afterRedraw, budgetQ: budget.toString(), remainingQ: best.remaining.toString(),
    targetLevels, bought: best.bought, steps: best.steps, manual,
  };
}
