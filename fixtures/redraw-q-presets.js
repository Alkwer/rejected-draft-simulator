function sketch(id, rarity, maxHp, rewards = []) {
  return { id, name: id, rarity, rewards, currencyRewards: [],
    stats: { maxHp, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 } };
}

// A small Steam pool: easy Rough and Framed sketches, plus one wall of each rarity that no
// fresh run can beat. Targeted Redraw needs an 8% chance and allows one Framed guarantee.
export function redrawQPresetsFixture() {
  const sketches = Object.fromEntries([
    ...["r1", "r2", "r3", "r4", "r5", "r6"].map(id => sketch(id, "rough", 1)),
    sketch("rough_wall", "rough", 1e12),
    ...["f1", "f2", "f3"].map(id => sketch(id, "framed", 1)),
    sketch("framed_wall", "framed", 1e12),
  ].map(item => [item.id, item]));
  const state = {
    saveProfile: "steam", redrawCount: 10, glossaryUnlocks: Object.keys(sketches), sketchVictories: {},
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 100, attack: 10, minDamage: 100, maxDamage: 100 },
    fundamentals: { maxVictories: 2, rewardDecay: 0, roughRarity: 60, framedRarity: 40, targetedRedrawMinChance: 0.08,
      framedSketches: 1, quintessencePinnacle: 1, waxRarityVictoryConceptBoost: 1, charcoalRarityVictoryConceptBoost: 1 },
    conceptVictoryBoostCounts: { Wax: 1000, Charcoal: 0 },
    guaranteedSketchSelections: { rough: [], framed: [] }, targetedRedrawMins: {},
  };
  return { sketches, state };
}

/** The same board with currencies and Concepts, so the full synthesis forecast applies. */
export function synthesisFixture() {
  const { sketches, state } = redrawQPresetsFixture();
  const currencies = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
  const zeros = Object.fromEntries(currencies.map(name => [name, "0"]));
  const zeroMilestones = Object.fromEntries(currencies.map(name => [name, 0]));
  const sketch = (id, rarity, maxHp, currencyRewards = [], rewards = []) => ({
    id, name: id, rarity, rewards, currencyRewards,
    stats: { maxHp, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
  });
  const extendedSketches = {
    ...sketches,
    r1: sketch("r1", "rough", 1, [{ name: "Graphite", amount: 5000 }, { name: "Wax", amount: 5000 }]),
    r2: sketch("r2", "rough", 1, [{ name: "Graphite", amount: 5000 }]),
    f1: sketch("f1", "framed", 1, [{ name: "Graphite", amount: 5000 }]),
    f2: sketch("f2", "framed", 1, [{ name: "Graphite", amount: 5000 }]),
    f_milestone: sketch("f_milestone", "framed", 1, [{ name: "Wax", amount: 1e16 }]),
  };
  const extendedState = {
    ...state,
    lastOpenedGameVersion: "0.9782",
    gameMode: "standard",
    glossaryUnlocks: Object.keys(extendedSketches),
    glossaryMultiplier: 1,
    totalQuintessenceGained: "1e30",
    pendingQuintessence: "0",
    conceptualBridgeUnlocked: true,
    concepts: zeros,
    conceptMilestones: zeroMilestones,
    maxReachedConceptMilestones: { ...zeroMilestones, Graphite: 2, Wax: 4 },
    totalEarnedCurrencies: zeros,
    totalBattleEarnedCurrencies: zeros,
    availableSketchCountsByRarity: { scrap: 0, rough: 6, framed: 4, opus: 0, masterpiece: 0 },
    graphiteGeneratorUnlocked: true,
    waxGeneratorUnlocked: true,
    fundamentals: {
      ...state.fundamentals,
      framedSketches: 2,
      timeSkipsUnlocked: 0,
      generatorMultiplier: 1,
      timeAcceleration: 1,
      waxConceptBoost: 0,
    },
  };
  return { sketches: extendedSketches, state: extendedState };
}
