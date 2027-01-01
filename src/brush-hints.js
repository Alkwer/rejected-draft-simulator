// @ts-check
import { combinedBrushEffects, estimateSchedule, hasPerk, planBrushes, switchesBrushes } from "./brush-plan.js";
import { expectedSecondsPerWin } from "./farm-timing.js";
import { steamCurrencyPerkWinsRemaining, steamSketchRewards } from "./reward-amounts.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { STEAM_GENERATORS, steamFreeToolFlags, steamKeptGeneratorFlags } from "./steam-economy-data.js";
import { Amount, conceptMilestonesAfterRedraw, estimateSteamQuintessence, MILESTONE_AMOUNTS } from "./steam-quintessence.js";
import { redrawCollectedQuintessence } from "./steam-skill-tree.js";
import { victoryPayouts } from "./victory-payout.js";

/** A smaller gain is not worth interrupting the run for. */
const MIN_GAIN = 1.5;
const WEAR_MINUTES = 10;
/** A Brush that pays off only soon after a swap must not replace one that is better for a long run. */
const LONG_MINUTES = 60;
const MILESTONE_MINUTES = 20;
/** The longest time to wear a reward Brush before its milestone. */
const MAX_COLLECT_SECONDS = 10 * 60;
/** A worn reward Brush that reaches its milestone in this time is there on purpose. */
const COLLECTING_SECONDS = 60 * 60;

/**
 * @typedef {{ id: string, tier: number, effects: Record<string, number> }} Brush
 * @typedef {{ brushes: Brush[], preset: number | null }} Choice preset: the number of the saved preset that holds exactly these Brushes
 * @typedef {{ gain: number, rate: number, seconds: (elapsed: number) => number }} Win
 * @typedef {{ missing: number, target: { level: number, amount: string }, seconds: (multiplier: number) => number }} Goal
 */

/** @param {string} a @param {string} b */
const ratio = (a, b) => {
  const [top, bottom] = [Amount.from(a), Amount.from(b)];
  return !top.m ? 0 : bottom.m ? top.div(bottom).asNumber() : Infinity;
};

/** @param {any} state @param {Brush[]} brushes @returns {Choice} */
function choice(state, brushes) {
  const ids = brushes.map(({ id }) => id);
  const index = (state.multiverse.collectibles.presets ?? []).findIndex((/** @type {any} */ preset) =>
    Array.isArray(preset?.brushIds) && preset.brushIds.length === ids.length && ids.every(id => preset.brushIds.includes(id)));
  return { brushes: brushes.map(({ id, tier, effects }) => ({ id, tier, effects })), preset: index < 0 ? null : index + 1 };
}

/**
 * Every won fight on this board that pays a currency, best pay per second first, without the worn Brushes.
 * Later wins against the same sketch pay less, so this is also an order they can be fought in.
 * @param {any} state @param {any[]} rows @param {Record<string, any>} sketches @param {string} currency
 */
function winsPaying(state, rows, sketches, currency) {
  const collectibles = { ...state.multiverse.collectibles, equippedEffects: {} };
  const bare = { ...state, multiverse: { ...state.multiverse, collectibles } };
  /** @type {Win[]} */
  const wins = [];
  for (const row of rows) {
    const rewards = (sketches[row.id]?.currencyRewards ?? []).filter((/** @type {any} */ reward) => reward.name === currency);
    const seconds = row.hidden || !rewards.length ? Infinity : expectedSecondsPerWin(row, state);
    if (!Number.isFinite(seconds)) continue;
    // Victory Lap and Overkill count one won fight several times.
    const credits = Math.max(1, Math.round(victoryPayouts(state, row.id, row.winCreditCounts)
      .reduce((sum, payout) => sum + payout.credits * payout.probability, 0)));
    for (let win = 0; win < row.remainingToMax; win += credits) {
      const pay = steamSketchRewards({ state: bare, id: row.id, sketch: sketches[row.id], victoriesBefore: row.totalVictories + win,
        victoryCount: Math.min(credits, row.remainingToMax - win), newWins: Infinity });
      const gain = rewards.reduce((/** @type {number} */ sum, /** @type {any} */ reward) => sum + (pay?.currencyGain(reward) ?? 0), 0);
      if (gain > 0) wins.push({ gain, rate: gain / seconds, seconds: elapsed => expectedSecondsPerWin(row, state, elapsed) });
    }
  }
  return wins.sort((a, b) => b.rate - a.rate);
}

/** @param {Win[]} wins @param {number} missing @param {number} multiplier @param {number} boostedWins wins that pay ten times as much */
function secondsToEarn(wins, missing, multiplier, boostedWins) {
  let seconds = 0;
  for (const [index, win] of wins.entries()) {
    missing -= win.gain * multiplier * (index < boostedWins ? 10 : 1);
    seconds += win.seconds(seconds);
    if (missing <= 0) return seconds;
  }
  return Infinity;
}

/** The run right after a redraw, as far as Brushes are concerned. @param {any} state */
function afterRedraw(state) {
  const milestones = conceptMilestonesAfterRedraw(state);
  const none = Object.fromEntries(Object.keys(milestones).map(currency => [currency, "0"]));
  const kept = new Set([...steamFreeToolFlags(state.fundamentals), ...steamKeptGeneratorFlags(state)]);
  return { ...state, ...Object.fromEntries(STEAM_GENERATORS.map(([flag]) => [flag, kept.has(/** @type {string} */ (flag))])), redrawCount: toNumber(state.redrawCount) + 1, activeTime: 0, offlineTime: 0, pendingQuintessence: "0",
    totalQuintessenceGained: redrawCollectedQuintessence(state).nextLifetimeQuintessence.toString(),
    redrawVictories: 0, maxedSketchesThisRedraw: 0, quintessencePinnacleMultiplier: 1,
    conceptMilestones: milestones, concepts: Object.fromEntries(Object.entries(milestones).map(([currency, level]) => [currency, level > 0 ? "1" : "0"])),
    totalEarnedCurrencies: none, totalBattleEarnedCurrencies: none };
}

/**
 * Wearing a reward Brush until the next Concept milestone of its currency, then the best Brushes for Q, against
 * keeping the latter on all the time.
 * @param {any} state @param {Brush[]} inventory @param {Brush[]} best @param {(currency: string) => Goal | null} goalOf
 */
function planMilestone(state, inventory, best, goalOf) {
  const bestEffects = combinedBrushEffects(best);
  const horizonSeconds = MILESTONE_MINUTES * 60;
  /** @param {Record<string, number>} effects @param {any[]} phases */
  const forecast = (effects, phases) => {
    const collectibles = { ...state.multiverse.collectibles, equippedEffects: effects };
    return String(estimateSteamQuintessence({ ...state, multiverse: { ...state.multiverse, collectibles } },
      { horizonSeconds, phases }).projectedPendingQuintessence);
  };
  const partners = hasPerk(state, "second-brush-slot") ? best : [];
  /** @type {any} */
  let top = null;
  for (const brush of inventory) {
    if (best.some(({ id }) => id === brush.id)) continue;
    for (const key of Object.keys(brush.effects ?? {})) {
      const currency = key.startsWith("reward:") && brush.effects[key] > 1 ? key.slice(7) : null;
      const goal = currency && goalOf(currency);
      if (!currency || !goal) continue;
      const waiting = goal.seconds(toNumber(bestEffects[key], 1));
      const gains = { [currency]: goal.missing };
      const stay = forecast(bestEffects, waiting < horizonSeconds ? [{ seconds: waiting, currencyGains: gains }] : []);
      for (const brushes of partners.length ? partners.map(partner => [brush, partner]) : [[brush]]) {
        const effects = combinedBrushEffects(brushes);
        const seconds = goal.seconds(effects[key]);
        if (seconds > MAX_COLLECT_SECONDS) continue;
        const gain = ratio(forecast(effects, [{ seconds, currencyGains: gains, equippedBrushEffects: bestEffects }]), stay);
        if (gain >= MIN_GAIN && (!top || gain > top.gain)) top = { type: "milestone", ...choice(state, brushes), currency, ...goal.target, seconds, gain, minutes: MILESTONE_MINUTES };
      }
    }
  }
  return top;
}

/**
 * What to change about the worn Brushes now, and about the preset a redraw loads. Null when nothing clearly pays, and
 * without Advanced Brush Settings, because every swap would then be manual work.
 * @param {any} state
 * @param {{ rows: any[], sketches: Record<string, any>, toolCurrency?: string | null }} options
 *   rows: the board with its fight odds. toolCurrency: what the locked Artist tool costs.
 */
export function createBrushHints(state, { rows, sketches, toolCurrency = null }) {
  const collectibles = state.multiverse?.collectibles;
  if (!isFullSteamSave(state) || !collectibles || !hasPerk(state, "advanced-brush-settings") || switchesBrushes(state)) return null;
  const plan = planBrushes(state, { minutes: WEAR_MINUTES });
  if (!("single" in plan)) return null;
  /** @type {Brush[]} */
  const inventory = collectibles.brushes.filter((/** @type {any} */ brush) => brush && !brush.toBeRecycled);
  const named = (/** @type {string[]} */ ids) => inventory.filter(({ id }) => ids.includes(id));
  const best = named(plan.singleBrushes.map(({ id }) => id));
  const worn = collectibles.equippedEffects ?? {};
  const boostedWins = steamCurrencyPerkWinsRemaining(state);

  /** @type {Map<string, any>} */
  const goals = new Map();
  const goalOf = (/** @type {string} */ currency) => {
    if (!goals.has(currency)) {
      const level = toNumber(state.conceptMilestones?.[currency]);
      const required = currency !== "Graphite" && state.multiverse.currentUniverseId === "mv-easy-4" ? null : MILESTONE_AMOUNTS[level];
      const missing = required ? required.minus(Amount.from(state.totalEarnedCurrencies?.[currency] ?? 0)).asNumber() : 0;
      const wins = missing > 0 && Number.isFinite(missing) ? winsPaying(state, rows, sketches, currency) : [];
      goals.set(currency, wins.length ? { missing, target: { level: level + 1, amount: required?.toString() },
        seconds: (/** @type {number} */ multiplier) => secondsToEarn(wins, missing, multiplier, boostedWins) } : null);
    }
    return goals.get(currency);
  };

  const collecting = Object.keys(worn).some(key => {
    if (!key.startsWith("reward:") || !(toNumber(worn[key], 1) > 1)) return false;
    const currency = key.slice(7);
    return currency === toolCurrency || (goalOf(currency)?.seconds(worn[key]) ?? Infinity) <= COLLECTING_SECONDS;
  });
  /** @type {any} */
  let now = planMilestone(state, inventory, best, goalOf);
  if (now && now.brushes.every((/** @type {Brush} */ { id }) => collectibles.equipped?.includes(id))) now = null;
  else if (!now && !collecting) {
    const gain = ratio(plan.single, plan.current);
    const long = (/** @type {Record<string, number>} */ effects) => String(estimateSchedule(state, [{ minute: 0, effects }], LONG_MINUTES).projectedPendingQuintessence);
    if (gain >= MIN_GAIN && ratio(long(combinedBrushEffects(best)), long(worn)) > 1) now = { type: "wear", ...choice(state, best), gain, minutes: WEAR_MINUTES };
  }
  const redraw = redrawPresetHint(state, named, now);
  return now || redraw ? { now, redraw } : null;
}

/** @param {any} state @param {(ids: string[]) => Brush[]} named @param {any} now */
function redrawPresetHint(state, named, now) {
  const { redrawPreset, activeBrushPreset, presets, equippedEffects } = state.multiverse.collectibles;
  const loaded = Number.isInteger(redrawPreset) ? named(presets?.[redrawPreset]?.brushIds ?? []) : [];
  // Equipping a Brush also saves it in the active preset.
  if (!loaded.length || (now?.type === "wear" && now.preset == null && redrawPreset === activeBrushPreset)) return null;
  const effects = combinedBrushEffects(loaded);
  const fresh = afterRedraw(state);
  // Such a Brush can open the next run on purpose: Graphite pays for the first purchases, and another currency can bring
  // back a milestone that the redraw resets. This run shows whether the fights would have paid enough without the Brush.
  const opens = Object.keys(effects).some(key => {
    const currency = key.startsWith("reward:") && effects[key] > 1 ? key.slice(7) : null;
    if (!currency || currency === "Graphite") return currency != null;
    const bare = Amount.from(state.totalBattleEarnedCurrencies?.[currency] ?? 0).div(Amount.from(toNumber(equippedEffects?.[key], 1) || 1));
    return toNumber(state.conceptMilestones?.[currency]) > 0 && !(toNumber(/** @type {any} */ (fresh.conceptMilestones)[currency]) > 0)
      && bare.compare(MILESTONE_AMOUNTS[0]) < 0;
  });
  if (opens) return null;
  const collectibles = { ...state.multiverse.collectibles, equippedEffects: effects };
  const plan = planBrushes({ ...fresh, multiverse: { ...state.multiverse, collectibles } }, { minutes: WEAR_MINUTES });
  if (!("single" in plan)) return null;
  const gain = ratio(plan.single, plan.current);
  return gain >= MIN_GAIN ? { loads: redrawPreset + 1, loaded: choice(state, loaded).brushes,
    ...choice(state, named(plan.singleBrushes.map(({ id }) => id))), gain, minutes: WEAR_MINUTES } : null;
}
