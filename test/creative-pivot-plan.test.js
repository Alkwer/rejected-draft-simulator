import test from "node:test";
import assert from "node:assert/strict";
import { planCreativePivot } from "../src/creative-pivot-plan.js";

function baseCatalog() {
  return {
    target_opus: { id: "target_opus", name: "Target Opus", rarity: "opus", stats: { maxHp: 500, attack: 40, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 20 }] },
    weak_opus: { id: "weak_opus", name: "Weak Opus", rarity: "opus", stats: { maxHp: 999, attack: 999, attackSpeed: 1000 }, rewards: [{ statName: "armor", amount: -5 }] },
    helper_opus: { id: "helper_opus", name: "Helper Opus", rarity: "opus", stats: { maxHp: 100, attack: 10, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 50 }] },
    med_opus: { id: "med_opus", name: "Med Opus", rarity: "opus", stats: { maxHp: 200, attack: 20, attackSpeed: 1000, armor: 50 }, rewards: [] },
    pool_opus_a: { id: "pool_opus_a", name: "Pool Opus A", rarity: "opus", stats: { maxHp: 120, attack: 10, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 25 }] },
    pool_opus_b: { id: "pool_opus_b", name: "Pool Opus B", rarity: "opus", stats: { maxHp: 120, attack: 10, attackSpeed: 1000 }, rewards: [] },
    banished_opus: { id: "banished_opus", name: "Banished Opus", rarity: "opus", stats: { maxHp: 120, attack: 10, attackSpeed: 1000 }, rewards: [] },
    retired_opus: { id: "retired_opus", name: "Retired Opus", rarity: "opus", stats: { maxHp: 120, attack: 10, attackSpeed: 1000 }, rewards: [] },
    rough_junk: { id: "rough_junk", name: "Rough Junk", rarity: "rough", stats: { maxHp: 50, attack: 5, attackSpeed: 1000 }, rewards: [{ statName: "regen", amount: -1 }] },
    framed_good: { id: "framed_good", name: "Framed Good", rarity: "framed", stats: { maxHp: 80, attack: 8, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 15 }] },
    scrap_one: { id: "scrap_one", name: "Scrap One", rarity: "scrap", stats: { maxHp: 10, attack: 1, attackSpeed: 1000 }, rewards: [] },
    scrap_two: { id: "scrap_two", name: "Scrap Two", rarity: "scrap", stats: { maxHp: 12, attack: 2, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 2 }] },
    master_a: { id: "master_a", name: "Master A", rarity: "masterpiece", stats: { maxHp: 1000, attack: 100, attackSpeed: 1000 }, rewards: [] },
    master_b: { id: "master_b", name: "Master B", rarity: "masterpiece", stats: { maxHp: 1000, attack: 100, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 100 }] },
    transcendent_paragon: { id: "transcendent_paragon", name: "Transcendent Paragon", rarity: "masterpiece", stats: { maxHp: 5000, attack: 500, attackSpeed: 1000 }, rewards: [] },
    art_istotle: { id: "art_istotle", name: "Artistotle", rarity: "framed", stats: { maxHp: 200, attack: 15, attackSpeed: 1000 }, currencyRewards: [{ name: "Photon", amount: 50 }] },
    framed_low_q: { id: "framed_low_q", name: "Framed Low Q", rarity: "framed", stats: { maxHp: 200, attack: 15, attackSpeed: 1000 }, rewards: [] },
  };
}

function steamSave(state = {}) {
  return {
    meta: { profile: "steam" },
    state: {
      sketchSwapperUnlocked: true,
      swappedSketchIds: [],
      availableSketches: ["weak_opus", "helper_opus", "med_opus"],
      sketchVictories: {},
      guaranteedSketchIds: [],
      bonusSketchIds: [],
      redrawBanishedSketchIds: ["banished_opus"],
      fundamentals: { swapperUses: 1 },
      multiverse: { currentUniverseId: "mv-original", retiredSketchIds: ["retired_opus"] },
      glossaryUnlocks: ["weak_opus", "helper_opus", "med_opus"],
      ...state,
    },
  };
}

test("recommends pivoting the lowest-value same-rarity sketch to fish for an off-board target while protecting helpers and meditation", () => {
  const plan = planCreativePivot({
    save: steamSave(),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: [
      { id: "weak_opus", winRate: 0 },
      { id: "helper_opus", winRate: 0.9 },
      { id: "med_opus", winRate: 0.2 },
    ],
    activeDeltas: {
      helper_opus: { winRateDelta: 0.25 },
      weak_opus: { winRateDelta: 0 },
    },
    meditationPlan: {
      status: "ranked",
      baselineWinRate: 0.1,
      candidates: [{ id: "med_opus", winRate: 0.55, clearGain: true }],
    },
  });

  assert.equal(plan.status, "ranked");
  assert.equal(plan.action, "pivot");
  assert.equal(plan.decisionReason, "target_fish");
  assert.equal(plan.usesRemaining, 2);
  assert.equal(plan.maxUses, 2);
  assert.equal(plan.best.id, "weak_opus");
  // Eligible opus replacements: target_opus, pool_opus_a, pool_opus_b (banished & retired excluded).
  assert.equal(plan.best.poolSize, 3);
  assert.equal(plan.best.targetInPool, true);
  assert.ok(Math.abs(plan.best.targetHitChance - 1 / 3) < 1e-9);
  assert.ok(Math.abs(plan.best.targetMultiUseChance - (1 - (2 / 3) ** 2)) < 1e-9);
  // Helper and best meditation source should be protected and ranked behind weak_opus.
  assert.deepEqual(plan.candidates.slice(1).map(c => c.id), ["helper_opus", "med_opus"]);
  assert.equal(plan.candidates[1].worthPivoting, false);
  assert.equal(plan.candidates[2].worthPivoting, false);
});

test("enforces Steam eligibility rules: 0 victories, guaranteed, bonus, masterpiece talent, scrap rules, and Paragons", () => {
  const sketches = baseCatalog();
  const save = steamSave({
    availableSketches: ["weak_opus", "helper_opus", "med_opus", "scrap_one", "master_a", "transcendent_paragon"],
    sketchVictories: { weak_opus: 1 },
    guaranteedSketchIds: ["helper_opus"],
    bonusSketchIds: ["med_opus"],
    fundamentals: { swapperUses: 0, masterpieceSwapper: 0 },
  });
  // None eligible: weak_opus has 1 win, helper is guaranteed, med is bonus, scrap disabled in mv-original, master needs talent, paragon disallowed.
  const none = planCreativePivot({ save, sketches, targetId: "target_opus" });
  assert.equal(none.status, "unavailable");
  assert.equal(none.reason, "no_candidates");

  // Unlocking masterpieceSwapper makes master_a eligible, and its pool excludes transcendent_paragon.
  const masterPlan = planCreativePivot({
    save: steamSave({
      ...save.state,
      fundamentals: { swapperUses: 0, masterpieceSwapper: 1 },
    }),
    sketches,
    targetId: "target_opus",
  });
  assert.equal(masterPlan.status, "ranked");
  assert.deepEqual(masterPlan.candidates.map(c => c.id), ["master_a"]);
  assert.equal(masterPlan.best.poolSize, 1);

  // In mv-medium-3 (scrapRarityChance: 50 < 100), scrap_one becomes pivotable.
  const scrapPlan = planCreativePivot({
    save: steamSave({
      ...save.state,
      multiverse: { currentUniverseId: "mv-medium-3", retiredSketchIds: [] },
    }),
    sketches,
    targetId: "target_opus",
  });
  assert.equal(scrapPlan.status, "ranked");
  assert.deepEqual(scrapPlan.candidates.map(c => c.id), ["scrap_one"]);
});

test("models mv-hard-5 next-rarity Creative Pivot upgrades", () => {
  const plan = planCreativePivot({
    save: steamSave({
      availableSketches: ["rough_junk"],
      multiverse: { currentUniverseId: "mv-hard-5", retiredSketchIds: [] },
      fundamentals: { swapperUses: 10 },
    }),
    sketches: baseCatalog(),
    targetId: "framed_good",
    nextMoveGoal: "target",
    activeSketches: [{ id: "rough_junk", winRate: 0 }],
  });

  assert.equal(plan.status, "ranked");
  assert.equal(plan.action, "pivot");
  assert.equal(plan.upgradesRarity, true);
  assert.equal(plan.best.id, "rough_junk");
  assert.equal(plan.best.rarity, "rough");
  assert.equal(plan.best.destRarity, "framed");
  assert.equal(plan.best.upgradesRarity, true);
  assert.equal(plan.best.targetInPool, true);
});

test("reports locked, no_uses, steam_demo, and hold when target is already ready", () => {
  const sketches = baseCatalog();
  assert.equal(planCreativePivot({ save: steamSave({ sketchSwapperUnlocked: false }), sketches }).reason, "locked");
  assert.equal(planCreativePivot({ save: steamSave({ swappedSketchIds: ["weak_opus", "helper_opus"] }), sketches }).reason, "no_uses");
  assert.equal(planCreativePivot({ save: { meta: { profile: "steam-demo" }, state: steamSave().state }, sketches }).reason, "steam_demo");

  const hold = planCreativePivot({
    save: steamSave({ availableSketches: ["target_opus", "weak_opus"] }),
    sketches,
    targetId: "target_opus",
    nextMoveGoal: "target",
    recommendation: { action: "fight_target", targetId: "target_opus" },
    activeSketches: [{ id: "target_opus", winRate: 0.95 }, { id: "weak_opus", winRate: 0 }],
  });
  assert.equal(hold.status, "ranked");
  assert.equal(hold.action, "hold");
  assert.equal(hold.decisionReason, "target_ready");
  // Never suggests pivoting the selected target itself.
  assert.ok(!hold.candidates.some(c => c.id === "target_opus"));
});

test("supports pending_q goal by preferring to replace low-Q slots when high-Q replacements are in pool", () => {
  const plan = planCreativePivot({
    save: steamSave({ availableSketches: ["framed_low_q"] }),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "pending_q",
    activeSketches: [{ id: "framed_low_q", winRate: 0.5 }],
  });
  assert.equal(plan.status, "ranked");
  assert.equal(plan.action, "pivot");
  assert.equal(plan.best.id, "framed_low_q");
  assert.ok(plan.best.topReplacements.some(item => item.id === "art_istotle"));
});
