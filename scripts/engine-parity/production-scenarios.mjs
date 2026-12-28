// Concept synthesis scenarios for the Quintessence part of the engine parity check.
// Each one replaces everything that affects production, so the results do not depend on the save.
import { STEAM_UNIVERSES } from "../../src/combat/steam-universes.js";
import { STEAM_GENERATORS } from "../../src/steam-economy-data.js";

const CURRENCIES = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
const KEYS = ["graphite", "wax", "charcoal", "coffee", "ink", "marker", "acrylic", "spray", "photon", "goldLeaf"];
const every = value => Object.fromEntries(CURRENCIES.map((currency, index) => [currency, typeof value === "function" ? value(index) : value]));
const LIVE_SECONDS = 1800;

const BASE = {
  gameMode: "standard", redrawCount: 30, activeTime: 600, offlineTime: 0,
  pendingQuintessence: "1e12", totalQuintessenceGained: "1e60",
  concepts: every(index => String(10 + index)), conceptMilestones: every(1), maxReachedConceptMilestones: every(1),
  totalEarnedCurrencies: every("5000"), totalBattleEarnedCurrencies: every("4000"),
  conceptualBridgeUnlocked: false, conceptVictoryBoostCounts: { Wax: 0, Charcoal: 0, Coffee: 0, Ink: 0 },
  redrawVictories: 5, availableSketchCountsByRarity: { scrap: 3, rough: 2, framed: 1, opus: 0, masterpiece: 0 },
  quintessencePinnacleMultiplier: "1", glossaryMultiplier: "2.5",
  ...Object.fromEntries(STEAM_GENERATORS.map(([flag]) => [flag, false])),
  fundamentals: {
    timeAcceleration: 1, quintessenceGain: 0, generatorMultiplier: 1,
    timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 4,
    ...Object.fromEntries(KEYS.flatMap(key => [[`${key}ConceptBoost`, 0], [`${key}GeneratorMultiplier`, 1]])),
    ...Object.fromEntries(KEYS.slice(1, 5).map(key => [`${key}RarityVictoryConceptBoost`, 0])),
  },
  universeId: "mv-original", effects: {}, equipped: {}, recycled: {},
};
const GENERATORS = Object.fromEntries(STEAM_GENERATORS.map(([flag]) => [flag, true]));
// Late in a run: softcap tiers, high milestones and every kind of bonus at once. Each Concept holds about what the
// one above makes in a quarter of an hour, as in play. If production outgrows pending Q a billion times within one
// skip, the game's bisection steps over tiers and pays more than its own tick would. No normal run gets there.
const LATE_CONCEPTS = [30, 21, 15, 12, 9, 6, 3, 1, 0, 0];
const late = (/** @type {number} */ scale) => every(index => `${index + 2}e${LATE_CONCEPTS[index] + scale}`);
const LATE = {
  pendingQuintessence: "2e60", conceptMilestones: every(index => [8, 3, 2][index] ?? 1),
  concepts: late(0), quintessencePinnacleMultiplier: "7.5",
  fundamentals: { timeAcceleration: 2.4, quintessenceGain: 850, waxConceptBoost: 300, inkConceptBoost: 120, goldLeafConceptBoost: 40 },
  effects: { softcapMilestonePenaltyReduction: 3, quintessenceSquaredMultiplier: 0.8, waxConceptProductionMultiplier: 0.5 },
  equipped: { qe: 12, "concept:Marker": 6 }, recycled: { qe: 0.7, "concept:Wax": 0.4 },
};
const BRIDGE = { ...GENERATORS, conceptualBridgeUnlocked: true, conceptMilestones: every(index => (index < 3 ? 1 : 0)),
  concepts: every(index => (index < 3 ? "10" : "0")), maxReachedConceptMilestones: every(index => (index === 1 ? 1 : 3)),
  totalEarnedCurrencies: every(index => (index % 2 ? "1e3" : "1.6e7")), totalBattleEarnedCurrencies: every("4e7") };

/** Scenarios in the form the game runner and the model runner share. `save: true` keeps the slot as it is. */
export function productionScenarios() {
  const list = [];
  const add = (name, patch = {}, how = {}) => list.push({ name: `production/${name}`, skips: 1, policy: "fixed", ...how, state: { ...BASE, ...patch,
    fundamentals: { ...BASE.fundamentals, ...patch.fundamentals } } });
  const both = (name, patch, how) => {
    add(name, patch, how);
    add(`${name}-live`, patch, { ...how, skips: 0, seconds: LIVE_SECONDS });
  };
  both("base");
  both("late", LATE);
  // Several charges in a row show whether each one starts from the result of the one before.
  add("three-skips", { fundamentals: { timeSkipDurationMinutes: 45 } }, { skips: 3 });
  for (const [level, exponent] of [3, 6, 9, 15, 21, 27, 36, 45, 54, 66].entries()) {
    for (const [index, currency] of ["Graphite", "Wax"].entries()) {
      const reached = `1e${exponent + 2 + 3 * index}`;
      add(`milestone/${currency}-${level + 2}`, { conceptMilestones: every(i => (i === index ? level + 2 : 1)),
        pendingQuintessence: reached, totalQuintessenceGained: reached });
    }
  }
  CURRENCIES.slice(1).forEach((currency, index) => {
    const key = KEYS[index + 1], only = { conceptMilestones: every(i => (i <= index + 1 ? 1 : 0)) };
    add(`concept-boost/${currency}`, { ...only, fundamentals: { [`${key}ConceptBoost`]: 75 } });
    add(`concept-effect/${currency}`, { ...only, effects: { [`${key}ConceptProductionMultiplier`]: 0.6 } });
    add(`concept-brush/${currency}`, { ...only, equipped: { [`concept:${currency}`]: 4 }, recycled: { [`concept:${currency}`]: 0.3 } });
  });
  both("victory-boosts", { conceptVictoryBoostCounts: { Wax: 40_000, Charcoal: 20_000, Coffee: 9_000, Ink: 3_000 },
    fundamentals: Object.fromEntries(KEYS.slice(1, 5).map(key => [`${key}RarityVictoryConceptBoost`, 1])) });
  both("quintessence-bonuses", { quintessencePinnacleMultiplier: "3.2", equipped: { qe: 8 }, recycled: { qe: 0.25 },
    fundamentals: { quintessenceGain: 420, timeAcceleration: 1.7 },
    effects: { quintessenceSquaredMultiplier: 1.4, quintessenceFirstClearDoublings: 2, originalUniverseQuintessenceMultiplier: 5 } });
  both("empty-gallery", { availableSketchCountsByRarity: { scrap: 0, rough: 0, framed: 0, opus: 0, masterpiece: 0 },
    effects: { emptyGalleryQuintessenceMultiplier: 0.9 } });
  both("easy-mode", { gameMode: "easy" });
  // The pending amount starts just below, inside and far beyond the softcap.
  for (const [name, pendingQuintessence, scale] of [["crossing", "9e59", 0], ["tier-12", "3e63", 6], ["tier-25", "2e67", 14]]) {
    both(`softcap/${name}`, { ...LATE, pendingQuintessence, concepts: late(scale) });
  }
  both("softcap/first-redraw", { redrawCount: 0, pendingQuintessence: "0", totalQuintessenceGained: "0", effects: { firstSoftcapAndRedrawQuintessenceBonus: 500 } });
  for (const universeId of Object.keys(STEAM_UNIVERSES)) {
    // One universe raises the Glossary multiplier to the 100th power.
    both(`universe/${universeId}`, { ...LATE, universeId, glossaryMultiplier: "1.05" }, { settled: {} });
  }
  // A Graphite milestone multiplies Q at once. The next tick still pays at the old softcap tier, which matters most
  // where the softcap is harsher. The last level grows production too much for the game's bisection within a skip.
  for (const universeId of ["mv-original", "mv-easy-1", "mv-medium-1", "mv-hard-1", "mv-brutal-3"]) {
    for (const [level, exponent] of [[5, 36], [8, 54], [11, 87]]) {
      const reached = `1e${exponent}`, patch = { ...LATE, universeId, pendingQuintessence: reached, totalQuintessenceGained: reached,
        conceptMilestones: every(index => [level - 1, 3, 2][index] ?? 1) };
      const name = `graphite-jump/${universeId}-${level}`, settled = { graphiteLevel: level };
      if (level < 11) add(name, patch, { settled });
      add(`${name}-live`, patch, { settled, skips: 0, seconds: LIVE_SECONDS });
    }
  }
  // Early in a run a new Wax level does the same through the Graphite it makes.
  for (const [Graphite, Wax] of [[1, 2], [1, 3], [1, 4], [3, 4]]) {
    const patch = { redrawCount: 0, pendingQuintessence: "20", totalQuintessenceGained: "0", concepts: every(i => (i < 2 ? "1" : "0")),
      conceptMilestones: { ...every(0), Graphite, Wax } };
    for (const seconds of [2, 8, 60]) add(`wax-jump/${Graphite}-${Wax}-${seconds}s-live`, patch, { skips: 0, seconds });
  }
  // Deeper Concepts take one more step each to reach Q.
  for (const index of [2, 4, 9]) add(`deep-jump/${CURRENCIES[index]}-live`, { ...LATE, conceptMilestones: every(i => [8, 3, 2][i] ?? (i === index ? 9 : 1)) },
    { settled: {}, skips: 0, seconds: 60 });
  // The timed universe stops Q after one hour of the run.
  both("time-cap/part", { universeId: "mv-brutal-1", activeTime: 2400, offlineTime: 600 });
  both("time-cap/over", { universeId: "mv-brutal-1", activeTime: 3000, offlineTime: 900 });
  for (const [flag] of STEAM_GENERATORS) add(`generator/${flag}`, { [flag]: true });
  both("generators", { ...GENERATORS, effects: { generatorMultiplier: 0.35 },
    fundamentals: { generatorMultiplier: 3, timeAcceleration: 1.5, ...Object.fromEntries(KEYS.map((key, index) => [`${key}GeneratorMultiplier`, 1 + index / 4])) } });
  // Conceptual Bridge buys levels that were reached before, after a skip or on the next tick.
  both("bridge", BRIDGE, { skips: 3, policy: "bridge" });
  both("bridge-graphite-only", { ...BRIDGE, universeId: "mv-easy-4" }, { skips: 3, policy: "bridge" });
  list.push({ name: "production/save", skips: 1, policy: "fixed", save: true });
  return list;
}
