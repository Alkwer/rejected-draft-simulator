import test from "node:test";
import assert from "node:assert/strict";
import { estimateRedrawOdds } from "../src/redraw-planner.js";
import { simulateRoute } from "../src/route.js";

import {
  createTargetOptions,
  createWebAnalysis,
  createWebLongFarmPlan,
  summarizeGameBundle,
  createBoardRoster,
} from "../src/web-core.js";

test("dashboard strategy rejects invalid goals before publishing any combat result", () => {
  const strategyOptions = {
    goalCurrency: "Photon=oops,Gold=200", goalQuintessence: "bad",
    strategyProfile: "unknown-profile", strategyMode: "unknown-mode",
  };
  assert.throws(() => createWebAnalysis({ save: { state: {} }, strategyOptions }, () => {
    assert.fail("Published combat before validating strategy inputs");
  }), { status: 400, message: /Photon=oops.*bad.*unknown-profile.*unknown-mode/ });
  assert.equal(strategyOptions.goalCurrency, "Photon=oops,Gold=200");
});

test("changing only the forecast target preserves the board sample, horizon and farm choice", () => {
  const sketch = (id, hp, amount) => ({ id, name: id, rarity: "rough",
    stats: { maxHp: hp, attack: 0, attackSpeed: 10000 }, rewards: [],
    currencyRewards: amount ? [{ name: "Graphite", amount }] : [], immunities: [], vulnerability: null });
  const board = { cheap: sketch("cheap", 5, 0), rich: sketch("rich", 5, 100),
    slow: sketch("slow", 1500, 10000), medium: { ...sketch("medium", 1100, 0), rarity: "opus" },
    duct_taped_banana: sketch("duct_taped_banana", 1100, 0) };
  const playerStats = { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 };
  const state = { playerStats, availableSketches: Object.keys(board), currencies: { Graphite: 0 },
    fundamentals: { maxVictories: 2 }, sketchRunVictories: {}, sketchVictories: {} };
  const analyze = (targetId, options = {}) => createWebAnalysis({ targetId, save: { meta: { profile: "steam" }, version: 87, state },
    sketches: board, trials: 120, maxSeconds: 60, seed: "fixed", nextMoveGoal: "board", includeRedrawFarmPlan: false, ...options });
  const fast = analyze("cheap");
  const slow = analyze("slow");
  assert.ok(slow.result.timeLimit.extended);
  assert.deepEqual(fast.activeSketches, slow.activeSketches);
  assert.deepEqual(fast.recommendation, slow.recommendation);
  assert.equal(fast.recommendation.targetId, "rich");
  assert.equal(fast.buildComparison[0].targetId, fast.recommendation.targetId);
  assert.ok(fast.activeSketches.every(row => row.trials === fast.performance.auxiliaryTrials));
  assert.equal(slow.comparisonMaxSeconds, 60);
  assert.deepEqual(slow.targetComparisons, fast.targetComparisons);
  assert.deepEqual(slow.targetComparisons.map(row => [row.winRate, row.p90Seconds]), [[0, 60], [0, 60]]);
  const refinement = { trials: 500, refineBoard: true };
  const refined = analyze("slow", refinement);
  assert.ok(refined.activeSketches.every(row => row.trials === 500));
  assert.deepEqual(refined.activeSketches, analyze("cheap", refinement).activeSketches);
});

const sketches = {
  farm_a: {
    id: "farm_a",
    name: "Farm A",
    rarity: "opus",
    stats: { maxHp: 10, attack: 0, attackSpeed: 10000 },
    rewards: [{ statName: "attack", amount: 1000 }],
    currencyRewards: [{ name: "Graphite", amount: 100 }],
    immunities: [],
    vulnerability: null,
  },
  duct_taped_banana: {
    id: "duct_taped_banana",
    name: "Duct-Taped Banana",
    rarity: "masterpiece",
    stats: { maxHp: 100, attack: 0, attackSpeed: 10000 },
    rewards: [],
    immunities: [],
    vulnerability: null,
  },
  rose_window: {
    id: "rose_window",
    name: "Rose Window",
    rarity: "masterpiece",
    stats: { maxHp: 5000, attack: 0, attackSpeed: 10000, regen: 1000 },
    rewards: [],
    immunities: [],
    vulnerability: null,
  },
  mobius_strip: {
    id: "mobius_strip",
    name: "Mobius Strip",
    rarity: "masterpiece",
    stats: { maxHp: 10, attack: 0, attackSpeed: 10000 },
    rewards: [],
    immunities: [],
    vulnerability: null,
  },
};

function encodeSave(state) {
  return Buffer.from(JSON.stringify({ version: 52, state }), "utf8").toString("base64");
}

test("next move names the missing planning target and recognizes a saved rematch", () => {
  const targetId = "duct_taped_banana";
  const state = { availableSketches: ["farm_a"], playerStats: { maxHp: 1e6, attack: 1e6, attackSpeed: 100 } };
  const analyze = (overrides, onPrimary) => createWebAnalysis({ sketches, targetId, trials: 20, maxSeconds: 5,
    save: { state: { ...state, ...overrides } } }, onPrimary);
  assert.equal(analyze({}).nextAction.title, "Redraw for Duct-Taped Banana");
  const board = { availableSketches: ["farm_a", targetId] };
  assert.equal(analyze({ ...board, hiddenSketches: [targetId] }).nextAction.title, "Duct-Taped Banana is hidden");
  for (const availableSketches of [board.availableSketches, [targetId]]) {
    let primary;
    const completed = analyze({ availableSketches, sketchVictories: { [targetId]: 250 } }, result => { primary = result; });
    assert.equal(completed.nextAction.type, "target_complete");
    assert.equal(completed.nextAction.title, "Duct-Taped Banana reached the victory limit");
    assert.match(completed.nextAction.detail, /250\/250/);
    assert.deepEqual(primary.nextAction, completed.nextAction);
    assert.deepEqual(primary.recommendation, completed.recommendation);
  }
  let favorablePrimary;
  const favorable = analyze({ ...board, sketchVictories: { [targetId]: 5 } }, sample => { favorablePrimary = sample; });
  assert.equal(favorable.nextAction.title, "Fight Duct-Taped Banana");
  // The fight decision streams before the slow farm search; the full result adds the farm details.
  assert.equal(favorablePrimary.recommendation.action, "fight_target");
  assert.equal(favorablePrimary.recommendation.farmDeferred, true);
  assert.equal(favorablePrimary.recommendation.farm, undefined);
  assert.equal(favorablePrimary.nextAction.title, "Fight Duct-Taped Banana");
  assert.equal(favorable.recommendation.action, "fight_target");
  assert.equal(favorable.recommendation.farmDeferred, undefined);
  assert.ok(favorable.recommendation.farm);
  let primary;
  const rematch = analyze({ ...board, sketchVictories: { [targetId]: 6 }, sketchRunVictories: { [targetId]: 1 } },
    sample => { primary = sample; });
  assert.equal(rematch.nextAction.title, "Rematch Duct-Taped Banana");
  assert.deepEqual(primary.nextAction, rematch.nextAction);
});

test("board farming ranks the saved opponents independently of the target forecast", () => {
  const state = { availableSketches: ["farm_a"], playerStats: { maxHp: 1e6, attack: 1e6, attackSpeed: 100 } };
  const options = { save: { state }, sketches, trials: 20, maxSeconds: 5, nextMoveGoal: "board" };
  let primary;
  const result = createWebAnalysis(options, value => { primary = value; });
  assert.equal(primary.nextMoveGoal, "board");
  assert.equal(result.recommendation.targetId, "farm_a");
  assert.equal(result.recommendation.farm, undefined);
  assert.deepEqual(primary.nextAction, result.nextAction);
  const other = createWebAnalysis({ ...options, targetId: "mobius_strip" });
  assert.deepEqual(other.recommendation, result.recommendation);
  const capped = { ...state, availableSketches: ["farm_a", "mobius_strip"], sketchVictories: { mobius_strip: 250 } };
  assert.deepEqual(createWebAnalysis({ ...options, targetId: "mobius_strip", save: { state: capped } }).recommendation,
    result.recommendation);
  const target = createWebAnalysis({ ...options, nextMoveGoal: "target" });
  assert.deepEqual(target.activeSketches, result.activeSketches);
  assert.deepEqual(target.result, result.result);
  assert.equal(target.nextAction.title, "Redraw for Duct-Taped Banana");
  const empty = createWebAnalysis({ ...options, save: { state: { ...state, availableSketches: [] } } });
  assert.equal(empty.nextAction.title, "Consider redraw");
});

test("the board lists and recommends only opponents the lookahead reveals", () => {
  const catalog = Object.fromEntries(["beaten", "next", "later"].map(id => [id, { id, name: id, rarity: "rough",
    stats: { maxHp: id === "later" ? 1 : 100, attack: 1, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: id === "later" ? 1000 : 1 }] }]));
  // Saves keep the draw order. The game reveals sketches in catalog order.
  const state = { playerStats: { maxHp: 1000, attack: 100, attackSpeed: 1000 }, availableSketches: ["later", "next", "beaten"],
    sketchVictories: { beaten: 1 }, fundamentals: { maxVictories: 1, lookahead: 1 } };
  const analyze = (saved, targetId, options) => createWebAnalysis({ save: { state: saved }, sketches: catalog, targetId, trials: 20, maxSeconds: 30, ...options });
  const board = analyze(state, "next", { nextMoveGoal: "board" });
  assert.deepEqual(board.activeSketches.map(({ id }) => id), ["next"]);
  assert.equal(board.recommendation.targetId, "next");
  assert.deepEqual(createBoardRoster({ state, sketches: catalog }), [{ id: "next", name: "next" }]);

  const target = analyze(state, "later", { nextMoveGoal: "target" });
  assert.equal(target.targetBoardStatus, "unrevealed");
  assert.notEqual(target.recommendation.targetId, "later");
  assert.deepEqual([target.recommendation.targetId, target.recommendation.reason], ["next", "reveals_target"]);
  assert.equal(target.nextAction.title, "Fight next");
  assert.match(target.nextAction.detail, /reveals more of the board/);
  assert.equal(target.strategicPlan.stopFarming.reason, "target_not_revealed");
  assert.equal(target.strategicPlan.stopFarming.decision, "farm_more");

  // A win moves the window on.
  const after = { ...state, sketchVictories: { beaten: 1, next: 1 } };
  assert.deepEqual(analyze(after, "later").activeSketches.map(({ id }) => id), ["later"]);
  // Saves without the setting keep the whole board.
  assert.equal(analyze({ ...state, fundamentals: { maxVictories: 1 } }, "next").activeSketches.length, 2);
});

test("streamed and complete forecasts distinguish a planning target from the saved board", () => {
  const targetId = "duct_taped_banana";
  for (const [roster, expected] of [
    [{}, "unknown"],
    [{ availableSketches: ["farm_a"] }, "absent"],
    [{ availableSketches: [targetId] }, "available"],
    [{ availableSketches: [targetId], hiddenSketches: [targetId] }, "hidden"],
    [{ availableSketches: [targetId], sketchVictories: { [targetId]: 250 } }, "completed"],
  ]) {
    const state = { playerStats: { maxHp: 100, attack: 100, attackSpeed: 1000 }, ...roster };
    let primary;
    const result = createWebAnalysis({ save: { state }, sketches, targetId, trials: 1, maxSeconds: 5 },
      (sample) => { primary = sample; });
    assert.equal(primary.targetBoardStatus, expected);
    assert.equal(result.targetBoardStatus, expected);
  }
});

test("Next move forecasts pending Q on the saved board independently of fight and route goals", () => {
  const state = { playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 500 },
    redrawCount: 0, pendingQuintessence: "12", fundamentals: { maxVictories: 1 },
    conceptMilestones: {}, concepts: {}, totalEarnedCurrencies: { Graphite: 1600 },
    availableSketches: ["farm_a", "duct_taped_banana"], glossaryUnlocks: ["farm_a"] };
  const options = { save: { state, meta: { profile: "steam", gameVersion: "v0.978" } }, sketches, trials: 2, maxSeconds: 5,
    nextMoveGoal: "pending_q", redrawInSeconds: 60, seed: "board-q-test" };
  let primary;
  const farm = createWebAnalysis(options, forecast => { primary = forecast; });
  assert.equal(farm.recommendation.action, "farm_for_q");
  assert.equal(farm.recommendation.targetId, "farm_a");
  assert.deepEqual(primary.nextAction, farm.nextAction);
  assert.deepEqual(primary.recommendation, farm.recommendation);
  const capped = createWebAnalysis({ ...options, save: { ...options.save, state: { ...state,
    sketchVictories: { duct_taped_banana: 1 } } } });
  assert.equal(capped.recommendation.action, "farm_for_q");
  assert.equal(capped.recommendation.targetId, "farm_a");
  const projected = createWebAnalysis({ ...options, targetId: "rose_window",
    assumedVictories: { farm_a: 1 }, routeIds: ["farm_a"] });
  assert.deepEqual(projected.recommendation, farm.recommendation);
  const hidden = createWebAnalysis({ ...options, hiddenSketchIds: ["farm_a"] });
  assert.equal(hidden.nextAction.type, "synthesis_only");
  assert.deepEqual(hidden.recommendation.qPlan.rows.map(row => row.id), ["duct_taped_banana"]);
  for (const [overrides, reason] of [
    [{ redrawInSeconds: 0 }, "invalid_window"],
    [{ save: { state } }, "steam_only"],
    [{ save: { meta: { profile: "steam" }, state: { ...state, concepts: null } } }, "missing_synthesis_state"],
  ]) {
    const unavailable = createWebAnalysis({ ...options, ...overrides });
    assert.equal(unavailable.nextAction.type, "q_forecast_unavailable");
    assert.equal(unavailable.recommendation.qPlan.reason, reason);
  }
});

test("board goal integrates Q projection on Steam saves and falls back to reward farming without Q synthesis", () => {
  const state = { playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 500 },
    redrawCount: 0, pendingQuintessence: "0", fundamentals: { maxVictories: 1 },
    conceptMilestones: {}, concepts: {}, totalEarnedCurrencies: { Graphite: 1600 },
    availableSketches: ["farm_a", "duct_taped_banana"], glossaryUnlocks: ["farm_a"] };
  const steamBoard = createWebAnalysis({
    save: { state, meta: { profile: "steam", gameVersion: "v0.978" } }, sketches, trials: 2, maxSeconds: 5,
    nextMoveGoal: "board", seed: "board-q-auto",
  });
  assert.equal(steamBoard.recommendation.action, "farm_for_q");
  assert.equal(steamBoard.recommendation.targetId, "farm_a");
  assert.ok(steamBoard.recommendation.qPlan.horizonSeconds > 0);

  // Without synthesis state, board mode smoothly falls back to standard reward farming.
  const noSynthesis = createWebAnalysis({
    save: { state: { ...state, concepts: null }, meta: { profile: "steam", gameVersion: "v0.978" } }, sketches, trials: 20, maxSeconds: 5,
    nextMoveGoal: "board", seed: "board-q-fallback",
  });
  assert.equal(noSynthesis.recommendation.action, "finish_first");
  assert.equal(noSynthesis.recommendation.qPlan, undefined);

  // With empty synthesis and zero Q from both synthesis and board fights, board mode keeps reward farming.
  const zeroQ = createWebAnalysis({
    save: {
      state: { ...state, pendingQuintessence: "0", totalEarnedCurrencies: {}, concepts: {}, conceptMilestones: {} },
      meta: { profile: "steam", gameVersion: "v0.978" },
    },
    sketches, trials: 20, maxSeconds: 5, nextMoveGoal: "board", seed: "board-q-zero",
  });
  assert.equal(zeroQ.recommendation.action, "finish_first");
  assert.equal(zeroQ.recommendation.qPlan, undefined);

  // When automatic redraw timing says "now" and the board has no Q-improving fight, recommend redrawing now.
  const redrawNow = createWebAnalysis({
    save: {
      state: {
        ...state,
        activeTime: 7200,
        pendingQuintessence: "1e9",
        totalQuintessenceGained: "1e9",
        totalEarnedCurrencies: {},
        availableSketches: [],
      },
      meta: { profile: "steam", gameVersion: "v0.978" },
    },
    sketches, trials: 2, maxSeconds: 5, nextMoveGoal: "board", seed: "board-q-now",
  });
  assert.equal(redrawNow.recommendation.action, "redraw");
  assert.equal(redrawNow.recommendation.reason, "redraw_rate_peaked");
  assert.equal(redrawNow.nextAction.title, "Redraw now");

  // When automatic redraw timing says "now", a tiny 1-hour pending Q gain that still lowers Q/hour
  // must keep recommending "Redraw now" instead of switching to a 1-hour farm.
  const tinyGainState = {
    ...state,
    activeTime: 7200,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e9",
    totalEarnedCurrencies: { Graphite: "1e9" },
    availableSketches: ["farm_a"],
    fundamentals: { maxVictories: 2, overkillMultiplier: 1, quintessencePinnacle: 1 },
  };
  const tinyGainSketches = {
    ...sketches,
    farm_a: {
      ...sketches.farm_a,
      rarity: "opus",
      rewards: [{ name: "Graphite", amount: 3.2e9 }],
    },
  };
  const tinyGain = createWebAnalysis({
    save: { state: tinyGainState, meta: { profile: "steam", gameVersion: "v0.978" } },
    sketches: tinyGainSketches, trials: 2, maxSeconds: 5, nextMoveGoal: "board", seed: "board-q-now-tiny",
  });
  assert.equal(tinyGain.recommendation.action, "redraw");
  assert.equal(tinyGain.recommendation.reason, "redraw_rate_peaked");
  assert.equal(tinyGain.nextAction.title, "Redraw now");
  assert.match(tinyGain.nextAction.detail, /improves Q per hour/);

  // A quick fight that only unlocks synthesis over the fallback hour without raising Q/h at
  // completion or at the 1-hour horizon must also keep recommending "Redraw now".
  const slowUnlock = createWebAnalysis({
    save: {
      state: {
        ...state,
        activeTime: 7200,
        pendingQuintessence: "1e9",
        totalQuintessenceGained: "1e9",
        totalEarnedCurrencies: { Graphite: 1600 },
        availableSketches: ["farm_a"],
      },
      meta: { profile: "steam", gameVersion: "v0.978" },
    },
    sketches, trials: 2, maxSeconds: 5, nextMoveGoal: "board", seed: "board-q-now-unlock",
  });
  assert.equal(slowUnlock.recommendation.action, "redraw");
  assert.equal(slowUnlock.recommendation.reason, "redraw_rate_peaked");
});

test("replay fingerprints retain array order and the catalog order used for redraw odds", () => {
  const state = { playerStats: { maxHp: 100, attack: 100, attackSpeed: 1000 },
    availableSketches: ["farm_a", "duct_taped_banana"] };
  const shopUpgrades = { first: { id: "first" }, second: { id: "second" } };
  const options = { save: { state }, sketches, shopUpgrades, trials: 1, maxSeconds: 5, identifyInputs: true };
  const identity = createWebAnalysis(options).replayIdentity;
  const replay = { ...options, expectedModelVersion: identity.modelVersion,
    expectedSaveHash: identity.saveHash, expectedCatalogHash: identity.catalogHash };
  assert.throws(() => createWebAnalysis({ ...replay, shopUpgrades: Object.fromEntries(Object.entries(shopUpgrades).reverse()) }),
    /catalog has changed/);
  assert.throws(() => createWebAnalysis({ ...replay, sketches: Object.fromEntries(Object.entries(sketches).reverse()) }),
    /catalog has changed/);
  assert.throws(() => createWebAnalysis({ ...replay, save: { state: { ...state,
    availableSketches: [...state.availableSketches].reverse() } } }), /save has changed/);
  assert.throws(() => createWebAnalysis({ ...replay, expectedModelVersion: undefined }), /unknown model version/);
  assert.throws(() => createWebAnalysis({ ...replay, expectedModelVersion: "2" }), /different or unknown model version/);
});

test("Steam reward forecasts preserve a fast imported player and the verified effective speed floor", () => {
  const speedReward = { ...sketches.farm_a, rewards: [{ statName: "attackSpeed", amount: -40 }] };
  for (const [before, expected] of [[40, 40], [510, 500], [600, 560]]) {
    const state = { saveProfile: "steam", availableSketches: ["farm_a"],
      playerStats: { attackSpeed: before, maxHp: 100, attack: 20 } };
    const analysis = createWebAnalysis({ sketches: { ...sketches, farm_a: speedReward }, save: { state },
      routeIds: ["farm_a"], targetId: "duct", trials: 2, maxSeconds: 5 });
    assert.equal(analysis.finalStats.attackSpeed, before);
    assert.equal(analysis.routePreview.finalStats.attackSpeed, expected);
    const nextSpeed = analysis.activeDeltas.farm_a.statRewards.find(({ statName }) => statName === "attackSpeed");
    assert.equal(nextSpeed.amount, nextSpeed.finalValue - expected);
    const wasted = analysis.strategicPlan.economy.wastedRewards.some(({ id, reason }) =>
      id === "farm_a" && reason === "zero_or_negative_reward");
    assert.equal(wasted, before === expected);
    assert.equal(analysis.result.trials, 2);
  }
});

test("Steam analysis uses imported shop effects for rewards, recommendations and replay identity", () => {
  const state = { availableSketches: ["farm_a"], shopLevels: { upgrade_test: 2 },
    playerStats: { attack: 100, maxHp: 100, attackSpeed: 1000 } };
  const upgrade = { id: "upgrade_test", statName: "attack", currency: "Wax", baseCost: 10, costMultiplier: 2,
    perLevel: 0.5, maxLevel: 10, hidden: false };
  const options = { save: { meta: { profile: "steam" }, state }, sketches, shopUpgrades: { upgrade_test: upgrade }, identifyInputs: true,
    targetId: "duct", trials: 1, maxSeconds: 5, assumedVictories: { farm_a: 1 } };
  const result = createWebAnalysis(options);
  assert.equal(result.finalStats.attack, 2100);
  const [row] = result.strategicPlan.economy.shopUpgrades;
  assert.equal(row.id, "upgrade_test");
  assert.equal(row.cost, 40);
  assert.throws(() => createWebAnalysis({ ...options, expectedCatalogHash: result.replayIdentity.catalogHash,
    expectedModelVersion: result.replayIdentity.modelVersion,
    shopUpgrades: { upgrade_test: { ...upgrade, perLevel: 0.25 } } }), /catalog has changed/);
});

test("web route previews serialize finite late-game currency balances", () => {
  const state = { saveProfile: "steam", playerStats: { maxHp: 1000, attack: 100, attackSpeed: 1000 },
    availableSketches: ["farm_a"], currencies: { Photon: 2e307 } };
  const analysis = createWebAnalysis({ save: { state }, sketches, targetId: "duct", routeIds: ["farm_a"],
    trials: 1, maxSeconds: 5 });
  assert.equal(JSON.parse(JSON.stringify(analysis.routePreview)).currencies.Photon, 2e307);
  state.currencies.Photon = "1e400";
  const huge = createWebAnalysis({ save: { state }, sketches, targetId: "duct", routeIds: ["farm_a"], trials: 1, maxSeconds: 5 });
  assert.match(String(huge.routePreview.steps[0].currencies.Photon), /^1e\+?400$/i);
  assert.equal(Object.keys(huge.routePreview.steps[0].currencies)[0], "Photon");
});

test("web assumptions and routes report Medium 2 removals without crediting the removed sketch", () => {
  const victim = { ...sketches.farm_a, id: "victim", name: "Victim" };
  const state = { saveProfile: "steam", playerStats: { maxHp: 1000, attack: 100, attackSpeed: 1000 },
    availableSketches: ["farm_a", "victim"], multiverse: { currentUniverseId: "mv-medium-2" } };
  const options = { save: { state }, sketches: { ...sketches, victim }, targetId: "victim", trials: 1, maxSeconds: 5 };
  const route = createWebAnalysis({ ...options, routeIds: ["farm_a", "victim"] });
  assert.equal(route.routePreview.targetAvailableNow, true);
  assert.equal(route.routePreview.targetAvailableAfterRoute, false);
  assert.equal(route.routePreview.targetAvailabilityReasonAfterRoute, "sketch_not_available");
  assert.deepEqual(route.routePreview.steps[0].availabilityChanges, [{ id: "victim", retired: false }]);
  assert.equal(route.routePreview.steps[1].status, "skipped_unavailable");
  assert.equal(route.activeDeltas.victim, undefined);

  let primary;
  const assumed = createWebAnalysis({ ...options, assumedVictories: { farm_a: 1, victim: 1 } }, (result) => { primary = result; });
  assert.deepEqual(assumed.assumedVictories, { farm_a: 1 });
  assert.deepEqual(assumed.assumedVictoryIds, ["farm_a"]);
  assert.equal(assumed.finalStats.attack, route.routePreview.finalStats.attack);
  assert.equal(assumed.strategicPlan.target.availableNow, false);
  assert.ok(assumed.warnings.some(({ code, message }) => code === "assumed_victory_unavailable" && message.includes("Victim")));
  assert.deepEqual(primary.warnings, assumed.warnings);
});

test("an unrepresentable optional reward preserves the primary fight and the other reward forecasts", () => {
  const state = { saveProfile: "steam", availableSketches: ["farm_a", "giant"],
    playerStats: { attackSpeed: 1000, maxHp: 100, attack: 1e308 } };
  const giant = { ...sketches.farm_a, id: "giant", rewards: [{ statName: "attack", amount: 1e308 }] };
  const result = createWebAnalysis({ save: { state }, sketches: { ...sketches, giant },
    targetId: "duct", trials: 1, maxSeconds: 5 });
  assert.equal(result.result.winRate, 1);
  assert.ok(result.activeDeltas.farm_a);
  assert.equal(result.activeDeltas.giant, undefined);
  assert.ok(result.warnings.some((warning) => warning.message.includes("giant")));
});

test("route preview and compared Opuses use the selected hypothetical build", () => {
  const rest = { ...sketches.farm_a, id: "rest", rewards: [] };
  const rival = { ...sketches.duct_taped_banana, id: "rival", rarity: "opus" };
  const state = { saveProfile: "steam", availableSketches: ["farm_a", "rest", "rival", "duct_taped_banana"],
    playerStats: { maxHp: 100, attack: 1, attackSpeed: 1000, minDamage: 100, maxDamage: 100 } };
  const options = { save: { state }, sketches: { ...sketches, rest, rival }, assumedVictories: { farm_a: 1 },
    routeIds: ["rest"], trials: 4, maxSeconds: 5, seed: "projected" };
  for (const targetId of ["rival", "duct_taped_banana"]) {
    const analysis = createWebAnalysis({ ...options, targetId });
    assert.equal(analysis.routePreview.finalStats.attack, analysis.finalStats.attack);
    assert.equal(analysis.routePreview.steps[0].targetWinRate, 1);
    assert.equal(analysis.targetComparisons.find((row) => row.id === "rival").winRate, 1);
    assert.equal(analysis.activeDeltas.rest.winRate, 1);
  }
});

test("Best next click keeps the current odds while the target result credits assumed victories", () => {
  const boss = { ...sketches.duct_taped_banana, id: "boss" };
  const farm = { ...sketches.farm_a, stats: { ...sketches.farm_a.stats, maxHp: 1 } };
  const state = { saveProfile: "steam", availableSketches: ["farm_a", "boss"],
    playerStats: { maxHp: 100, attack: 1, attackSpeed: 1000, minDamage: 100, maxDamage: 100 } };
  const options = { save: { state }, sketches: { boss, farm_a: farm }, targetId: "boss", trials: 120,
    maxSeconds: 5, seed: "current-vs-projected" };
  const current = createWebAnalysis(options);
  let primary;
  const projected = createWebAnalysis({ ...options, assumedVictories: { farm_a: 1 } }, (record) => { primary = record; });
  assert.equal(current.result.winRate, 0);
  assert.equal(projected.result.winRate, 1);
  assert.deepEqual(primary.assumedVictoryIds, ["farm_a"]);
  for (const phase of [primary, projected]) {
    assert.equal(phase.statSource, "playerStats");
    assert.deepEqual(phase.baseStats, state.playerStats);
    assert.ok(phase.finalStats.attack > phase.baseStats.attack);
  }
  assert.deepEqual(projected.activeSketches, current.activeSketches);
  assert.deepEqual(projected.nextAction, current.nextAction);
  assert.equal(projected.recommendation.targetId, "farm_a");
});

test("assumed victories credit the strategy wallet, boosters and perk wins just like a route", () => {
  const state = { saveProfile: "steam", playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
    currencies: { Graphite: 20 }, availableSketches: ["farm_a"], boostedSketchIds: ["farm_a"],
    fundamentals: { maxVictories: 3 }, multiverse: { firstClearPerkIds: ["first-ten-wins-currency"] },
    currentUniverseBoostedCurrencyWins: 9 };
  const expected = simulateRoute({ sketches, state, routeIds: ["farm_a", "farm_a"] });
  const next = simulateRoute({ sketches, state, routeIds: ["farm_a", "farm_a", "farm_a"] }).steps[2];
  const analysis = createWebAnalysis({ save: { version: 86, state }, sketches, targetId: "duct", assumedVictories: { farm_a: 2 },
    strategyOptions: { goalCurrency: "Graphite:100" }, trials: 1, maxSeconds: 5 });
  assert.equal(analysis.finalStats.attack, expected.finalStats.attack);
  const wallet = analysis.strategicPlan.approach.resources.currencies.Graphite;
  assert.equal(wallet.current, expected.currencies.Graphite);
  assert.equal(wallet.ready, true);
  assert.deepEqual(analysis.activeDeltas.farm_a.currencyRewards, next.currencyRewards);
  assert.deepEqual(analysis.activeDeltas.farm_a.statRewards, next.statRewards);
  assert.equal(state.currencies.Graphite, 20);
});

test("wishlist uses per-sketch redraw probabilities with saved rarity chances, capacity and minimums", () => {
  const state = { playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000 }, availableSketches: ["farm_a"],
    runTotalSketchCountsByRarity: { opus: 1 }, rarityChances: { opus: 0, masterpiece: 0 } };
  const options = { sketches, targetId: "duct", seed: "wishlist", trials: 1, maxSeconds: 5 };
  const share = () => createWebAnalysis({ ...options, save: { state } }).rollWishlist.items.find((item) => item.id === "farm_a").rollShare;
  assert.equal(share(), 0);
  state.rarityChances.opus = 45;
  const expected = estimateRedrawOdds({ sketches, state, targetIds: ["farm_a"], seed: "wishlist:wishlist:redraw", trials: 500 });
  assert.equal(share(), expected.targetRates.farm_a);
  state.targetedRedrawMins = { opus: 1 };
  assert.equal(share(), 1);
  state.targetedRedrawMins = { opus: 2 };
  assert.equal(share(), null);
});

test("wishlist excludes sketches with a rarity disabled by the current Steam universe", () => {
  const state = {
    saveProfile: "steam",
    multiverse: { currentUniverseId: "mv-easy-1" },
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
    availableSketches: ["farm_a"],
    rarityChances: { opus: 100 },
  };
  const { rollWishlist } = createWebAnalysis({ sketches, save: { state }, targetId: "duct", trials: 1, maxSeconds: 5 });
  assert.ok(rollWishlist.excluded.universeRarityDisabled.includes("farm_a"));
  assert.ok(!rollWishlist.items.some(({ id }) => id === "farm_a"));
});

test("createWebAnalysis decodes save text, applies checked route sketches and returns UI sections", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana", "rose_window"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    dataMetadata: { gameVersion: "v0.874", saveVersion: 52 },
    targetId: "duct",
    assumedVictoryIds: ["farm_a"],
    trials: 10,
    maxSeconds: 20,
    seed: "web-core",
  });

  assert.equal(analysis.target.id, "duct_taped_banana");
  assert.deepEqual(analysis.assumedVictoryIds, ["farm_a"]);
  assert.ok(analysis.result.winRate > 0);
  assert.ok(analysis.activeSketches.some((item) => item.id === "farm_a"));
  assert.ok(analysis.recommendation.action);
  assert.deepEqual(analysis.buildComparison.map((item) => item.label), ["Farm", "Duct", "Rose"]);
  assert.equal(analysis.bundle.gameVersion, "v0.874");
});

test("createWebAnalysis applies requested kill counts and caps them at remaining run rewards", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana"],
    hiddenSketches: [],
    sketchRunVictories: { farm_a: 1 },
    sketchVictories: { farm_a: 5 },
    fundamentals: { maxVictories: 7, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    assumedVictories: { farm_a: 99 },
    trials: 10,
    maxSeconds: 20,
    seed: "web-core-counts",
  });

  const expectedAttack = 1 + 1000 / 6 + 1000 / 7;
  assert.deepEqual(analysis.assumedVictories, { farm_a: 2 });
  assert.deepEqual(analysis.assumedVictoryIds, ["farm_a", "farm_a"]);
  assert.ok(Math.abs(analysis.finalStats.attack - expectedAttack) < 1e-9);
  assert.ok(analysis.activeSketches.some((row) => row.id === "farm_a"));
  assert.notEqual(analysis.buildComparison[0].targetId, "farm_a");
  assert.ok(analysis.targetComparisons.every((row) => row.id !== "farm_a"));
  assert.ok(analysis.strategicPlan.runEV.sketches.every((row) => row.id !== "farm_a"));
});

test("legacy assumed victories count each checked sketch once and include its saved booster", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    fundamentals: { maxVictories: 3, rewardDecay: 1, rewardBoosterEffect: 50 },
    boostedSketchIds: ["farm_a"],
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    assumedVictoryIds: ["farm_a"],
    trials: 10,
    maxSeconds: 20,
    seed: "web-core-legacy",
  });

  assert.deepEqual(analysis.assumedVictories, { farm_a: 1 });
  assert.deepEqual(analysis.assumedVictoryIds, ["farm_a"]);
  assert.equal(analysis.finalStats.attack, 1501);
});

test("createWebAnalysis defaults omitted trials to auto", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["duct_taped_banana"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    maxSeconds: 20,
    seed: "web-core-default-auto",
  });

  assert.equal(analysis.result.autoTrials.mode, "auto");
  assert.ok(analysis.result.trials >= 200);
  assert.ok(analysis.result.trials <= 4000);
});

test("farm odds share the saved board sample before and after a projected victory", () => {
  const player = { maxHp: 100, attack: 10, attackSpeed: 1000, dodge: 20, critChance: 15 };
  const boss = { id: "boss", name: "Boss", rarity: "rough", stats: { ...player, maxHp: 120 } };
  const catalog = { boss };
  for (const [id, amount] of [["blade", 2], ["knife", 1], ["twig", 0]]) {
    catalog[id] = { id, name: id, rarity: "rough", stats: { maxHp: 1, attack: 0, attackSpeed: 10000 },
      rewards: [{ statName: "attack", amount }] };
  }
  const options = { sketches: catalog, targetId: boss.id, seed: "board-odds", maxSeconds: 20,
    save: { state: { playerStats: player, availableSketches: Object.keys(catalog), fundamentals: { maxVictories: 1 } } } };
  const analysis = createWebAnalysis(options);
  const row = analysis.activeSketches.find(item => item.id === boss.id);
  const { farm } = analysis.recommendation;
  assert.ok(row.trials > 200);
  assert.equal(farm.trials, row.trials);
  assert.equal(farm.currentWinRate, row.winRate);
  assert.equal(farm.baseline.winRate, row.winRate);
  assert.equal(farm.best.id, "blade");
  const projected = createWebAnalysis({ ...options, trials: row.trials, assumedVictories: { blade: 1 } });
  assert.equal(farm.best.afterWinRate, projected.result.winRate);
  assert.equal(projected.recommendation.farm.currentWinRate, row.winRate);
  assert.ok(analysis.nextAction.detail.includes(`Win chance against Boss is ${(row.winRate * 100).toFixed(1)}% now.`));
  assert.ok(analysis.nextAction.detail.includes(`After 1 win against blade, it reaches ${(projected.result.winRate * 100).toFixed(1)}%.`));
});

test("createWebAnalysis extends target-only timeout windows before reporting a false zero", () => {
  const longFightSketches = {
    ...sketches,
    slow_target: {
      id: "slow_target",
      name: "Slow Target",
      rarity: "opus",
      stats: { maxHp: 3000, attack: 0, attackSpeed: 10000 },
      rewards: [],
      immunities: [],
      vulnerability: null,
    },
  };
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["slow_target"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches: longFightSketches,
    targetId: "slow_target",
    trials: 20,
    maxSeconds: 100,
    seed: "web-core-long-fight",
  });

  assert.equal(analysis.result.winRate, 1);
  assert.equal(analysis.result.timeLimit.extended, true);
  assert.equal(analysis.result.timeLimit.configuredMaxSeconds, 100);
  assert.equal(analysis.result.timeLimit.baseline.winRate, 0);
  assert.ok(analysis.result.timeLimit.effectiveMaxSeconds >= 300);
  assert.match(analysis.diagnostics.sanityChecks[0].detail, /extended/i);
  assert.equal(analysis.recommendation.action, "fight_target");
  assert.equal(analysis.nextAction.title, "Fight Slow Target");
  assert.equal(analysis.activeSketches[0].p90Seconds, analysis.result.p90Seconds);
});

test("comparison tables keep the configured cutoff when a selected fight extends its forecast", () => {
  const boss = { ...sketches.duct_taped_banana, stats: { maxHp: 3000, attack: 0, attackSpeed: 10000 } };
  const analysis = createWebAnalysis({
    save: { state: { playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
      availableSketches: [boss.id] } },
    sketches: { [boss.id]: boss }, targetId: boss.id, trials: 3, maxSeconds: 100, seed: "long-duct",
  });
  assert.equal(analysis.result.timeLimit.effectiveMaxSeconds, 600);
  assert.equal(analysis.result.winRate, 1);
  assert.equal(analysis.comparisonMaxSeconds, 100);
  assert.equal(analysis.activeSketches[0].p90Seconds, analysis.result.p90Seconds);
  for (const row of [...analysis.targetComparisons, ...analysis.buildComparison]) {
    if (row.targetId == null && row.label === "Farm") continue;
    assert.equal(row.winRate, 0);
    assert.equal(row.p90Seconds, 100);
    assert.equal(row.p90Censored, true);
  }
  assert.equal(analysis.report.thresholds.find((item) => item.stat === "damagePerSecond").target, 5);
});

test("rejected long-fight probes preserve the configured timeout and quantiles", () => {
  const wall = { ...sketches.rose_window, stats: { maxHp: 1e12, attack: 0, attackSpeed: 10000 } };
  const analysis = createWebAnalysis({
    save: { state: { playerStats: { maxHp: 100, attack: 1, attackSpeed: 1000 } } },
    sketches: { rose_window: wall }, targetId: "rose", trials: 1, maxSeconds: 60,
  });
  assert.equal(analysis.result.timeLimit.extended, false);
  assert.equal(analysis.result.timeLimit.checkedMaxSeconds, 1800);
  assert.equal(analysis.result.timeLimit.probe.medianSeconds, 1800);
  assert.equal(analysis.result.timeLimit.effectiveMaxSeconds, 60);
  assert.equal(analysis.result.medianSeconds, 60);
  assert.equal(analysis.result.p90Seconds, 60);
  assert.equal(analysis.report.time.medianCensored, true);
  assert.equal(analysis.result.timeLimit.probe.p90Censored, true);
  assert.equal(analysis.targetComparisons[0].p90Censored, true);
});

test("createWebAnalysis continues probing past mixed loss/timeout windows and passes the extended limit to board-tools meditation", () => {
  // Player either dies around 450s (~25% of trials via enemy crit) or wins around 750s (~75% of trials).
  // At 300s: 100% timeout; at 600s: some losses + heavy timeouts; at 1200s: true win rate emerges.
  const boss = {
    id: "long_mixed_boss",
    name: "Long Mixed Boss",
    rarity: "opus",
    stats: { maxHp: 7500, attack: 1, attackSpeed: 1000, critChance: 0.1, critDmg: 60000, minDamage: 100, maxDamage: 100 },
    rewards: [],
    currencyRewards: [],
    immunities: [],
    vulnerability: null,
  };
  const study = {
    id: "study",
    name: "Study",
    rarity: "rough",
    stats: { maxHp: 10, attack: 0, attackSpeed: 3000, critDmg: 150 },
    rewards: [],
    currencyRewards: [],
  };
  const save = {
    version: 87,
    meta: { profile: "steam", gameVersion: "v0.978", savedAt: 100000 },
    state: {
      saveProfile: "steam",
      playerStats: {
        maxHp: 500, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100,
        accuracy: 100, critChance: 0, critDmg: 150, regen: 1,
      },
      battleStats: { maxHp: 500, attack: 10, attackSpeed: 1000, critDmg: 30 },
      availableSketches: ["study", "long_mixed_boss"],
      hiddenSketches: [],
      sketchVictories: {},
      sketchRunVictories: {},
      preBattleMeditationUnlocked: true,
      fundamentals: { maxVictories: 200, rewardDecay: 0 },
    },
  };
  const analysis = createWebAnalysis({
    save,
    sketches: { study, long_mixed_boss: boss },
    shopUpgrades: {},
    targetId: "long_mixed_boss",
    trials: 64,
    maxSeconds: 300,
    seed: "mixed-long-window",
  });
  assert.equal(analysis.result.timeLimit.extended, true);
  assert.ok(analysis.result.timeLimit.effectiveMaxSeconds >= 1200);
  assert.ok(analysis.result.winRate > 0.1);
  assert.equal(analysis.activeSketches.find(row => row.id === "long_mixed_boss").winRate, analysis.result.winRate);
  assert.ok(analysis.boardTools.meditation.maxSeconds >= 1200);
});

test("createWebAnalysis extends moderate timeout tails (>=5%) without waiting for 35% timeouts", () => {
  // With 28% dodge and 2050 HP at 10 ATK / 1000ms, fights cluster near 285s: ~15-25% time out at 300s, 100% win at 600s.
  const borderline = {
    id: "borderline_opus",
    name: "Borderline Opus",
    rarity: "opus",
    stats: { maxHp: 2050, attack: 0, attackSpeed: 10000, dodge: 28 },
    rewards: [],
    currencyRewards: [],
    immunities: [],
    vulnerability: null,
  };
  const save = {
    meta: { profile: "steam" },
    version: 87,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 0, minDamage: 100, maxDamage: 100 },
      availableSketches: ["borderline_opus"],
      hiddenSketches: [],
      sketchVictories: {},
      sketchRunVictories: {},
      fundamentals: { maxVictories: 20 },
    },
  };
  const analysis = createWebAnalysis({
    save,
    sketches: { borderline_opus: borderline },
    targetId: "borderline_opus",
    trials: 100,
    maxSeconds: 300,
    seed: "moderate-timeout-tail",
    includeRedrawFarmPlan: false,
  });
  assert.ok(analysis.result.timeLimit.baseline.timeoutRate >= 0.05 && analysis.result.timeLimit.baseline.timeoutRate < 0.35,
    `expected 5%-35% baseline timeout rate, got ${analysis.result.timeLimit.baseline.timeoutRate}`);
  assert.equal(analysis.result.timeLimit.extended, true);
  assert.equal(analysis.result.timeLimit.effectiveMaxSeconds, 600);
  assert.equal(analysis.result.winRate, 1);
  assert.equal(analysis.activeSketches[0].winRate, 1);
  assert.equal(analysis.activeSketches[0].extendedMaxSeconds, 600);
});

test("board-mode activeSketches extends slow winnable rows without extending walls or comparison tables", () => {
  const boardSketches = {
    quick: {
      id: "quick", name: "Quick", rarity: "rough",
      stats: { maxHp: 10, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
    slow_opus: {
      id: "slow_opus", name: "Slow Opus", rarity: "opus",
      stats: { maxHp: 3500, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [{ name: "Graphite", amount: 100 }],
      immunities: [], vulnerability: null,
    },
    wall_opus: {
      id: "wall_opus", name: "Wall Opus", rarity: "opus",
      stats: { maxHp: 1e12, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
  };
  const save = {
    meta: { profile: "steam" },
    version: 87,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["quick", "slow_opus", "wall_opus"],
      hiddenSketches: [],
      sketchVictories: {},
      sketchRunVictories: {},
      fundamentals: { maxVictories: 20 },
    },
  };
  const run = (targetId) => createWebAnalysis({
    save,
    sketches: boardSketches,
    targetId,
    nextMoveGoal: "board",
    trials: 60,
    maxSeconds: 300,
    seed: "board-long-rows",
    includeRedrawFarmPlan: false,
  });
  const onQuick = run("quick");
  const onSlow = run("slow_opus");
  assert.deepEqual(onQuick.activeSketches, onSlow.activeSketches);
  const slowRow = onQuick.activeSketches.find(row => row.id === "slow_opus");
  const wallRow = onQuick.activeSketches.find(row => row.id === "wall_opus");
  assert.equal(slowRow.winRate, 1);
  assert.equal(slowRow.extendedMaxSeconds, 600);
  assert.equal(slowRow.trials, 60);
  assert.equal(wallRow.winRate, 0);
  assert.equal(wallRow.extendedMaxSeconds, undefined);
  assert.equal(wallRow.p90Seconds, 300);
  const slowComp = onSlow.targetComparisons.find(row => row.id === "slow_opus");
  assert.equal(onSlow.comparisonMaxSeconds, 300);
  assert.equal(slowComp.winRate, 0);
  assert.equal(slowComp.p90Seconds, 300);
});

test("autoTarget picks an active Steam board sketch and locked Masterpieces are omitted from comparisons", () => {
  const steamSketches = {
    rough_one: {
      id: "rough_one", name: "Rough One", rarity: "rough",
      stats: { maxHp: 10, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
    opus_one: {
      id: "opus_one", name: "Opus One", rarity: "opus",
      stats: { maxHp: 20, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
    opus_two: {
      id: "opus_two", name: "Opus Two", rarity: "opus",
      stats: { maxHp: 25, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
    duct_taped_banana: {
      id: "duct_taped_banana", name: "Duct-Taped Banana", rarity: "masterpiece",
      stats: { maxHp: 1e12, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
    rose_window: {
      id: "rose_window", name: "Rose Window", rarity: "masterpiece",
      stats: { maxHp: 1e12, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
    transcendent_paragon: {
      id: "transcendent_paragon", name: "Transcendent Paragon", rarity: "opus",
      stats: { maxHp: 1e12, attack: 0, attackSpeed: 10000 }, rewards: [], currencyRewards: [], immunities: [], vulnerability: null,
    },
  };
  const save = {
    meta: { profile: "steam" },
    version: 87,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["rough_one", "opus_one", "opus_two"],
      hiddenSketches: [],
      sketchVictories: { opus_one: 20 },
      sketchRunVictories: { opus_one: 20 },
      fundamentals: { maxVictories: 20, masterpieceRarity: 0 },
      rarityChances: { scrap: 100, rough: 30, framed: 20, opus: 3, masterpiece: 0 },
    },
  };
  const auto = createWebAnalysis({
    save,
    sketches: steamSketches,
    targetId: "duct_taped_banana",
    autoTarget: true,
    nextMoveGoal: "board",
    trials: 20,
    maxSeconds: 30,
    seed: "auto-board-target",
    includeRedrawFarmPlan: false,
  });
  // Unfinished Opus Two is picked over maxed Opus One and Rough One; locked Masterpieces stay out of comparisons.
  assert.equal(auto.target.id, "opus_two");
  assert.ok(!auto.targetComparisons.some(row => row.rarity === "masterpiece"));
  assert.equal(auto.buildComparison[0].label, "Farm");
  assert.deepEqual(auto.buildComparison.slice(1).map(row => row.targetId), ["opus_two"]);

  // Explicitly analyzing a Masterpiece still includes it, and unlocking masterpieceRarity restores Masterpiece key targets.
  const explicit = createWebAnalysis({
    save,
    sketches: steamSketches,
    targetId: "duct_taped_banana",
    autoTarget: false,
    trials: 10,
    maxSeconds: 30,
    seed: "explicit-mp",
    includeRedrawFarmPlan: false,
  });
  assert.equal(explicit.target.id, "duct_taped_banana");
  assert.ok(explicit.targetComparisons.some(row => row.id === "duct_taped_banana"));
  assert.ok(!explicit.targetComparisons.some(row => row.id === "rose_window"));

  const unlocked = createWebAnalysis({
    save: {
      ...save,
      state: {
        ...save.state,
        fundamentals: { ...save.state.fundamentals, masterpieceRarity: 1 },
        rarityChances: { ...save.state.rarityChances, masterpiece: 0.5 },
      },
    },
    sketches: steamSketches,
    targetId: "opus_two",
    trials: 10,
    maxSeconds: 30,
    seed: "unlocked-mp",
    includeRedrawFarmPlan: false,
  });
  assert.ok(unlocked.targetComparisons.some(row => row.id === "duct_taped_banana"));
  assert.ok(unlocked.targetComparisons.some(row => row.id === "rose_window"));
  assert.deepEqual(unlocked.buildComparison.map(row => row.label), ["Farm", "Duct", "Rose"]);
});

test("reward deltas and wishlist use paired trials from the current hypothetical build", () => {
  const boss = { id: "boss", name: "Boss", rarity: "rough",
    stats: { maxHp: 15, attack: 100, attackSpeed: 1500, accuracy: 100, minDamage: 100, maxDamage: 100 } };
  const cash = { ...sketches.farm_a, id: "cash", rewards: [] };
  const input = {
    save: { state: { playerStats: { maxHp: 10, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100,
      accuracy: 100, critChance: 50, critDmg: 200 }, availableSketches: ["cash", "farm_a", "boss"] } },
    sketches: { boss, cash, farm_a: sketches.farm_a }, targetId: "boss", trials: 500, maxSeconds: 5, seed: "paired",
  };
  const before = createWebAnalysis(input);
  assert.ok(before.result.winRate > 0 && before.result.winRate < 1);
  assert.equal(before.activeDeltas.cash.winRateDelta, 0);
  assert.equal(before.rollWishlist.items.find((item) => item.id === "cash").targetWinRateDelta, 0);
  const after = createWebAnalysis({ ...input, assumedVictories: { farm_a: 1 } });
  assert.equal(after.result.winRate, 1);
  assert.ok(after.activeSketches.find((row) => row.id === "boss").winRate < 1);
  assert.equal(after.activeDeltas.cash.winRate, 1);
  assert.equal(after.activeDeltas.cash.p90Delta, 0);
});

test("best next click follows the available alternative to an unbeatable target", () => {
  const input = { save: { state: { playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000 },
    availableSketches: ["farm_a", "rose_window"] } }, sketches, targetId: "rose", trials: 5, maxSeconds: 5 };
  const analysis = createWebAnalysis(input);
  assert.equal(analysis.recommendation.action, "finish_first");
  assert.equal(analysis.recommendation.targetId, "farm_a");
  assert.equal(analysis.nextAction.title, "Farm Farm A");
  const hidden = createWebAnalysis({ ...input, hiddenSketchIds: ["farm_a"] });
  assert.equal(hidden.recommendation.action, "no_target_farm");
  const empty = createWebAnalysis({ ...input, hiddenSketchIds: ["farm_a", "rose_window"] });
  assert.deepEqual(empty.activeSketches, []);
  assert.equal(empty.buildComparison[0].targetId, null);
  assert.deepEqual(empty.strategicPlan.runEV.sketches, []);
  assert.deepEqual(empty.activeDeltas, {});
  assert.ok(empty.rollWishlist.excluded.hidden.includes("farm_a"));
  assert.ok(empty.strategicPlan.opusValues.every((item) => item.id !== "farm_a"));
});

test("a precise sample still reports an unverified Steam build", () => {
  const save = { meta: { profile: "steam" }, version: 86, state: { saveProfile: "steam",
    playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 500 }, availableSketches: ["farm_a"] } };
  const dataMetadata = { platform: "steam", buildId: "unverified-test", saveVersion: 86, gameVersion: "v0.999" };
  const input = { save, dataMetadata, sketches: { farm_a: sketches.farm_a }, targetId: "farm_a",
    trials: 1000, maxSeconds: 5, seed: "compatibility" };
  const { result, diagnostics } = createWebAnalysis(input);
  assert.deepEqual(diagnostics.sample.ci95, result.winRateCi95);
  assert.equal(diagnostics.sample.trials, 1000);
  assert.equal(diagnostics.modelBuild.status, "unverified");
  assert.notEqual(diagnostics.confidence.level, "high");
  for (const buildId of ["26885190", "26933131"]) {
    const matched = createWebAnalysis({ ...input, dataMetadata: { ...dataMetadata, buildId } });
    assert.equal(matched.diagnostics.modelBuild.status, "verified");
    assert.deepEqual(matched.diagnostics.sample, diagnostics.sample);
  }
});

test("createWebAnalysis returns a strategic planner section when strategy options are supplied", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    currencies: { Graphite: 10 },
    quintessence: 100,
    quintessencePerSecond: 2,
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    trials: 10,
    maxSeconds: 20,
    seed: "web-core-strategy",
    strategyOptions: {
      goalQuintessence: "1000",
      goalCurrency: "Graphite=500",
      softcapSeconds: 120,
      farmSeconds: 60,
      boosterCandidates: "farm:farm_a",
    },
  });

  assert.equal(analysis.strategicPlan.approach.resources.quintessence.goal, 1000);
  assert.equal(analysis.strategicPlan.approach.resources.currencies.Graphite.goal, 500);
  assert.equal(analysis.strategicPlan.softcap.decision, "wait_softcap");
  assert.equal(analysis.strategicPlan.farmPlan.goal.type, "quintessence");
  assert.equal(analysis.strategicPlan.boosters.recommendation.name, "farm");
});

test("createWebAnalysis forwards strategy profile options to the planner", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    currencies: { Graphite: 10, Photon: 5 },
    quintessence: 100,
    quintessencePerSecond: 2,
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    trials: 10,
    maxSeconds: 20,
    seed: "web-core-strategy-profile",
    strategyOptions: {
      strategyProfile: "farm-photon",
      strategyMode: "greedy-farm",
      compareProfiles: "farm-q,farm-photon,transcendent-paragon",
    },
  });

  assert.equal(analysis.strategicPlan.profile.id, "farm-photon");
  assert.equal(analysis.strategicPlan.profile.mode.id, "greedy-farm");
  assert.deepEqual(analysis.strategicPlan.profileComparison.map((item) => item.id), [
    "farm-q",
    "farm-photon",
    "transcendent-paragon",
  ]);
});

test("createWebAnalysis returns priority 13 planner data for UI comparisons and route previews", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana", "rose_window", "mobius_strip"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    currencies: { Graphite: 0 },
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    routeIds: ["farm_a"],
    trials: 10,
    maxSeconds: 20,
    seed: "web-core-p13",
  });

  assert.ok(analysis.targetComparisons.some((item) => item.id === "mobius_strip"));
  assert.ok(analysis.targetComparisons.some((item) => item.id === "farm_a" && item.source === "active_run"));
  assert.equal(analysis.routePreview.steps.length, 1);
  assert.equal(analysis.routePreview.steps[0].id, "farm_a");
  assert.ok(analysis.routePreview.steps[0].targetWinRate > analysis.result.winRate);
  // The first farm kill already makes the target certain. Another kill adds no win chance.
  assert.equal(analysis.activeDeltas.farm_a.winRate, 1);
  assert.equal(analysis.activeDeltas.farm_a.winRateDelta, 0);
  assert.ok(analysis.activeDeltas.farm_a.statRewards.some((item) => item.statName === "attack"));
});

test("createWebAnalysis ranks non-guaranteed roll wishlist sketches for the selected target", () => {
  const wishlistSketches = {
    ...sketches,
    target_wall: {
      id: "target_wall",
      name: "Target Wall",
      rarity: "masterpiece",
      stats: { maxHp: 1000, attack: 0, attackSpeed: 10000 },
      rewards: [],
      immunities: [],
      vulnerability: null,
    },
    guaranteed_best: {
      id: "guaranteed_best",
      name: "Guaranteed Best",
      rarity: "opus",
      stats: { maxHp: 1, attack: 0, attackSpeed: 10000 },
      rewards: [{ statName: "attack", amount: 500000 }],
      immunities: [],
      vulnerability: null,
    },
    roll_best: {
      id: "roll_best",
      name: "Roll Best",
      rarity: "opus",
      stats: { maxHp: 1, attack: 0, attackSpeed: 10000 },
      rewards: [{ statName: "attack", amount: 500000 }],
      currencyRewards: [{ name: "Graphite", amount: 1000 }],
      immunities: [],
      vulnerability: null,
    },
    hard_reward: {
      id: "hard_reward",
      name: "Hard Reward",
      rarity: "opus",
      stats: { maxHp: 1e15, attack: 1e15, attackSpeed: 100 },
      rewards: [{ statName: "attack", amount: 750000 }],
      immunities: [],
      vulnerability: null,
    },
    no_help: {
      id: "no_help",
      name: "No Help",
      rarity: "rough",
      stats: { maxHp: 1, attack: 0, attackSpeed: 10000 },
      rewards: [{ statName: "accuracy", amount: 1 }],
      immunities: [],
      vulnerability: null,
    },
  };
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["target_wall"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    guaranteedSketchSelections: { opus: ["guaranteed_best"] },
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches: wishlistSketches,
    targetId: "target_wall",
    trials: 20,
    maxSeconds: 5,
    seed: "web-core-roll-wishlist",
  });

  assert.equal(analysis.rollWishlist.baselineWinRate, analysis.result.winRate);
  assert.ok(analysis.rollWishlist.items.length > 0);
  assert.equal(analysis.rollWishlist.items[0].id, "roll_best");
  assert.ok(analysis.rollWishlist.items[0].targetWinRateDelta > 0);
  assert.ok(analysis.rollWishlist.items[0].candidateWinRate > 0.8);
  assert.ok(!analysis.rollWishlist.items.some((item) => item.id === "guaranteed_best"));
  assert.ok(analysis.rollWishlist.items.some((item) => item.id === "hard_reward" && item.feasibility === "risky"));
  assert.ok(analysis.rollWishlist.excluded.guaranteed.includes("guaranteed_best"));
});

test("createWebAnalysis caps auxiliary dashboard simulations for UI performance", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana", "rose_window", "mobius_strip"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    currencies: { Graphite: 0 },
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    routeIds: ["farm_a"],
    trials: "auto",
    maxSeconds: 20,
    seed: "web-core-aux-trials",
  });

  assert.equal(analysis.result.autoTrials.mode, "auto");
  assert.ok(analysis.result.trials >= 200);
  assert.equal(analysis.activeSketches.find((item) => item.id === analysis.target.id).trials, analysis.result.trials);
  assert.ok(analysis.activeSketches.filter((item) => item.id !== analysis.target.id).every((item) => item.trials <= 100));
  for (const row of [...analysis.targetComparisons, ...analysis.buildComparison]) {
    if ((row.targetId ?? row.id) === analysis.target.id) assert.equal(row.trials, analysis.result.trials);
    else assert.ok(row.trials == null || row.trials <= 100);
  }
  assert.ok(Object.values(analysis.activeDeltas).every((item) => item.trials <= 100));
  assert.equal(analysis.performance.auxiliaryTrials, 100);
});

test("createWebAnalysis returns priority 14 diagnostics, trace and observed mismatch", () => {
  const saveText = encodeSave({
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
    availableSketches: ["farm_a", "duct_taped_banana"],
    hiddenSketches: [],
    sketchRunVictories: {},
    sketchVictories: {},
    currencies: { Graphite: 0 },
    fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
  });

  const analysis = createWebAnalysis({
    saveText,
    sketches,
    targetId: "duct",
    trials: 20,
    maxSeconds: 20,
    seed: "web-core-p14",
    observedOutcome: "win",
    traceSeconds: 5,
  });

  assert.ok(analysis.diagnostics.confidence.level);
  assert.ok(analysis.diagnostics.why.length > 0);
  assert.equal(analysis.diagnostics.observation.observedOutcome, "win");
  assert.deepEqual(analysis.assumptionComparisons.map((item) => item.id), [
    "baseline",
    "enemy_status_x1",
    "dot_half",
    "enemy_buff_x1",
  ]);
  assert.equal(analysis.fightTrace.target.id, "duct_taped_banana");
  assert.ok(analysis.fightTrace.events.length > 0);
});

test("createWebAnalysis applies save combat speed multiplier to target simulations", () => {
  const sketches = {
    duct_taped_banana: {
      id: "duct_taped_banana",
      name: "Duct-Taped Banana",
      rarity: "masterpiece",
      stats: { maxHp: 10, attack: 0, attackSpeed: 10000 },
      rewards: [],
    },
  };
  const save = {
    version: 52,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 10000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 10, attackSpeed: 10000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: {},
      sketchVictories: {},
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50, timeAcceleration: 2 },
    },
  };

  const analysis = createWebAnalysis({
    saveText: JSON.stringify(save),
    sketches,
    targetId: "duct_taped_banana",
    trials: 20,
    maxSeconds: 6,
    seed: "web-speed-multiplier",
  });

  assert.equal(analysis.result.winRate, 1);
  assert.ok(analysis.result.medianSeconds < 6);
  assert.equal(analysis.fightTrace.result.winner, "player");
});

test("createTargetOptions includes reward type tokens for UI filtering", () => {
  const options = createTargetOptions({ sketches });
  const farm = options.find((item) => item.id === "farm_a");

  assert.ok(farm.searchText.includes("opus"));
  assert.ok(farm.searchText.includes("stat"));
  assert.ok(farm.searchText.includes("currency"));
  assert.ok(farm.searchText.includes("graphite"));
});

test("summarizeGameBundle reports counts and important targets", () => {
  const summary = summarizeGameBundle({
    sketches,
    dataMetadata: { gameVersion: "v0.874", asset: "artistLinks-test.js", capturedAt: "2026-05-20" },
  });

  assert.equal(summary.gameVersion, "v0.874");
  assert.equal(summary.asset, "artistLinks-test.js");
  assert.equal(summary.totalSketches, 4);
  assert.equal(summary.countsByRarity.masterpiece, 3);
  assert.deepEqual(summary.importantTargets.map((item) => item.id), [
    "duct_taped_banana",
    "rose_window",
    "mobius_strip",
  ]);
});

test("createWebAnalysis includes automatic Meditation and Creative Pivot boardTools guidance", () => {
  const sketches = {
    boss: { id: "boss", name: "Boss", rarity: "opus", stats: { maxHp: 20, attack: 1000, attackSpeed: 1400 }, rewards: [] },
    study: { id: "study", name: "Study", rarity: "opus", stats: { maxHp: 500, attack: 500, attackSpeed: 1000, critDmg: 150 }, rewards: [] },
    junk: { id: "junk", name: "Junk", rarity: "opus", stats: { maxHp: 9999, attack: 9999, attackSpeed: 1000 }, rewards: [{ statName: "armor", amount: -10 }] },
    pool_helper: { id: "pool_helper", name: "Pool Helper", rarity: "opus", stats: { maxHp: 50, attack: 5, attackSpeed: 1000 }, rewards: [{ statName: "attack", amount: 50 }] },
  };
  const save = {
    meta: { profile: "steam", savedAt: 100000 },
    state: {
      availableSketches: ["study", "junk"],
      preBattleMeditationUnlocked: true,
      sketchSwapperUnlocked: true,
      swappedSketchIds: [],
      sketchVictories: {},
      activeMeditationBuffs: [],
      fundamentals: { maxVictories: 200, swapperUses: 0 },
      playerStats: { maxHp: 50, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, critChance: 100, critDmg: 180 },
      battleStats: { critDmg: 30 },
      shopLevels: {},
    },
  };
  const analysis = createWebAnalysis({ save, sketches, targetId: "boss", trials: 64, maxSeconds: 5, includeRedrawFarmPlan: false });
  assert.equal(analysis.boardTools.meditation.status, "ranked");
  assert.equal(analysis.boardTools.meditation.candidates[0].id, "study");
  assert.equal(analysis.boardTools.creativePivot.status, "ranked");
  assert.equal(analysis.boardTools.creativePivot.action, "pivot");
  assert.equal(analysis.boardTools.creativePivot.best.id, "junk");
  assert.equal(analysis.boardTools.creativePivot.best.targetInPool, true);
});

test("createWebLongFarmPlan runs deep verification on no_reachable_checkpoint when deferred tools or long timeouts exist", () => {
  const starter = {
    id: "starter", name: "Starter", rarity: "scrap",
    stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    rewards: [], currencyRewards: [{ name: "Coffee", amount: 5e12 }],
  };
  const helper = {
    id: "helper", name: "Helper", rarity: "rough",
    stats: { maxHp: 30, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    rewards: [{ statName: "attack", amount: 8 }], currencyRewards: [],
  };
  const boss = {
    id: "boss", name: "Long Boss", rarity: "opus",
    stats: { maxHp: 25, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    rewards: [], currencyRewards: [],
  };
  const save = {
    version: 87,
    meta: { profile: "steam", gameVersion: "v0.978" },
    state: {
      saveProfile: "steam",
      playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
      availableSketches: ["starter", "helper", "boss"],
      sketchVictories: {},
      sketchRunVictories: {},
      currencies: { Coffee: 0 },
      shopLevels: {},
      persistentToolUnlocks: ["PRECISE_ERASER"],
      preciseEraserUnlocked: false,
      autoEraserSketches: ["helper"],
      erasedSketchIds: [],
      fundamentals: { maxVictories: 2, rewardDecay: 0 },
    },
  };
  const plan = createWebLongFarmPlan({
    save,
    sketches: { starter, helper, boss },
    shopUpgrades: {},
    targetId: "boss",
    maxSeconds: 2.5,
    waitSeconds: 0,
    seed: "deferred-tools",
  });
  assert.equal(plan.reason, "no_reachable_checkpoint");
  assert.ok(plan.verification);
  assert.equal(plan.verification.targetWinObserved, true);
  assert.deepEqual(plan.verification.assumedTools.erased.map(item => item.id), ["helper"]);
  assert.equal(plan.verification.samples.find(sample => sample.kind === "best_setup").wins, 4096);

  // Without any Coffee source on the board, a locked Precise Eraser does not falsely unlock.
  const noCoffeePlan = createWebLongFarmPlan({
    save: { ...save, state: { ...save.state, availableSketches: ["helper", "boss"] } },
    sketches: { helper, boss },
    shopUpgrades: {},
    targetId: "boss",
    maxSeconds: 2.5,
    waitSeconds: 0,
    seed: "deferred-tools-locked",
  });
  assert.equal(noCoffeePlan.reason, "no_reachable_checkpoint");
  assert.equal(noCoffeePlan.verification, undefined);

  // Even when the primary plan observes a low-rate win below the goal, deferred run potential still triggers verification.
  const rareBoss = {
    id: "rare_boss", name: "Rare Boss", rarity: "rough",
    stats: { maxHp: 20, attack: 100, attackSpeed: 1500, minDamage: 100, maxDamage: 100 },
    rewards: [], currencyRewards: [],
  };
  const rarePlan = createWebLongFarmPlan({
    save: {
      ...save,
      state: {
        ...save.state,
        playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, critChance: 10, critDmg: 300 },
        battleStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, critChance: 10, critDmg: 300 },
        availableSketches: ["starter", "rare_boss"],
        autoEraserSketches: ["rare_boss"],
      },
    },
    sketches: { starter, rare_boss: rareBoss },
    shopUpgrades: {},
    targetId: "rare_boss",
    targetWinRate: 0.9,
    maxSeconds: 2.5,
    waitSeconds: 0,
    seed: "deferred-tools-low-win",
  });
  assert.equal(rarePlan.reason, "no_reachable_checkpoint");
  assert.equal(rarePlan.targetWinObserved, true);
  assert.ok(rarePlan.verification);
  assert.equal(rarePlan.verification.samples.find(sample => sample.kind === "best_setup").wins, 4096);
});
