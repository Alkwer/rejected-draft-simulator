import assert from "node:assert/strict";
import test from "node:test";
import { createFightTrace } from "../src/fight-trace.js";
import { pairedRateChange } from "../src/paired-comparison.js";
import { planStatCurve } from "../src/stat-curve.js";
import { axisTicks, endedBy, valueAt } from "../web/charts.js";
import { curveSummary } from "../web/stat-curve.js";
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
