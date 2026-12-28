import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { compareFights, compareProduction, joinChains, judgeParity, kolmogorovSmirnov, twoShareP } from "../src/engine-parity.js";
import { createRng } from "../src/rng.js";
import { productionScenarios } from "../scripts/engine-parity/production-scenarios.mjs";

function sample(seed, { count = 2000, win = 0.5, shift = 0 } = {}) {
  const rng = createRng(seed);
  const fights = Array.from({ length: count }, () => ({ outcome: rng() < win ? 0 : 1, seconds: 10 + shift + rng(), margin: rng() - 0.5 }));
  return { outcomes: fights.map(f => f.outcome), seconds: fights.map(f => f.seconds), margins: fights.map(f => f.margin) };
}

test("the distribution test matches known values and ignores rounding noise", () => {
  assert.deepEqual(kolmogorovSmirnov([1, 2, 3], [1, 2, 3]), { distance: 0, p: 1 });
  assert.equal(kolmogorovSmirnov([1, 2], [3, 4]).distance, 1);
  // Critical distance at p = 0.05 for two samples of 1,000 is about 1.358 / sqrt(500).
  const step = 1.358 / Math.sqrt(500);
  const a = Array.from({ length: 1000 }, (_, i) => i / 1000);
  assert.ok(Math.abs(kolmogorovSmirnov(a, a.map(value => value + step)).p - 0.05) < 0.005);
  const atoms = Array.from({ length: 500 }, (_, i) => i % 5);
  assert.equal(kolmogorovSmirnov(atoms, atoms.map(value => value + 1e-9)).distance, 0);
  const dense = Array.from({ length: 1000 }, (_, i) => i * 5e-7);
  assert.ok(Math.abs(kolmogorovSmirnov(dense, dense.map(value => value + 0.00025)).distance - 0.5) < 0.01);
});

test("the share test matches a hand-computed value and handles certain results", () => {
  // Pooled 0.55, error 0.0222, corrected gap 0.099: z = 4.45.
  assert.ok(Math.abs(twoShareP(600, 1000, 500, 1000) / 8.6e-6 - 1) < 0.05);
  assert.equal(twoShareP(0, 1000, 0, 1000), 1);
  assert.equal(twoShareP(1000, 1000, 1000, 1000), 1);
  assert.ok(twoShareP(0, 1000, 1000, 1000) < 1e-12);
});

test("matching engines pass and one wrong rule is singled out", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ name: String(i), ...compareFights(sample(`game${i}`), sample(`model${i}`)) }));
  assert.ok(judgeParity(rows).every(row => row.verdict === "consistent"));
  rows[7] = { name: "7", ...compareFights(sample("game7"), sample("model7", { win: 0.6 })) };
  rows[9] = { name: "9", ...compareFights(sample("game9"), sample("model9", { shift: 0.2 })) };
  const review = judgeParity(rows).filter(row => row.verdict === "review");
  assert.deepEqual(review.map(row => [row.name, row.differs.toSorted()]), [["7", ["loss", "win"]], ["9", ["seconds"]]]);
});

test("a chain counts as one entry with its last fight, total time and wins", () => {
  const sample = { outcomes: [0, 0, 1, 0, 2, 0], seconds: [1, 2, 3, 4, 5, 6], margins: [0.5, 0.2, -0.1, 0.4, 0, 0.3] };
  const chains = joinChains(sample, 3);
  assert.deepEqual(chains, { outcomes: [1, 0], seconds: [6, 15], margins: [-0.1, 0.3], wins: [2, 2] });
  assert.equal(joinChains(sample).wins, undefined);
  // Two chains of three fights can end alike and still differ in wins.
  const many = wins => ({ ...joinChains(sample, 3), wins: Array.from({ length: 500 }, () => wins) });
  assert.ok(compareFights(many(2), many(1)).tests.wins < 1e-9);
  assert.equal("wins" in compareFights(sample, sample).tests, false);
});

test("production differs when an amount drifts past its limit or a milestone level is off", () => {
  const synthesis = (pending, level = 2) => ({ pending, concepts: { Graphite: "1e400" }, earned: { Graphite: "0" }, milestones: { Graphite: level } });
  const game = synthesis("1e500");
  assert.equal(compareProduction(game, synthesis("1.0000001e500")).verdict, "consistent");
  assert.deepEqual(compareProduction(game, synthesis("1.001e500")).differs, ["pending Q"]);
  assert.equal(compareProduction(game, synthesis("1.001e500"), { live: true }).verdict, "consistent");
  assert.deepEqual(compareProduction(game, synthesis("1e500", 3), { live: true }).differs, ["Graphite milestone"]);
  assert.equal(compareProduction(game, synthesis("0")).worst.gap, 1);
  assert.equal(compareProduction(game, { unsupported: "unsupported_steam_build" }).verdict, "review");
});

test("production scenarios have distinct names", () => {
  const names = productionScenarios().map(({ name }) => name);
  assert.equal(new Set(names).size, names.length);
});

test("the stat sweep covers every player stat of the native suite except health and attack", () => {
  const read = name => JSON.parse(fs.readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"));
  const expected = Object.keys(read("native-suite").playerStats).filter(key => !["maxHp", "attack"].includes(key));
  assert.deepEqual(Object.keys(read("engine-parity").playerStats).toSorted(), expected.toSorted());
});
