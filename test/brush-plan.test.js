import assert from "node:assert/strict";
import test from "node:test";
import { brushAssumption, isBrushMinutes, isBrushSoftcaps, planBrushes, planBrushesToSoftcap } from "../src/brush-plan.js";
import { planRedrawTiming } from "../src/redraw-timing.js";
import { estimateSteamQuintessence, synthesisTimeline } from "../src/steam-quintessence.js";
import { brushPlanSummary, softcapPlanSummary, timingSummary } from "../web/run-journal-text.js";

const CONCEPTS = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
const brush = (id, effects, extra) => ({ id, tier: 2, effects, ...extra });

function state({ brushes = [], equipped = [], presets = [], perks = [], universe = "mv-original", ...collectibles } = {}) {
  const each = value => Object.fromEntries(CONCEPTS.map(name => [name, value]));
  return {
    lastOpenedGameVersion: "v0.9782", redrawCount: 5, totalQuintessenceGained: "1e300", pendingQuintessence: "1e10",
    activeTime: 600, offlineTime: 0, concepts: each("1"), totalEarnedCurrencies: each("0"),
    conceptMilestones: { ...each(0), Graphite: 1, Wax: 1, Charcoal: 1, Coffee: 1 },
    fundamentals: {}, availableSketchCountsByRarity: { scrap: 1 },
    multiverse: { currentUniverseId: universe, firstClearPerkIds: perks,
      collectibles: { brushes, equipped, presets, recycled: {}, equippedEffects: {}, ...collectibles } },
  };
}

const BRUSHES = [brush("q", { qe: 5 }), brush("wax", { "concept:Wax": 6 }), brush("coffee", { "concept:Coffee": 7, "reward:Ink": 50 })];

test("the plan comes within the swap tolerance of every possible schedule", () => {
  const saved = state({ brushes: BRUSHES });
  const minutes = 6;
  const plan = planBrushes(saved, { minutes });
  const pending = choices => Number(estimateSteamQuintessence({ ...saved, multiverse: { ...saved.multiverse,
    collectibles: { ...saved.multiverse.collectibles, equippedEffects: BRUSHES[choices[0]].effects } } }, {
    horizonSeconds: minutes * 60, milestonePolicy: "bridge",
    phases: choices.slice(1).map(choice => ({ seconds: 60, equippedBrushEffects: BRUSHES[choice].effects })),
  }).projectedPendingQuintessence);
  let best = 0;
  for (let code = 0; code < 3 ** minutes; code += 1) {
    best = Math.max(best, pending(Array.from({ length: minutes }, (_, index) => Math.floor(code / 3 ** index) % 3)));
  }
  assert.equal(plan.status, "ok");
  assert.ok(Number(plan.planned) >= best * 0.989, `${plan.planned} against ${best}`);
  assert.ok(Number(plan.planned) <= best * (1 + 1e-9));
  assert.ok(Number(plan.planned) > Number(plan.single) && Number(plan.single) > Number(plan.current));
  // Production far up the chain needs time to arrive, so Q comes last.
  assert.equal(plan.swaps[0].minute, 0);
  assert.equal(plan.swaps.at(-1).brushes[0].id, "q");
  assert.deepEqual(plan.swaps[0].brushes[0].effects, { "concept:Coffee": 7 });
});

test("two Brushes are combined only with the second slot", () => {
  const ids = plan => plan.swaps.map(swap => swap.brushes.length);
  assert.ok(ids(planBrushes(state({ brushes: BRUSHES }), { minutes: 10 })).every(count => count === 1));
  const both = planBrushes(state({ brushes: BRUSHES, perks: ["second-brush-slot"] }), { minutes: 10 });
  assert.ok(ids(both).every(count => count === 2));
  assert.equal(planBrushes(state({ brushes: BRUSHES.slice(0, 1), perks: ["second-brush-slot"] })).swaps.length, 1);
});

test("two slots hold the runner-up of the same effect", () => {
  const brushes = [brush("a", { qe: 10 }), brush("b", { qe: 5 }), brush("c", { qe: 2 })];
  const { swaps } = planBrushes(state({ brushes, perks: ["second-brush-slot"] }), { minutes: 5 });
  assert.deepEqual(swaps.map(swap => swap.brushes.map(item => item.id)), [["a", "b"]]);
});

test("a milestone that arrives inside a step changes the rates from there on", () => {
  const brushes = [brush("q", { qe: 3.5 }), brush("wax", { "concept:Wax": 10 })];
  const saved = { ...state({ brushes }), conceptualBridgeUnlocked: true, graphitePlusUnlocked: true, maxReachedConceptMilestones: { Graphite: 2 } };
  saved.concepts = { Graphite: "100", Wax: "1" };
  saved.conceptMilestones = { Graphite: 1, Wax: 1 };
  // The generator earns 1e-4 of battle income a second, so Graphite reaches its second milestone after 30 s.
  saved.totalEarnedCurrencies = { Graphite: String(16777216 - 30) };
  saved.totalBattleEarnedCurrencies = { Graphite: "10000" };
  const [stretches] = synthesisTimeline(saved, [60]).steps;
  assert.equal(stretches.length, 2);
  assert.ok(Math.abs(stretches[0].seconds - 30) < 1e-6 && stretches[1].rates[0] > stretches[0].rates[0]);
  const worn = effects => Number(estimateSteamQuintessence({ ...saved, multiverse: { ...saved.multiverse,
    collectibles: { ...saved.multiverse.collectibles, equippedEffects: effects } } }, { horizonSeconds: 60, milestonePolicy: "bridge" }).projectedPendingQuintessence);
  const best = Math.max(...brushes.map(item => worn(item.effects)));
  assert.equal(planBrushes(saved, { minutes: 1 }).swaps[0].brushes[0].id, "wax");
  assert.equal(Number(planBrushes(saved, { minutes: 1 }).planned), best);
});

test("Brushes that cannot be worn are left out", () => {
  assert.equal(planBrushes(state()).status, "no_brushes");
  assert.equal(planBrushes(state({ brushes: [brush("a", { "reward:Ink": 9 }), brush("b", { qe: 9 }, { toBeRecycled: true })] })).status, "no_brushes");
  assert.equal(planBrushes(state({ brushes: BRUSHES, universe: "mv-hard-3" })).status, "locked");
  assert.equal(planBrushes({ ...state({ brushes: BRUSHES }), lastOpenedGameVersion: "v9" }).status, "unsupported");
  assert.deepEqual([1, 0, 1.5, 4320, 4321, "5"].map(isBrushMinutes), [true, false, false, true, false, false]);
});

test("the redraw timing names the Brushes it assumes", () => {
  assert.equal(brushAssumption(state()), null);
  assert.equal(brushAssumption(state({ brushes: BRUSHES.slice(0, 1), equipped: ["q"], equippedEffects: { qe: 5 } })), null);
  const worn = { brushes: BRUSHES, equipped: ["q"], equippedEffects: { qe: 5 } };
  assert.deepEqual(brushAssumption(state(worn)), { equippedEffects: { qe: 5 }, automatic: false });
  const presets = [{ brushIds: ["wax"], battleCurrencies: [], milestoneCurrencies: ["Wax"], noRemainingSketches: false }];
  const automated = { ...worn, presets, perks: ["advanced-brush-settings"] };
  assert.equal(brushAssumption(state(automated)).automatic, true);
  assert.equal(brushAssumption(state({ ...automated, brushAutoDisabled: true })).automatic, false);
  assert.match(timingSummary(planRedrawTiming(state(worn))).at(-1), /Brush effects stay on: Q 5\.00x\. Switching a preset/);
  assert.match(timingSummary(planRedrawTiming(state(automated))).at(-1), /presets switch by themselves/);
  assert.ok(!timingSummary(planRedrawTiming(state())).some(line => /Brush/.test(line)));
});

test("the plan reads as instructions", () => {
  const text = brushPlanSummary(planBrushes(state({ brushes: BRUSHES, perks: ["advanced-brush-settings"] }), { minutes: 30 }));
  assert.match(text[0], /^\d swaps? in 30 min: .* Q\.$/);
  assert.match(text[1], /^Now: Tier II Brush \(Coffee Concepts 7\.00x\)\.$/);
  assert.ok(text.some(line => /Equip in X minutes/.test(line)));
  assert.match(brushPlanSummary(planBrushes(state()))[0], /No Brush in your inventory/);
});

test("the softcap plan arrives no later than any schedule of whole-minute swaps", () => {
  const saved = { ...state({ brushes: BRUSHES }), totalQuintessenceGained: "1e10", pendingQuintessence: "0" };
  const softcaps = 2;
  const plan = planBrushesToSoftcap(saved, { softcaps });
  assert.equal(plan.status, "ok");
  assert.equal(plan.tier, plan.currentTier + softcaps);
  assert.equal(Number(plan.goal), 1e10 * 2 ** (plan.tier - 1));
  const minutes = Math.ceil(plan.seconds / 60);
  assert.ok(minutes > 3 && minutes <= 7, `${minutes} min`);
  const arrival = choices => estimateSteamQuintessence({ ...saved, multiverse: { ...saved.multiverse,
    collectibles: { ...saved.multiverse.collectibles, equippedEffects: BRUSHES[choices[0]].effects } } }, {
    horizonSeconds: 3600, milestonePolicy: "bridge", pendingGoal: plan.goal,
    phases: choices.slice(1).map(choice => ({ seconds: 60, equippedBrushEffects: BRUSHES[choice].effects })),
  }).secondsToPendingGoal ?? Infinity;
  let best = Infinity;
  for (let code = 0; code < 3 ** minutes; code += 1) {
    best = Math.min(best, arrival(Array.from({ length: minutes }, (_, index) => Math.floor(code / 3 ** index) % 3)));
  }
  // The search drops swaps worth under 1% of Q, which can cost a moment.
  assert.ok(plan.seconds <= best * 1.01 && plan.seconds >= best * (1 - 1e-9), `${plan.seconds} against ${best}`);
  assert.ok(plan.seconds <= plan.singleSeconds && plan.singleSeconds <= plan.currentSeconds);
  assert.match(softcapPlanSummary(plan)[0], new RegExp(`^Softcap ${plan.tier} \\(.* Q, now at softcap ${plan.currentTier}\\) in `));
});

test("the softcap plan says when it cannot help", () => {
  assert.match(softcapPlanSummary(planBrushesToSoftcap(state()))[0], /No Brush in your inventory/);
  assert.equal(planBrushesToSoftcap(state({ brushes: BRUSHES, universe: "mv-hard-3" })).status, "locked");
  const far = planBrushesToSoftcap(state({ brushes: BRUSHES }), { softcaps: 100 });
  assert.equal(far.status, "out_of_reach");
  assert.match(softcapPlanSummary(far)[0], /more than 3 days away/);
  assert.deepEqual([1, 100, 0, 101, 1.5, "1"].map(isBrushSoftcaps), [true, true, false, false, false, false]);
});

test("the softcap plan compares arrivals within the last minute", () => {
  const saved = { ...state({ brushes: [brush("q", { qe: 4 }), brush("wax", { "concept:Wax": 5 })] }), totalQuintessenceGained: "115478.19846894582", pendingQuintessence: "0" };
  saved.conceptMilestones = Object.fromEntries(CONCEPTS.map((name, index) => [name, index < 2 ? 1 : 0]));
  const plan = planBrushesToSoftcap(saved, { softcaps: 1 });
  // The most Q after three minutes comes from a swap at minute 2, which passes the softcap only after 152 seconds.
  assert.deepEqual(plan.swaps.map(({ minute, brushes }) => [minute, brushes[0].id]), [[0, "wax"], [1, "q"]]);
  assert.ok(Math.abs(plan.seconds - 138.22) < 0.01, String(plan.seconds));
});
