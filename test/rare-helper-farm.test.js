import assert from "node:assert/strict";
import test from "node:test";
import { runMonteCarlo } from "../src/combat.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { expectedSecondsPerWin } from "../src/farm-timing.js";
import { projectGoldMeditation } from "../src/meditation-plan.js";
import { screenRareHelperOpenings } from "../src/rare-helper-farm.js";
import { projectVictories } from "../src/route.js";
import { mergeRarePlans, rankTargetFarms } from "../src/target-farm.js";

function fixture({ overkillMultiplier = 0, maxVictories = 20, studyStats, helperRewards, helperHp = 20 } = {}) {
  const baseStats = { maxHp: 50, attack: 10, attackSpeed: 1000, minDamage: 90, maxDamage: 110,
    critChance: 10, critDmg: 180, accuracy: 90 };
  const helper = { id: "helper", rarity: "rough", stats: { maxHp: helperHp, attack: 1000, attackSpeed: 1400,
    ...(!studyStats && { critDmg: 150 }) }, rewards: helperRewards ?? [{ statName: "attack", amount: 12 }] };
  const boss = { id: "boss", rarity: "rough", stats: { maxHp: 100, attack: 0, attackSpeed: 100000 } };
  const sketches = { helper, boss, ...(studyStats && { study: { id: "study", rarity: "rough", stats: studyStats } }) };
  const state = { saveProfile: "steam", playerStats: baseStats, battleStats: { critDmg: 30 }, availableSketches: Object.keys(sketches),
    sketchVictories: {}, preBattleMeditationUnlocked: true, fundamentals: { maxVictories, rewardDecay: 0, overkillMultiplier } };
  const assumptions = combatAssumptionsFromSave(state);
  const initial = runMonteCarlo({ player: baseStats, enemy: helper.stats, seed: "rare:helper", trials: 32, maxSeconds: 5, assumptions });
  return { rows: [{ id: "helper", ...initial }], state, sketches, baseStats, targetId: "boss", trials: 128,
    maxSeconds: 5, seed: "rare:boss", boardSeed: "rare", assumptions };
}

test("refines a zero-win helper with guaranteed self-meditation and projects a reachable target gain", () => {
  const options = fixture();
  assert.equal(options.rows[0].winRate, 0);
  const { best, baseline } = rankTargetFarms(options);
  assert.equal(best.id, "helper");
  assert.equal(best.wins, 2);
  assert.ok(best.afterWinRate > baseline.winRate);
  assert.ok(best.opening.winRate > 0 && best.opening.winRate < 0.15);
  assert.ok(best.opening.trials > options.rows[0].trials);
  assert.ok(best.opening.afterFirstWinRate > 0.9);
  assert.ok(best.seconds > best.opening.seconds);
  assert.deepEqual(best.opening.meditation.stats, ["critDmg"]);
  assert.equal(best.opening.meditation.id, "helper");
  assert.deepEqual(best, rankTargetFarms(options).best);
});

test("a faster rare opening can beat a viable ordinary farm", () => {
  const options = fixture();
  const common = { id: "common", rarity: "rough", stats: { maxHp: 400, attack: 0, attackSpeed: 100000,
    minDamage: 100, maxDamage: 100 }, rewards: [{ statName: "attack", amount: 10 }] };
  options.sketches.common = common;
  options.state.availableSketches.push(common.id);
  options.state.sketchVictories.common = 19;
  options.helperMaxSeconds = 600;
  const commonRow = { id: common.id, ...runMonteCarlo({ player: options.baseStats, enemy: common.stats, seed: "rare:common",
    trials: 32, maxSeconds: options.helperMaxSeconds, assumptions: options.assumptions }) };
  assert.equal(commonRow.winRate, 1);
  assert.equal(rankTargetFarms({ ...options, rows: [commonRow] }).best.id, common.id);
  const plan = rankTargetFarms({ ...options, rows: [commonRow, ...options.rows] });
  assert.equal(plan.best.id, "helper");
  assert.equal(plan.runnerUp.id, common.id);
  assert.ok(plan.best.pointsPerMinute > plan.runnerUp.pointsPerMinute);
  assert.equal(plan.rareSearch.candidates, 1);
  assert.ok(plan.rareSearch.trialsUsed <= plan.rareSearch.trialBudget);
});

test("refines a zero-win helper without meditation when its first win is still possible", () => {
  const options = fixture({ helperHp: 19.5 });
  options.state.preBattleMeditationUnlocked = false;
  assert.equal(options.rows[0].winRate, 0);
  const { best } = rankTargetFarms(options);
  assert.ok(best.opening.winRate > 0 && best.opening.winRate < 0.02);
  assert.equal(best.opening.meditation, undefined);
  assert.ok(best.opening.afterFirstWinRate > 0.9);
});

test("reports the opening when a rare helper ranks first with its gold meditation already active", () => {
  const options = fixture();
  const { state, stats } = projectGoldMeditation({ ...options, meditation: { stats: ["critDmg"], multiplier: 1.15 } });
  const initial = runMonteCarlo({ player: stats, enemy: options.sketches.helper.stats, seed: "rare:helper",
    trials: 128, maxSeconds: options.maxSeconds, assumptions: options.assumptions });
  assert.ok(initial.winRate > 0 && initial.winRate < 0.15);
  const { best } = rankTargetFarms({ ...options, state, baseStats: stats, rows: [{ id: "helper", ...initial }] });
  assert.equal(best.id, "helper");
  assert.ok(best.opening.trials > initial.trials);
  assert.ok(best.opening.afterFirstWinRate > 0.9);
  assert.equal(best.opening.meditation, undefined);
});

test("a refined opening does not keep the board's chained odds", () => {
  const options = fixture({ helperHp: 19.5 });
  Object.assign(options.state, { autoChallengeActive: true, autoChallengeUnlocked: true });
  options.rows[0] = { ...options.rows[0], wins: 1, trials: 100, winRate: 0.01, chained: { winRate: 0.01, avgSeconds: 5, timeoutRate: 0 } };
  const { variants } = screenRareHelperOpenings(options);
  assert.ok(variants.length);
  for (const { row, state } of variants) {
    assert.notEqual(row.chained?.winRate, 0.01);
    assert.ok(row.chained || expectedSecondsPerWin(row, state) === expectedSecondsPerWin({ ...row, chained: undefined }, state));
  }
});

test("one observed board win still allows a faster meditation opening", () => {
  const options = fixture({ helperHp: 19.5 });
  const row = { ...options.rows[0], wins: 1, trials: 100, winRate: 0.01 };
  const { best } = rankTargetFarms({ ...options, rows: [row] });
  assert.equal(best.opening.meditation.id, "helper");
  assert.ok(best.opening.winRate > row.winRate);
});

test("uses a guaranteed alternate meditation, accounts for cooldown and replaces the saved buffs", () => {
  const options = fixture({ studyStats: { critDmg: 150 } });
  options.state.lastSaveTime = 100000;
  options.state.meditationCooldownStart = 95000;
  options.state.fundamentals.meditationCooldownMax = 15;
  options.state.battleStats.armor = 10;
  options.baseStats.armor = 20;
  options.state.activeMeditationBuffs = [{ stat: "armor", multiplier: 2 }];
  const original = structuredClone(options.state);
  const { best } = rankTargetFarms(options);
  const { meditation } = best.opening;
  assert.equal(meditation.id, "study");
  assert.equal(meditation.cooldownSeconds, 10);
  const [variant] = screenRareHelperOpenings(options).variants;
  assert.equal(best.opening.seconds, 10 + expectedSecondsPerWin(variant.row, variant.state));
  const projected = projectGoldMeditation({ ...options, meditation });
  assert.equal(projected.stats.armor, 10);
  assert.deepEqual(projected.state.activeMeditationBuffs, [{ stat: "critDmg", multiplier: meditation.multiplier }]);
  assert.deepEqual(options.state, original);
});

test("weights the follow-up rate by observed credit payouts and leaves capped branches finished", () => {
  const options = fixture({ overkillMultiplier: 20, maxVictories: 2 });
  const { best } = rankTargetFarms(options);
  const [variant] = screenRareHelperOpenings(options).variants;
  const counts = variant.row.winCreditCounts;
  assert.ok(counts[1] > 0 && counts[2] > 0 && counts[3] > 0);
  assert.equal(best.wins, 2);
  assert.equal(best.upTo, true);
  const next = projectVictories({ state: variant.state, baseStats: variant.stats, sketches: options.sketches,
    ids: ["helper"], steamVictoriesPerFight: 1 });
  const after = runMonteCarlo({ player: next.stats, enemy: options.sketches.helper.stats, assumptions: options.assumptions,
    seed: "rare:helper:rare-opening:followup", trials: best.opening.afterFirstWinTrials, maxSeconds: options.maxSeconds });
  assert.equal(best.opening.rematchAvailability, counts[1] / variant.row.wins);
  assert.ok(Math.abs(best.opening.afterFirstWinRate - after.winRate) < 1e-12);
});

test("does not assume a lucky meditation draw or credit a gain from meditation alone", () => {
  assert.equal(rankTargetFarms(fixture({ studyStats: { critDmg: 150, regen: 10 } })).best, null);
  const withoutRewards = fixture({ helperRewards: [] });
  withoutRewards.sketches.boss.stats.maxHp = 59;
  const [variant] = screenRareHelperOpenings(withoutRewards).variants;
  const targetOdds = player => runMonteCarlo({ player, enemy: withoutRewards.sketches.boss.stats,
    trials: withoutRewards.trials, assumptions: withoutRewards.assumptions, seed: withoutRewards.seed,
    maxSeconds: withoutRewards.maxSeconds }).winRate;
  assert.ok(targetOdds(variant.stats) > targetOdds(withoutRewards.baseStats));
  assert.equal(rankTargetFarms(withoutRewards).best, null);
});

test("rejects unavailable and capped helpers before spending the bounded probe budget", () => {
  for (const change of [
    { availableSketches: ["boss"] }, { hiddenSketches: ["helper"] }, { sketchVictories: { helper: 20 } },
    { multiverse: { retiredSketchIds: ["helper"] } },
  ]) {
    const options = fixture();
    Object.assign(options.state, change);
    assert.deepEqual(screenRareHelperOpenings(options), { variants: [], trialsUsed: 0 });
    assert.equal(rankTargetFarms(options).best, null);
  }
  const options = fixture();
  const maxTrials = 53;
  const probe = screenRareHelperOpenings({ ...options, maxTrials, reportCoverage: true });
  assert.ok(probe.trialsUsed > 0 && probe.trialsUsed <= maxTrials);
  assert.equal(probe.trialBudget, maxTrials);
  assert.equal(probe.limited, true);
});

test("a slower meditation opening does not displace a faster ordinary plan for the same helper", () => {
  const ordinary = { id: "helper", pointsPerMinute: 21.43, seconds: 140 };
  const rare = { id: "helper", pointsPerMinute: 4.69, seconds: 640, opening: { meditation: { id: "helper" } } };
  const other = { id: "other", pointsPerMinute: 10, seconds: 300 };
  assert.deepEqual(mergeRarePlans([rare], [ordinary, other]), [ordinary, other]);
  const fasterRare = { ...rare, pointsPerMinute: 30, seconds: 100 };
  assert.deepEqual(mergeRarePlans([fasterRare], [ordinary, other]), [fasterRare, other]);
  // Without a meditation the rare plan re-measures the same opening, so its larger sample wins.
  const remeasured = { id: "helper", pointsPerMinute: 2, seconds: 900, opening: {} };
  assert.deepEqual(mergeRarePlans([remeasured], [ordinary, other]), [other, remeasured]);
});
