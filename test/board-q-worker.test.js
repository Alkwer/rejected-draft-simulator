import assert from "node:assert/strict";
import test from "node:test";
import { createBoardQPool } from "../src/board-q-worker.js";
import { compareBoardQ } from "../src/framed-q-plan.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";

const sketches = Object.fromEntries(["scrap", "rough", "framed", "opus", "masterpiece"].map((rarity, index) => [rarity, {
  id: rarity, name: rarity, rarity, stats: { maxHp: 60 + 90 * index, attack: 12 + 4 * index, attackSpeed: 1500 },
  rewards: [{ stat: "attack", amount: 5 }], currencyRewards: [{ name: "Graphite", amount: 1e6 * (index + 1) }],
}]));
const state = { saveProfile: "steam", lastOpenedGameVersion: "v0.9773", redrawCount: 0, pendingQuintessence: "0",
  concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 }, availableSketches: Object.keys(sketches),
  playerStats: { maxHp: 100, attack: 40, attackSpeed: 800, minDamage: 60, maxDamage: 140, critChance: 10 },
  fundamentals: { maxVictories: 6 }, [STEAM_SHOP_CATALOG]: {} };
const options = { state, sketches, farmSeconds: 90, trials: 12, maxSeconds: 30, seed: "threads" };

test("a Q comparison shared between threads matches the serial result, also on reuse and with a goal", t => {
  const pool = createBoardQPool({ concurrency: 2, startupThresholdMs: 0 });
  t.after(() => pool.close());
  const expected = compareBoardQ(options);
  assert.ok(expected.routes.length > 1 && expected.bestId);
  assert.deepEqual(pool.compare(options), expected);
  assert.deepEqual(pool.compare(options), expected);
  const goal = { ...options, pendingQGoal: expected.rows[0].pendingQ };
  assert.deepEqual(pool.compare(goal), compareBoardQ(goal));
});

test("the analysis finishes a Q comparison itself when its helpers fail or cannot receive the state", t => {
  const pool = createBoardQPool({ concurrency: 2, startupThresholdMs: 0 });
  t.after(() => pool.close());
  // A getter runs while the message is packed for the helper, so only the copy is broken.
  const broken = { ...options, get rows() { return new Error().stack.includes("packOptions") ? 1 : []; } };
  assert.deepEqual(pool.compare(broken), compareBoardQ(options));
  const tagged = { ...options, state: { ...state, [Symbol("projected")]: true } };
  assert.deepEqual(pool.compare(tagged), compareBoardQ(tagged));
});
