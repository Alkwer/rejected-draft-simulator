import assert from "node:assert/strict";
import test from "node:test";
import { createFightTrace } from "../src/fight-trace.js";
import { createWebAnalysis } from "../src/web-core.js";
import { pairedMeanChange, pairedRateChange } from "../src/paired-comparison.js";
import { planNeededStats, planStatCurve, rankStats, readStartBuffs } from "../src/stat-curve.js";
import { boardBuffedNote } from "../web/board-odds.js";
import { axisTicks, endedBy, valueAt } from "../web/charts.js";
import { followPause, followStatus } from "../web/slot-follow.js";
import { buffSummary, curveSummary, neededSummary, rankingSummary } from "../web/stat-curve.js";
import { formatSensitivity } from "../web/what-if.js";

const sketches = { wall: { id: "wall", name: "Wall", rarity: "opus", stats: { maxHp: 200, attack: 10, attackSpeed: 1000 } } };
const save = { version: 88, meta: { profile: "steam", gameVersion: "v0.9782" }, state: {
  playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 50, maxDamage: 150, armorPen: 0 }, availableSketches: ["wall"],
} };

test("paired trials report the change with doubt even without a single difference", () => {
  const same = pairedRateChange(Array(100).fill(false), Array(100).fill(false));
  assert.equal(same.change, 0);
  assert.ok(same.lower < 0 && same.upper > 0 && same.upper < 0.03);
  const better = pairedRateChange(Array(100).fill(false), Array.from({ length: 100 }, (_, index) => index < 30));
  assert.equal(better.change, 0.3);
  assert.ok(better.lower > 0.19 && better.upper < 0.4);
  assert.deepEqual(pairedRateChange([], []), { change: 0, lower: -1, upper: 1 });
});

test("a change that includes zero is called unclear", () => {
  assert.equal(formatSensitivity({ stat: "attack", gain: 0.04, lower: -0.012, upper: 0.093 }), "Attack · +4.0 pp (-1.2 to +9.3) · no clear change at this sample");
  assert.equal(formatSensitivity({ stat: "maxHp", gain: 0.2, lower: 0.1, upper: 0.3 }), "HP · +20.0 pp (+10.0 to +30.0)");
});

test("the stat curve rises with attack and names the multiple that reaches each goal", () => {
  const curve = planStatCurve({ save, sketches, targetId: "wall", stat: "attack", maxSeconds: 60 });
  assert.equal(curve.status, "ok");
  assert.equal(curve.points.find(({ factor }) => factor === 1).value, 10);
  assert.equal(curve.points[0].winRate, 0);
  assert.equal(curve.points.at(-1).winRate, 1);
  const goal = curve.goals.find(item => item.goal === 0.9);
  assert.ok(goal.factor > 1 && curve.points.filter(({ factor }) => factor >= goal.factor).every(({ winRate }) => winRate >= 0.9));
  assert.match(curveSummary(curve), /^Attack now: .*50% needs about ×.*90% needs about ×/);
  assert.deepEqual(curve, planStatCurve({ save, sketches, targetId: "wall", stat: "attack", maxSeconds: 60 }));
  // Out of time, every point still has the same sample.
  assert.equal(planStatCurve({ save, sketches, targetId: "wall", stat: "attack", maxSeconds: 60, budgetMs: 0 }).trials, 50);
});

test("the stat curve explains what it cannot draw", () => {
  assert.match(planStatCurve({ save, sketches, targetId: "wall", stat: "armorPen" }).reason, /is 0/);
  assert.match(planStatCurve({ save: { state: save.state }, sketches, targetId: "wall", stat: "attack" }).reason, /full Steam save/);
  assert.throws(() => planStatCurve({ save, sketches, targetId: "missing", stat: "attack" }), { status: 400 });
  assert.throws(() => planStatCurve({ save, sketches, targetId: "wall", stat: "constructor" }), { status: 400 });
});

test("the needed raise reaches the goal and nothing much smaller does", () => {
  const needed = planNeededStats({ save, sketches, targetId: "wall", goal: 0.9, maxSeconds: 60 });
  assert.equal(needed.status, "ok");
  assert.equal(needed.reached, false);
  assert.ok(needed.now.winRate < 0.9);
  const [both, attack, health] = needed.groups;
  assert.deepEqual([both.stats, attack.stats, health.stats], [["attack", "maxHp"], ["attack"], ["maxHp"]]);
  for (const group of needed.groups) {
    assert.equal(group.status, "ok");
    assert.ok(group.factor > 1 && group.upper >= 0.9, JSON.stringify(group));
    assert.ok(both.factor <= group.factor, "raising both never needs a larger multiple than one alone");
  }
  const below = Object.fromEntries(Object.entries(save.state.playerStats).map(([stat, value]) => [stat, ["attack", "maxHp"].includes(stat) ? value * both.factor * 0.85 : value]));
  assert.ok(planNeededStats({ save: { ...save, state: { ...save.state, playerStats: below } }, sketches, targetId: "wall", goal: 0.9, maxSeconds: 60 }).now.winRate < 0.9);
  assert.match(neededSummary(needed), /^You win .* now\. For 90% you need about ×.* both attack and max HP\.$/);
  assert.deepEqual(needed, planNeededStats({ save, sketches, targetId: "wall", goal: 0.9, maxSeconds: 60 }));
});

test("the needed raise says when no search is possible or required", () => {
  const strong = { ...save, state: { ...save.state, playerStats: { ...save.state.playerStats, attack: 1e6, maxHp: 1e6 } } };
  const met = planNeededStats({ save: strong, sketches, targetId: "wall", goal: 0.99, maxSeconds: 60 });
  assert.deepEqual([met.reached, met.groups], [true, []]);
  assert.match(neededSummary(met), /already meets the 99% goal/);
  const immortal = { wall: { ...sketches.wall, stats: { ...sketches.wall.stats, maxHp: 1e300, attack: 0 } } };
  const never = planNeededStats({ save, sketches: immortal, targetId: "wall", goal: 0.5, maxSeconds: 5 });
  assert.ok(never.groups.every(({ status }) => status === "unreachable"));
  assert.match(neededSummary(never), /do not reach 50%/);
  const late = planNeededStats({ save, sketches, targetId: "wall", goal: 0.9, maxSeconds: 60, budgetMs: -1 });
  assert.ok(late.groups.every(({ status }) => status === "out_of_time"));
  for (const goal of [0, 1, "0.5", NaN]) assert.throws(() => planNeededStats({ save, sketches, targetId: "wall", goal }), { status: 400 });
  assert.equal(planNeededStats({ save: { state: save.state }, sketches, targetId: "wall", goal: 0.5 }).status, "unavailable");
});

test("starting buffs follow the limits this save has", () => {
  const raised = { ...save, state: { ...save.state, fundamentals: { inspirationCapBonus: 1000 }, multiverse: { resolvedEffects: { hasteStackCapBonus: 500 } } } };
  const startBuffs = { Haste: 1500, Inspiration: 1100 };
  assert.deepEqual(planNeededStats({ save: raised, sketches, targetId: "wall", goal: 0.9, maxSeconds: 60, startBuffs }).startBuffs, startBuffs);
  assert.throws(() => planNeededStats({ save: raised, sketches, targetId: "wall", goal: 0.9, startBuffs: { Inspiration: 1101 } }), { status: 400 });
  assert.throws(() => planNeededStats({ save, sketches, targetId: "wall", goal: 0.9, startBuffs }), { status: 400 });
  const { startBuffLimits } = createWebAnalysis({ save: raised, sketches, targetId: "wall", trials: 20, maxSeconds: 30 });
  assert.deepEqual(startBuffLimits, { Haste: 1500, Inspiration: 1100, Leap: 1000, EnergyWave: 1000, Thorns: 1_000_000 });
  assert.deepEqual(readStartBuffs({ Thorns: 5000 }), { Thorns: 5000 });
  assert.equal(boardBuffedNote({ winRate: 0.1, buffed: { winRate: 0.75 } }), "Buffed 75.0%");
  assert.equal(boardBuffedNote({ winRate: 0.1, buffed: { winRate: 0.2 } }), "");
});

test("an unfinished search is reported as enough, not as needed", () => {
  const group = { stats: ["attack", "maxHp"], status: "ok", factor: 65536 };
  const summary = exact => neededSummary({ goal: 0.9, reached: false, now: { winRate: 0 }, groups: [{ ...group, exact }] });
  assert.match(summary(true), /you need about ×/);
  assert.match(summary(false), /is enough for 90%, but the search ran out of time, so less may do\.$/);
});

test("the needed raise tries the largest multiple and narrow ranges", () => {
  const harmless = { wall: { ...sketches.wall, stats: { maxHp: 1e25, attack: 0, attackSpeed: 1000 } } };
  const build = (/** @type {object} */ playerStats) => ({ ...save, state: { ...save.state, playerStats: { minDamage: 100, maxDamage: 100, attackSpeed: 1000, ...playerStats } } });
  const huge = planNeededStats({ save: build({ maxHp: 100, attack: 1 }), sketches: harmless, targetId: "wall", goal: 0.9, maxSeconds: 5 });
  assert.deepEqual(huge.groups.slice(0, 2).map(({ status }) => status), ["ok", "ok"]);
  // One hit wins from x1.5, and from x1.6 a single parry is lethal.
  const parry = { wall: { ...sketches.wall, stats: { maxHp: 15, attack: 0, attackSpeed: 1000, parry: 10, parryDamage: 100 } } };
  const narrow = planNeededStats({ save: build({ maxHp: 16, attack: 10, attackSpeed: 2000 }), sketches: parry, targetId: "wall", goal: 0.95, maxSeconds: 5 });
  const attack = narrow.groups.find(({ stats }) => stats.join() === "attack");
  assert.equal(attack.status, "ok");
  assert.ok(attack.factor >= 1.5 && attack.factor < 1.6, String(attack.factor));
});

test("starting buffs change every comparison and keep the game's limits", () => {
  const startBuffs = { Haste: 1000, Inspiration: 100 };
  const needed = planNeededStats({ save, sketches, targetId: "wall", goal: 0.9, maxSeconds: 60, startBuffs });
  assert.ok(needed.now.winRate > needed.fresh.winRate);
  assert.match(neededSummary(needed), /^With these buffs you win .* From a fresh start you win /);
  const plain = planStatCurve({ save, sketches, targetId: "wall", stat: "attack", maxSeconds: 60 });
  const buffed = planStatCurve({ save, sketches, targetId: "wall", stat: "attack", maxSeconds: 60, startBuffs });
  assert.ok(buffed.points.find(({ factor }) => factor === 1).winRate > plain.points.find(({ factor }) => factor === 1).winRate);
  assert.deepEqual(planStatCurve({ save, sketches, targetId: "wall", stat: "attack", maxSeconds: 60, startBuffs: { Haste: 0 } }), plain);
  assert.ok(rankStats({ save, sketches, targetId: "wall", maxSeconds: 60, startBuffs }).winRate > rankStats({ save, sketches, targetId: "wall", maxSeconds: 60 }).winRate);
  assert.equal(readStartBuffs(undefined), null);
  for (const bad of [{ Haste: 1001 }, { Inspiration: -1 }, { Haste: 1.5 }, { Haste: "5" }, { Poison: 1 }, { constructor: 1 }, [], "Haste"]) assert.throws(() => readStartBuffs(bad), { status: 400 });
  assert.equal(buffSummary(startBuffs), "1,000 Haste and 100 Inspiration");
  assert.equal(buffSummary({}), "none");
});

test("the health line covers the fight without changing its trace", () => {
  const fight = { player: save.state.playerStats, enemy: sketches.wall.stats, maxSeconds: 600, traceSeconds: 600, maxEvents: 3, seed: "hp" };
  const { hp, ...trace } = createFightTrace({ ...fight, includeHp: true });
  assert.deepEqual(trace, createFightTrace(fight));
  assert.deepEqual(hp[0], [0, 1, 1]);
  assert.equal(hp.at(-1)[0], Math.round(trace.result.seconds * 1000) / 1000);
  assert.ok(Math.min(hp.at(-1)[1], hp.at(-1)[2]) === 0);
  const long = createFightTrace({ ...fight, player: { ...fight.player, attack: 0 }, enemy: { maxHp: 1, attack: 0, attackSpeed: 100 }, includeHp: true });
  assert.ok(long.hp.length > 100 && long.hp.length <= 401 && long.hp.at(-1)[0] >= 590);
  assert.ok(createFightTrace({ ...fight, traceSeconds: 2, includeHp: true }).hp.every(([time]) => time <= 2));
});

test("chart helpers keep axes round and end at the outcome share", () => {
  assert.deepEqual(axisTicks(47), [0, 20, 40]);
  assert.deepEqual(axisTicks(1), [0, 0.5, 1]);
  assert.deepEqual(axisTicks(0), [0]);
  const won = endedBy([1, 2, 4], 0.6, 10);
  assert.equal(valueAt(won, 0.5), 0);
  assert.ok(Math.abs(valueAt(won, 2) - 0.4) < 1e-9);
  assert.equal(valueAt(won, 10), 0.6);
  assert.deepEqual(endedBy([], 0, 5), [[0, 0], [5, 0]]);
});

test("the paired mean change keeps the seeds matched", () => {
  assert.deepEqual(pairedMeanChange([1, 2, 3], [0.5, 1.5, 2.5]), { change: -0.5, lower: -0.5, upper: -0.5 });
  const wide = pairedMeanChange([0, 0, 0, 0], [1, -1, 1, -1], 3);
  assert.equal(wide.change, 0);
  assert.ok(wide.lower < pairedMeanChange([0, 0, 0, 0], [1, -1, 1, -1]).lower);
  assert.equal(pairedMeanChange([1], [2]).upper, Infinity);
});

test("the stat ranking puts the stats that win fights first and repeats itself", () => {
  const armed = { ...save, state: { ...save.state, playerStats: { ...save.state.playerStats, attack: 19, regen: 0.001 } } };
  const ranking = rankStats({ save: armed, sketches, targetId: "wall", maxSeconds: 60 });
  assert.equal(ranking.status, "ok");
  assert.equal(ranking.measure, "win");
  assert.ok(ranking.winRate > 0 && ranking.winRate < 1);
  assert.ok(ranking.rows.every(({ stat }) => ["attack", "maxHp", "regen"].includes(stat)), "stats at 0 are left out");
  assert.ok(ranking.rows.find(({ stat }) => stat === "attack").clear);
  const useless = ranking.rows.find(({ stat }) => stat === "regen");
  assert.equal(useless.clear, false);
  assert.equal(ranking.rows.at(-1), useless);
  assert.match(rankingSummary(ranking), /The win chance rises most with /);
  assert.deepEqual(ranking, rankStats({ save: armed, sketches, targetId: "wall", maxSeconds: 60 }));
  assert.equal(rankStats({ save: armed, sketches, targetId: "wall", maxSeconds: 60, budgetMs: 0 }).trials, 40);
});

test("without a sampled win the ranking compares the health the opponent keeps", () => {
  const ranking = rankStats({ save, sketches, targetId: "wall", maxSeconds: 60 });
  assert.equal(ranking.winRate, 0);
  assert.equal(ranking.measure, "enemyHp");
  const attack = ranking.rows.find(({ stat }) => stat === "attack");
  assert.ok(attack.clear && attack.enemyHp.change < 0);
  assert.match(rankingSummary(ranking), /^No sampled win yet\. .*The opponent loses the most extra health with /);
  const strong = { ...save, state: { ...save.state, playerStats: { ...save.state.playerStats, attack: 1e6 } } };
  assert.match(rankingSummary(rankStats({ save: strong, sketches, targetId: "wall", maxSeconds: 60 })), /^You won all \d+ sampled fights/);
  assert.match(rankStats({ save: { state: save.state }, sketches, targetId: "wall" }).reason, /full Steam save/);
  assert.throws(() => rankStats({ save, sketches, targetId: "missing" }), { status: 400 });
});

test("the dashboard replays typical fights from the forecast's own sample", () => {
  const armed = { ...save, state: { ...save.state, playerStats: { ...save.state.playerStats, attack: 19 } } };
  const options = { save: armed, sketches, dataMetadata: {}, targetId: "wall", trials: "200", maxSeconds: 60, seed: "traces" };
  const { result, fightTraces, fightTrace } = createWebAnalysis({ ...options, interactiveDiagnostics: true });
  assert.ok(result.wins > 0 && result.losses > 0);
  assert.deepEqual(new Set(fightTraces.map(({ kind }) => kind)), new Set(["win", "loss", "closest"]));
  assert.equal(fightTraces[0].kind, result.wins >= result.losses ? "win" : "loss");
  assert.deepEqual(fightTrace, fightTraces[0]);
  const byKind = Object.fromEntries(fightTraces.map((trace) => [trace.kind, trace]));
  assert.equal(byKind.win.result.winner, "player");
  assert.equal(byKind.loss.result.winner, "enemy");
  // The same seed gives the same fight, so the closest loss ends at exactly the closest health in the sample.
  assert.ok(Math.abs(byKind.closest.result.enemyHp / 200 - result.enemyHpLeft.closest) < 1e-9);
  assert.equal(createWebAnalysis(options).fightTraces, undefined);
});

test("a followed slot waits for the player and says why", () => {
  const free = { busy: false, planning: false, scenario: false, otherView: false, editing: false };
  assert.equal(followPause(free), null);
  assert.match(followPause({ ...free, scenario: true, busy: true }), /assumed victories/);
  assert.match(followPause({ ...free, otherView: true }), /another view/);
  assert.match(followPause({ ...free, planning: true }), /current calculation/);
  assert.match(followPause({ ...free, editing: true }), /leave the field/);
  assert.equal(followStatus({ state: "waiting", message: "No active Steam save found." }), "Waiting for the Steam save. No active Steam save found.");
  assert.match(followStatus({ state: "superseded" }), /Another window/);
});
