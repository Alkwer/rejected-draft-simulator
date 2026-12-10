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
