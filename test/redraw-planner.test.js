import test from "node:test";
import assert from "node:assert/strict";

import {
  analyzeTargetedRedrawLimits,
  buildTargetedRedrawCandidates,
  estimateFindNewSketchOdds,
  estimateRedrawOdds,
  evaluateCurrentRun,
  recommendTargetedRedrawSettings,
} from "../src/redraw-planner.js";

const sketches = {
  rough_a: { id: "rough_a", name: "Rough A", rarity: "rough", rewards: [{ statName: "attack", amount: 1 }] },
  rough_b: { id: "rough_b", name: "Rough B", rarity: "rough", rewards: [{ statName: "maxHp", amount: 1 }] },
  framed_a: { id: "framed_a", name: "Framed A", rarity: "framed", rewards: [{ statName: "regen", amount: 1 }] },
  opus_a: {
    id: "opus_a",
    name: "Opus A",
    rarity: "opus",
    currencyRewards: [{ name: "Graphite", amount: 100 }],
  },
  opus_b: {
    id: "opus_b",
    name: "Opus B",
    rarity: "opus",
    currencyRewards: [{ name: "Wax", amount: 100 }],
  },
  duct: { id: "duct", name: "Duct-Taped Banana", rarity: "masterpiece" },
  rose: { id: "rose", name: "Rose Window", rarity: "masterpiece" },
  transcendent_paragon: { id: "transcendent_paragon", name: "Transcendent Paragon", rarity: "opus" },
  false_paragon: { id: "false_paragon", name: "The False Paragon (*)", rarity: "masterpiece" },
};

test("estimateRedrawOdds estimates target chance while enforcing rarity minimums", () => {
  const result = estimateRedrawOdds({
    sketches,
    targetIds: ["duct"],
    minimums: { rough: 2, framed: 1, opus: 1, masterpiece: 1 },
    trials: 400,
    seed: "rarity-minimums",
  });

  assert.equal(result.totalSlots, 5);
  assert.equal(result.probabilities.rarityMinimums, 1);
  assert.ok(result.probabilities.anyTarget > 0.3);
  assert.ok(result.probabilities.anyTarget < 0.7);
  assert.equal(result.averageCountsByRarity.rough, 2);
  assert.equal(result.averageCountsByRarity.masterpiece, 1);
});

test("estimateRedrawOdds excludes star masterpieces unless explicitly allowed", () => {
  const excluded = estimateRedrawOdds({
    sketches,
    targetIds: ["false_paragon"],
    minimums: { masterpiece: 1 },
    trials: 200,
    seed: "star-excluded",
  });
  const included = estimateRedrawOdds({
    sketches,
    targetIds: ["false_paragon"],
    minimums: { masterpiece: 1 },
    includeStarMasterpieces: true,
    starMasterpieceWeight: 0.01,
    trials: 2000,
    seed: "star-included",
  });

  assert.equal(excluded.probabilities.anyTarget, 0);
  assert.equal(excluded.excludedTargets[0].id, "false_paragon");
  assert.ok(included.probabilities.anyTarget > 0);
  assert.ok(included.probabilities.anyTarget < 0.05);
});

test("Targeted Redraw rejects Find New Sketches weighting", () => {
  const state = { sketchVictories: { duct: 3, rose: 0 } };

  assert.throws(() => estimateRedrawOdds({
    sketches,
    state,
    targetIds: ["rose"],
    minimums: { masterpiece: 1 },
    searchNew: true,
    searchNewMultiplier: 5,
  }), /Find New Sketches is a separate mode/);
});

test("repeated requested targets count once per redraw and once in the run summary", () => {
  const input = { sketches, targetIds: ["duct", "duct"], state: { availableSketches: ["duct"] },
    guaranteedIds: ["duct"], totalSlots: 1, trials: 4 };
  const result = estimateRedrawOdds(input);
  assert.deepEqual(result.targetHits, { duct: 4 });
  assert.deepEqual(result.targetRates, { duct: 1 });
  assert.equal(result.probabilities.anyTarget, 1);
  assert.deepEqual(evaluateCurrentRun(input).presentTargets, ["duct"]);
  assert.deepEqual(recommendTargetedRedrawSettings(input).targetIds, ["duct"]);
});

test("estimateFindNewSketchOdds models Find New Sketches as a separate mode", () => {
  const result = estimateFindNewSketchOdds({
    sketches,
    state: { sketchVictories: { rough_a: 1, framed_a: 1, opus_a: 1, duct: 1 } },
    totalSlots: 3,
    maxRedraws: 100,
    trials: 300,
    seed: "find-new",
  });

  assert.equal(result.mode, "find_new_sketches");
  assert.ok(result.probabilities.singleRedrawNewSketch > 0);
  assert.ok(result.probabilities.withinMaxRedraws >= result.probabilities.singleRedrawNewSketch);
  assert.ok(result.averageRedrawsToNew >= 1);
  assert.ok(result.newSketchPool.byRarity.opus > 0);
});

test("Find New Sketches uses the Steam glossary even for a sketch with no victories", () => {
  const options = {
    sketches: { rough_a: sketches.rough_a },
    totalSlots: 1,
    maxRedraws: 2,
    trials: 5,
  };
  const seen = estimateFindNewSketchOdds({
    ...options,
    state: { glossaryUnlocks: ["rough_a"], sketchVictories: { rough_a: 0 } },
  });
  const unseen = estimateFindNewSketchOdds({
    ...options,
    state: { glossaryUnlocks: [], glossarySketchIds: ["rough_a"], sketchVictories: { rough_a: 1 } },
  });
  assert.equal(seen.newSketchPool.total, 0);
  assert.equal(seen.probabilities.singleRedrawNewSketch, 0);
  assert.equal(unseen.newSketchPool.total, 1);
  assert.equal(unseen.probabilities.singleRedrawNewSketch, 1);
});

test("Targeted Redraw rolls each sketch using the web save's rarity chance and glossary order", () => {
  const estimate = estimateRedrawOdds({
    sketches: { rough_a: sketches.rough_a, rough_b: sketches.rough_b, duct: sketches.duct },
    state: {
      fundamentals: { roughRarity: 50, masterpieceRarity: 0 },
      rarityChances: { rough: 100, masterpiece: 100 },
      glossaryUnlocks: [],
    },
    targetIds: ["rough_a", "rough_b", "duct"],
    trials: 4000,
    seed: "web-rarity-per-sketch",
  });

  assert.ok(Math.abs(estimate.targetRates.rough_a - 0.5) < 0.03);
  assert.ok(Math.abs(estimate.targetRates.rough_b - 0.5 / 1.1) < 0.03);
  assert.equal(estimate.targetRates.duct, 0);
  assert.ok(Math.abs(estimate.probabilities.anyTarget - (1 - 0.5 * (1 - 0.5 / 1.1))) < 0.03);
});

test("Find New Sketches respects effective Steam rarity chances and a caller's weight override", () => {
  const options = {
    sketches: { rough_a: sketches.rough_a, duct: sketches.duct },
    state: {
      saveProfile: "steam",
      fundamentals: { roughRarity: 0, masterpieceRarity: 100 },
      rarityChances: { rough: 100, masterpiece: 0 },
      glossaryUnlocks: ["rough_a"],
    },
    totalSlots: 1,
    maxRedraws: 2,
    trials: 20,
  };
  const estimated = estimateFindNewSketchOdds(options);
  const overridden = estimateFindNewSketchOdds({ ...options, rarityWeights: { masterpiece: 1 } });
  const targeted = estimateRedrawOdds({ ...options, targetIds: ["duct"], rarityWeights: { masterpiece: 1 } });

  assert.equal(estimated.probabilities.withinMaxRedraws, 0);
  assert.equal(overridden.probabilities.singleRedrawNewSketch, 1);
  assert.equal(targeted.targetRates.duct, 1);
});

test("Steam Exploratory Exclusion counts exactly the selected rarity", () => {
  const options = {
    sketches: { rough_a: sketches.rough_a, opus_a: sketches.opus_a, duct: sketches.duct },
    state: {
      saveProfile: "steam",
      selectedExploratoryRarity: "opus",
      fundamentals: { exploratoryExclusion: 1, roughRarity: 100, opusRarity: 100, masterpieceRarity: 100 },
      rarityChances: { rough: 100, opus: 100, masterpiece: 100 },
      glossaryUnlocks: ["opus_a"],
    },
    trials: 10,
    maxRedraws: 2,
  };
  const known = estimateFindNewSketchOdds(options);
  assert.equal(known.exactRarity, "opus");
  assert.equal(known.newSketchPool.total, 0);
  assert.equal(known.probabilities.withinMaxRedraws, 0);

  const unknown = estimateFindNewSketchOdds({ ...options, state: { ...options.state, glossaryUnlocks: [] } });
  assert.equal(unknown.newSketchPool.total, 1);
  assert.equal(unknown.newSketchPool.byRarity.opus, 1);
  assert.equal(unknown.probabilities.singleRedrawNewSketch, 1);

  const unfiltered = estimateFindNewSketchOdds({
    ...options,
    state: { ...options.state, fundamentals: { ...options.state.fundamentals, exploratoryExclusion: 0 } },
  });
  assert.equal(unfiltered.exactRarity, null);
  assert.equal(unfiltered.probabilities.singleRedrawNewSketch, 1);
});

test("Steam Exploratory Exclusion falls back to an enabled rarity and can select Scrap", () => {
  const state = {
    saveProfile: "steam",
    selectedExploratoryRarity: "opus",
    multiverse: { currentUniverseId: "mv-easy-3" },
    fundamentals: { exploratoryExclusion: 1, roughRarity: 100, opusRarity: 100 },
    rarityChances: { rough: 100, opus: 100 },
    glossaryUnlocks: ["rough_a", "rough_b"],
  };
  const options = {
    sketches: { ...sketches, scrap_a: { id: "scrap_a", rarity: "scrap" } },
    trials: 2000,
    maxRedraws: 2,
    seed: "scrap-selection",
  };
  const fallback = estimateFindNewSketchOdds({ ...options, state });
  assert.equal(fallback.exactRarity, "rough");
  assert.equal(fallback.poolSummary.byRarity.opus, 0);
  assert.equal(fallback.probabilities.withinMaxRedraws, 0);

  const scrap = estimateFindNewSketchOdds({ ...options, state: { ...state, selectedExploratoryRarity: "scrap" } });
  assert.equal(scrap.exactRarity, "scrap");
  assert.equal(scrap.newSketchPool.total, 1);
  assert.equal(scrap.newSketchPool.byRarity.scrap, 1);
  assert.ok(Math.abs(scrap.probabilities.singleRedrawNewSketch - 0.75) < 0.04);

  const scrapFallback = estimateFindNewSketchOdds({
    ...options,
    state: { ...state, fundamentals: { ...state.fundamentals, roughRarity: 0 } },
  });
  assert.equal(scrapFallback.exactRarity, "scrap");

  const unavailableScrap = estimateFindNewSketchOdds({
    ...options,
    state: { ...state, selectedExploratoryRarity: "scrap", multiverse: { currentUniverseId: "mv-easy-1" } },
  });
  assert.equal(unavailableScrap.exactRarity, "rough");
  assert.equal(unavailableScrap.newSketchPool.total, 0);
});

test("Steam Targeted Redraw blocks unavailable rarities, including explicit guarantees and weight overrides", () => {
  const state = {
    saveProfile: "steam",
    multiverse: { currentUniverseId: "mv-easy-1" },
    targetedRedrawMins: { opus: 1 },
    rarityChances: { rough: 100, opus: 100 },
  };
  const options = { sketches, state, minimums: { opus: 1 }, targetIds: ["opus_a"], trials: 10 };
  const result = estimateRedrawOdds({ ...options, guaranteedIds: ["opus_a"], rarityWeights: { opus: 1 } });
  assert.equal(result.poolSummary.byRarity.opus, 0);
  assert.equal(result.targetRates.opus_a, 0);
  assert.equal(result.probabilities.rarityMinimums, 0);
  assert.equal(result.targetedRedraw.minimumChance, 0);
  assert.equal(result.targetedRedraw.rarityChances.opus, 0);
  assert.deepEqual(result.excludedTargets, [{ id: "opus_a", reason: "universe_rarity_disabled" }]);
  assert.deepEqual(result.targetedRedraw.infeasibleReasons.map(({ code }) => code), [
    "targeted_redraw_guarantee_unavailable", "targeted_redraw_insufficient_pool",
  ]);

  const ranking = recommendTargetedRedrawSettings(options);
  assert.deepEqual(ranking.blockedCandidates.map(({ name }) => name), ["save_current"]);
  assert.equal(ranking.recommendations[0].name, "rough_minimum");
  assert.equal(ranking.recommendations[0].targetProbability, 0);
});

test("Steam Targeted Redraw cannot force a zero-chance rarity unless manually guaranteed", () => {
  const options = {
    sketches,
    state: { saveProfile: "steam", rarityChances: { opus: 0 } },
    minimums: { opus: 1 },
    targetIds: ["opus_a"],
    totalSlots: 1,
    trials: 10,
  };
  assert.equal(estimateRedrawOdds(options).probabilities.rarityMinimums, 0);
  assert.equal(estimateRedrawOdds({ ...options, guaranteedIds: ["opus_a"] }).targetRates.opus_a, 1);
});

test("Steam planners keep retired drawings off upcoming boards and ignore the previous board size", () => {
  const retired = "fountain_pen_duelist";
  const drafts = { [retired]: { id: retired, rarity: "rough" }, rough_a: sketches.rough_a, rough_b: sketches.rough_b };
  const state = {
    saveProfile: "steam",
    redrawCount: 20,
    fundamentals: { roughRarity: 100 },
    glossaryUnlocks: [retired, "rough_b"],
    runTotalSketchCountsByRarity: { rough: 1 },
    multiverse: { currentUniverseId: "mv-brutal-1", retiredSketchIds: { 0: retired } },
  };
  const options = { sketches: drafts, state, targetIds: [retired, "rough_a", "rough_b"], trials: 10 };
  const estimate = estimateRedrawOdds(options);
  assert.equal(estimate.boardModel, "steam");
  assert.deepEqual(estimate.targetRates, { [retired]: 0, rough_a: 1, rough_b: 1 });
  assert.deepEqual(estimate.excludedTargets, [{ id: retired, reason: "retired_sketch" }]);
  assert.equal(estimate.averageCountsByRarity.rough, 2);
  const find = estimateFindNewSketchOdds({ ...options, state: { ...state, glossaryUnlocks: ["rough_b"] } });
  assert.equal(find.boardModel, "steam");
  assert.equal(find.probabilities.singleRedrawNewSketch, 1);
  assert.equal(find.newSketchPool.total, 1);
  const override = estimateRedrawOdds({ ...options, totalSlots: 1, guaranteedIds: [retired] });
  assert.equal(override.boardModel, undefined);
  assert.equal(override.targetRates[retired], 0);
  assert.equal(override.averageCountsByRarity.rough, 1);
});

test("Steam Targeted Redraw estimates target probability on accepted boards and shares its feasibility rules", () => {
  const options = {
    sketches: { rough_a: sketches.rough_a, framed_a: sketches.framed_a },
    state: {
      saveProfile: "steam",
      rarityChances: { rough: 50, framed: 50 },
      fundamentals: { targetedRedrawMinChance: 0.3 },
      availableSketchCountsByRarity: { rough: 1 },
    },
    targetIds: ["rough_a", "framed_a"],
    trials: 4000,
    seed: "steam-accepted-boards",
  };
  const minimums = { rough: 1 };
  const estimate = estimateRedrawOdds({ ...options, state: { ...options.state, targetedRedrawMins: "1/0/0/0" } });
  assert.equal(estimate.probabilities.rarityMinimums, 0.5);
  assert.ok(Math.abs(estimate.acceptedDraws / options.trials - 0.5) < 0.03);
  assert.equal(estimate.targetHits.rough_a, estimate.acceptedDraws);
  assert.equal(estimate.targetRates.rough_a, 1);
  assert.ok(Math.abs(estimate.targetRates.framed_a - 0.5) < 0.04);
  assert.deepEqual(analyzeTargetedRedrawLimits({ ...options, minimums }), estimate.targetedRedraw);
  const twoRarities = { rough: 1, framed: 1 };
  const restricted = estimateRedrawOdds({ ...options, minimums: twoRarities });
  assert.equal(restricted.probabilities.rarityMinimums, 0.25);
  assert.equal(restricted.targetedRedraw.validMinimumChance, false);
  assert.deepEqual(restricted.targetedRedraw.infeasibleReasons, []);
  const ranking = recommendTargetedRedrawSettings({ ...options, candidates: [
    { name: "accepted", minimums },
    { name: "below_threshold", minimums: twoRarities },
    { name: "impossible", minimums: { rough: 2 } },
  ] });
  assert.deepEqual(ranking.recommendations.map(({ name }) => name), ["accepted"]);
  assert.deepEqual(ranking.blockedCandidates.map(({ tradeoff }) => tradeoff), ["below_minimum_chance", "infeasible"]);
});

test("Steam planners share discovery bonuses and ignore generated progression guarantees", () => {
  const id = "fountain_pen_duelist";
  const options = {
    sketches: { [id]: { id, rarity: "rough" }, rough_a: sketches.rough_a },
    state: {
      saveProfile: "steam",
      redrawCount: 1,
      fundamentals: { roughRarity: 4 },
      glossaryUnlocks: ["rough_a"],
      guaranteedSketchIds: ["rough_a"],
      sketchGuaranteeSources: { rough_a: "progression" },
    },
    targetIds: [id, "rough_a"],
    trials: 1000,
  };
  const estimate = estimateRedrawOdds(options);
  assert.equal(estimate.targetRates[id], 1);
  assert.ok(Math.abs(estimate.targetRates.rough_a - 0.04) < 0.025);
  assert.equal(estimateFindNewSketchOdds(options).probabilities.singleRedrawNewSketch, 1);
});

test("Steam separates the game's minimum-chance gate from observed board acceptance", () => {
  const options = {
    sketches: { rough_a: sketches.rough_a, rough_b: sketches.rough_b },
    state: {
      saveProfile: "steam",
      rarityChances: { rough: 0.001 },
      fundamentals: { targetedRedrawMinChance: 0.000001 },
      glossaryUnlocks: ["rough_b"],
      multiverse: { retiredSketchIds: ["rough_b"] },
    },
    minimums: { rough: 1 },
    targetIds: ["rough_a"],
    trials: 1,
    seed: "zero-accepted-draws",
  };
  const estimate = estimateRedrawOdds(options);
  assert.equal(estimate.targetedRedraw.minimumChance, 0.00002);
  assert.equal(estimate.targetedRedraw.enabled, true);
  assert.equal(estimate.probabilities.rarityMinimums, 0.00001);
  assert.equal(estimate.acceptedDraws, 0);
  assert.equal(estimate.probabilities.anyTarget, null);
  assert.equal(estimate.targetRates.rough_a, null);
  const ranking = recommendTargetedRedrawSettings({ ...options, candidates: [{ minimums: options.minimums }] });
  assert.deepEqual(ranking.recommendations, []);
  assert.equal(ranking.blockedCandidates[0].tradeoff, "no_accepted_draws");
  assert.equal(ranking.blockedCandidates[0].score, null);
});

test("Steam Targeted Redraw accepts a saved Scrap minimum in a universe with Scrap rolls", () => {
  const state = {
    saveProfile: "steam",
    rarityChances: { scrap: 75 },
    multiverse: { currentUniverseId: "mv-easy-3" },
    targetedRedrawMins: { scrap: 1 },
  };
  const id = "scrap_a";
  const result = estimateRedrawOdds({ sketches: { [id]: { id, rarity: "scrap" } }, state, targetIds: [id], trials: 100 });
  assert.equal(result.minimums.scrap, 1);
  assert.equal(result.probabilities.rarityMinimums, 0.75);
  assert.equal(result.targetedRedraw.minimumChance, 0.75);
  assert.equal(result.targetRates[id], 1);
});

test("Targeted Redraw respects the slot limit when guarantees or minimums overfill a draw", () => {
  const guaranteeOverflow = estimateRedrawOdds({
    sketches,
    totalSlots: 1,
    guaranteedIds: ["rough_a", "duct"],
    targetIds: ["duct"],
    trials: 5,
  });
  const minimumOverflow = estimateRedrawOdds({
    sketches,
    totalSlots: 2,
    minimums: { rough: 2, opus: 1 },
    trials: 5,
  });

  assert.equal(guaranteeOverflow.targetRates.duct, 0);
  assert.equal(guaranteeOverflow.averageCountsByRarity.rough, 1);
  assert.equal(guaranteeOverflow.averageCountsByRarity.masterpiece, 0);
  assert.equal(minimumOverflow.averageCountsByRarity.opus, 0);
  assert.equal(minimumOverflow.probabilities.rarityMinimums, 0);
  assert.equal(minimumOverflow.targetedRedraw.enabled, false);
});

test("estimateRedrawOdds supports paragon weighting and Unscrambled Guarantee", () => {
  const weighted = estimateRedrawOdds({
    sketches,
    targetIds: ["transcendent_paragon"],
    minimums: { opus: 1 },
    paragonWeightMultiplier: 0.01,
    trials: 1000,
    seed: "paragon-weighted",
  });
  const guaranteed = estimateRedrawOdds({
    sketches,
    targetIds: ["transcendent_paragon"],
    minimums: { opus: 1 },
    unscrambledGuaranteeIds: ["transcendent_paragon"],
    paragonWeightMultiplier: 0.01,
    trials: 100,
    seed: "paragon-guaranteed",
  });

  assert.ok(weighted.targetRates.transcendent_paragon < 0.1);
  assert.equal(guaranteed.targetRates.transcendent_paragon, 1);
});

test("estimateRedrawOdds infers Targeted Redraw total slots and forced guarantees from save state", () => {
  const state = {
    runTotalSketchCountsByRarity: { scrap: 71, rough: 44, framed: 15, opus: 8, masterpiece: 1 },
    targetedRedrawMins: { rough: 38, framed: 15, opus: 7, masterpiece: 1 },
    guaranteedSketchSelections: {
      rough: ["rough_a"],
      framed: ["framed_a"],
      opus: ["opus_a"],
      masterpiece: [],
    },
    guaranteedSketchIds: ["rough_a", "framed_a", "opus_a"],
    fundamentals: {
      roughRarity: 75,
      framedRarity: 33.3333,
      opusRarity: 12.1,
      masterpieceRarity: 2,
      roughSketches: 1,
      framedSketches: 1,
      opusSketches: 1,
      masterpieceSketches: 0,
      targetedRedrawMinChance: 0.05,
    },
  };

  const result = estimateRedrawOdds({
    sketches,
    state,
    targetIds: ["opus_a"],
    minimums: state.targetedRedrawMins,
    trials: 50,
    seed: "save-slots",
  });

  assert.equal(result.totalSlots, 68);
  assert.equal(result.targetRates.opus_a, 1);
  assert.equal(result.targetedRedraw.minimumChanceThreshold, 0.05);
});

test("analyzeTargetedRedrawLimits reads save minima, capacities and game minimum chance", () => {
  const state = {
    targetedRedrawMins: { rough: 38, framed: 15, opus: 7, masterpiece: 1 },
    runTotalSketchCountsByRarity: { scrap: 71, rough: 44, framed: 15, opus: 8, masterpiece: 1 },
    guaranteedSketchSelections: {
      rough: Array.from({ length: 12 }, (_, index) => `rough_${index}`),
      framed: Array.from({ length: 10 }, (_, index) => `framed_${index}`),
      opus: Array.from({ length: 4 }, (_, index) => `opus_${index}`),
      masterpiece: [],
    },
    skillLevels: {
      "rarity-rough-q": 10,
      "rarity-rough-q-2": 2,
      "rarity-framed-q": 10,
      "rarity-opus-q": 4,
    },
    fundamentals: {
      roughRarity: 75,
      framedRarity: 33.3333,
      opusRarity: 12.1,
      masterpieceRarity: 2,
      targetedRedrawMinChance: 0.05,
      paragonSlots: 3,
      roughUnscrambledGuarantee: 0,
      framedUnscrambledGuarantee: 0,
      opusUnscrambledGuarantee: 0,
      masterpieceUnscrambledGuarantee: 0,
    },
  };

  const limits = analyzeTargetedRedrawLimits({ sketches, state });

  assert.deepEqual(limits.currentMinimums, { rough: 38, framed: 15, opus: 7, masterpiece: 1 });
  assert.equal(limits.totalSlots, 68);
  assert.deepEqual(limits.guaranteeCapacity, { rough: 12, framed: 10, opus: 4, masterpiece: 0 });
  assert.deepEqual(limits.selectedCounts, { rough: 12, framed: 10, opus: 4, masterpiece: 0 });
  assert.equal(limits.minimumChanceThreshold, 0.05);
  assert.ok(limits.minimumChance >= 0);
  assert.ok(limits.minimumChance <= 1);
});

test("analyzeTargetedRedrawLimits accounts for paragon and unscrambled guarantee slot costs", () => {
  const guaranteeSketches = {
    old_opus: { id: "old_opus", name: "Old Opus", rarity: "opus" },
    new_opus: { id: "new_opus", name: "New Opus", rarity: "opus" },
    awakened_paragon: { id: "awakened_paragon", name: "Awakened Paragon", rarity: "opus" },
  };
  const limits = analyzeTargetedRedrawLimits({
    sketches: guaranteeSketches,
    state: {
      glossaryUnlocks: ["old_opus"],
      unscrambledGlossaryItems: ["new_opus"],
      guaranteedSketchSelections: {
        rough: [],
        framed: [],
        opus: ["old_opus", "new_opus", "awakened_paragon"],
        masterpiece: [],
      },
      fundamentals: {
        opusSketches: 6,
        paragonSlots: 3,
        opusUnscrambledGuarantee: 1,
        targetedRedrawMinChance: 0.05,
      },
    },
  });

  assert.equal(limits.usedGuaranteeSlots.opus, 6);
  assert.deepEqual(limits.guaranteeSlotDetails.opus.map((item) => item.cost), [1, 2, 3]);
});

test("buildTargetedRedrawCandidates uses save-aware current minima and farm variants", () => {
  const candidates = buildTargetedRedrawCandidates({
    state: {
      targetedRedrawMins: { rough: 38, framed: 15, opus: 7, masterpiece: 1 },
      runTotalSketchCountsByRarity: { scrap: 71, rough: 44, framed: 15, opus: 8, masterpiece: 1 },
    },
  });
  const names = candidates.map((item) => item.name);

  assert.ok(names.includes("save_current"));
  assert.ok(candidates.some((item) => item.name.includes("farm")));
  assert.ok(candidates.every((item) => item.totalSlots === 68));
});

test("recommendTargetedRedrawSettings ranks target and farm tradeoffs", () => {
  const result = recommendTargetedRedrawSettings({
    sketches,
    targetIds: ["duct"],
    candidates: [
      { name: "farm", minimums: { rough: 2, framed: 1, opus: 2, masterpiece: 0 } },
      { name: "target", minimums: { rough: 2, framed: 1, opus: 1, masterpiece: 1 } },
    ],
    trials: 300,
    seed: "recommend-target",
  });

  assert.equal(result.recommendations[0].name, "target");
  assert.ok(result.recommendations[0].targetProbability > 0);
  assert.equal(result.recommendations[1].targetProbability, 0);
  assert.ok(result.recommendations[1].farmScore > result.recommendations[0].farmScore);
});

test("generated redraw candidates can roll beyond saved minima when the save has no previous slot count", () => {
  const state = { targetedRedrawMins: { rough: 1 }, rarityChances: { rough: 100, masterpiece: 100 } };
  const result = recommendTargetedRedrawSettings({ state, sketches, targetIds: ["duct"], trials: 5 });
  const current = result.recommendations.find(({ name }) => name === "save_current");
  assert.ok(current.estimate.totalSlots > 1);
  assert.equal(current.targetProbability, 1);
});

test("Targeted Redraw excludes infeasible candidates from the ranking", () => {
  const candidates = [
    { name: "slots", totalSlots: 1, minimums: { rough: 1 } },
    { name: "pool", totalSlots: 3, minimums: { framed: 2 } },
    { name: "valid", totalSlots: 1, minimums: { opus: 1 } },
  ];
  const options = { sketches, candidates, trials: 5, guaranteedIds: ["opus_a"] };
  const ranked = recommendTargetedRedrawSettings(options);
  assert.deepEqual(ranked.recommendations.map(({ name }) => name), ["valid"]);
  assert.deepEqual(ranked.blockedCandidates.map(({ name, score, tradeoff }) => [name, score, tradeoff]), [
    ["slots", null, "infeasible"],
    ["pool", null, "infeasible"],
  ]);
  assert.deepEqual(ranked.blockedCandidates.map(({ estimate }) => estimate.targetedRedraw.infeasibleReasons[0].code), [
    "targeted_redraw_insufficient_slots",
    "targeted_redraw_insufficient_pool",
  ]);

  const unavailable = recommendTargetedRedrawSettings({ ...options, unscrambledGuaranteeIds: ["false_paragon"] });
  assert.deepEqual(unavailable.recommendations, []);
  assert.equal(unavailable.blockedCandidates.length, candidates.length);
  assert.ok(unavailable.blockedCandidates.every(({ estimate }) => estimate.targetedRedraw.infeasibleReasons
    .some(({ code }) => code === "targeted_redraw_guarantee_unavailable")));

  const overCapacity = recommendTargetedRedrawSettings({
    ...options,
    state: { fundamentals: { opusSketches: 0 } },
  });
  assert.deepEqual(overCapacity.recommendations, []);
  assert.ok(overCapacity.blockedCandidates.every(({ estimate }) => estimate.targetedRedraw.infeasibleReasons
    .some(({ code }) => code === "targeted_redraw_guarantee_capacity_exceeded")));
});

test("evaluateCurrentRun returns keep/redraw decisions from active save sketches", () => {
  const keep = evaluateCurrentRun({
    sketches,
    state: { availableSketches: ["rough_a", "opus_a", "duct"] },
    targetIds: ["duct"],
    minimums: { rough: 1, opus: 1, masterpiece: 1 },
  });
  const redraw = evaluateCurrentRun({
    sketches,
    state: { availableSketches: ["rough_a", "opus_a", "rose"] },
    targetIds: ["duct"],
    minimums: { rough: 1, opus: 2, masterpiece: 1 },
  });

  assert.equal(keep.decision, "keep");
  assert.ok(keep.reasons.includes("target_present"));
  assert.equal(redraw.decision, "redraw");
  assert.ok(redraw.reasons.includes("missing_target"));
  assert.ok(redraw.reasons.includes("minimums_not_met"));
});

test("keep_farm uses available rewards and distinguishes an exhausted or hidden target", () => {
  const options = { sketches, state: { availableSketches: ["opus_a", "duct", "rose"],
    sketchVictories: { duct: 250 }, hiddenSketches: ["rose"] }, targetIds: ["duct", "rose"], minimums: { opus: 1 } };
  const farm = evaluateCurrentRun(options);
  assert.equal(farm.decision, "keep_farm");
  assert.deepEqual(farm.presentTargets, ["duct", "rose"]);
  assert.deepEqual(farm.eligibleTargets, []);
  assert.deepEqual(farm.missingTargets, []);
  assert.ok(farm.reasons.includes("target_hidden_or_completed"));
  assert.equal(farm.farmScore, 2.2);
  assert.equal(evaluateCurrentRun({ ...options, farmKeepThreshold: 3 }).decision, "redraw");
  assert.equal(evaluateCurrentRun({ ...options, farmKeepThreshold: 0 }).decision, "redraw");
  assert.equal(evaluateCurrentRun({ ...options, state: { ...options.state, hiddenSketches: ["rose", "opus_a"] } }).decision, "redraw");
});

test("Find New Sketches advances the discovery threshold after a failed Steam redraw", () => {
  const id = "fountain_pen_duelist";
  const state = { saveProfile: "steam", redrawCount: 0, rarityChances: { rough: 0 },
    fundamentals: { roughRarity: 4 }, glossaryUnlocks: [] };
  const options = { state, sketches: { [id]: { id, rarity: "rough" } }, trials: 20 };
  const firstOnly = estimateFindNewSketchOdds({ ...options, maxRedraws: 1 });
  assert.equal(firstOnly.probabilities.withinMaxRedraws, 0);
  const retries = estimateFindNewSketchOdds({ ...options, maxRedraws: 2 });
  assert.equal(retries.newSketchPool.total, 1);
  assert.equal(retries.poolSummary.byRarity.rough, 1);
  assert.equal(retries.probabilities.singleRedrawNewSketch, 0);
  assert.equal(retries.probabilities.withinMaxRedraws, 1);
  assert.equal(retries.averageRedrawsToNew, 2);
  assert.equal(state.redrawCount, 0);
});
