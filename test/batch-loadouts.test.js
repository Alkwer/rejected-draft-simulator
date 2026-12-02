import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

function batchFixture(t, { variablePayouts = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rd-batch-loadouts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sketch = (id, maxHp, reward) => ({ id, rarity: id === "target" ? "masterpiece" : "rough",
    stats: { maxHp, attack: 0, attackSpeed: 4000 },
    rewards: reward ? [{ statName: "attack", amount: reward }] : [] });
  const sketches = { target: sketch("target", 30, 0), first: sketch("first", variablePayouts ? 2 : 5, 6),
    second: sketch("second", 5, 6), third: sketch("third", 5, 3) };
  const save = { version: 87, meta: { profile: "steam", gameVersion: "v0.978" }, state: {
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000,
      minDamage: variablePayouts ? 80 : 100, maxDamage: variablePayouts ? 220 : 100 },
    availableSketches: Object.keys(sketches), glossaryUnlocks: Object.keys(sketches),
    rarityChances: { rough: 40, masterpiece: 15 },
    rewardBoosterUnlocked: true, preciseEraserUnlocked: true,
    fundamentals: { maxVictories: 10, rewardDecay: 0, rewardBoosterEffect: 100, overkillMultiplier: variablePayouts ? 1 : 0,
      preciseEraserUses: 1, masterpieceEraser: 1 },
  } };
  const loadouts = { loadouts: [
    { name: "Funded push", routeIds: ["first", "second"], boostedIds: ["first"], erasedIds: ["target"] },
    { name: "Invalid copy", routeIds: ["missing"] },
  ], matrix: {
    routeIds: [[], ["first"], ["second"], ["first", "first"], ["second", "second"]],
    erasedIds: [[], ["first"], ["second"], ["third"], ["first", "second"]],
  } };
  const files = [["save", "save.txt", save], ["data", "catalog.json", { sketches }], ["loadouts", "loadouts.json", loadouts]];
  const cli = path.resolve(import.meta.dirname, "../scripts/batch-loadouts.js");
  return extra => {
    const args = files.flatMap(([flag, file, value]) => {
      const location = path.join(dir, file);
      writeFileSync(location, JSON.stringify(value));
      return [`--${flag}`, location];
    });
    const run = spawnSync(process.execPath, [cli, ...args, "--target", "target", "--replicates", "3",
      "--trials", "16", "--redraw-trials", "16", "--max-seconds", "1.5", ...extra],
    { encoding: "utf8", timeout: 15000 });
    assert.equal(run.status, 0, run.stderr || run.error?.message);
    return JSON.parse(run.stdout);
  };
}

test("the batch CLI compares more tool combinations than interactive What-If and reports replicate ranks", t => {
  const run = batchFixture(t);
  const parallel = run(["--seconds", "8", "--workers", "2"]);
  const serial = run(["--seconds", "8", "--workers", "1"]);
  assert.equal(parallel.coverage.combinations, 27);
  assert.equal(parallel.coverage.completedSamples, 84);
  assert.equal(parallel.coverage.workersUsed, 2);
  assert.equal(parallel.coverage.timedOut, false);
  assert.deepEqual(parallel.rankings, serial.rankings);
  assert.deepEqual(parallel.stability.completeReplicates, [1, 2, 3]);
  assert.equal(parallel.stability.stableLeaderId, 1);
  assert.equal(parallel.rankings[0].meanWinRate, 1);
  assert.deepEqual(parallel.rankings[0].rankRange, [1, 1]);
  assert.match(parallel.rankings.find(row => row.loadout.name === "Invalid copy").samples[0].reason, /Unknown sketch ID missing/);
});

test("the batch CLI reports unfinished coverage when the worker deadline elapses", t => {
  const run = batchFixture(t);
  const result = run(["--seconds", "0.001", "--workers", "1"]);
  assert.equal(result.coverage.timedOut, true);
  assert.ok(result.coverage.completedSamples < result.coverage.plannedSamples);
  assert.equal(result.stability.rankingBasis, "provisional_available_samples");
  assert.equal(result.stability.stableLeaderId, null);
});

test("the batch CLI retains payout uncertainty for loadouts that cannot be ranked", t => {
  const run = batchFixture(t, { variablePayouts: true });
  const result = run(["--seconds", "8", "--workers", "2"]);
  const candidate = result.rankings.find(row => row.loadout.name === "Funded push");
  assert.equal(candidate.meanWinRate, null);
  assert.ok(candidate.samples.every(sample => sample.status === "partial" && sample.winRateBounds.unexaminedProbability > 0));
});
