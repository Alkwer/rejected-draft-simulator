import assert from "node:assert/strict";
import test from "node:test";
import { compareRuns, groupOrder, nextByPriority, planClearOrder } from "../src/clear-order.js";
import { clearOrderRows, clearOrderSummary } from "../web/clear-order.js";

const player = { maxHp: 1000, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 };
const sketch = (id, maxHp, rewards = [], attack = 1) => ({ id, name: id.toUpperCase(), rarity: "scrap", rewards, stats: { maxHp, attack, attackSpeed: 1000, minDamage: 100, maxDamage: 100 } });
const board = (sketches, extra = {}) => ({
  state: { meta: { profile: "steam" }, steamProfile: "steam", availableSketches: Object.keys(sketches), sketchVictories: {}, glossaryUnlocks: Object.keys(sketches),
    fundamentals: { maxVictories: 10, portfolioPriorityMax: 3, lookahead: 20 }, portfolioPriorityUnlocked: true, autoAdvanceUnlocked: true, autoAdvanceActive: true,
    sketchPriorities: {}, playerStats: player, ...extra },
  baseStats: player, sketches, maxSeconds: 120,
});

test("the next sketch follows the game's rules", () => {
  const ids = ["a", "b", "c"];
  assert.equal(nextByPriority(ids, {}, {}), "a");
  assert.equal(nextByPriority(ids, { a: 2, b: 1, c: 1 }, {}), "b");
  assert.equal(nextByPriority(ids, { a: 0, b: 3 }, {}), "b", "no number counts as 9");
  assert.equal(nextByPriority(ids, { a: 0, b: 0, c: 0 }, {}), null);
  const audit = { reviewAuditUnlocked: true, autoAdvanceUnlocked: true, reviewAuditLimit: 5, sketchVictories: { a: 5, b: 5, c: 4 } };
  assert.equal(nextByPriority(ids, { a: 1, b: 2, c: 3 }, audit), "c", "below the audit limit comes before the number");
  assert.equal(nextByPriority(ids, { a: 1, b: 2, c: 3 }, { ...audit, autoAdvanceUnlocked: false }), "a");
});

test("an order becomes at most the allowed number of groups", () => {
  const order = ["c", "b", "a", "d"].map(id => ({ id, seconds: 10 }));
  const catalog = ["a", "b", "c", "d"];
  assert.deepEqual(groupOrder(order, catalog, 3), { c: 1, b: 2, a: 3, d: 3 });
  assert.deepEqual(groupOrder(catalog.map(id => ({ id, seconds: 1 })), catalog, 3), { a: 1, b: 1, c: 1, d: 1 });
  assert.deepEqual(groupOrder(order, catalog, 1), { c: 1, b: 1, a: 1, d: 1 });
  assert.deepEqual(groupOrder([], catalog, 3), {});
  // With too few groups, the slow sketch is the one kept from jumping ahead.
  const slow = groupOrder([{ id: "c", seconds: 1 }, { id: "b", seconds: 1 }, { id: "a", seconds: 500 }], catalog, 2);
  assert.ok(slow.a > slow.b && slow.b === slow.c);
});

test("runs compare by sketches maxed, then victories, then time", () => {
  const run = (maxed, credits, seconds) => ({ maxed, credits, seconds, steps: [], stuckAt: null });
  assert.ok(compareRuns(run(2, 1, 99), run(1, 9, 1)) < 0);
  assert.ok(compareRuns(run(1, 9, 99), run(1, 8, 1)) < 0);
  assert.ok(compareRuns(run(1, 9, 1), run(1, 9, 2)) < 0);
});

test("the planner fights the sketch whose reward speeds up the rest first", () => {
  const sketches = { slow: sketch("slow", 300), also: sketch("also", 300), gift: sketch("gift", 20, [{ statName: "attack", amount: 20 }]) };
  const options = board(sketches, { sketchPriorities: { slow: 1, also: 1, gift: 3 } });
  const before = structuredClone(options.state);
  const plan = planClearOrder(options);
  assert.equal(plan.status, "ok");
  assert.equal(plan.better, true);
  assert.ok(plan.preset.gift < plan.preset.slow && plan.preset.gift < plan.preset.also, JSON.stringify(plan.preset));
  assert.equal(plan.suggested.maxed, 3);
  assert.ok(plan.suggested.seconds < plan.current.seconds);
  assert.ok(Object.values(plan.preset).every(value => value >= 0 && value <= 3));
  assert.deepEqual(options.state, before, "the save stays untouched");
  assert.equal(clearOrderRows(plan)[0].name, "GIFT");
  assert.match(clearOrderSummary(plan)[0], /^With new priorities the run maxes 3 sketches in .* With your current ones it maxes 3 sketches in /);
});

test("the planner skips what it cannot beat and reports an unbeaten blocker", () => {
  const sketches = { wall: sketch("wall", 1e9, [], 1e6), easy: sketch("easy", 50) };
  const skipped = planClearOrder(board(sketches, { sketchPriorities: { wall: 1, easy: 2 } }));
  assert.equal(skipped.preset.wall, 0);
  assert.deepEqual([skipped.current.maxed, skipped.suggested.maxed], [0, 1]);
  assert.equal(skipped.current.stuckAt.id, "wall");
  // The game gives a number only to sketches in the glossary.
  const unknown = planClearOrder(board(sketches, { glossaryUnlocks: ["easy"], sketchPriorities: { easy: 2 } }));
  assert.ok(!Object.hasOwn(unknown.preset, "wall"));
  assert.equal(unknown.suggested.stuckAt.id, "wall");
  assert.ok(clearOrderSummary(unknown).some(line => line.includes("stops at WALL")));
});

test("Review Audit brings a sketch up twice without losing victories", () => {
  const sketches = { one: sketch("one", 50), two: sketch("two", 80) };
  const plan = planClearOrder(board(sketches, { reviewAuditUnlocked: true, reviewAuditLimit: 4 }));
  assert.deepEqual([plan.suggested.maxed, plan.suggested.credits], [2, 20]);
  assert.equal(plan.better, false, "equal orders keep the current numbers");
  assert.match(clearOrderSummary(plan)[0], /^Keep your priorities\./);
});

test("rewards speed up the later fights against the same sketch", () => {
  const plan = planClearOrder(board({ gift: sketch("gift", 300, [{ statName: "attack", amount: 100 }], 0) }, { sketchPriorities: { gift: 1 } }));
  // Thirty hits for the first win, then three, two and one. The first build alone would need 300 seconds.
  assert.equal(plan.current.maxed, 1);
  assert.ok(plan.current.seconds < 100, String(plan.current.seconds));
});

test("money in the save is spent before the first fight", () => {
  const weak = { ...player, maxHp: 100 };
  const sketches = { guard: sketch("guard", 150, [], 10) };
  const plan = (/** @type {object} */ extra) => planClearOrder({ ...board(sketches, { playerStats: weak, sketchPriorities: { guard: 1 }, ...extra }), baseStats: weak });
  assert.equal(plan({}).current.stuckAt.id, "guard");
  const rich = plan({ currencies: { Graphite: 1e8 } });
  assert.deepEqual([rich.current.maxed, rich.current.stuckAt], [1, undefined]);
});

test("a search that runs out of time does not skip what it never tried", () => {
  const sketches = { a: sketch("a", 20, [], 0), b: sketch("b", 80, [], 0) };
  const found = [1, 2, 3, 4, 5, 6].map(limit => {
    let calls = 0;
    const plan = planClearOrder({ ...board(sketches, { sketchPriorities: { a: 0, b: 1 } }), budgetMs: 1, now: () => (calls++ < limit ? 0 : 10) });
    assert.ok(plan.preset.b > 0, `limit ${limit}: ${JSON.stringify(plan.preset)}`);
    return plan.suggested.maxed;
  });
  assert.ok(found.includes(2), "a search cut short after the first sketch still adds it");
});

test("the planner says why it cannot plan", () => {
  const sketches = { one: sketch("one", 50) };
  assert.equal(planClearOrder(board(sketches, { portfolioPriorityUnlocked: false })).reason, "priorities_locked");
  assert.equal(planClearOrder(board(sketches, { sketchVictories: { one: 10 } })).reason, "board_finished");
  assert.equal(planClearOrder(board(sketches, { availableSketches: undefined })).reason, "board_missing");
  assert.match(clearOrderSummary({ status: "unavailable", reason: "priorities_locked" })[0], /Portfolio Prioritization/);
});
