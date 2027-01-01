import assert from "node:assert/strict";
import test from "node:test";
import { planCreativePivot } from "../src/creative-pivot-plan.js";
import { compareBoardQ, createPivotQOutlook } from "../src/framed-q-plan.js";
import { improvesRedrawRate, planRedrawTiming } from "../src/redraw-timing.js";
import { describeBoardQ } from "../web/framed-q-summary.js";
import { describeNextMove } from "../web/next-move.js";
import { redrawVerdict, timingSummary } from "../web/run-journal-text.js";
import { createWebAnalysis } from "../src/web-core.js";
import { comparePendingQuintessence, estimateSteamQuintessence } from "../src/steam-quintessence.js";

const playerStats = { maxHp: 100, attack: 100, attackSpeed: 500, minDamage: 100, maxDamage: 100 };
const steam = { saveProfile: "steam", lastOpenedGameVersion: "v0.9773", redrawCount: 0,
  pendingQuintessence: "0", concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 },
  playerStats, fundamentals: { maxVictories: 1 } };

function sketch(id, rarity = "scrap", maxHp = 1, currencyRewards = []) {
  return { id, name: id, rarity, stats: { maxHp, attack: 0, attackSpeed: 3000 }, rewards: [], currencyRewards };
}

function compare(board, overrides = {}, options = {}) {
  const sketches = Object.fromEntries(board.map(entry => [entry.id, entry]));
  const state = { ...steam, availableSketches: Object.keys(sketches), ...overrides };
  return compareBoardQ({ state, sketches, farmSeconds: 10, trials: 4, maxSeconds: 8, seed: "test", ...options });
}

function analyzeBoard(board, state, options = {}) {
  return createWebAnalysis({ save: { state: { ...state, availableSketches: board.map(({ id }) => id) }, meta: { profile: "steam" } },
    sketches: Object.fromEntries(board.map(entry => [entry.id, entry])), targetId: board[0].id,
    trials: 4, maxSeconds: 5, nextMoveGoal: "board", ...options });
}

function pivotForecast({ farmSeconds = 10, pendingQGoal = null, keepHp = 1e9, pivotHidden = false,
  protectCurrent = false } = {}) {
  const crateToss = { ...sketch("crate_toss", "framed", keepHp, [
    { name: "Graphite", amount: 3.2e9 }, { name: "Ink", amount: 1e7 },
  ]), name: "Crate Toss" };
  const charryCzar = { ...sketch("charry_czar", "framed", 1, [{ name: "Graphite", amount: 1 }]), name: "Charry Czar" };
  const sketches = { crate_toss: crateToss, charry_czar: charryCzar };
  const state = {
    ...steam, redrawCount: 1, totalQuintessenceGained: "1000", sketchSwapperUnlocked: true, availableSketches: ["crate_toss"],
    concepts: { ...steam.concepts, Ink: "1" }, conceptMilestones: { ...steam.conceptMilestones, Ink: 1 },
    hiddenSketches: pivotHidden ? ["charry_czar"] : [],
    preSelectedPivotSketches: { framed: ["charry_czar"] },
    fundamentals: { maxVictories: 2, quintessencePinnacle: 1 },
  };
  const options = { state, sketches, baseStats: playerStats, farmSeconds, pendingQGoal, trials: 4, maxSeconds: 8, seed: "pivot-q-test" };
  const qPlan = compareBoardQ(options);
  const qOutlook = createPivotQOutlook({ ...options, qPlan });
  const recommendation = protectCurrent ? { action: "farm_for_q", targetId: "crate_toss" } : null;
  return planCreativePivot({ save: state, sketches, nextMoveGoal: "pending_q", qOutlook, recommendation });
}

test("Most Q pivots Crate Toss for Charry Czar when low-tier rewards and Pinnacle improve Q", () => {
  const result = pivotForecast();
  assert.equal(result.action, "pivot");
  assert.equal(result.decisionReason, "more_pending_q");
  assert.equal(result.best.id, "crate_toss");
  assert.equal(result.best.nextRoll.id, "charry_czar");
  assert.equal(result.best.nextRoll.helpful, false); // The old reward heuristic missed this roll.
  const { keep, pivot } = result.best.qComparison;
  assert.equal(keep.credits, 0);
  assert.equal(pivot.credits, 2);
  assert.ok(comparePendingQuintessence(pivot.pendingQ, keep.pendingQ) > 0);

  const withGoal = pivotForecast({ pendingQGoal: pivot.pendingQ }).best.qComparison;
  assert.equal(withGoal.keep.goalChance, 0);
  assert.equal(withGoal.pivot.goalChance, 1);
});

test("Most Q keeps the slot when the new fight misses redraw or the old fight pays more", () => {
  const tooLate = pivotForecast({ farmSeconds: 0.1 });
  assert.equal(tooLate.action, "hold");
  assert.deepEqual(tooLate.best.qComparison.keep, tooLate.best.qComparison.pivot);

  const stronger = pivotForecast({ keepHp: 1 });
  assert.equal(stronger.action, "hold");
  const { keep, pivot } = stronger.best.qComparison;
  assert.ok(comparePendingQuintessence(keep.pendingQ, pivot.pendingQ) > 0);
});

test("Most Q reports an unavailable known roll and protects its current recommended fight", () => {
  const hidden = pivotForecast({ pivotHidden: true });
  assert.equal(hidden.action, "hold");
  assert.equal(hidden.best.qComparison, null);
  const protectedFight = pivotForecast({ protectCurrent: true });
  assert.equal(protectedFight.action, "hold");
  assert.equal(protectedFight.best.qComparison.improves, true);
  assert.ok(protectedFight.best.keepReasons.includes("recommended fight"));
});

const overkillStats = { maxHp: 100, attack: 10, attackSpeed: 5000, minDamage: 100, maxDamage: 100,
  accuracy: 100, critDmg: 300, critChance: 50 };
const overkillSave = { concepts: {}, conceptMilestones: {}, playerStats: overkillStats,
  fundamentals: { maxVictories: 3, overkillMultiplier: 1 } };
const overkillOptions = { farmSeconds: 9, trials: 24, maxSeconds: 10, seed: "mixed-payout-10" };

function overkillTarget(amount) {
  const target = sketch("test", "rough", 10, [{ name: "Graphite", amount }]);
  target.stats.attackSpeed = 30000;
  return target;
}

test("deadline Q ranks a mix of small and Overkill payouts across a synthesis milestone", () => {
  const target = overkillTarget(900);
  const plan = compare([target], overkillSave, overkillOptions);
  const [row] = plan.rows;
  // Eleven trials unlock synthesis at five seconds with three credits. The
  // other thirteen award one credit, below the 1618 Graphite milestone.
  assert.equal(row.sampledPaths, 24);
  assert.equal(row.wins, 1);
  assert.equal(row.fightSeconds, 5);
  assert.ok(Math.abs(row.credits - 46 / 24) < 1e-12);
  assert.ok(Math.abs(row.resources.Graphite - (11 * 1650 + 13 * 900) / 24) < 1e-12);
  assert.ok(Math.abs(Number(row.pendingQ) - 11 * 4 / 24) < 1e-12);
  assert.match(describeBoardQ(plan).detail, /1\.833 pending Q on average/);
  assert.equal(plan.bestId, "test");
  assert.deepEqual(compare([target], overkillSave, overkillOptions), plan);
});

test("repeated wins synthesize their own partial payouts at the corresponding fight time", () => {
  const plan = compare([overkillTarget(1100)], overkillSave, { ...overkillOptions, farmSeconds: 12 });
  const [row] = plan.rows;
  // Triple credits max the target at five seconds. On every other path the
  // second win unlocks the milestone at ten seconds, even with one credit.
  assert.ok(Math.abs(row.wins - (11 + 13 * 2) / 24) < 1e-12);
  assert.ok(Math.abs(row.fightSeconds - (11 * 5 + 13 * 10) / 24) < 1e-12);
  assert.ok(Math.abs(Number(row.pendingQ) - (11 * 7 + 13 * 2) / 24) < 1e-12);
});

test("averaging pending Q after different Pinnacle outcomes preserves large exponents", () => {
  const state = { ...overkillSave, redrawCount: 1, totalQuintessenceGained: "1e410",
    concepts: { Graphite: "1e400" }, conceptMilestones: { Graphite: 1 },
    fundamentals: { ...overkillSave.fundamentals, quintessencePinnacle: 1 } };
  const result = compare([overkillTarget(0)], state, overkillOptions);
  assert.equal(result.baseline, "9e400");
  // The fights add 0.2%, too little to recommend without a goal.
  assert.equal(result.bestId, null);
  assert.equal(result.negligibleGain, true);
  assert.equal(comparePendingQuintessence(result.rows[0].pendingQ, "9.018883333333333e400", 1e-13), 0);

  const withGoal = compare([overkillTarget(0)], state, { ...overkillOptions, pendingQGoal: "90.2e399" });
  assert.equal(withGoal.goalAmount, "9.02e400");
  assert.equal(withGoal.baselineGoalChance, 0);
  assert.equal(withGoal.rows[0].goalChance, 11 / 24);
  assert.equal(withGoal.bestId, "test");
});

test("the pending Q goal ranks chances before mean Q and uses mean Q to break equal chances", () => {
  const safe = sketch("safe", "rough", 11, [{ name: "Graphite", amount: 1700 }]);
  safe.stats.attackSpeed = 30000;
  const board = [overkillTarget(900), safe];
  const options = { ...overkillOptions, farmSeconds: 11, maxSeconds: 15 };
  const average = compare(board, overkillSave, options);
  const goal = compare(board, overkillSave, { ...options, pendingQGoal: "1" });
  const [risk, certain] = goal.rows;
  assert.equal(goal.goalDecisionAvailable, true);
  assert.equal(goal.baselineGoalChance, 0);
  assert.equal(risk.goalChance, 16 / 24);
  assert.equal(certain.goalChance, 1);
  assert.equal(goal.routes.find(row => row.id === average.bestId).goalChance, 17 / 24);
  assert.equal(goal.bestId, "safe");
  assert.ok(comparePendingQuintessence(risk.pendingQ, certain.pendingQ) > 0);
  const tied = compare(board, overkillSave, { ...options, pendingQGoal: "10" });
  assert.equal(tied.baselineGoalChance, 0);
  assert.equal(tied.bestId, average.bestId);
});

test("the best deadline strategy can reach the next softcap later than another strategy", () => {
  const early = sketch("early", "rough", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  const late = sketch("late", "masterpiece", 400, [{ name: "Wax", amount: 1e15 }]);
  const result = compare([early, late]);
  const [earlyResult, lateResult] = result.rows;
  assert.equal(result.status, "ok");
  assert.equal(result.complete, true);
  assert.ok(earlyResult.secondsToSoftcap < lateResult.secondsToSoftcap);
  assert.ok(comparePendingQuintessence(lateResult.pendingQ, earlyResult.pendingQ) > 0);
  const best = result.routes.find(row => row.id === result.bestId);
  // The Wax jump comes after the Graphite one, so its first steps still pay at the old softcap tier.
  assert.deepEqual(best.steps.map(step => step.id), ["early", "late"]);
  assert.ok(comparePendingQuintessence(best.pendingQ, lateResult.pendingQ) > 0);
  assert.equal(result.baseline, "1e1");
});

function unlockedBoss() {
  return [
    { ...sketch("helper"), rewards: [{ statName: "attack", amount: 1e6 }] },
    sketch("boss", "masterpiece", 10_000, [{ name: "Graphite", amount: 3.2e9 }]),
  ];
}

test("switching after the first fight uses its stat reward and beats waiting for the victory cap", () => {
  const board = unlockedBoss();
  const state = { fundamentals: { maxVictories: 3 } };
  const options = { farmSeconds: 4, maxSeconds: 2 };
  const result = compare(board, state, options);
  assert.equal(result.rows[0].pendingQ, result.baseline);
  assert.equal(result.rows[1].status, "no_sampled_win");
  const [first, cap] = result.routes;
  assert.equal(first.switchAfter, "first_win");
  assert.equal(cap.switchAfter, "victory_cap");
  assert.deepEqual(first.steps.map(step => [step.id, step.wins]), [["helper", 1], ["boss", 3]]);
  assert.deepEqual(cap.steps.map(step => [step.id, step.wins]), [["helper", 3], ["boss", 3]]);
  assert.equal(first.fightSeconds, 2);
  assert.equal(cap.fightSeconds, 3);
  assert.deepEqual(first.resources, cap.resources);
  assert.ok(comparePendingQuintessence(first.pendingQ, cap.pendingQ) > 0);
  assert.equal(result.bestId, first.id);
  assert.match(describeBoardQ(result).detail, /Switch after the first win against helper/);
  assert.deepEqual(compare([...board].reverse(), state, options).routes, result.routes);
});

test("a switch can't earn the second opponent's payout beyond the redraw deadline", () => {
  const result = compare(unlockedBoss(), {}, { farmSeconds: 0.75, maxSeconds: 2 });
  const [route] = result.routes;
  assert.equal(result.bestId, null);
  assert.equal(route.status, "outside_window");
  assert.deepEqual(route.steps.map(step => step.wins), [1, 0]);
  assert.equal(route.fightSeconds, 0.5);
  assert.equal(route.pendingQ, result.baseline);
  assert.deepEqual(route.resources, {});
});

test("reaching the first opponent's cap can make the switch viable", () => {
  const [helper, boss] = unlockedBoss();
  helper.rewards[0].amount = 7000;
  const result = compare([helper, boss], { fundamentals: { maxVictories: 3 } },
    { farmSeconds: 4, maxSeconds: 0.51 });
  const [first, cap] = result.routes;
  assert.equal(first.status, "no_sampled_win");
  assert.equal(first.pendingQ, result.baseline);
  assert.deepEqual(cap.steps.map(step => step.wins), [3, 3]);
  assert.equal(result.bestId, cap.id);
  assert.match(describeBoardQ(result).detail, /Switch at helper’s victory limit/);
});

test("paths that miss the first win are included in the switched route's average", () => {
  const [helper, boss] = unlockedBoss();
  helper.stats.dodge = 60;
  const result = compare([helper, boss], { fundamentals: { maxVictories: 1, fleePenalty: 10 } },
    { farmSeconds: 2, maxSeconds: 0.51, trials: 24 });
  const [route] = result.routes;
  const win = estimateSteamQuintessence(steam, { horizonSeconds: 2, phases: [
    { seconds: 0.5, victoryRarity: "scrap", victories: 1, maxedSketches: 1 },
    { seconds: 0.5, victoryRarity: "masterpiece", victories: 1, maxedSketches: 1,
      currencyGains: { Graphite: 3.2e9 } },
  ] });
  assert.equal(route.sampledPaths, 24);
  assert.equal(route.steps[0].wins, result.rows[0].wins);
  assert.equal(route.steps[1].wins, route.steps[0].wins);
  assert.ok(route.steps[0].wins > 0 && route.steps[0].wins < 1);
  const expected = route.steps[0].wins * Number(win.projectedPendingQuintessence) +
    (1 - route.steps[0].wins) * Number(result.baseline);
  assert.ok(Math.abs(Number(route.pendingQ) - expected) < 1e-9);

  const withGoal = compare([helper, boss], { fundamentals: { maxVictories: 1, fleePenalty: 10 } },
    { farmSeconds: 2, maxSeconds: 0.51, trials: 24, pendingQGoal: win.projectedPendingQuintessence });
  assert.equal(withGoal.baselineGoalChance, 0);
  assert.equal(withGoal.routes[0].goalChance, route.steps[0].wins);
});

test("switch projections have a fixed route budget and report the limited coverage", () => {
  const board = Array.from({ length: 8 }, (_, index) => sketch(`opponent-${index}`));
  const result = compare(board);
  const switches = plan => plan.routes.filter(route => !route.clear);
  assert.equal(result.rows.length, 8);
  assert.equal(switches(result).length, 32);
  assert.equal(result.routesComplete, false);
  assert.equal(result.complete, false);
  assert.equal(result.bestId, null);
  assert.ok(new Set(switches(result).map(route => route.steps[1].id)).size >= 5,
    "diagonal interleaving should cover several target sketches within the 32-route budget");
  assert.deepEqual(switches(compare([...board].reverse())), switches(result));
});

test("all rarities use the catalog rarity for their concept boosts and the real rewards", () => {
  const board = [sketch("scrap"), sketch("rough", "rough"), sketch("framed", "framed"),
    sketch("opus", "opus"), sketch("masterpiece", "masterpiece")];
  const fundamentals = { maxVictories: 3, overkillMultiplier: 1, quintessencePinnacle: 1,
    waxRarityVictoryConceptBoost: 1, charcoalRarityVictoryConceptBoost: 1,
    coffeeRarityVictoryConceptBoost: 1, inkRarityVictoryConceptBoost: 1 };
  const concepts = { Graphite: "1", Wax: "1", Charcoal: "1", Coffee: "1", Ink: "1" };
  const conceptMilestones = { Graphite: 1, Wax: 1, Charcoal: 1, Coffee: 1, Ink: 1 };
  const state = { ...steam, fundamentals, concepts, conceptMilestones };
  const result = compare(board, state, { rows: board.map(({ id }) => ({ id, rarity: "framed" })) });
  assert.equal(result.complete, true);
  assert.deepEqual(result.rows.map(row => row.rarity), board.map(row => row.rarity));
  for (const row of result.rows) {
    assert.equal(row.wins, 1);
    assert.equal(row.credits, 3);
    const expected = estimateSteamQuintessence(state, { horizonSeconds: 10, phases: [
      { seconds: row.fightSeconds, victoryRarity: row.rarity, victories: 3, maxedSketches: 1 },
    ] });
    assert.equal(row.pendingQ, expected.projectedPendingQuintessence);
    assert.ok(comparePendingQuintessence(row.pendingQ, result.baseline) > 0);
  }
});

test("deadline ranking keeps exponents beyond Number range and prefers synthesis on rounding ties", () => {
  const idleWin = sketch("idle");
  const state = { redrawCount: 1, pendingQuintessence: "9.99999e399", totalQuintessenceGained: "1e401",
    concepts: { Graphite: "1e395" } };
  const tied = compare([idleWin], state);
  assert.equal(tied.bestId, null);
  assert.equal(Number(tied.baseline), Infinity);
  assert.equal(comparePendingQuintessence(tied.rows[0].pendingQ, tied.baseline, 1e-11), 0);
  assert.equal(comparePendingQuintessence("9.99999999999999e400", "1e401", 1e-11), 0);
  assert.equal(comparePendingQuintessence("0", "1e-400", 1e-11), -1);

  const boosted = compare([idleWin], { ...state, fundamentals: { maxVictories: 1, quintessencePinnacle: 1 } });
  assert.equal(boosted.bestId, null);
  assert.equal(boosted.negligibleGain, true);
  assert.ok(comparePendingQuintessence(boosted.rows[0].pendingQ, boosted.baseline) > 0);
});

test("a farm is recommended only when it adds at least 1% of the pending Q", () => {
  // One maxed sketch raises production by (1 + (1 + 100) / 10000), so the share of Q already pending sets the gain.
  const at = (pendingQuintessence, options) => compare([sketch("idle")], { redrawCount: 1, totalQuintessenceGained: "1e9",
    pendingQuintessence, concepts: { Graphite: "1e6" }, fundamentals: { maxVictories: 400, quintessencePinnacle: 1 },
    sketchVictories: { idle: 399 } }, options);
  const clear = at("0");
  assert.equal(clear.bestId, "idle");
  assert.equal(clear.negligibleGain, undefined);
  const small = at("9e8");
  assert.ok(comparePendingQuintessence(small.rows[0].pendingQ, small.baseline) > 0);
  assert.equal(small.bestId, null);
  assert.equal(describeBoardQ(small).title, "Synthesize until redraw");
  assert.match(describeBoardQ(small).summary, /Fights on this board add less than 1% to that\.$/);
  const due = describeBoardQ({ ...small, horizonSeconds: 180, redrawDue: true });
  assert.deepEqual([due.type, due.title], ["synthesis_only", "Redraw in about 3 min"]);
  // A chosen goal is ranked by its chance, where a small gain can decide.
  assert.equal(at("9e8", { pendingQGoal: small.rows[0].pendingQ }).bestId, "idle");
});

test("the next move names the redraw time only when the forecast reaches it", () => {
  const titleFor = totalQuintessenceGained => {
    const state = { ...steam, redrawCount: 1, totalQuintessenceGained, activeTime: 60,
      concepts: { Graphite: "1000", Wax: "1" }, conceptMilestones: { Graphite: 1, Wax: 1 } };
    const { best } = planRedrawTiming(state);
    return [best.seconds > 86400, analyzeBoard([sketch("idle")], state).nextAction.title];
  };
  const [late, lateTitle] = titleFor("1e8");
  assert.deepEqual([late, lateTitle], [true, "Synthesize until redraw"]);
  const [soonLate, soonTitle] = titleFor("1e5");
  assert.equal(soonLate, false);
  assert.match(soonTitle, /^Redraw in about 12\.5 min$/);
});

test("the start of a run farms on instead of naming a redraw time", () => {
  const early = { ...steam, redrawCount: 10, totalQuintessenceGained: "1e8", activeTime: 3,
    concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 }, maxReachedConceptMilestones: { Graphite: 1, Wax: 1 },
    fundamentals: { maxVictories: 20 }, multiverse: { currentUniverseId: "mv-easy-5" } };
  const timing = planRedrawTiming(early);
  assert.notEqual(timing.status, "rising");
  assert.equal(timing.early.missing, "Wax");
  assert.equal(Number(timing.early.averageQuintessence), 1e7);
  assert.equal(redrawVerdict(timing, 0, 0).headline, "Keep playing this run");
  assert.match(timingSummary(timing)[0], /^Keep playing this run\. It has no Wax Concept yet and would pay .+ against 1\.00e7 Q for your average redraw\./);
  const board = [sketch("idle", "scrap", 1, [{ name: "Graphite", amount: 5 }])];
  assert.match(analyzeBoard(board, early).nextAction.title, /idle$/);
  // A board without a winnable fight has nothing to wait for.
  assert.doesNotMatch(analyzeBoard([sketch("wall", "scrap", 1e12)], early).nextAction.title, /wall/);
  // A regained Concept, or a payout above the average, makes the best moment count again.
  for (const change of [{ conceptMilestones: { Graphite: 1, Wax: 1 } }, { totalQuintessenceGained: "1" }, { maxReachedConceptMilestones: {} }]) {
    assert.equal(planRedrawTiming({ ...early, ...change }).early, undefined);
  }
});

test("the board forecast, not the average payout, decides whether a run is still early", () => {
  // Many short runs keep the average payout below what this run already pays.
  const state = { ...steam, redrawCount: 1000, totalQuintessenceGained: "1", activeTime: 3,
    concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 }, maxReachedConceptMilestones: { Graphite: 1, Wax: 1 },
    fundamentals: { maxVictories: 20 }, multiverse: { currentUniverseId: "mv-easy-5" } };
  const plain = planRedrawTiming(state);
  assert.equal(plain.early, undefined);
  const bestLog = Math.log10(Number(plain.best.perHour));
  // Q that earns `times` the best rate without further wins, at one run length.
  const forecast = (times, seconds = 2700) => [{ seconds: 900, log10Q: null },
    { seconds, log10Q: bestLog + Math.log10(times) + Math.log10((seconds + plain.overheadSeconds) / 3600) }];
  const early = planRedrawTiming(state, { boardForecast: forecast(2) });
  assert.equal(early.early.missing, "Wax");
  assert.equal(early.early.board.seconds, 2700);
  assert.ok(Math.abs(Number(early.early.board.perHour) / Number(plain.best.perHour) - 2) < 1e-6);
  assert.equal(redrawVerdict(early, 0, 0).headline, "Keep playing this run");
  assert.match(timingSummary(early)[0], /no Wax Concept yet\. With the wins still to come, the forecast for this board is .+ Q after 45 min/);
  // Short runs that earn about as much, a passed moment or a regained Concept keep the redraw time.
  assert.equal(planRedrawTiming(state, { boardForecast: forecast(1.1) }).early, undefined);
  assert.equal(planRedrawTiming({ ...state, activeTime: 3000 }, { boardForecast: forecast(50) }).early, undefined);
  assert.equal(planRedrawTiming({ ...state, conceptMilestones: { Graphite: 1, Wax: 1 } }, { boardForecast: forecast(2) }).early, undefined);
  // The forecast also overrules a high average, so short runs that pay best stay short.
  const rich = { ...state, redrawCount: 10, totalQuintessenceGained: "1e30" };
  assert.ok(planRedrawTiming(rich).early);
  assert.equal(planRedrawTiming(rich, { boardForecast: forecast(1.1) }).early, undefined);

  const board = [sketch("idle", "scrap", 1, [{ name: "Graphite", amount: 5 }])];
  const title = redrawContext => analyzeBoard(board, state, { redrawContext }).nextAction.title;
  assert.match(title(null), /^Redraw/);
  assert.doesNotMatch(title({ boardForecast: forecast(2) }), /^Redraw/);
  // Without a winnable fight the forecast's wins will not come, so the advice stays the same as without it.
  const wall = [sketch("wall", "scrap", 1e12)];
  const late = { ...state, activeTime: 600, pendingQuintessence: "1e9" };
  const stuck = planRedrawTiming(late, { boardForecast: forecast(1e15) });
  assert.deepEqual([stuck.status, stuck.early.missing], ["now", "Wax"]);
  for (const boardForecast of [null, forecast(1e15)]) {
    assert.equal(analyzeBoard(wall, late, { redrawContext: { boardForecast } }).nextAction.title, "Redraw now");
  }
});

test("only eligible visible targets are compared, including rematches below the victory limit", () => {
  const board = ["rematch", "hidden", "row-hidden", "retired", "maxed", "off-board"].map(id => sketch(id));
  const result = compare(board, { availableSketches: ["rematch", "hidden", "row-hidden", "retired", "maxed"],
    hiddenSketches: ["hidden"], multiverse: { retiredSketchIds: ["retired"] }, fundamentals: { maxVictories: 2 },
    sketchVictories: { rematch: 1, maxed: 2 }, sketchRunVictories: { rematch: 1 } },
  { rows: [{ id: "row-hidden", hidden: true }, { id: "off-board" }, { id: "rematch", runVictories: 1 }] });
  assert.deepEqual(result.rows.map(row => row.id), ["rematch"]);
  assert.equal(result.rows[0].wins, 1);
  assert.equal(result.rows[0].credits, 1);
});

test("the first victory and the victory cap can clear the gallery for the synthesis bonus", () => {
  const result = compare([sketch("higher", "framed"), sketch("lower", "rough")], {
    glossaryUnlocks: ["higher", "lower"], availableSketchCountsByRarity: { framed: 1, rough: 1 },
    multiverse: { currentUniverseId: "mv-medium-2", resolvedEffects: { emptyGalleryQuintessenceMultiplier: 1 } },
  });
  const [higher, lower] = result.rows;
  assert.equal(result.bestId, "higher");
  assert.ok(Math.abs(Number(higher.pendingQ) - (20 - higher.fightSeconds)) < 1e-8);
  assert.equal(comparePendingQuintessence(lower.pendingQ, result.baseline, 1e-11), 0);
  assert.equal(result.routes.some(route => route.steps[0].id === "higher" && route.steps[1].id === "lower"), false);
});

test("a battle finishing outside the deadline earns no payout and leaves the synthesis result", () => {
  const result = compare([sketch("late", "opus", 1, [{ name: "Graphite", amount: 3.2e9 }])], {}, { farmSeconds: 0.1 });
  assert.equal(result.complete, true);
  assert.equal(result.bestId, null);
  assert.equal(result.rows[0].status, "outside_window");
  assert.equal(result.rows[0].pendingQ, result.baseline);
  assert.equal(result.rows[0].wins, 0);
  assert.deepEqual(result.rows[0].resources, {});
});

test("failed attempts and recovery delay a payout at the same deadline", () => {
  const brief = sketch("brief", "rough", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  brief.stats.dodge = 60;
  const options = { farmSeconds: 1000, trials: 24, maxSeconds: 0.51 };
  const fast = compare([brief], { fundamentals: { maxVictories: 1, fleePenalty: 0 } }, options);
  const slow = compare([brief], { fundamentals: { maxVictories: 1, fleePenalty: 10 } }, options);
  assert.equal(fast.rows[0].wins, 1);
  assert.equal(slow.rows[0].wins, 1);
  assert.deepEqual(fast.rows[0].resources, slow.rows[0].resources);
  assert.ok(slow.rows[0].fightSeconds > fast.rows[0].fightSeconds);
  assert.ok(comparePendingQuintessence(fast.rows[0].pendingQ, slow.rows[0].pendingQ) > 0);
});

test("when recovery exceeds the deadline, early wins keep their payout and retries earn zero", () => {
  const target = overkillTarget(3.2e9);
  target.stats.dodge = 60;
  target.stats.maxHp = 1;
  const state = { ...overkillSave, playerStats: { ...overkillStats, attackSpeed: 500, accuracy: 0 },
    fundamentals: { maxVictories: 1, fleePenalty: 10 } };
  const options = { ...overkillOptions, farmSeconds: 2, maxSeconds: 0.51, seed: "early-payout-2" };
  const slow = compare([target], state, options);
  const fast = compare([target], { ...state, fundamentals: { ...state.fundamentals, fleePenalty: 0 } }, options);
  const [row] = slow.rows;
  const win = estimateSteamQuintessence({ ...steam, ...state }, { horizonSeconds: 2,
    phases: [{ seconds: 0.5, victoryRarity: "rough", victories: 1, maxedSketches: 1, currencyGains: { Graphite: 3.2e9 } }] });
  assert.equal(row.wins, 8 / 24);
  assert.equal(row.softcapProbability, 8 / 24);
  assert.ok(Math.abs(row.secondsToSoftcap - win.secondsToSoftcap) < 1e-12);
  assert.ok(Math.abs(Number(row.pendingQ) - Number(win.projectedPendingQuintessence) / 3) < 1e-9);
  assert.ok(fast.rows[0].wins > row.wins);
  assert.equal(slow.bestId, "test");
});

function rareWinBoss(maxHp = 12) {
  const boss = sketch("boss", "rough", maxHp, [{ name: "Graphite", amount: 3.2e9 }]);
  Object.assign(boss.stats, { attack: 1e6, attackSpeed: 1400, minDamage: 100, maxDamage: 100, accuracy: 100 });
  return boss;
}

const rareWinState = {
  playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100, critChance: 1 },
  fundamentals: { maxVictories: 1, deathRecovery: 5, rewardDecay: 0 },
};
const rareWinOptions = { trials: 100, maxSeconds: 5, farmSeconds: 600, seed: "2" };

test("rare wins get an independent fight sample and realistic retries across seeds", () => {
  const odds = [];
  for (const seed of ["0", "2", "7", "9", "13", "15"]) {
    const options = { ...rareWinOptions, seed };
    const plan = compare([rareWinBoss()], rareWinState, options);
    const [row] = plan.rows;
    assert.equal(plan.bestId, "boss");
    assert.equal(plan.complete, true);
    assert.ok(row.combatSample.trials > 24 && row.combatSample.trials <= 2048);
    assert.ok(row.combatSample.wins > 0);
    assert.ok(row.wins > 0.35 && row.wins < 0.85, `seed ${seed} estimated ${row.wins}`);
    odds.push(row.wins);
  }
  // Independent full-session simulation wins about 59% of the time.
  const mean = odds.reduce((sum, odds) => sum + odds, 0) / odds.length;
  assert.ok(Math.abs(mean - 0.59) < 0.08);

  const plan = compare([rareWinBoss()], rareWinState, rareWinOptions);
  assert.deepEqual(compare([rareWinBoss()], rareWinState, rareWinOptions), plan);
  const { wins, trials } = plan.combatSample;
  assert.match(describeBoardQ(plan).detail, new RegExp(`${wins} wins in ${trials} fights.*95% CI.*uncertain`));
});

test("a rare combat win only pays out if it fits before redraw", () => {
  const options = { ...rareWinOptions, seed: "rare-deadline-0" };
  const before = compare([rareWinBoss()], rareWinState, { ...options, farmSeconds: 0.5 });
  const after = compare([rareWinBoss()], rareWinState, { ...options, farmSeconds: 2 });
  assert.deepEqual(before.combatSample, after.combatSample);
  assert.ok(before.combatSample.wins > 0);
  assert.equal(before.rows[0].status, "outside_window");
  assert.equal(before.rows[0].pendingQ, before.baseline);
  assert.equal(before.bestId, null);
  assert.equal(after.bestId, "boss");
  assert.ok(after.rows[0].wins > 0 && after.rows[0].wins < 0.05);
});

test("no wins after the expanded sample leaves synthesis ahead with explicit uncertainty", () => {
  const plan = compare([rareWinBoss(1e10)], rareWinState, rareWinOptions);
  assert.equal(plan.bestId, null);
  assert.equal(plan.complete, false);
  assert.equal(plan.rows[0].status, "no_sampled_win");
  assert.equal(plan.rows[0].pendingQ, plan.baseline);
  assert.equal(plan.combatSample.wins, 0);
  assert.ok(plan.combatSample.trials > 24);
  assert.equal(plan.combatSample.interval.lower, 0);
  assert.ok(plan.combatSample.interval.upper > 0);
  assert.match(describeBoardQ(plan).detail, /0 wins in \d+ fights.*Rare wins could change which option leads/);
});

test("a zero-win sample and missing catalog entries leave a partial comparison with the best known estimate", () => {
  const easy = sketch("easy", "opus", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  const impossible = sketch("hard", "masterpiece", 1e10);
  const result = compare([easy, impossible], { availableSketches: ["easy", "hard", "missing"] }, { maxSeconds: 1 });
  assert.equal(result.status, "ok");
  assert.equal(result.complete, false);
  assert.equal(result.bestId, "easy");
  assert.deepEqual(result.rows.map(row => row.status), ["ok", "no_sampled_win", "unavailable"]);
  assert.equal(result.rows[1].wins, 0);
  assert.equal(result.rows[1].pendingQ, result.baseline);
  assert.equal(result.rows[2].pendingQ, null);
  assert.equal(result.combatSample.id, "hard");
  const summary = describeBoardQ(result);
  assert.match(summary.detail, /0 wins in \d+ fights.*Rare wins could change which option leads/);
  assert.doesNotMatch(summary.detail, /projected advantage uncertain/);
  assert.doesNotMatch(summary.summary, /0 wins in \d+ fights|Some routes could not be fully evaluated/);
  assert.ok(summary.evidence.some(line => /0 wins in \d+ fights.*Rare wins could change which option leads/.test(line)));
});

test("a capped route can lead with the modeled fight prefix in a partial comparison", () => {
  const easy = sketch("easy", "scrap", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  const result = compare([easy], { fundamentals: { maxVictories: 5000 } }, { farmSeconds: 1e5, trials: 1 });
  assert.equal(result.complete, false);
  assert.equal(result.bestId, "easy");
  assert.equal(result.rows[0].status, "capped");
  assert.equal(result.rows[0].reason, "fight_budget");
  assert.equal(result.rows[0].wins, 4096);
  assert.ok(comparePendingQuintessence(result.rows[0].pendingQ, result.baseline) > 0);

  const withGoal = compare([easy], { fundamentals: { maxVictories: 5000 } },
    { farmSeconds: 1e5, trials: 1, pendingQGoal: "1" });
  assert.equal(withGoal.goalDecisionAvailable, false);
  assert.equal(withGoal.baselineGoalChance, 1);
  assert.equal(withGoal.bestId, null);
  assert.equal(withGoal.rows[0].goalChance, null);
});

test("long streaks receive equal trial budgets regardless of target order", () => {
  const first = sketch("aaa", "scrap", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  const second = sketch("bbb", "scrap", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  const state = { fundamentals: { maxVictories: 5000 } };
  const options = { farmSeconds: 1e5, trials: 24 };
  const forward = compare([first, second], state, options);
  const reverse = compare([second, first], state, options);
  assert.equal(forward.complete, false);
  assert.equal(forward.bestId, "aaa");
  assert.equal(reverse.bestId, "aaa");
  assert.deepEqual(forward.rows, [...reverse.rows].reverse());
  assert.equal(forward.rows[0].wins, forward.rows[1].wins);
  assert.ok(forward.rows[0].wins > 0 && forward.rows[0].wins < 4096);
  assert.ok(forward.rows.every(row => row.status === "capped" && row.reason === "trial_budget"));
});

test("an unknown board or unsupported synthesis state has no ranking while a known empty board recommends synthesis", () => {
  assert.equal(compare([], { availableSketches: undefined }).reason, "missing_board");
  assert.equal(compare([], { concepts: undefined }).reason, "missing_synthesis_state");
  assert.equal(compare([]).complete, true);
  assert.equal(compare([]).bestId, null);
});

test("the next move keeps the drawing and odds of the first fight on a switched Q route", () => {
  const row = { id: "guillotine", name: "Guillotine", winRate: 1, trials: 100 };
  const activeSketches = [row, { id: "artziri", name: "Artziri", winRate: 0.02, trials: 100 }];
  const analysis = { nextMoveGoal: "board", activeSketches, recommendation: { action: "farm_for_q", targetId: "guillotine" },
    nextAction: { type: "farm_for_q", title: "Farm Guillotine → Artziri", detail: "" } };
  const move = describeNextMove(analysis);
  assert.equal(move.subject, row);
  assert.equal(move.stats[0][0], "Win chance");
  const redraw = { ...analysis, recommendation: { action: "redraw", targetId: null }, nextAction: { type: "redraw", title: "Redraw now", detail: "" } };
  assert.equal(describeNextMove(redraw).subject, null);
});

test("fight odds stream before the Q comparison decides the next move", () => {
  const sketches = { farm: sketch("farm", "scrap", 1, [{ name: "Graphite", amount: 1e9 }]) };
  const state = { ...steam, availableSketches: ["farm"] };
  const boards = [];
  const result = createWebAnalysis({ sketches, targetId: "farm", trials: 4, maxSeconds: 8, redrawInSeconds: 10, nextMoveGoal: "board",
    save: { meta: { profile: "steam" }, version: 87, state } }, undefined, (board, decision) => boards.push({ board, decision }));
  assert.equal(boards.length, 2);
  assert.equal(boards[0].decision, undefined);
  assert.deepEqual(boards[0].board, result.activeSketches);
  assert.deepEqual(boards[1].decision.recommendation, result.recommendation);
});

test("redraw-now rate check averages per-path integer phases and does not treat unsupported forecasts as a loss", () => {
  const baseState = {
    ...steam,
    activeTime: 7200,
    redrawCount: 1,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e9",
    concepts: { Graphite: "1" },
    conceptMilestones: { Graphite: 1 },
    playerStats: overkillStats,
    fundamentals: { maxVictories: 3, overkillMultiplier: 1 },
  };
  const timing = planRedrawTiming(baseState);
  assert.equal(timing.status, "now");

  // Half the paths win 3 credits (hitting a high Graphite milestone), half win 1 credit -> fractional average credits (2.0 or 1.5).
  const mixedPaths = [
    { weight: 1, preparationSeconds: 5, phases: [{ seconds: 5, victoryRarity: "rough", victories: 3, maxedSketches: 1, currencyGains: { Graphite: 1e15 } }] },
    { weight: 1, preparationSeconds: 5, phases: [{ seconds: 5, victoryRarity: "rough", victories: 1, maxedSketches: 0, currencyGains: { Graphite: 100 } }] },
  ];
  // Supply a tiny 1h pendingQ so the check must succeed via a later horizon (2h-72h) using per-path integer phases.
  const win = improvesRedrawRate(baseState, timing, {
    horizonSeconds: 3600,
    pendingQuintessence: "1e9",
    baselinePendingQuintessence: "1e9",
    fightSeconds: 5,
    pathPhases: mixedPaths,
  });
  assert.ok(win && !win.unsupported);
  assert.ok(win.horizonSeconds > 3600);
  assert.ok(comparePendingQuintessence(win.pendingQuintessence, win.baselinePendingQuintessence) > 0);

  // An unsupported forecast at a later horizon must not be treated as a loss.
  const unsupported = improvesRedrawRate(baseState, timing, {
    horizonSeconds: 3600,
    pendingQuintessence: "1e9",
    baselinePendingQuintessence: "1e9",
    fightSeconds: 5,
    pathPhases: [{ weight: 1, preparationSeconds: 5, phases: [{ seconds: 5, victoryRarity: "rough", victories: 1.5 }] }],
  });
  assert.ok(unsupported);
  assert.equal(unsupported.unsupported, true);
});

test("redraw-now rate check preserves Pinnacle maxedSketches across post-fight horizons", () => {
  // Without maxedSketches, synthesis (1.8e8 Q/h) is below current Q/h (1.97e8 Q/h), so timing.status === "now".
  // With maxedSketches (1.21x Pinnacle), 1h rate is only +1.5% (below MIN_GAIN), while 72h beats redrawing now
  // ONLY because maxedSketches is preserved in the per-path phases.
  const baseState = {
    ...steam,
    activeTime: 18000,
    redrawCount: 1,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e12",
    concepts: { Graphite: "5e4" },
    conceptMilestones: { Graphite: 1 },
    sketchVictories: { pinnacle_boss: 1999 },
    fundamentals: { maxVictories: 2000, quintessencePinnacle: 1 },
  };
  const timing = planRedrawTiming(baseState);
  assert.equal(timing.status, "now");

  const boss = sketch("pinnacle_boss", "scrap", 1, []);
  const analysis = analyzeBoard([boss], baseState, { seed: "pinnacle-redraw-now" });
  assert.equal(analysis.recommendation.action, "farm_for_q");
  assert.equal(analysis.recommendation.targetId, "pinnacle_boss");
  assert.ok(analysis.recommendation.qPlan.recommended.horizonSeconds > 3600);
  assert.doesNotMatch(analysis.nextAction.summary, /at redraw in 1 h/);
  assert.match(analysis.nextAction.summary, /at redraw in \d+(\.\d+)? h/);
});

test("redraw-now rate check tests every projected board fight and reports the winning horizon", () => {
  const baseState = {
    ...steam,
    activeTime: 3600,
    redrawCount: 1,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e9",
    concepts: { Graphite: "1", Wax: "1" },
    conceptMilestones: { Graphite: 1, Wax: 1 },
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 },
    fundamentals: { maxVictories: 1 },
  };
  const stateWithWax = { ...baseState, availableSketches: ["slow_a", "fast_b"] };
  assert.equal(planRedrawTiming(stateWithWax).status, "now");

  // Slow fight (~2000s) gives a Graphite reward that leads at 1h, but does not beat current Q/h at any horizon.
  const slow = sketch("slow_a", "rough", 20000, [{ name: "Graphite", amount: 1e6 }]);
  // Fast fight (1s) gives Wax that compounds into higher Q/h at a later horizon (>1h).
  const fastDelayed = sketch("fast_b", "masterpiece", 10, [{ name: "Wax", amount: 1e12 }]);

  const analysis = analyzeBoard([slow, fastDelayed], stateWithWax, { maxSeconds: 2500, seed: "every-row-redraw-now" });
  assert.equal(analysis.recommendation.action, "farm_for_q");
  assert.equal(analysis.recommendation.targetId, "fast_b");
  assert.ok(analysis.recommendation.qPlan.recommended.horizonSeconds > 3600);
  assert.match(analysis.nextAction.summary, /at redraw in \d+(\.\d+)? h/);
});

test("redraw-now rate check does not credit already-affordable manual milestones to a tiny fight", () => {
  // Without Conceptual Bridge, Graphite 1e12 can already buy manual milestones by hand.
  // planRedrawTiming uses milestonePolicy "bridge" and returns "now".
  // A fight adding a tiny reward must NOT cancel "Redraw now" by taking credit for the manual milestone jump.
  const stateWithManualMilestone = {
    ...steam,
    activeTime: 7200,
    redrawCount: 1,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e9",
    conceptualBridgeUnlocked: false,
    concepts: { Graphite: "1" },
    conceptMilestones: { Graphite: 1 },
    totalEarnedCurrencies: { Graphite: "1e12" },
    availableSketches: ["tiny_fight"],
    fundamentals: { maxVictories: 1 },
  };
  assert.equal(planRedrawTiming(stateWithManualMilestone).status, "now");

  const tiny = sketch("tiny_fight", "scrap", 1, [{ name: "Graphite", amount: 1 }]);
  const analysis = analyzeBoard([tiny], stateWithManualMilestone, { seed: "manual-milestone-mismatch" });
  assert.equal(analysis.recommendation.action, "redraw");
  assert.equal(analysis.recommendation.reason, "redraw_rate_peaked");
});

test("describeNextMove returns evidence so the overlay keeps incomplete-comparison caveats", () => {
  const easy = sketch("easy", "opus", 1, [{ name: "Graphite", amount: 3.2e9 }]);
  const impossible = sketch("hard", "masterpiece", 1e10);
  const plan = compare([easy, impossible], { availableSketches: ["easy", "hard", "missing"] }, { maxSeconds: 1 });
  const action = describeBoardQ(plan);
  const move = describeNextMove({
    nextMoveGoal: "board",
    activeSketches: [],
    recommendation: { action: "farm_for_q", targetId: "easy", qPlan: plan },
    nextAction: action,
  });
  assert.ok(Array.isArray(move.evidence) && move.evidence.length > 0);
  assert.ok(move.evidence.some(line => /0 wins in \d+ fights.*Rare wins could change which option leads/.test(line)));
  assert.ok(move.evidence.some(line => /Some routes could not be fully evaluated/.test(line)));
});

test("board Q evaluates unrevealed sketches revealed by a visible starter instead of recommending redraw now", () => {
  const baseState = {
    ...steam,
    activeTime: 3600,
    redrawCount: 1,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e9",
    concepts: { Graphite: "1", Wax: "1" },
    conceptMilestones: { Graphite: 1, Wax: 1 },
    fundamentals: { maxVictories: 1, lookahead: 1 },
  };
  assert.equal(planRedrawTiming(baseState).status, "now");

  // Only starter is visible initially (lookahead = 1, no wins yet). Beating starter reveals hidden_gem.
  const starter = sketch("starter", "scrap", 1, []);
  const hiddenGem = sketch("hidden_gem", "masterpiece", 10, [{ name: "Wax", amount: 1e12 }]);
  const analysis = analyzeBoard([starter, hiddenGem], baseState, { seed: "reveal-unrevealed-q" });

  assert.equal(analysis.unrevealedCount, 1);
  assert.equal(analysis.recommendation.action, "farm_for_q");
  assert.equal(analysis.recommendation.targetId, "starter");
  assert.equal(analysis.recommendation.qPlan.unrevealedCount, 1);
  assert.equal(analysis.recommendation.qPlan.unevaluatedUnrevealedCount, undefined);
  assert.equal(analysis.recommendation.qPlan.complete, true);
  assert.match(analysis.nextAction.title, /Farm starter → hidden_gem/);
});

test("redraw-now reports unevaluated deeper unrevealed sketches when a winnable starter can reveal more", () => {
  const baseState = {
    ...steam,
    activeTime: 7200,
    redrawCount: 1,
    pendingQuintessence: "1e9",
    totalQuintessenceGained: "1e9",
    concepts: { Graphite: "1" },
    conceptMilestones: { Graphite: 1 },
    fundamentals: { maxVictories: 1, lookahead: 1 },
  };
  assert.equal(planRedrawTiming(baseState).status, "now");

  // starter reveals mid (1-hop, evaluated), while mid is a wall in front of deep.
  const starter = sketch("starter", "scrap", 1, []);
  const mid = sketch("mid", "scrap", 1e9, []);
  const deep = sketch("deep", "masterpiece", 1, [{ name: "Graphite", amount: 1e15 }]);
  const analysis = analyzeBoard([starter, mid, deep], baseState, { seed: "deeper-unrevealed-redraw" });

  assert.equal(analysis.unrevealedCount, 2);
  assert.equal(analysis.recommendation.action, "redraw");
  assert.equal(analysis.recommendation.reason, "redraw_rate_peaked");
  assert.equal(analysis.recommendation.unevaluatedUnrevealedCount, 1);
  assert.equal(analysis.recommendation.qPlanComplete, false);
  // The switch to the wall found no win, so the comparison names that gap too.
  const evidence = ["1 unrevealed sketch on this board was not evaluated.", "Some routes could not be fully evaluated."];
  assert.deepEqual(analysis.nextAction.evidence, evidence);
  assert.deepEqual(describeNextMove(analysis).evidence, evidence);
});

test("unrevealed sketches behind an unbeatable visible opponent do not mark the board Q comparison incomplete", () => {
  const wall = sketch("wall", "scrap", 1e9, []);
  const behind = sketch("behind", "masterpiece", 1, [{ name: "Graphite", amount: 1e12 }]);
  const plan = compare([wall, behind], { fundamentals: { maxVictories: 1, lookahead: 1 } }, { maxSeconds: 1 });

  assert.equal(plan.unrevealedCount, 1);
  assert.equal(plan.unevaluatedUnrevealedCount, undefined);
  assert.equal(plan.routes.length, 0);
  assert.equal(plan.bestId, null);
});

test("unrevealed switch targets without sketch stats fail validation instead of simulating default stats", () => {
  const starter = sketch("starter", "scrap", 1, []);
  const statlessGem = { id: "gem", name: "gem", rarity: "masterpiece", rewards: [], currencyRewards: [{ name: "Graphite", amount: 1e12 }] };
  const plan = compare([starter, statlessGem], { fundamentals: { maxVictories: 1, lookahead: 1 } }, { farmSeconds: 10, maxSeconds: 8 });

  assert.equal(plan.bestId, null);
  assert.equal(plan.complete, false);
  assert.equal(plan.routesComplete, false);
  assert.equal(plan.unevaluatedUnrevealedCount, 1);
  assert.equal(plan.routes.length, 1);
  assert.equal(plan.routes[0].status, "unavailable");
  assert.equal(plan.routes[0].reason, "missing_sketch_data");
});

test("board Q preserves switch routes when the board is supplied only through rows", () => {
  const board = unlockedBoss();
  const sketches = Object.fromEntries(board.map(entry => [entry.id, entry]));
  const state = { ...steam, fundamentals: { maxVictories: 3 } };
  const rows = board.map(({ id, name, rarity }) => ({ id, name, rarity }));
  const plan = compareBoardQ({ state, sketches, rows, farmSeconds: 4, trials: 4, maxSeconds: 2, seed: "rows-only-switch" });

  assert.ok(plan.routes.length > 0);
  const best = plan.routes.find(route => route.id === plan.bestId);
  assert.ok(best);
  assert.deepEqual(best.steps.map(step => step.id), ["helper", "boss"]);
});

test("clearing the board reaches rewards behind several reveals instead of recommending redraw now", () => {
  const state = { ...steam, activeTime: 7200, redrawCount: 1, pendingQuintessence: "1e9", totalQuintessenceGained: "1e9",
    fundamentals: { maxVictories: 1, lookahead: 1 } };
  assert.equal(planRedrawTiming(state).status, "now");
  const board = [sketch("starter"), sketch("mid"), sketch("deep", "masterpiece", 1, [{ name: "Graphite", amount: 1e15 }])];
  const analysis = analyzeBoard(board, state, { seed: "clear-chain" });
  const { qPlan } = analysis.recommendation;

  assert.equal(analysis.recommendation.action, "farm_for_q");
  assert.equal(analysis.recommendation.targetId, "starter");
  assert.equal(qPlan.bestId, "clear_board");
  assert.equal(qPlan.unevaluatedUnrevealedCount, undefined);
  assert.deepEqual(qPlan.routes.find(route => route.clear).steps.map(step => step.id), ["starter", "mid", "deep"]);
  assert.equal(analysis.nextAction.title, "Clear the board");
  assert.match(analysis.nextAction.summary, /starting with starter, and spend the rewards on shop upgrades\./);
  assert.equal(describeNextMove(analysis).subject.id, "starter");
});

test("a board route that adds nothing over a single opponent loses the tie", () => {
  const plan = compare([sketch("a", "scrap", 1, [{ name: "Graphite", amount: 1e9 }]), sketch("b", "scrap"), sketch("c", "scrap")]);
  assert.ok(plan.routes.some(route => route.clear));
  assert.equal(plan.bestId, "a");
});

test("Q routes keep ready Temporal Skips when fights raise production first", () => {
  const skips = { timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 4 };
  const state = { availableSketches: ["farm"], timeSkipCharges: 2, fundamentals: { maxVictories: 1, ...skips } };
  const board = [sketch("farm", "scrap", 1, [{ name: "Graphite", amount: 1e9 }])];
  const held = compare(board, state).rows[0];
  const now = compare(board, { ...state, timeSkipCharges: 0 }).rows[0];
  assert.equal(held.timeSkipsHeld, true);
  assert.equal(held.timeSkipsUsed, 2);
  assert.equal(now.timeSkipsHeld, undefined);
  const plan = compare(board, state);
  assert.equal(plan.baselineNotes.timeSkipsHeld, undefined);
  assert.match(describeBoardQ(plan).assumptions, /Assumes you use 2 Temporal Skips after the fights/);
});

test("redraw now with ready Temporal Skips says to use them and shows the run without them", () => {
  const state = { ...steam, activeTime: 600, redrawCount: 1, pendingQuintessence: "1e6", totalQuintessenceGained: "1e6",
    concepts: { Graphite: "1e3" }, timeSkipCharges: 2.5,
    fundamentals: { maxVictories: 1, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 60, timeSkipChargeHours: 6, maxTimeSkips: 4 } };
  const analysis = analyzeBoard([sketch("wall", "scrap", 1e12)], state, { seed: "ready-skips" });
  assert.equal(analysis.recommendation.reason, "redraw_rate_peaked");
  assert.equal(analysis.recommendation.timeSkips.ready, 2);
  const move = describeNextMove(analysis);
  assert.equal(move.title, "Use 2 Temporal Skips, then redraw");
  assert.match(move.reasoning, /^Using them now brings this run to .+ Q per hour, and no evaluated fight/);
  assert.match(move.assumptions, /^Without Temporal Skips: .+ Q per hour/);

  const single = analyzeBoard([sketch("wall", "scrap", 1e12)], { ...state, timeSkipCharges: 1 }, { seed: "ready-skips" });
  assert.equal(single.nextAction.title, "Use Temporal Skip, then redraw");
  assert.match(single.nextAction.detail, /^Using it now/);
});

test("a route with paths that never win still says that it keeps the Temporal Skips", () => {
  const board = [sketch("farm", "scrap", 150, [{ name: "Graphite", amount: 1e9 }])];
  const stats = { ...playerStats, attackSpeed: 5000, critChance: 50, critDamage: 200 };
  const plan = compare(board, { playerStats: stats, timeSkipCharges: 2,
    fundamentals: { maxVictories: 1, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6, maxTimeSkips: 4 } },
  { farmSeconds: 8, trials: 24 });
  const [row] = plan.rows;
  assert.ok(row.wins > 0 && row.wins < 1, String(row.wins));
  assert.equal(row.timeSkipsHeld, true);
  assert.match(describeBoardQ(plan).assumptions, /Temporal Skips after the fights/);
});

test("a pending Q goal leaves out the board route, which has no goal chance", () => {
  const board = ["a", "b", "c"].map(id => sketch(id, "scrap", 1, [{ name: "Graphite", amount: 1e6 }]));
  assert.ok(compare(board).routes.some(route => route.clear));
  assert.ok(!compare(board, {}, { pendingQGoal: "100" }).routes.some(route => route.clear));
});

test("clearing the board uses the Battle Speedup left in the save, then normal speed", () => {
  const board = ["a", "b", "c"].map(id => sketch(id, "scrap", 1000));
  const stats = { ...playerStats, attackSpeed: 1000 };
  const seconds = activeBattleSpeedupRemainingSeconds => compare(board, { playerStats: stats, activeBattleSpeedupRemainingSeconds,
    fundamentals: { maxVictories: 1, battleSpeedupRate: 2 } }, { farmSeconds: 100, maxSeconds: 60 }).routes.find(route => route.clear).fightSeconds;
  const normal = seconds(0);
  assert.ok(Math.abs(seconds(1000) - normal / 2) < 0.5, `${seconds(1000)} against ${normal}`);
  const partly = seconds(normal / 4);
  assert.ok(partly > normal / 2 + 1 && partly < normal - 1, `${partly} against ${normal}`);
});

test("an opponent the board route reveals but does not fight stays unevaluated", () => {
  const state = { ...steam, activeTime: 7200, redrawCount: 1, pendingQuintessence: "1e9", totalQuintessenceGained: "1e9",
    fundamentals: { maxVictories: 1, lookahead: 1 } };
  const board = [sketch("a"), sketch("b"), sketch("c"), sketch("wall", "masterpiece", 1e9, [{ name: "Graphite", amount: 1e15 }])];
  const analysis = analyzeBoard(board, state, { seed: "revealed-wall" });
  assert.equal(analysis.recommendation.action, "redraw");
  assert.equal(analysis.recommendation.unevaluatedUnrevealedCount, 1);
  assert.equal(analysis.recommendation.qPlanComplete, false);
});
