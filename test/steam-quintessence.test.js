import assert from "node:assert/strict";
import test from "node:test";
import { averageSteamQuintessence, conceptMilestonesAfterRedraw, estimateSteamQuintessence, projectSynthesis, refillTimeSkipCharges, TIME_SKIP_DEFAULTS } from "../src/steam-quintessence.js";

function steamState(overrides = {}) {
  return {
    saveProfile: "steam",
    lastOpenedGameVersion: "v0.9773",
    redrawCount: 0,
    pendingQuintessence: "0",
    totalQuintessenceGained: "0",
    concepts: { Graphite: "1" },
    conceptMilestones: { Graphite: 1 },
    totalEarnedCurrencies: {},
    totalBattleEarnedCurrencies: {},
    fundamentals: {},
    ...overrides,
  };
}

function close(actual, expected) {
  assert.ok(Math.abs(Number(actual) - expected) <= 1e-11 * Math.max(1, Math.abs(expected)),
    `Expected ${actual} to be close to ${expected}`);
}

test("a redraw keeps the Concept milestones the game keeps", () => {
  const conceptMilestones = { Graphite: 5, Wax: 4, Charcoal: 3, Coffee: 2, Ink: 1 };
  const kept = (multiverse) => Object.fromEntries(
    Object.entries(conceptMilestonesAfterRedraw({ conceptMilestones, multiverse })).filter(([, level]) => level));
  const waxCharcoal = "preserve-wax-charcoal-milestones";
  assert.deepEqual(kept(), { Graphite: 5 });
  assert.deepEqual(kept({ currentUniverseId: "mv-original", firstClearPerkIds: [], conceptSparkCurrency: "Ink" }), { Graphite: 5 });
  assert.deepEqual(kept({ currentUniverseId: "mv-easy-2", firstClearPerkIds: [waxCharcoal] }), { Graphite: 5, Wax: 4, Charcoal: 3 });
  assert.deepEqual(kept({ currentUniverseId: "mv-easy-3", firstClearPerkIds: [] }), { Graphite: 5, Coffee: 2 });
  assert.deepEqual(kept({ currentUniverseId: "mv-original", firstClearPerkIds: ["concept-spark"], conceptSparkCurrency: "Ink" }),
    { Graphite: 5, Ink: 1 });
  assert.deepEqual(kept({ currentUniverseId: "mv-easy-4", firstClearPerkIds: [waxCharcoal, "concept-spark"], conceptSparkCurrency: "Ink" }),
    { Graphite: 5 });
});

// Pending Q from the combat store of build 27222381, ticked every 33 ms (see docs/engine-parity.md).
test("after a jump in production the open game pays its first steps at the old softcap tier", () => {
  const state = (Graphite) => steamState({ pendingQuintessence: "20", concepts: { Graphite: "1", Wax: "1" },
    conceptMilestones: { Graphite, Wax: 4 } });
  for (const [graphite, seconds, game] of [[1, 2, 1281016.25759496], [3, 2, 17016830387.3804], [3, 60, 18087951454.8225]]) {
    const pending = Number(projectSynthesis(state(graphite), { seconds, milestonePolicy: "fixed" }).pending);
    assert.ok(Math.abs(pending / game - 1) < 0.005, `Graphite ${graphite}, ${seconds} s: ${pending} against ${game}`);
  }
  // A closed game solves the same stretch at once and never overshoots a tier.
  assert.ok(Number(projectSynthesis(state(3), { seconds: 60, milestonePolicy: "fixed", closed: true }).pending) < 1.8e10);
});

test("Steam synthesis integrates every active concept link with native production modifiers", () => {
  const state = steamState({
    concepts: { Graphite: "2", Wax: "3", Charcoal: "4" },
    conceptMilestones: { Graphite: 1, Wax: 1, Charcoal: 1 },
    quintessencePinnacleMultiplier: "3",
    fundamentals: { timeAcceleration: 2, quintessenceGain: 100 },
  });
  const result = estimateSteamQuintessence(state, { horizonSeconds: 2 });
  assert.equal(result.status, "not_reached");
  close(result.quintessencePerSecond, 24);
  // G(t) = 2 + 6t + 8t², and dQ/dt = 12G(t).
  close(result.projectedPendingQuintessence, 448);
  close(result.projectedQuintessencePerSecond, 552);
  assert.equal(state.concepts.Graphite, "2");
});

test("Steam forecast reaches the original next tier and continues applying later softcaps", () => {
  const state = steamState({
    pendingQuintessence: "900",
    concepts: { Graphite: "100" },
  });
  const result = estimateSteamQuintessence(state, { horizonSeconds: 25, phases: [{ seconds: 3 }] });
  assert.equal(result.status, "reached");
  assert.equal(result.nextTier, 1);
  assert.equal(Number(result.threshold), 1000);
  close(result.secondsToSoftcap, 1);
  assert.equal(result.reachedDuringPreparation, true);
  assert.equal(result.waitSeconds, 0);
  assert.equal(result.projectedTier, 2);
  close(result.pendingAfterPreparation, 1100);
  close(result.projectedPendingQuintessence, 2100);
});

test("Steam softcaps use lifetime Q after first redraw and escalation penalties at tier ten", () => {
  const result = estimateSteamQuintessence(steamState({
    redrawCount: 5,
    totalQuintessenceGained: "500",
    pendingQuintessence: "256000",
    concepts: { Graphite: "100" },
    multiverse: {
      currentUniverseId: "mv-medium-1",
      resolvedEffects: { firstSoftcapAndRedrawQuintessenceBonus: 750, softcapMilestonePenaltyReduction: 2 },
    },
  }), { horizonSeconds: 2 });
  assert.equal(result.currentTier, 10);
  assert.equal(result.nextTier, 11);
  assert.equal(Number(result.threshold), 512000);
  close(result.quintessencePerSecond, 100 / (6 ** 9 * 8 * 3));
  assert.equal(result.secondsToSoftcap, null);
});

test("Steam generator income starts milestone synthesis from gross earned currency", () => {
  const state = steamState({
    concepts: {},
    conceptMilestones: {},
    currencies: { Graphite: "0" },
    totalEarnedCurrencies: { Graphite: "1617" },
    graphiteGeneratorUnlocked: true,
    maxReachedConceptMilestones: { Graphite: 1 },
  });
  const auto = estimateSteamQuintessence(state, { horizonSeconds: 10 });
  const fixed = estimateSteamQuintessence(state, { horizonSeconds: 10, milestonePolicy: "fixed" });
  const bridge = estimateSteamQuintessence({ ...state, conceptualBridgeUnlocked: true }, {
    horizonSeconds: 10, milestonePolicy: "bridge",
  });
  assert.equal(auto.projectedConceptMilestones.Graphite, 1);
  close(auto.projectedPendingQuintessence, 8);
  close(bridge.projectedPendingQuintessence, 8);
  assert.equal(fixed.projectedPendingQuintessence, "0");
  assert.equal(fixed.reason, "no_quintessence_gained_in_horizon");
  const walletOnly = estimateSteamQuintessence({
    ...state, totalEarnedCurrencies: { Graphite: "0" }, currencies: { Graphite: "1e100" },
  }, { horizonSeconds: 10 });
  assert.equal(walletOnly.projectedConceptMilestones.Graphite, 0);
});

test("Steam phase currency rewards affect the generator only after the win is credited", () => {
  const result = estimateSteamQuintessence(steamState({
    concepts: {},
    conceptMilestones: {},
    totalEarnedCurrencies: { Graphite: "1600" },
    graphitePlusUnlocked: true,
  }), {
    horizonSeconds: 8005,
    phases: [{ seconds: 2, currencyGains: { Graphite: "10" } }],
  });
  // The win at 2 s takes lifetime currency to 1610. The scaled generator
  // takes 8000 additional seconds to earn the last 8 and seed Graphite.
  assert.equal(result.pendingAfterPreparation, "0");
  close(result.projectedPendingQuintessence, 3);
  assert.equal(result.projectedConceptMilestones.Graphite, 1);
});

test("Steam timed preparation updates rarity study and Pinnacle from the credited victory event", () => {
  const result = estimateSteamQuintessence(steamState({
    concepts: { Graphite: "0", Wax: "1" },
    conceptMilestones: { Graphite: 1, Wax: 1 },
    fundamentals: { waxRarityVictoryConceptBoost: 1, maxVictories: 200, quintessencePinnacle: 1 },
  }), {
    horizonSeconds: 2,
    phases: [{ seconds: 1, victoryRarity: "rough", victories: 100000, maxedSketches: 1 }],
  });
  close(result.pendingAfterPreparation, 0.5);
  // At t=1 Graphite is 1. The rarity boost doubles its growth, and the new
  // maxed sketch applies a 1.03 Pinnacle multiplier from then on.
  close(result.projectedPendingQuintessence, 0.5 + 2 * 1.03);
});

test("Steam horizon and the original first-ever softcap are shared across preparation", () => {
  const state = steamState({
    concepts: { Graphite: "100" },
    multiverse: {
      currentUniverseId: "mv-original",
      resolvedEffects: { firstSoftcapAndRedrawQuintessenceBonus: 500 },
    },
  });
  const phases = [{ seconds: 10, conceptMilestones: { Graphite: 2 } }];
  const clipped = estimateSteamQuintessence(state, { phases, maxWaitSeconds: 5 });
  const full = estimateSteamQuintessence(state, { phases, horizonSeconds: 12 });
  assert.equal(clipped.preparationComplete, false);
  assert.equal(clipped.pendingAfterPreparation, null);
  assert.equal(clipped.secondsToSoftcap, null);
  close(clipped.projectedPendingQuintessence, 500);
  assert.equal(clipped.threshold, full.threshold);
  assert.equal(Number(full.threshold), 1500);
  close(full.secondsToSoftcap, 10.005);
  close(full.waitSeconds, 0.005);
  assert.ok(Number(full.projectedPendingQuintessence) > Number(full.threshold));
});

test("Steam universe Q multipliers and the Brutal Q time cap apply independently", () => {
  const glossary = estimateSteamQuintessence(steamState({
    concepts: { Graphite: "1", Wax: "1" },
    conceptMilestones: { Graphite: 1, Wax: 1 },
    glossaryMultiplier: "1.01",
    multiverse: { currentUniverseId: "mv-easy-4" },
    gameMode: "easy",
  }), { horizonSeconds: 2 });
  close(glossary.projectedPendingQuintessence, 20 * 1.01 ** 100);

  const capped = estimateSteamQuintessence(steamState({
    activeTime: 3550,
    offlineTime: 49,
    multiverse: { currentUniverseId: "mv-brutal-1" },
  }), { horizonSeconds: 5 });
  assert.equal(capped.reason, "quintessence_time_cap");
  close(capped.projectedPendingQuintessence, 1);
  assert.equal(capped.projectedQuintessencePerSecond, "0");
});

test("Steam Q projection keeps native exponents beyond Number range", () => {
  const result = estimateSteamQuintessence(steamState({
    redrawCount: 1,
    pendingQuintessence: { mantissa: 9, exponent: 399 },
    totalQuintessenceGained: "1e400",
    concepts: { Graphite: "1e400" },
  }), { horizonSeconds: 2 });
  assert.equal(result.status, "reached");
  assert.equal(result.threshold, "1e400");
  assert.equal(result.projectedTier, 1);
  const [mantissa, exponent] = result.projectedPendingQuintessence.split("e");
  close(mantissa, 1.95);
  assert.equal(exponent, "400");
  close(result.secondsToSoftcap, 0.1);
});

test("the native softcap multiplier reaches zero even for a large Concept balance", () => {
  const result = estimateSteamQuintessence(steamState({ redrawCount: 1, pendingQuintessence: "1e240",
    totalQuintessenceGained: "1", concepts: { Graphite: "1e800" } }), { horizonSeconds: 1 });
  assert.equal(result.currentTier, 798);
  assert.equal(result.quintessencePerSecond, "0");
  assert.equal(result.secondsToSoftcap, null);
  assert.equal(result.projectedPendingQuintessence, "1e240");
});

test("Steam scaled currency generators reach synthesis milestones beyond Number range", () => {
  const result = estimateSteamQuintessence(steamState({
    redrawCount: 1,
    totalQuintessenceGained: "1e500",
    conceptMilestones: { Graphite: 8 },
    totalEarnedCurrencies: { Graphite: "9e615" },
    totalBattleEarnedCurrencies: { Graphite: "1e615" },
    graphitePlusUnlocked: true,
  }), { horizonSeconds: 10002 });
  assert.equal(result.status, "not_reached");
  assert.equal(result.projectedConceptMilestones.Graphite, 9);
  // The missing 1e615 arrives at 1e611/s. Two more seconds produce at 1e45/s.
  close(result.projectedPendingQuintessence, 1e4 * 1e36 + 2 * 1e45);
});

test("Steam forecast reports unverified and malformed inputs without inventing a Q rate", () => {
  assert.deepEqual(estimateSteamQuintessence({}), { status: "unsupported", reason: "missing_synthesis_state" });
  assert.deepEqual(estimateSteamQuintessence(steamState({ lastOpenedGameVersion: "v0.9780" })), {
    status: "unsupported", reason: "unsupported_steam_build",
  });
  assert.deepEqual(estimateSteamQuintessence(steamState({ pendingQuintessence: "Infinity" })), {
    status: "unsupported", reason: "invalid_decimal",
  });
});

test("verified Steam builds share pending income, milestone and softcap projections", () => {
  const state = steamState({ pendingQuintessence: 900, concepts: { Graphite: 100 },
    graphiteGeneratorUnlocked: true, totalEarnedCurrencies: { Graphite: 16777215 } });
  const { gameVersion: older, ...oldProjection } = estimateSteamQuintessence(state, { horizonSeconds: 10, pendingGoal: 1200 });
  const { gameVersion: newer, ...newProjection } = estimateSteamQuintessence({ ...state, lastOpenedGameVersion: "v0.978" },
    { horizonSeconds: 10, pendingGoal: 1200 });
  assert.equal(older, "v0.9773");
  assert.equal(newer, "v0.978");
  assert.deepEqual(newProjection, oldProjection);
  const { gameVersion: latest, ...latestProjection } = estimateSteamQuintessence({ ...state, lastOpenedGameVersion: "v0.9781" },
    { horizonSeconds: 10, pendingGoal: 1200 });
  assert.equal(latest, "v0.9781");
  assert.deepEqual(latestProjection, oldProjection);
  const { gameVersion: current, ...currentProjection } = estimateSteamQuintessence({ ...state, lastOpenedGameVersion: "v0.9782" },
    { horizonSeconds: 10, pendingGoal: 1200 });
  assert.equal(current, "v0.9782");
  assert.deepEqual(currentProjection, oldProjection);
  close(newProjection.secondsToSoftcap, 1);
  assert.equal(newProjection.projectedConceptMilestones.Graphite, 2);
  assert.ok(newProjection.secondsToPendingGoal > 2 && newProjection.secondsToPendingGoal < 3);
  assert.deepEqual(estimateSteamQuintessence({ ...state, lastOpenedGameVersion: undefined }), {
    status: "unsupported", reason: "unknown_steam_build",
  });
});


test("Steam forecasts name the milestone purchases left to the player and the next level after the horizon", () => {
  const state = steamState({
    concepts: {},
    conceptMilestones: {},
    totalEarnedCurrencies: { Graphite: "1617" },
    graphiteGeneratorUnlocked: true,
  });
  const manual = estimateSteamQuintessence(state, { horizonSeconds: 10 });
  assert.equal(manual.projectedConceptMilestones.Graphite, 1);
  assert.deepEqual(manual.manualMilestones.map(({ currency, level }) => [currency, level]), [["Graphite", 1]]);
  const arrival = manual.manualMilestones[0].seconds;
  assert.ok(arrival > 0 && arrival < 10);
  assert.deepEqual(manual.unboughtMilestones, []);

  // A zero-length forecast leaves the same level out and dates it from the generator.
  const upcoming = estimateSteamQuintessence(state, { horizonSeconds: 0 });
  assert.equal(upcoming.nextMilestone.currency, "Graphite");
  assert.equal(upcoming.nextMilestone.level, 1);
  assert.equal(upcoming.nextMilestone.automatic, false);
  close(upcoming.nextMilestone.seconds, arrival);

  // The Conceptual Bridge restores levels up to the best one reached before.
  const bridged = { ...state, conceptualBridgeUnlocked: true, maxReachedConceptMilestones: { Graphite: 1 } };
  const automatic = estimateSteamQuintessence(bridged, { horizonSeconds: 10 });
  assert.deepEqual(automatic.manualMilestones, []);
  assert.equal(automatic.projectedPendingQuintessence, manual.projectedPendingQuintessence);
  assert.equal(estimateSteamQuintessence(bridged, { horizonSeconds: 0 }).nextMilestone.automatic, true);

  // Without the Bridge the game waits for the purchase, so the bridge policy holds the level back.
  const held = estimateSteamQuintessence(state, { horizonSeconds: 10, milestonePolicy: "bridge" });
  assert.equal(held.projectedPendingQuintessence, "0");
  assert.deepEqual(held.manualMilestones, []);
  assert.deepEqual(held.unboughtMilestones, [{ currency: "Graphite", level: 1 }]);
});

test("averaged Steam forecasts list every manual milestone and only a shared next level", () => {
  const base = estimateSteamQuintessence(steamState({ concepts: { Graphite: "1" } }), { horizonSeconds: 1 });
  const milestone = (level, seconds) => ({ currency: "Wax", level, seconds });
  const path = (weight, manual, next) => ({ weight, result: { ...base, manualMilestones: manual, nextMilestone: next } });
  const shared = averageSteamQuintessence([
    path(1, [milestone(2, 4), milestone(3, 6)], { ...milestone(4, 10), automatic: true }),
    path(3, [milestone(2, 8)], { ...milestone(4, 30), automatic: true }),
  ]);
  // Wax 3 is reached only on the first path, so its time comes from that path alone.
  assert.deepEqual(shared.manualMilestones, [milestone(2, 7), milestone(3, 6)]);
  assert.deepEqual(shared.nextMilestone, { ...milestone(4, 25), automatic: true });
  const split = averageSteamQuintessence([
    path(1, [], { ...milestone(4, 10), automatic: true }),
    path(1, [], { ...milestone(5, 10), automatic: true }),
  ]);
  assert.equal(split.nextMilestone, null);
});

test("Steam forecasts spend Temporal Skip charges as soon as they are whole", () => {
  // One Graphite Concept at milestone 1 makes 1 pending Q per second.
  const state = steamState({
    timeSkipCharges: 1.5,
    fundamentals: { timeSkipsUnlocked: 1, timeSkipDurationMinutes: 1, timeSkipChargeHours: 0.01, maxTimeSkips: 2 },
  });
  const plain = estimateSteamQuintessence(state, { horizonSeconds: 100 });
  close(plain.projectedPendingQuintessence, 100);
  assert.equal(plain.timeSkipsUsed, undefined);

  // Charges are used at 0 s, then refill to one charge at 18 s, 54 s and 90 s.
  const skipped = estimateSteamQuintessence(state, { horizonSeconds: 100, timeSkips: true });
  assert.equal(skipped.timeSkipsUsed, 4);
  assert.equal(skipped.timeSkipSeconds, 240);
  close(skipped.projectedPendingQuintessence, 340);
  assert.equal(skipped.quintessencePerSecond, plain.quintessencePerSecond);

  // Steam stops refilling only at the cap, so stored charges above it are all spendable.
  const stocked = estimateSteamQuintessence({ ...state, timeSkipCharges: 3 }, { horizonSeconds: 10, timeSkips: true });
  assert.equal(stocked.timeSkipsUsed, 3);
  close(stocked.projectedPendingQuintessence, 190);

  const locked = estimateSteamQuintessence({ ...state, fundamentals: { ...state.fundamentals, timeSkipsUnlocked: 0 } },
    { horizonSeconds: 100, timeSkips: true });
  close(locked.projectedPendingQuintessence, 100);
  assert.equal(locked.timeSkipsUsed, undefined);
  assert.deepEqual(estimateSteamQuintessence(state, { timeSkips: "yes" }), {
    status: "unsupported", reason: "invalid_projection_options",
  });
});

test("a Temporal Skip pays out when used and checks milestones only afterwards", () => {
  const skips = { timeSkipsUnlocked: 1, timeSkipDurationMinutes: 1, timeSkipChargeHours: 1000 };
  const softcap = estimateSteamQuintessence(steamState({ pendingQuintessence: "950", timeSkipCharges: 1, fundamentals: skips }),
    { horizonSeconds: 10, pendingGoal: 980, timeSkips: true });
  assert.equal(softcap.secondsToSoftcap, 0);
  assert.equal(softcap.secondsToPendingGoal, 0);
  close(softcap.projectedPendingQuintessence, 1000 + 20 / 2);

  // The generator crosses Graphite 1 a second into the skip, but Steam synthesizes it after the skip.
  const state = steamState({ concepts: {}, conceptMilestones: {}, totalEarnedCurrencies: { Graphite: "1617" },
    graphiteGeneratorUnlocked: true, timeSkipCharges: 1, fundamentals: skips });
  const skipped = estimateSteamQuintessence(state, { horizonSeconds: 0, timeSkips: true });
  assert.equal(skipped.projectedPendingQuintessence, "0");
  assert.equal(skipped.projectedConceptMilestones.Graphite, 1);
  assert.deepEqual(skipped.manualMilestones, [{ currency: "Graphite", level: 1, seconds: 0 }]);
  assert.ok(Number(estimateSteamQuintessence(state, { horizonSeconds: 60 }).projectedPendingQuintessence) > 0);
});

test("averaged Steam forecasts weight the Temporal Skips each path uses", () => {
  const base = estimateSteamQuintessence(steamState(), { horizonSeconds: 1, timeSkips: true });
  const path = (weight, used) => ({ weight, result: { ...base, projectedPendingQuintessence: String(used),
    timeSkipsUsed: used, timeSkipSeconds: used * 60 } });
  const averaged = averageSteamQuintessence([path(1, 4), path(3, 5)]);
  assert.equal(averaged.timeSkipsUsed, 4.75);
  assert.equal(averaged.timeSkipSeconds, 285);
});

test("each Temporal Skip in a Q time cap universe uses the cap left at that moment", () => {
  // Steam v0.9782 caps a skip's Q seconds by activeTime + offlineTime, and the
  // skip itself does not add offline time. Four skips each pay the 100 s left.
  const state = steamState({
    multiverse: { currentUniverseId: "mv-brutal-1" }, activeTime: 3400, offlineTime: 100, timeSkipCharges: 4,
    fundamentals: { timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 4 },
  });
  const skipped = estimateSteamQuintessence(state, { horizonSeconds: 10, timeSkips: true });
  assert.equal(skipped.timeSkipsUsed, 4);
  close(skipped.projectedPendingQuintessence, 4 * 100 + 10);
  const capped = estimateSteamQuintessence({ ...state, activeTime: 3500 }, { horizonSeconds: 10, timeSkips: true });
  close(capped.projectedPendingQuintessence, 0);
  assert.equal(capped.reason, "quintessence_time_cap");
});

test("Temporal Skip charges refill to the cap and keep a stored count above it", () => {
  const rules = { rechargeSeconds: 3600, cap: 4 };
  assert.equal(refillTimeSkipCharges(1.5, 1800, rules), 2);
  assert.equal(refillTimeSkipCharges(3.5, 7200, rules), 4);
  assert.equal(refillTimeSkipCharges(5, 7200, rules), 5);
  assert.equal(refillTimeSkipCharges(1, -60, rules), 1);
  assert.deepEqual(TIME_SKIP_DEFAULTS, { durationMinutes: 30, chargeHours: 6, cap: 4 });
});

test("held Temporal Skips pay for production gained in fights and match an early use at constant rates", () => {
  const state = steamState({ timeSkipCharges: 2,
    fundamentals: { timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 2 } });
  const project = (timeSkips, phases = [], horizonSeconds = 100) => estimateSteamQuintessence(state, { horizonSeconds, timeSkips, phases });
  close(project("hold").projectedPendingQuintessence, Number(project(true).projectedPendingQuintessence));
  assert.equal(project(true).timeSkipsHeld, undefined);

  const phases = [{ seconds: 10, currencyGains: { Graphite: 1e9 } }];
  const [now, held] = [project(true, phases), project("hold", phases)];
  assert.equal(held.timeSkipsHeld, true);
  assert.equal(held.timeSkipsUsed, 2);
  assert.ok(Number(held.projectedPendingQuintessence) > Number(now.projectedPendingQuintessence));
  // A horizon that ends before the fight still spends the charges.
  assert.equal(project("hold", phases, 5).timeSkipsUsed, 2);
  // Charges at the cap do not refill while held.
  assert.equal(project("hold", [], 12 * 3600).timeSkipsUsed, 2);
  assert.equal(estimateSteamQuintessence(state, { timeSkips: "later" }).status, "unsupported");
});
