import assert from "node:assert/strict";
import test from "node:test";
import { createBrushHints } from "../src/brush-hints.js";
import { describeNextMove } from "../web/next-move.js";
import { describeBrushHints } from "../web/run-journal-text.js";

const PERK = "advanced-brush-settings";
const CONCEPTS = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
const brush = (id, effects, extra) => ({ id, tier: 1, effects, ...extra });
const Q = brush("q", { "reward:Graphite": 20, qe: 20 });
const WAX = brush("wax", { "reward:Wax": 23.9 });
const preset = (...brushIds) => ({ brushIds, battleCurrencies: [], milestoneCurrencies: [] });

function state({ worn = WAX, brushes = [Q, WAX], presets = [], milestones = { Graphite: 1, Wax: 1 }, earned = {}, battle = earned, perks = [PERK], universe = "mv-original", ...collectibles } = {}) {
  const each = value => Object.fromEntries(CONCEPTS.map(name => [name, value]));
  return {
    saveProfile: "steam", lastOpenedGameVersion: "v0.9782", redrawCount: 5, totalQuintessenceGained: "1e6", pendingQuintessence: "10",
    activeTime: 60, offlineTime: 0, concepts: { ...each("0"), ...Object.fromEntries(Object.keys(milestones).map(name => [name, "1"])) },
    conceptMilestones: { ...each(0), ...milestones },
    totalEarnedCurrencies: { ...each("0"), ...earned }, totalBattleEarnedCurrencies: { ...each("0"), ...battle },
    fundamentals: {}, availableSketchCountsByRarity: { scrap: 1 }, playerStats: {}, sketchVictories: {}, availableSketches: ["drip"],
    multiverse: { currentUniverseId: universe, firstClearPerkIds: perks,
      collectibles: { brushes, equipped: [worn.id], equippedEffects: worn.effects, presets, recycled: {}, ...collectibles } },
  };
}

const sketches = { drip: { name: "Drip", rarity: "scrap", currencyRewards: [{ name: "Wax", amount: 30 }] } };
const row = { id: "drip", winRate: 1, avgSeconds: 5, trials: 100, timeoutRate: 0, totalVictories: 0, remainingToMax: 250 };
const hints = (saved, rows = [], options = {}) => createBrushHints(saved, { rows, sketches, ...options });

test("another Brush that makes more Q is named with its preset", () => {
  const { now, redraw } = hints(state());
  assert.deepEqual([now.type, now.brushes.map(item => item.id), now.preset, redraw], ["wear", ["q"], null, null]);
  assert.ok(now.gain > 1.5);
  assert.match(describeBrushHints({ now }), /^Equip the Brush with Q 20x, Graphite rewards 20x: about \d+(\.\d+)?x the Q in 10 min\.$/);
  assert.equal(hints(state({ presets: [preset("wax"), preset("q")] })).now.preset, 2);
  assert.match(describeBrushHints(hints(state({ presets: [preset("wax"), preset("q")] }))), /^Load Brush preset 2 \(Q 20x, Graphite rewards 20x\): /);
});

test("nothing is said when a change does not clearly pay", () => {
  assert.equal(hints(state({ worn: Q })), null);
  assert.equal(hints(state({ brushes: [brush("small", { qe: 1.1 }), WAX] })), null);
  assert.equal(hints(state({ universe: "mv-hard-3" })), null);
  assert.equal(hints(state({ brushes: [{ ...Q, toBeRecycled: true }, WAX] })), null);
  const automatic = { ...preset("q"), battleCurrencies: ["Graphite"] };
  assert.equal(hints(state({ presets: [automatic] })), null);
  assert.equal(describeBrushHints(null), "");
});

test("a reward Brush stays on while it collects for a goal within reach", () => {
  const collecting = state({ milestones: { Graphite: 1 }, earned: { Wax: "100" } });
  assert.equal(hints(collecting, [row]), null);
  // Without a fight that pays Wax the milestone cannot come, so the Brush only costs Q.
  assert.equal(hints(collecting).now.type, "wear");
  assert.equal(hints(collecting, [{ ...row, winRate: 0 }]).now.type, "wear");
  assert.equal(hints(collecting, [{ ...row, hidden: true }]).now.type, "wear");
  assert.equal(hints(state(), [], { toolCurrency: "Wax" }), null);
});

test("a reward Brush is suggested until the milestone it brings much sooner", () => {
  const start = state({ worn: Q, milestones: { Graphite: 1 }, presets: [preset("q"), preset("wax")] });
  const { now } = hints(start, [row]);
  assert.deepEqual([now.type, now.currency, now.level, now.preset], ["milestone", "Wax", 1, 2]);
  assert.equal(Number(now.amount), 1618);
  assert.ok(now.gain >= 1.5 && now.seconds % 5 === 0 && now.seconds <= 600);
  assert.match(describeBrushHints({ now }), /^Load Brush preset 2 \(Wax rewards 24x\) until 1618 Wax \(about .+\), buy Wax Concept milestone 1, then switch back: about .+ the Q in 20 min\.$/);
  // One win pays enough with either Brush, so the swap gains nothing.
  sketches.rich = { name: "Rich", rarity: "scrap", currencyRewards: [{ name: "Wax", amount: 5000 }] };
  assert.equal(hints(start, [{ ...row, id: "rich" }]), null);
  // The Graphite universe has no Wax Concepts.
  assert.equal(hints({ ...start, multiverse: { ...start.multiverse, currentUniverseId: "mv-easy-4" } }, [row]), null);
});

test("a redraw preset with a worse Brush is named", () => {
  const presets = [preset("wax"), preset("q")];
  const { now, redraw } = hints(state({ worn: Q, presets, redrawPreset: 0, activeBrushPreset: 1, earned: { Wax: "5000" } }));
  assert.equal(now, null);
  assert.deepEqual([redraw.loads, redraw.preset], [1, 2]);
  assert.match(describeBrushHints({ redraw }), /^A redraw loads Brush preset 1 \(Wax rewards 24x\)\. Set preset 2 \(Q 20x, Graphite rewards 20x\) for redraws: about .+ the Q in the first 10 min\.$/);
  const both = hints(state({ presets, redrawPreset: 0, activeBrushPreset: 0, earned: { Wax: "500000" } }));
  assert.match(describeBrushHints(both), /^Load Brush preset 2 .+ min\. Set it for redraws too, because a redraw loads preset 1\.$/);
  assert.equal(hints(state({ worn: Q, presets, redrawPreset: 1 })), null);
  assert.equal(hints(state({ worn: Q, presets, redrawPreset: null })), null);
  // Equipping the Brush repairs the active preset too.
  assert.equal(hints(state({ presets: [preset("wax")], redrawPreset: 0, activeBrushPreset: 0, earned: { Wax: "500000" } })).redraw, null);
});

test("a redraw preset that the next run needs for its milestone is left alone", () => {
  const presets = [preset("wax"), preset("q")];
  const saved = battle => state({ worn: Q, presets, redrawPreset: 0, earned: { Wax: "2000" }, battle: { Wax: battle } });
  assert.equal(hints(saved("1000")), null);
  assert.equal(hints(saved("5000")).redraw.loads, 1);
  // With the perk the milestone survives the redraw.
  const kept = { ...saved("1000") };
  kept.multiverse = { ...kept.multiverse, firstClearPerkIds: [PERK, "preserve-wax-charcoal-milestones"] };
  assert.equal(hints(kept).redraw.loads, 1);
});

test("presets that switch by themselves silence the milestone hint too", () => {
  const automatic = { ...preset("wax"), milestoneCurrencies: ["Wax"] };
  const start = { worn: Q, milestones: { Graphite: 1 }, presets: [preset("q"), automatic] };
  assert.equal(hints(state({ ...start, presets: [preset("q"), preset("wax")] }), [row]).now.type, "milestone");
  assert.equal(hints(state(start), [row]), null);
});

test("without Advanced Brush Settings no swap is suggested", () => {
  const presets = [preset("wax"), preset("q")];
  const swap = { presets, redrawPreset: 0, earned: { Wax: "500000" } };
  const milestone = { worn: Q, milestones: { Graphite: 1 }, presets };
  assert.ok(hints(state(swap)).now && hints(state(swap)).redraw && hints(state(milestone), [row]).now);
  assert.equal(hints(state({ ...swap, perks: [] })), null);
  assert.equal(hints(state({ ...milestone, perks: [] }), [row]), null);
});

test("collection time counts the end of Battle Speedup and every credit of a win", () => {
  const start = state({ worn: Q, milestones: { Graphite: 1 } });
  const slow = { ...row, avgSeconds: 30 };
  sketches.small = { name: "Small", rarity: "scrap", currencyRewards: [{ name: "Wax", amount: 150 }] };
  const speedup = { multiplier: 2, remainingSeconds: 30 };
  const plain = hints(start, [{ ...slow, id: "small", avgSeconds: 60 }]).now;
  const sped = hints(start, [{ ...slow, id: "small", battleSpeedup: speedup }]).now;
  // Only the first 30 s run at double speed.
  assert.equal(plain.seconds - sped.seconds, 30);
  sketches.lap = { name: "Lap", rarity: "scrap", currencyRewards: [{ name: "Wax", amount: 500 }] };
  const lap = { ...start, victoryLapActive: true, fundamentals: { extraVictoriesPerWin: 18 } };
  assert.equal(hints(lap, [{ ...slow, id: "lap" }]), null);
});

test("generators that lock again do not change the redraw preset", () => {
  const presets = [preset("q"), preset("concept")];
  const brushes = [Q, brush("concept", { "concept:Wax": 500 })];
  const saved = { ...state({ worn: Q, brushes, presets, redrawPreset: 0, earned: { Wax: "5000" } }), conceptualBridgeUnlocked: true,
    maxReachedConceptMilestones: { Wax: 1 }, waxGeneratorUnlocked: true, fundamentals: { generatorMultiplier: 100 } };
  assert.equal(hints(saved)?.redraw ?? null, null);
  const kept = { ...saved, multiverse: { ...saved.multiverse, firstClearPerkIds: [PERK, "preserve-generator-tools"] } };
  kept.multiverse.collectibles = { ...kept.multiverse.collectibles, presets: [preset("concept"), preset("q")] };
  assert.equal(hints(kept)?.redraw ?? null, null);
  assert.equal(hints({ ...kept, multiverse: { ...kept.multiverse, firstClearPerkIds: [PERK] } }).redraw.preset, 2);
});

test("the next move carries the line for the dashboard and the small window", () => {
  const analysis = { nextMoveGoal: "board", nextAction: { type: "redraw", title: "Redraw now", detail: "Now." }, activeSketches: [] };
  assert.equal(describeNextMove(analysis).brushes, "");
  assert.match(describeNextMove({ ...analysis, brushHints: hints(state()) }).brushes, /^Equip the Brush with Q 20x/);
});
