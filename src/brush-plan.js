// @ts-check
import { toNumber } from "./save.js";
import { Amount, estimateSteamQuintessence, synthesisTimeline } from "./steam-quintessence.js";

/** Concepts in the order they feed each other; a Brush multiplies Q or the production of one Concept. */
const Q_EFFECTS = ["qe", ...["Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"]
  .map(name => `concept:${name}`)];
export const DEFAULT_BRUSH_MINUTES = 60;
export const MAX_BRUSH_MINUTES = 72 * 60;
export const MAX_BRUSH_SOFTCAPS = 100;
const MAX_STEPS = 60;
/** Brushes kept per effect before pairing, which bounds the search for large inventories. */
const BRUSHES_PER_EFFECT = 3;
/** A swap has to be worth at least this share of the run's Q before the softcap. */
const SWAP_TOLERANCE = 0.01;
/** @type {number} */
const NEVER = -1e7;

/**
 * @typedef {{ id: string, tier: number, effects: Record<string, number> }} Brush
 * @typedef {{ brushes: Brush[], effects: Record<string, number>, logs: number[] }} Combo
 */

/** @param {unknown} minutes */
export const isBrushMinutes = minutes => typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_BRUSH_MINUTES;

/** @param {unknown} count */
export const isBrushSoftcaps = count => typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= MAX_BRUSH_SOFTCAPS;

/** @param {Record<string, any>} state @param {string} perk */
export const hasPerk = (state, perk) => (state.gameMode === "easy" ? toNumber(state.easyArtistDefeats) > 0
  : (state.multiverse?.firstClearPerkIds ?? []).includes(perk));

/** Brushes in the inventory that change Q. @param {Record<string, any>} state @returns {Brush[]} */
function qBrushes(state) {
  const brushes = state.multiverse?.collectibles?.brushes;
  return (Array.isArray(brushes) ? brushes : []).filter(brush => brush && typeof brush.id === "string" && !brush.toBeRecycled &&
    Q_EFFECTS.some(key => toNumber(brush.effects?.[key], 1) > 1));
}

/** Effects of Brushes worn together. They stack multiplicatively. @param {Brush[]} brushes */
export function combinedBrushEffects(brushes) {
  /** @type {Record<string, number>} */
  const effects = {};
  for (const brush of new Set(brushes)) {
    for (const [key, value] of Object.entries(brush.effects ?? {})) if (value) effects[key] = (effects[key] ?? 1) * value;
  }
  return effects;
}

/** Whether the game changes the worn Brushes without the player. @param {Record<string, any>} state */
export function switchesBrushes(state) {
  const collectibles = state.multiverse?.collectibles;
  return Boolean(collectibles) && !collectibles.brushAutoDisabled && hasPerk(state, "advanced-brush-settings") &&
    (collectibles.presets ?? []).some((/** @type {any} */ preset) => preset?.brushIds &&
      (preset.battleCurrencies?.length || preset.milestoneCurrencies?.length || preset.noRemainingSketches));
}

/**
 * What a forecast that keeps today's Brushes leaves out: null when nothing can change.
 * Timers live only in the running game, so the save cannot show them.
 * @param {Record<string, any>} state
 */
export function brushAssumption(state) {
  const collectibles = state.multiverse?.collectibles;
  if (!collectibles || state.multiverse.currentUniverseId === "mv-hard-3") return null;
  const equipped = new Set(collectibles.equipped ?? []);
  if (!qBrushes(state).some(brush => !equipped.has(brush.id))) return null;
  return { equippedEffects: qEffects(collectibles.equippedEffects ?? {}), automatic: switchesBrushes(state) };
}

/** @param {Record<string, any>} effects @returns {Record<string, number>} */
const qEffects = effects => Object.fromEntries(Q_EFFECTS.filter(key => toNumber(effects[key], 1) !== 1).map(key => [key, toNumber(effects[key], 1)]));

/** @param {Brush[]} brushes @returns {Combo} */
function combo(brushes) {
  const effects = combinedBrushEffects(brushes);
  return { brushes, effects, logs: Q_EFFECTS.map(key => Math.log(toNumber(effects[key], 1) || 1)) };
}

/**
 * Drop combinations that at least `rivals` others match or beat on every effect.
 * @param {Combo[]} combos @param {number} [rivals]
 */
function undominated(combos, rivals = 1) {
  return combos.filter((item, index) => combos.filter((other, at) => at !== index &&
    other.logs.every((value, key) => value >= item.logs[key]) &&
    (at < index || other.logs.some((value, key) => value > item.logs[key]))).length < rivals);
}

/** @param {Record<string, any>} state */
function candidateCombos(state) {
  // A Brush fills one slot only, so with two slots the runner-up can still belong to the best pair.
  const slots = hasPerk(state, "second-brush-slot") ? 2 : 1;
  const singles = undominated(qBrushes(state).map(brush => combo([brush])), slots);
  const kept = new Set(Q_EFFECTS.flatMap((_, key) => singles.filter(item => item.logs[key] > 0)
    .sort((a, b) => b.logs[key] - a.logs[key]).slice(0, BRUSHES_PER_EFFECT)));
  const pool = [...kept];
  if (slots < 2 || pool.length < 2) return pool;
  return undominated(pool.flatMap((first, index) => pool.slice(index + 1).map(second => combo([...first.brushes, ...second.brushes]))));
}

const LOG_FACTORIAL = [0];
for (let n = 1; n <= Q_EFFECTS.length; n += 1) LOG_FACTORIAL.push(LOG_FACTORIAL[n - 1] + Math.log(n));

/** @param {number} a @param {number} b */
const addLogs = (a, b) => (a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)));

/**
 * Within one stretch every rate is constant, so an amount k links up the chain contributes
 * rate products times t^k / k!. `prefix` holds running sums of ln(rate * brush * t).
 * @param {{ seconds: number, rates: number[] }} step @param {number[]} logs
 */
function prefixSums(step, logs) {
  const prefix = [0];
  const time = Math.log(step.seconds);
  for (let index = 0; index < Q_EFFECTS.length; index += 1) prefix.push(prefix[index] + Math.max(NEVER, step.rates[index] + logs[index] + time));
  return prefix;
}

/** Amounts after a stretch. Entry 0 is Q, entry i + 1 is Concept i. @param {number[]} amounts @param {number[]} prefix */
const forward = (amounts, prefix) => amounts.map((_, to) => {
  let sum = NEVER;
  for (let from = to; from < amounts.length; from += 1) sum = addLogs(sum, amounts[from] + prefix[from] - prefix[to] - LOG_FACTORIAL[from - to]);
  return sum;
});

/** Value of each amount before a stretch, in Q at the end. @param {number[]} values @param {number[]} prefix */
const backward = (values, prefix) => values.map((_, from) => {
  let sum = NEVER;
  for (let to = 0; to <= from; to += 1) sum = addLogs(sum, values[to] + prefix[from] - prefix[to] - LOG_FACTORIAL[from - to]);
  return sum;
});

/** @param {number[]} amounts @param {number[]} unlocked */
const unlock = (amounts, unlocked) => (unlocked.length
  ? amounts.map((value, index) => (unlocked.includes(index - 1) ? addLogs(value, 0) : value)) : amounts);

/**
 * Best combination for each step. Q is linear in each step's rates, so improving one step at a
 * time against the others never lowers the total and stops when no single step can improve.
 * @param {NonNullable<ReturnType<typeof synthesisTimeline>>} timeline @param {Combo[]} combos
 */
function optimizeSchedule({ concepts, steps }, combos) {
  const start = [NEVER, ...concepts.map(value => Math.max(NEVER, value))];
  const end = start.map((_, index) => (index === 0 ? 0 : NEVER));
  const table = steps.map(step => combos.map(item => step.map(stretch => prefixSums(stretch, item.logs))));
  /** @param {number[]} amounts @param {number} index @param {number} choice */
  const runStep = (amounts, index, choice) => steps[index].reduce((now, stretch, at) => forward(unlock(now, stretch.unlocked), table[index][choice][at]), amounts);
  /** @param {number[]} plan */
  const total = plan => plan.reduce((amounts, choice, index) => runStep(amounts, index, choice), start)[0];

  const constant = combos.map((_, index) => total(steps.map(() => index)));
  let bestSingle = 0;
  constant.forEach((value, index) => { if (value > constant[bestSingle]) bestSingle = index; });
  // A start that prefers the links far up the chain first, then a start from the best single choice.
  const chained = steps.map((_, index) => {
    const link = Math.floor((1 - (index + 0.5) / steps.length) * Q_EFFECTS.length);
    return combos.reduce((top, item, at) => (item.logs[link] > combos[top].logs[link] ? at : top), bestSingle);
  });
  /** @type {{ plan: number[], value: number }} */
  let best = { plan: steps.map(() => bestSingle), value: constant[bestSingle] };
  for (const initial of [best.plan, chained]) {
    const plan = [...initial];
    for (let pass = 0; pass < 30; pass += 1) {
      /** @type {number[][]} */
      const values = [];
      let after = end;
      for (let index = steps.length - 1; index >= 0; index -= 1) {
        values[index] = after;
        after = table[index][plan[index]].reduceRight((values, prefix) => backward(values, prefix), after);
      }
      let amounts = start;
      let changed = false;
      for (let index = 0; index < steps.length; index += 1) {
        /** @param {number} choice */
        const score = choice => runStep(amounts, index, choice).reduce((sum, value, at) => addLogs(sum, value + values[index][at]), NEVER);
        let top = plan[index];
        let topScore = score(top);
        for (let choice = 0; choice < combos.length; choice += 1) {
          const value = score(choice);
          if (value > topScore + 1e-9) { top = choice; topScore = value; }
        }
        if (top !== plan[index]) { plan[index] = top; changed = true; }
        amounts = runStep(amounts, index, plan[index]);
      }
      if (!changed) break;
    }
    const value = total(plan);
    if (value > best.value) best = { plan, value };
  }
  return { ...mergeSwaps(best, total), bestSingle };
}

/** Remove swaps that together cost less than the tolerance. @param {{ plan: number[], value: number }} best @param {(plan: number[]) => number} total */
function mergeSwaps({ plan, value }, total) {
  const floor = value + Math.log(1 - SWAP_TOLERANCE);
  for (;;) {
    const starts = plan.flatMap((choice, index) => (index === 0 || choice !== plan[index - 1] ? [index] : []));
    /** @type {{ plan: number[], value: number } | null} */
    let top = null;
    starts.forEach((from, at) => {
      const to = starts[at + 1] ?? plan.length;
      for (const neighbour of [plan[from - 1], plan[to]]) {
        if (neighbour === undefined) continue;
        const merged = plan.map((choice, index) => (index >= from && index < to ? neighbour : choice));
        const mergedValue = total(merged);
        if (mergedValue >= floor && (!top || mergedValue > top.value)) top = { plan: merged, value: mergedValue };
      }
    });
    if (!top) return { plan, value };
    ({ plan, value } = /** @type {{ plan: number[], value: number }} */ (top));
  }
}

/** @typedef {{ minute: number, effects: Record<string, number> }[]} Schedule */

/** @param {Combo} item */
const present = item => item.brushes.map(({ id, tier, effects }) => ({ id, tier, effects: qEffects(effects) }));

/** @param {Record<string, any>} state @param {Schedule} schedule @param {number} minutes @param {string} [pendingGoal] */
export function estimateSchedule(state, schedule, minutes, pendingGoal) {
  const collectibles = { ...state.multiverse.collectibles, equippedEffects: schedule[0].effects };
  return estimateSteamQuintessence({ ...state, multiverse: { ...state.multiverse, collectibles } }, {
    horizonSeconds: minutes * 60, milestonePolicy: "bridge", pendingGoal,
    phases: schedule.slice(1).map((segment, index) => ({
      seconds: (segment.minute - schedule[index].minute) * 60, equippedBrushEffects: segment.effects })),
  });
}

/**
 * Which Brushes to wear until a redraw `minutes` from now for the most pending Q. Swaps fall on whole
 * minutes, as the game's preset timer takes them. The Q figures come from the same forecast as the redraw
 * timing, without Temporal Skips, further wins or manual milestones.
 * @param {Record<string, any>} state
 * @param {{ minutes?: number }} [options]
 */
export function planBrushes(state, { minutes = DEFAULT_BRUSH_MINUTES } = {}) {
  const base = { minutes, timers: hasPerk(state, "advanced-brush-settings") };
  if (state.multiverse?.currentUniverseId === "mv-hard-3") return { ...base, status: "locked" };
  const combos = candidateCombos(state);
  if (!combos.length) return { ...base, status: "no_brushes" };
  const stepMinutes = Math.ceil(minutes / MAX_STEPS);
  const durations = Array.from({ length: Math.ceil(minutes / stepMinutes) }, (_, index) =>
    Math.min(stepMinutes, minutes - index * stepMinutes) * 60);
  const timeline = synthesisTimeline(state, durations);
  if (!timeline) return { ...base, status: "unsupported" };
  const { plan, bestSingle } = optimizeSchedule(timeline, combos);

  const segments = plan.flatMap((choice, index) => (index === 0 || choice !== plan[index - 1]
    ? [{ minute: index * stepMinutes, combo: combos[choice] }] : []));
  /** @param {Schedule} schedule */
  const forecast = schedule => String(estimateSchedule(state, schedule, minutes).projectedPendingQuintessence);
  const current = forecast([{ minute: 0, effects: state.multiverse.collectibles.equippedEffects ?? {} }]);
  const single = forecast([{ minute: 0, effects: combos[bestSingle].effects }]);
  const planned = segments.length === 1 ? single : forecast(segments.map(({ minute, combo: item }) => ({ minute, effects: item.effects })));
  return { ...base, status: "ok", current, planned, single, singleBrushes: present(combos[bestSingle]),
    swaps: segments.map(({ minute, combo: item }) => ({ minute, brushes: present(item) })) };
}

/**
 * Which Brushes to wear to pass `softcaps` more softcaps as soon as possible. The most Q a schedule can hold never
 * falls as the wait grows, so the shortest wait whose best schedule holds enough Q is also the fastest way there.
 * @param {Record<string, any>} state
 * @param {{ softcaps?: number }} [options]
 */
export function planBrushesToSoftcap(state, { softcaps = 1 } = {}) {
  const base = { softcaps, timers: hasPerk(state, "advanced-brush-settings") };
  const first = planBrushes(state, { minutes: 1 });
  if (first.status !== "ok") return { ...base, status: first.status };
  /** @type {Schedule} */
  const worn = [{ minute: 0, effects: state.multiverse.collectibles.equippedEffects ?? {} }];
  const { currentTier, threshold } = estimateSchedule(state, worn, 1);
  const tier = currentTier + softcaps;
  const goal = Amount.from(threshold).times(Amount.powerOfTwo(softcaps - 1));
  const plan = { ...base, currentTier, tier, goal: goal.toString() };
  /** @param {Schedule} schedule @param {number} [minutes] @returns {number | null} */
  const arrival = (schedule, minutes = MAX_BRUSH_MINUTES) => estimateSchedule(state, schedule, minutes, plan.goal).secondsToPendingGoal;
  /** @type {{ swaps: { minute: number, brushes: ReturnType<typeof present> }[], seconds: number }} */
  let swapped = { swaps: [], seconds: Infinity };
  const reaches = (/** @type {number} */ minutes) => {
    const best = planBrushes(state, { minutes });
    if (!("planned" in best) || Amount.from(best.planned).compare(goal) < 0) return false;
    const seconds = arrival(best.swaps.map(({ minute, brushes }) => ({ minute, effects: combinedBrushEffects(brushes) })), Math.ceil(minutes)) ?? Infinity;
    if (seconds < swapped.seconds) swapped = { swaps: best.swaps, seconds };
    return true;
  };
  let single = { brushes: first.status === "ok" && "singleBrushes" in first ? first.singleBrushes : [], seconds: Infinity };
  for (const item of candidateCombos(state)) {
    // A choice only matters when it beats the best one so far, so look no further than that.
    const limit = Math.min(MAX_BRUSH_MINUTES, Math.ceil(single.seconds / 60));
    const seconds = arrival([{ minute: 0, effects: item.effects }], limit) ?? Infinity;
    if (seconds < single.seconds) single = { brushes: present(item), seconds };
  }
  // The best lasting choice bounds the wait, so the search starts from it.
  let high = Math.min(MAX_BRUSH_MINUTES, Math.max(1, Math.ceil(single.seconds / 60)));
  if (!Number.isFinite(single.seconds) && !reaches(high)) return { ...plan, status: "out_of_reach", currentSeconds: arrival(worn) };
  let low = 0;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (reaches(middle)) high = middle;
    else low = middle;
  }
  // The most Q at the end of a minute is not always the first to reach the goal within it, so narrow the wait to a second.
  // Swaps stay on whole minutes.
  while (high - low > 1 / 60) {
    const middle = (low + high) / 2;
    if (reaches(middle)) high = middle;
    else low = middle;
  }
  // Tiny gains are merged away, so one lasting choice can still arrive first.
  const useSingle = swapped.swaps.length < 2 || single.seconds <= swapped.seconds;
  return { ...plan, status: "ok", seconds: useSingle ? single.seconds : swapped.seconds,
    swaps: useSingle ? [{ minute: 0, brushes: single.brushes }] : swapped.swaps,
    singleSeconds: Number.isFinite(single.seconds) ? single.seconds : null, singleBrushes: single.brushes, currentSeconds: arrival(worn) };
}
