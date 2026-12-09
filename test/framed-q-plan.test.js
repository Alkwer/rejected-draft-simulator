import assert from "node:assert/strict";
import test from "node:test";
import { compareBoardQ, compareFramedQ } from "../src/framed-q-plan.js";
import { describeBoardQ, describeFramedQ, describeMilestoneOutlook, describeTimeSkips } from "../web/framed-q-summary.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { createStrategyPlan } from "../src/strategy-planner.js";

const player = { maxHp: 100, attack: 100, attackSpeed: 500, minDamage: 100, maxDamage: 100 };
const sketch = { id: "helper", name: "Framed helper", rarity: "framed",
  stats: { maxHp: 1, attack: 0, attackSpeed: 3000 }, rewards: [], currencyRewards: [{ name: "Graphite", amount: 2e7 }] };
const sketches = { helper: sketch };
const save = { saveProfile: "steam", lastOpenedGameVersion: "v0.9773", availableSketches: ["helper"],
  redrawCount: 0, pendingQuintessence: "0", concepts: {}, conceptMilestones: {}, playerStats: player,
  fundamentals: { maxVictories: 3, overkillMultiplier: 1 }, glossaryUnlocks: ["helper"] };
const rows = [{ id: "helper", name: sketch.name, rarity: sketch.rarity, winRate: 1, p90Seconds: 0.5 }];
function compare(state = save, options = {}) {
  return compareFramedQ({ state, sketches, rows, baseStats: state.playerStats, assumptions: combatAssumptionsFromSave(state),
    farmSeconds: 10, trials: 12, maxSeconds: 5, seed: "framed", ...options });
}

test("a single Overkill payout unlocks synthesis after the fight and reaches the same target within the window", () => {
  const original = structuredClone(save);
  const plan = compare();
  assert.deepEqual(save, original);
  assert.equal(plan.decision, "farm_framed");
  assert.equal(plan.direct.secondsToSoftcap, null);
  assert.equal(plan.direct.threshold, plan.framed.threshold);
  assert.equal(plan.route[0].fights, 1);
  assert.equal(plan.route[0].victories, 3);
  assert.ok(Math.abs(plan.resources.Graphite - 2e7 * (1 + 1 / 2 + 1 / 3)) < 1e-6);
  assert.ok(Math.abs(plan.framed.secondsToSoftcap - (plan.preparationSeconds + 1)) < 1e-8);
  assert.equal(plan.complete, true);
});

test("Framed farming averages each path's Q and reports its chance of reaching the softcap", () => {
  const target = { ...sketch, id: "test", stats: { maxHp: 10, attack: 0, attackSpeed: 30000 },
    currencyRewards: [{ name: "Graphite", amount: 1e7 }] };
  const state = { ...save, availableSketches: [target.id], glossaryUnlocks: [],
    playerStats: { ...player, attack: 10, attackSpeed: 5000, accuracy: 100, critDmg: 300, critChance: 50 } };
  const options = { sketches: { [target.id]: target }, rows: [{ ...target, winRate: 1 }],
    farmSeconds: 9, trials: 24, seed: "framed-payout-8", maxSeconds: 10 };
  const plan = compare(state, options);
  const { framed, direct } = plan;
  assert.equal(plan.sampledPaths, 24);
  assert.equal(plan.complete, false);
  assert.equal(plan.route[0].victories, 2);
  assert.equal(plan.route[0].fights, 1);
  assert.equal(direct.secondsToSoftcap, null);
  assert.equal(framed.softcapProbability, 0.5);
  const summary = describeFramedQ(plan);
  assert.match(summary.verdict, /better chance/);
  assert.match(summary.rows[1].detail, /50% of paths · average 6 s when reached/);
  assert.ok(Math.abs(framed.secondsToSoftcap - 6) < 1e-12);
  // Twelve paths gain 4 Q, and twelve gain 2250 Q after two softcaps.
  assert.ok(Math.abs(Number(framed.projectedPendingQuintessence) - 1127) < 1e-9);
  assert.equal(plan.decision, "farm_framed");
  assert.deepEqual(compare(state, options), plan);
});

test("a payout outside the window appears only in the instant-clear scenario", () => {
  const plan = compare(save, { farmSeconds: 0.1 });
  assert.equal(plan.complete, false);
  assert.equal(plan.decision, "outside_window");
  assert.equal(plan.framed.projectedPendingQuintessence, plan.direct.projectedPendingQuintessence);
  assert.deepEqual(plan.resources, {});
  assert.equal(plan.route[0].victories, 0);
  assert.ok(Number(plan.allFramedNow.projectedPendingQuintessence) > 0);
});

test("the zero-window strategy excludes combat payouts and passive synthesis", () => {
  const plan = compare(save, { farmSeconds: 0 });
  assert.equal(plan.status, "ok");
  assert.equal(Number(plan.direct.projectedPendingQuintessence), 0);
  assert.equal(Number(plan.framed.projectedPendingQuintessence), 0);
  assert.equal(plan.route[0].fights, 0);
  assert.equal(plan.allFramedNow, null);
});

test("a failed fight contributes no battle earnings while existing concepts keep producing", () => {
  const state = { ...save, playerStats: { ...player, attack: 0 }, concepts: { Graphite: 1000 }, conceptMilestones: { Graphite: 1 } };
  const plan = compare(state);
  assert.equal(plan.decision, "same_time");
  assert.equal(plan.route[0].reason, "no_sampled_win");
  assert.equal(plan.framed.secondsToSoftcap, plan.direct.secondsToSoftcap);
  assert.deepEqual(plan.resources, {});
});

test("Framed softcap forecasts extend rare fight samples and qualify missed wins", () => {
  const state = { ...save, playerStats: { ...player, attack: 10, attackSpeed: 1000, accuracy: 100, critChance: 1 },
    fundamentals: { maxVictories: 1, deathRecovery: 5, rewardDecay: 0 } };
  const opponent = { ...sketch, stats: { maxHp: 12, attack: 1e6, attackSpeed: 1400, minDamage: 100, maxDamage: 100, accuracy: 100 },
    currencyRewards: [{ name: "Graphite", amount: 3.2e9 }] };
  const options = { sketches: { helper: opponent }, farmSeconds: 600, trials: 24, seed: "2" };
  const plan = compare(state, options);
  assert.equal(plan.decision, "farm_framed");
  assert.ok(plan.combatSample.trials > 24 && plan.combatSample.trials <= 2048);
  assert.ok(plan.framed.softcapProbability > 0.30 && plan.framed.softcapProbability < 0.90);
  const board = compareBoardQ({ ...options, state, maxSeconds: 5 });
  assert.equal(plan.framed.softcapProbability, board.rows[0].softcapProbability);
  assert.match(describeFramedQ(plan).verdict, /uncertain/i);
  const impossible = compare(state, { ...options, sketches: { helper: { ...opponent, stats: { ...opponent.stats, maxHp: 1e10 } } } });
  assert.equal(impossible.combatSample.wins, 0);
  assert.match(describeFramedQ(impossible).rows[1].detail, /no sampled path/i);
  assert.match(describeFramedQ(impossible).verdict, /no sampled|no .*sampled/i);
  assert.match(describeFramedQ(impossible).details.join(" "), /0 wins in \d+ fights/);
});

test("Victory Lap clips a batch at the remaining limit and the first-ten perk applies per encounter", () => {
  const state = { ...save, victoryLapActive: true, fundamentals: { maxVictories: 5, extraVictoriesPerWin: 2 },
    multiverse: { firstClearPerkIds: ["first-ten-wins-currency"] }, currentUniverseBoostedCurrencyWins: 9 };
  const plan = compare(state);
  assert.equal(plan.route[0].fights, 2);
  assert.equal(plan.route[0].victories, 5);
  assert.ok(Math.abs(plan.resources.Graphite - 2e7 * (10 * (1 + 1 / 2 + 1 / 3 + 1 / 4) + 1 / 5)) < 1e-5);
});

test("timed-out attempts use the configured flee penalty and active speedup halves recovery", () => {
  const elusive = { ...sketch, stats: { ...sketch.stats, dodge: 60 } };
  const state = { ...save, activeBattleSpeedupRemainingSeconds: 10000,
    fundamentals: { ...save.fundamentals, maxVictories: 1, battleSpeedupRate: 1, fleePenalty: 0 } };
  const options = { sketches: { helper: elusive }, maxSeconds: 0.51, trials: 24, farmSeconds: 1000 };
  const fast = compare(state, options);
  const penalty = { ...state, fundamentals: { ...state.fundamentals, fleePenalty: 10 } };
  const boosted = compare(penalty, options);
  const normal = compare({ ...penalty, activeBattleSpeedupRemainingSeconds: 0 }, options);
  assert.equal(fast.route[0].fights, 1);
  assert.ok(boosted.preparationSeconds > fast.preparationSeconds);
  assert.ok(Math.abs((normal.preparationSeconds - fast.preparationSeconds) / 2 -
    (boosted.preparationSeconds - fast.preparationSeconds)) < 1e-8);
});

test("Auto Retry preserves Flow State across repeat batches against a known Framed", () => {
  const fastEnemy = { ...sketch, stats: { ...sketch.stats, attack: 1e5, attackSpeed: 800, minDamage: 100, maxDamage: 100 } };
  const state = { ...save, playerStats: { ...player, attackSpeed: 1000 },
    fundamentals: { maxVictories: 16, flowStateLevel: 40 }, autoRetryActive: true, autoRetryUnlocked: true,
    combatState: { isFighting: true, isInFlowState: true, enemyId: sketch.id } };
  const options = { sketches: { helper: fastEnemy }, farmSeconds: 30 };
  const repeat = compare(state, options);
  assert.equal(repeat.route[0].victories, 16);
  assert.equal(repeat.route[0].fights, 16);
  const manual = compare({ ...state, autoRetryActive: false }, options);
  assert.equal(manual.route[0].victories, 1);
});

test("retry recovers Flow after a quick loss only within five seconds of the last win", () => {
  const opponent = { ...sketch, stats: { maxHp: 20, attack: 1e5, attackSpeed: 800, minDamage: 100, maxDamage: 100, accuracy: 100 },
    currencyRewards: [{ name: "Graphite", amount: 900 }] };
  const state = { ...save, playerStats: { ...player, attack: 10, attackSpeed: 1000, critChance: 50, critDmg: 250, accuracy: 100 },
    autoRetryActive: true, autoRetryUnlocked: true, combatState: { isFighting: true, isInFlowState: true, enemyId: sketch.id } };
  const options = { sketches: { helper: opponent }, farmSeconds: 60, trials: 24, maxSeconds: 5, seed: "flow-after-death" };
  function board(deathRecovery) {
    const fundamentals = { maxVictories: 4, flowStateLevel: 40, deathRecovery };
    return compareBoardQ({ ...options, state: { ...state, fundamentals } }).rows[0];
  }
  const early = board(4.199);
  const boundary = board(4.2); // 800 ms in combat and 4.2 seconds to recover.
  const late = board(10);
  assert.ok(early.wins > boundary.wins);
  assert.equal(boundary.wins, late.wins);
  assert.equal(boundary.pendingQ, late.pendingQ);
  assert.equal(Number(late.pendingQ), 2.425);
});

test("strategy profile excludes hidden, maxed and non-Framed sketches and handles unsupported saves", () => {
  const hidden = { ...sketch, id: "hidden" };
  const rough = { ...sketch, id: "rough", rarity: "rough" };
  const state = { ...save, hiddenSketches: ["hidden"], sketchVictories: { helper: 3 }, availableSketches: ["helper", "hidden", "rough"] };
  const options = { state, sketches: { ...sketches, hidden, rough }, targetId: "rough", strategyProfile: "farm-q", trials: 5, maxSeconds: 2 };
  assert.equal(createStrategyPlan(options).framedQ.decision, "no_framed");
  assert.equal(compare({ ...save, saveProfile: "web" }).status, "steam_only");
  assert.equal(compare({ ...save, concepts: undefined }).status, "unavailable");
  assert.equal(compare(save, { farmSeconds: -1 }).status, "invalid_window");
});


test("Q summaries name manual milestone purchases and the next milestone outside the window", () => {
  const plan = compare();
  assert.deepEqual(plan.direct.manualMilestones, []);
  assert.deepEqual(plan.framed.manualMilestones.map(({ currency, level }) => [currency, level]), [["Graphite", 1], ["Graphite", 2]]);
  assert.ok(describeFramedQ(plan).details.includes("Farm Framed first · Assumes you buy Graphite 1 at 0.5 s, Graphite 2 at 0.5 s"
    + " by hand once affordable; Steam does not autosynthesize these levels."));
  const bridged = compare({ ...save, conceptualBridgeUnlocked: true, maxReachedConceptMilestones: { Graphite: 3 } });
  assert.deepEqual(bridged.framed.manualMilestones, []);
  assert.ok(!describeFramedQ(bridged).details.some(detail => detail.includes("by hand")));
  const board = compareBoardQ({ state: save, sketches, rows, baseStats: player, assumptions: combatAssumptionsFromSave(save),
    farmSeconds: 10, trials: 12, maxSeconds: 5 });
  assert.match(describeBoardQ(board).detail, /Assumes you buy Graphite 1 at 0.5 s, Graphite 2 at 0.5 s by hand/);

  // The strategy's softcap forecast reports the first level its window leaves out.
  const waiting = { ...save, concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 }, graphiteGeneratorUnlocked: true,
    conceptualBridgeUnlocked: true, maxReachedConceptMilestones: { Graphite: 2 }, totalEarnedCurrencies: { Graphite: "1e6" } };
  const { softcap } = createStrategyPlan({ state: waiting, sketches, targetId: "helper", strategyProfile: "farm-q", trials: 5, maxSeconds: 2 });
  assert.deepEqual(softcap.manualMilestones, []);
  assert.equal(softcap.nextMilestone.currency, "Graphite");
  assert.equal(softcap.nextMilestone.level, 2);
  assert.equal(softcap.nextMilestone.automatic, true);

  assert.equal(describeMilestoneOutlook({ manualMilestones: [{ currency: "Wax", level: 6, seconds: 0 }],
    nextMilestone: { currency: "Wax", level: 7, seconds: 37800, automatic: true } }),
  "Assumes you buy Wax 6 now by hand once affordable; Steam does not autosynthesize this level."
    + " Next Concept milestone after this forecast: Wax 7 in 10.5 h, autosynthesized.");
  assert.equal(describeMilestoneOutlook({ nextMilestone: { currency: "Charcoal", level: 5, seconds: 9.5e9, automatic: false } }), "");
  assert.equal(describeMilestoneOutlook(), "");
});

test("Q planners spend Temporal Skip charges on every compared route and say so", () => {
  // One Graphite Concept makes 1 pending Q per second; each skip adds a minute of it.
  const state = { ...save, concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 }, timeSkipCharges: 2,
    fundamentals: { ...save.fundamentals, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 1, timeSkipChargeHours: 1000 } };
  const plan = compare(state);
  assert.equal(plan.direct.timeSkipsUsed, 2);
  assert.equal(plan.framed.timeSkipsUsed, 2);
  assert.ok(Math.abs(Number(plan.direct.projectedPendingQuintessence) - 130) < 1e-9);
  assert.ok(describeFramedQ(plan).details.some(detail => detail.includes("Assumes you use 2 Temporal Skips, each as soon as it is ready (+2 min of production).")));

  const board = compareBoardQ({ state, sketches, rows, baseStats: player, assumptions: combatAssumptionsFromSave(state),
    farmSeconds: 10, trials: 12, maxSeconds: 5 });
  assert.equal(board.baselineNotes.timeSkipsUsed, 2);
  assert.ok(board.rows.every(row => row.timeSkipsUsed === 2));
  assert.match(describeBoardQ(board).detail, /Assumes you use 2 Temporal Skips/);

  // The softcap at 1000 Q arrives two skipped minutes early.
  const { softcap } = createStrategyPlan({ state, sketches, targetId: "helper", strategyProfile: "farm-q", trials: 5, maxSeconds: 2 });
  assert.equal(softcap.timeSkipsUsed, 2);
  assert.equal(softcap.timeSkipSeconds, 120);
  assert.ok(Math.abs(softcap.secondsToSoftcap - 880) < 1e-6);

  assert.equal(describeTimeSkips({ timeSkipsUsed: 7, timeSkipSeconds: 14280 }),
    "Assumes you use 7 Temporal Skips, each as soon as it is ready (+3.97 h of production).");
  assert.equal(describeTimeSkips({ timeSkipsUsed: 1, timeSkipSeconds: 1800 }), "Assumes you use 1 Temporal Skip as soon as it is ready (+30 min of production).");
  assert.equal(describeTimeSkips({ timeSkipsUsed: 4.75, timeSkipSeconds: 8550 }), "Assumes you use 4.8 Temporal Skips on average, each as soon as it is ready (+2.38 h of production).");
  assert.equal(describeTimeSkips({ timeSkipsUsed: 0 }), "");
});
