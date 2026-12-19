import test from "node:test";
import assert from "node:assert/strict";
import { planCreativePivot, projectAutoSwaps } from "../src/creative-pivot-plan.js";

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

test("ranks worthwhile pivots ahead of protected target-fishing slots in mv-hard-5", () => {
  const sketches = {
    ...baseCatalog(),
    protected_rough: { id: "protected_rough", name: "Protected Rough", rarity: "rough", stats: { maxHp: 50, attack: 5, attackSpeed: 1000, armor: 50 }, rewards: [] },
    expendable_framed: { id: "expendable_framed", name: "Expendable Framed", rarity: "framed", stats: { maxHp: 80, attack: 8, attackSpeed: 1000 }, rewards: [] },
  };
  const plan = planCreativePivot({
    save: steamSave({
      availableSketches: ["protected_rough", "expendable_framed"],
      multiverse: { currentUniverseId: "mv-hard-5", retiredSketchIds: [] },
      fundamentals: { swapperUses: 10 },
    }),
    sketches,
    targetId: "framed_good",
    nextMoveGoal: "target",
    activeSketches: [
      { id: "protected_rough", winRate: 0.5 },
      { id: "expendable_framed", winRate: 0 },
    ],
    meditationPlan: {
      status: "ranked",
      baselineWinRate: 0.1,
      candidates: [{ id: "protected_rough", winRate: 0.6, clearGain: true }],
    },
  });
  assert.equal(plan.status, "ranked");
  assert.equal(plan.action, "pivot");
  assert.equal(plan.best.id, "expendable_framed");
  assert.equal(plan.best.destRarity, "opus");
  assert.equal(plan.candidates[1].id, "protected_rough");
  assert.equal(plan.candidates[1].worthPivoting, false);
});

test("caps mv-hard-5 multi-use target odds by available upgrading source slots", () => {
  const sketches = {
    rough_a: { id: "rough_a", name: "Rough A", rarity: "rough", stats: { maxHp: 50, attack: 5, attackSpeed: 1000 }, rewards: [] },
    rough_b: { id: "rough_b", name: "Rough B", rarity: "rough", stats: { maxHp: 50, attack: 5, attackSpeed: 1000 }, rewards: [] },
    framed_target: { id: "framed_target", name: "Framed Target", rarity: "framed", stats: { maxHp: 80, attack: 8, attackSpeed: 1000 }, rewards: [] },
    framed_other: { id: "framed_other", name: "Framed Other", rarity: "framed", stats: { maxHp: 80, attack: 8, attackSpeed: 1000 }, rewards: [] },
  };
  // Only 1 Rough slot on board with 2 uses remaining: can only roll Framed once (50%, not 75%).
  const oneSlot = planCreativePivot({
    save: steamSave({
      availableSketches: ["rough_a"],
      multiverse: { currentUniverseId: "mv-hard-5", retiredSketchIds: [] },
      fundamentals: { swapperUses: 1 },
    }),
    sketches,
    targetId: "framed_target",
    nextMoveGoal: "target",
    activeSketches: [{ id: "rough_a", winRate: 0 }],
  });
  assert.equal(oneSlot.best.targetAttempts, 1);
  assert.equal(oneSlot.best.targetHitChance, 0.5);
  assert.equal(oneSlot.best.targetMultiUseChance, 0.5);

  // 2 Rough slots on board with 2 uses remaining and 2 Framed pool entries: guaranteed within 2 uses without replacement.
  const twoSlots = planCreativePivot({
    save: steamSave({
      availableSketches: ["rough_a", "rough_b"],
      multiverse: { currentUniverseId: "mv-hard-5", retiredSketchIds: [] },
      fundamentals: { swapperUses: 1 },
    }),
    sketches,
    targetId: "framed_target",
    nextMoveGoal: "target",
    activeSketches: [{ id: "rough_a", winRate: 0 }, { id: "rough_b", winRate: 0 }],
  });
  assert.equal(twoSlots.best.targetAttempts, 2);
  assert.equal(twoSlots.best.targetMultiUseChance, 1);
});

test("treats negative attackSpeed rewards as beneficial rather than detrimental", () => {
  const sketches = {
    fast_bat: {
      id: "fast_bat", name: "Rorschach Bat", rarity: "rough",
      stats: { maxHp: 50, attack: 5, attackSpeed: 1000 },
      rewards: [{ statName: "attack", amount: 0.75 }, { statName: "attackSpeed", amount: -15 }],
    },
    slow_curse: {
      id: "slow_curse", name: "Slow Curse", rarity: "rough",
      stats: { maxHp: 50, attack: 5, attackSpeed: 1000 },
      rewards: [{ statName: "attackSpeed", amount: 25 }],
    },
    pool_rough: {
      id: "pool_rough", name: "Pool Rough", rarity: "rough",
      stats: { maxHp: 50, attack: 5, attackSpeed: 1000 },
      rewards: [{ statName: "attack", amount: 10 }],
    },
  };
  const plan = planCreativePivot({
    save: steamSave({
      availableSketches: ["fast_bat"],
      glossaryUnlocks: ["fast_bat"],
    }),
    sketches,
    nextMoveGoal: "board",
    activeSketches: [{ id: "fast_bat", winRate: 0.95 }],
  });
  assert.equal(plan.status, "ranked");
  assert.equal(plan.action, "hold");
  assert.ok(!plan.best.replaceReasons.includes("has negative stat rewards"));

  const withSlowCurse = planCreativePivot({
    save: steamSave({
      availableSketches: ["fast_bat", "slow_curse"],
      glossaryUnlocks: ["fast_bat", "slow_curse"],
    }),
    sketches,
    nextMoveGoal: "board",
    activeSketches: [{ id: "fast_bat", winRate: 0.95 }, { id: "slow_curse", winRate: 0.5 }],
  });
  assert.equal(withSlowCurse.action, "pivot");
  assert.equal(withSlowCurse.best.id, "slow_curse");
  assert.ok(withSlowCurse.best.replaceReasons.includes("has negative stat rewards"));
});

const fishingRows = [
  { id: "weak_opus", winRate: 0 },
  { id: "helper_opus", winRate: 0.9 },
  { id: "med_opus", winRate: 0.2 },
];

test("uses the save's preselected pivot roll instead of random pool odds", () => {
  // Randomly the off-board target would be a 1/3 roll; the game already fixed the next Opus pivot to Pool Opus B.
  const plan = planCreativePivot({
    save: steamSave({ preSelectedPivotSketches: { opus: ["pool_opus_b", "pool_opus_a"] }, fundamentals: { swapperUses: 0 } }),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: fishingRows,
  });

  assert.equal(plan.status, "ranked");
  assert.equal(plan.best.rollSource, "preselected");
  assert.equal(plan.best.nextRoll.id, "pool_opus_b");
  assert.equal(plan.best.nextRoll.helpful, false);
  assert.equal(plan.best.targetInPool, false);
  assert.equal(plan.best.targetHitChance, 0);
  assert.equal(plan.best.helpfulChance, 0);
  assert.equal(plan.action, "hold");
  // Every same-rarity slot gets the same fixed roll.
  assert.ok(plan.candidates.every(candidate => candidate.nextRoll?.id === "pool_opus_b"));
});

test("skips preselected rolls that are on the board, banished, retired, or missing like the game", () => {
  const plan = planCreativePivot({
    save: steamSave({
      preSelectedPivotSketches: { opus: ["helper_opus", "banished_opus", "retired_opus", "removed_sketch", "target_opus", "pool_opus_a"] },
      fundamentals: { swapperUses: 0 },
    }),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: fishingRows,
  });

  assert.equal(plan.action, "pivot");
  assert.equal(plan.decisionReason, "target_fish");
  assert.equal(plan.best.id, "weak_opus");
  assert.equal(plan.best.nextRoll.id, "target_opus");
  assert.deepEqual(plan.best.preselectedRolls.map(roll => roll.id), ["target_opus", "pool_opus_a"]);
  assert.equal(plan.best.targetHitChance, 1);
  assert.equal(plan.best.targetPivotNumber, 1);
  assert.equal(plan.best.targetAttempts, 1);
  assert.equal(plan.best.targetMultiUseChance, 1);
});

test("counts a second preselected target roll only when a second pivot use remains", () => {
  const options = {
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: fishingRows,
  };
  const preSelectedPivotSketches = { opus: ["pool_opus_a", "target_opus"] };
  const twoUses = planCreativePivot({ ...options, save: steamSave({ preSelectedPivotSketches, fundamentals: { swapperUses: 1 } }) });
  assert.equal(twoUses.best.nextRoll.id, "pool_opus_a");
  assert.equal(twoUses.best.targetInPool, true);
  assert.equal(twoUses.best.targetHitChance, 0);
  assert.equal(twoUses.best.targetPivotNumber, 2);
  assert.equal(twoUses.best.targetAttempts, 2);
  assert.equal(twoUses.best.targetMultiUseChance, 1);

  const oneUse = planCreativePivot({ ...options, save: steamSave({ preSelectedPivotSketches, fundamentals: { swapperUses: 0 } }) });
  assert.equal(oneUse.best.targetInPool, false);
  assert.equal(oneUse.best.targetMultiUseChance, 0);
  assert.equal(oneUse.best.nextRoll.helpful, true);
});

test("falls back to random pool odds when the preselected list is missing or used up", () => {
  for (const preSelectedPivotSketches of [undefined, {}, { opus: ["helper_opus"] }, { framed: ["framed_good"] }]) {
    const plan = planCreativePivot({
      save: steamSave({ preSelectedPivotSketches }),
      sketches: baseCatalog(),
      targetId: "target_opus",
      nextMoveGoal: "target",
      activeSketches: fishingRows,
    });
    assert.equal(plan.best.rollSource, "random");
    assert.equal(plan.best.nextRoll, null);
    assert.equal(plan.best.poolSize, 3);
    assert.ok(Math.abs(plan.best.targetHitChance - 1 / 3) < 1e-9);
  }
});

test("reads the higher-rarity preselected list for mv-hard-5 upgrades", () => {
  const plan = planCreativePivot({
    save: steamSave({
      availableSketches: ["rough_junk"],
      multiverse: { currentUniverseId: "mv-hard-5", retiredSketchIds: [] },
      fundamentals: { swapperUses: 0 },
      preSelectedPivotSketches: { rough: ["scrap_one"], framed: ["framed_good"] },
    }),
    sketches: baseCatalog(),
    targetId: "framed_good",
    nextMoveGoal: "target",
    activeSketches: [{ id: "rough_junk", winRate: 0 }],
  });

  assert.equal(plan.best.destRarity, "framed");
  assert.equal(plan.best.rollSource, "preselected");
  assert.equal(plan.best.nextRoll.id, "framed_good");
  assert.equal(plan.best.targetHitChance, 1);
  assert.equal(plan.action, "pivot");
  assert.equal(plan.decisionReason, "target_fish");
});

test("does not fish for a later preselected target when no slot can reach that pivot in mv-hard-5", () => {
  // One Rough slot upgrades to Framed once, so the second Framed entry is out of reach despite two uses.
  const plan = planCreativePivot({
    save: steamSave({
      availableSketches: ["rough_junk"],
      multiverse: { currentUniverseId: "mv-hard-5", retiredSketchIds: [] },
      fundamentals: { swapperUses: 1 },
      preSelectedPivotSketches: { framed: ["art_istotle", "framed_good"] },
    }),
    sketches: baseCatalog(),
    targetId: "framed_good",
    nextMoveGoal: "target",
    activeSketches: [{ id: "rough_junk", winRate: 0 }],
  });

  assert.equal(plan.usesRemaining, 2);
  assert.equal(plan.best.nextRoll.id, "art_istotle");
  assert.equal(plan.best.targetInPool, false);
  assert.equal(plan.best.targetPivotNumber, null);
  assert.equal(plan.best.targetMultiUseChance, 0);
  assert.notEqual(plan.decisionReason, "target_fish");
});

test("counts random rolls after the preselected list runs out toward target odds", () => {
  // Two uses: the first Opus pivot gives Pool Opus B, the second rolls from Target Opus and Pool Opus A.
  const plan = planCreativePivot({
    save: steamSave({ preSelectedPivotSketches: { opus: ["pool_opus_b"] }, fundamentals: { swapperUses: 1 } }),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: fishingRows,
  });

  assert.equal(plan.best.rollSource, "preselected");
  assert.equal(plan.best.nextRoll.id, "pool_opus_b");
  assert.equal(plan.best.targetInPool, true);
  assert.equal(plan.best.targetHitChance, 0);
  assert.equal(plan.best.targetPivotNumber, null);
  assert.equal(plan.best.randomTailAttempts, 1);
  assert.equal(plan.best.randomTailPoolSize, 2);
  assert.equal(plan.best.targetAttempts, 2);
  assert.ok(Math.abs(plan.best.targetMultiUseChance - 0.5) < 1e-9);
  assert.equal(plan.action, "pivot");
  assert.equal(plan.decisionReason, "target_fish");

  const oneUse = planCreativePivot({
    save: steamSave({ preSelectedPivotSketches: { opus: ["pool_opus_b"] }, fundamentals: { swapperUses: 0 } }),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: fishingRows,
  });
  assert.equal(oneUse.best.targetInPool, false);
  assert.equal(oneUse.best.randomTailAttempts, 0);
});

function stubOutlook(byId) {
  const calls = [];
  return {
    calls,
    helperIds: ["helper_opus"],
    winsPerHelper: 25,
    evaluate(id, { excludeId = null } = {}) {
      calls.push(excludeId ? `${id} without ${excludeId}` : id);
      const entry = byId[excludeId ? `${id} without ${excludeId}` : id] ?? byId[id];
      return entry ? { purchases: [], trials: 128, ...entry } : null;
    },
  };
}

function outlookPlan(byId, preSelected = ["pool_opus_a"], { slotWinRate = 0, nextMoveGoal = "target" } = {}) {
  const farmOutlook = stubOutlook(byId);
  const plan = planCreativePivot({
    save: steamSave({ availableSketches: ["med_opus"], fundamentals: { swapperUses: 0 },
      preSelectedPivotSketches: { opus: preSelected } }),
    sketches: {
      ...baseCatalog(),
      regen_opus: { id: "regen_opus", name: "Regen Opus", rarity: "opus", stats: { maxHp: 120, attack: 10, attackSpeed: 1000, regen: 5 }, rewards: [] },
    },
    targetId: "target_opus",
    nextMoveGoal,
    activeSketches: [{ id: "med_opus", winRate: slotWinRate }],
    farmOutlook,
  });
  return { plan, farmOutlook };
}

test("keeps a slot that becomes beatable after farming the rest of the board", () => {
  const baseline = outlookPlan({});
  assert.equal(baseline.plan.action, "pivot");
  assert.ok(baseline.plan.best.replaceReasons.includes("0% win chance now"));

  const { plan } = outlookPlan({ med_opus: { winRate: 0, farmWinRate: 0.8 }, pool_opus_a: { winRate: 0.6, farmWinRate: 1 } });
  assert.equal(plan.action, "hold");
  assert.equal(plan.best.farmWinRate, 0.8);
  assert.ok(plan.best.keepReasons.includes("beatable after farming the board (80.0%)"));
  assert.ok(!plan.best.replaceReasons.some(reason => reason.includes("win chance")));
  assert.deepEqual(plan.farmOutlook, { helperCount: 1, helperNames: ["Helper Opus"], winsPerHelper: 25 });
});

test("does not count rewards from a known roll that stays too strong after farming the board", () => {
  const strong = outlookPlan({ med_opus: { winRate: 0, farmWinRate: 0 }, pool_opus_a: { winRate: 0, farmWinRate: 0.1 } });
  assert.equal(strong.plan.best.nextRoll.unbeatable, true);
  assert.equal(strong.plan.best.nextRoll.helpful, false);
  assert.equal(strong.plan.action, "hold");

  const reachable = outlookPlan({ med_opus: { winRate: 0, farmWinRate: 0 }, pool_opus_a: { winRate: 0.1, farmWinRate: 0.9 } });
  assert.equal(reachable.plan.action, "pivot");
  assert.equal(reachable.plan.best.nextRoll.helpful, true);
  assert.equal(reachable.plan.best.nextRoll.winRate, 0.1);
  assert.equal(reachable.plan.best.nextRoll.farmWinRate, 0.9);
  assert.ok(reachable.plan.best.replaceReasons.includes("low win chance (0.0% now, 0.0% after farming the board)"));
});

test("fishing for the target ignores how hard the target is to beat", () => {
  const { plan } = outlookPlan({ med_opus: { winRate: 0, farmWinRate: 0 }, target_opus: { winRate: 0, farmWinRate: 0 } }, ["target_opus"]);
  assert.equal(plan.best.nextRoll.unbeatable, false);
  assert.equal(plan.decisionReason, "target_fish");
});

test("skips the farm outlook for slots the current build already beats", () => {
  const farmOutlook = stubOutlook({});
  planCreativePivot({
    save: steamSave({ availableSketches: ["med_opus"], fundamentals: { swapperUses: 0 } }),
    sketches: baseCatalog(),
    targetId: "target_opus",
    nextMoveGoal: "target",
    activeSketches: [{ id: "med_opus", winRate: 0.9 }],
    farmOutlook,
  });
  assert.ok(!farmOutlook.calls.includes("med_opus"));
});

test("judges a known roll without the farm wins from the slot it replaces", () => {
  // Med Opus is beatable now and would feed the farm, but pivoting it removes those wins.
  const { plan, farmOutlook } = outlookPlan({
    "pool_opus_a without med_opus": { winRate: 0, farmWinRate: 0.1 },
    pool_opus_a: { winRate: 0, farmWinRate: 1 },
  }, ["pool_opus_a"], { slotWinRate: 0.9 });
  assert.ok(farmOutlook.calls.includes("pool_opus_a without med_opus"));
  assert.equal(plan.best.nextRoll.farmWinRate, 0.1);
  assert.equal(plan.best.nextRoll.unbeatable, true);
});

test("keeps meditation value from a known roll that is too strong to fight", () => {
  const { plan } = outlookPlan({ med_opus: { winRate: 0, farmWinRate: 0 }, regen_opus: { winRate: 0, farmWinRate: 0 } }, ["regen_opus"]);
  assert.equal(plan.best.nextRoll.unbeatable, true);
  assert.equal(plan.best.nextRoll.meditationHelpful, true);
  assert.equal(plan.best.nextRoll.helpful, true);
  assert.equal(plan.action, "pivot");
});

test("Auto Swapper takes the redraw's pre-selected pivots in catalog order", () => {
  const sketches = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map(id => [id, { id, name: id, rarity: "rough" }]));
  const state = {
    sketchSwapperUnlocked: true, fundamentals: { swapperUses: 0 }, sketchVictories: {},
    autoSwapperSketches: ["c", "a"], redrawBanishedSketchIds: ["e"],
    preSelectedPivotSketches: { rough: ["b", "e", "f", "g"] },
  };
  // One use goes to the first auto-swapper sketch in catalog order. On-board and banished entries are skipped.
  const one = projectAutoSwaps({ state, board: ["a", "b", "c"], sketches });
  assert.deepEqual(one.pivoted, [{ from: "a", to: "f" }]);
  assert.deepEqual(one.board, ["f", "b", "c"]);
  assert.deepEqual(one.swappedSketchIds, ["a"]);
  // Each further use takes the next entry. A sketch with a victory is never swapped.
  const two = { ...state, fundamentals: { swapperUses: 1 } };
  assert.deepEqual(projectAutoSwaps({ state: two, board: ["a", "b", "c"], sketches }).board, ["f", "b", "g"]);
  assert.deepEqual(projectAutoSwaps({ state: { ...two, sketchVictories: { a: 1 } }, board: ["a", "b", "c"], sketches }).pivoted,
    [{ from: "c", to: "f" }]);
  // Without a list entry the game draws at random: unknown unless a picker is given.
  const empty = { ...state, preSelectedPivotSketches: { rough: ["b"] } };
  assert.deepEqual(projectAutoSwaps({ state: empty, board: ["a", "b"], sketches }),
    { board: ["a", "b"], pivoted: [{ from: "a", to: null }], swappedSketchIds: ["a"], preselected: { rough: ["b"] } });
  const picked = projectAutoSwaps({ state: empty, board: ["a", "b"], sketches, pick: pool => pool.at(-1) });
  assert.deepEqual(picked.pivoted, [{ from: "a", to: "g" }]);
  // A board drawn later ignores the current list. Guaranteed sketches of the drawn board keep their slot.
  assert.deepEqual(projectAutoSwaps({ state, board: ["a"], sketches, preselected: null, pick: pool => pool[0] }).pivoted,
    [{ from: "a", to: "b" }]);
  assert.deepEqual(projectAutoSwaps({ state: { ...state, guaranteedSketchIds: ["a"] }, board: ["a", "c"], sketches }).pivoted,
    [{ from: "c", to: "b" }]);
  // The game swaps only sketches its lookahead has revealed.
  assert.deepEqual(projectAutoSwaps({ state, board: ["a", "b", "c"], sketches, revealed: () => new Set(["b", "c"]) }).pivoted,
    [{ from: "c", to: "f" }]);
  assert.deepEqual(projectAutoSwaps({ state, board: ["a", "c"], sketches, revealed: () => new Set() }).pivoted, []);
});

test("Auto Swapper projections carry consumed pivots forward and treat swaps after a random one as unknown", () => {
  const rough = id => [id, { id, name: id, rarity: "rough" }];
  const sketches = Object.fromEntries(["c", "a", "other", "b", "d", "e"].map(rough));
  const state = { sketchSwapperUnlocked: true, fundamentals: { swapperUses: 2 }, sketchVictories: {},
    autoSwapperSketches: ["a", "b", "d"], preSelectedPivotSketches: { rough: ["b", "c", "e"] } };
  // The lookahead shows only a at first. A later call goes on with what is left of the list.
  const first = projectAutoSwaps({ state, board: ["a", "other", "d"], sketches, revealed: () => new Set(["a"]) });
  assert.deepEqual(first.pivoted, [{ from: "a", to: "b" }]);
  assert.deepEqual(first.preselected, { rough: ["c", "e"] });
  const later = projectAutoSwaps({ state: { ...state, swappedSketchIds: first.swappedSketchIds }, board: first.board, sketches,
    preselected: first.preselected });
  assert.deepEqual(later.pivoted, [{ from: "b", to: "c" }, { from: "d", to: "e" }]);

  // A random replacement can be swapped again, so no later swap is known.
  const mixed = {
    a: { id: "a", rarity: "rough" }, b: { id: "b", rarity: "rough" },
    source: { id: "source", rarity: "opus" }, target: { id: "target", rarity: "opus" },
  };
  const unknown = projectAutoSwaps({ state: { sketchSwapperUnlocked: true, fundamentals: { swapperUses: 1 }, sketchVictories: {},
    autoSwapperSketches: ["a", "b", "source"], preSelectedPivotSketches: { opus: ["target"] } }, board: ["a", "source"], sketches: mixed });
  assert.deepEqual(unknown.pivoted, [{ from: "a", to: null }, { from: "source", to: null }]);
  assert.deepEqual(unknown.board, ["a", "source"]);
  const project = (swapperUses, autoSwapperSketches, board = ["a", "source"]) => projectAutoSwaps({ state: { sketchSwapperUnlocked: true,
    fundamentals: { swapperUses }, sketchVictories: {}, autoSwapperSketches, preSelectedPivotSketches: { opus: ["target"] } },
  board, sketches: mixed }).pivoted;
  // A random swap that spends the last use leaves the rest of the board as drawn.
  assert.deepEqual(project(0, ["a", "b", "source"]), [{ from: "a", to: null }]);
  // So does one whose possible replacements are not auto-swapper sketches.
  assert.deepEqual(project(1, ["a", "source"]), [{ from: "a", to: null }, { from: "source", to: "target" }]);
  // With nothing left to draw the game makes no swap and spends no use.
  assert.deepEqual(project(0, ["a", "source"], ["a", "b", "source"]), [{ from: "source", to: "target" }]);
});
