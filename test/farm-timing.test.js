import assert from "node:assert/strict";
import test from "node:test";

import { createSeededFight, runMonteCarlo } from "../src/combat.js";
import { addFarmGeneratorIncome, expectedSecondsPerWin, farmSeconds, timeToWin } from "../src/farm-timing.js";

test("farmSeconds prices wins at the sampled odds and ignores unknown fight lengths", () => {
  // Each win needs 2 fights of 3 s; the lost fight adds the 10 s death recovery.
  assert.equal(farmSeconds({ winRate: 0.5, avgSeconds: 3, trials: 10, timeouts: 0 }, {}, 4), 4 * (3 + 0.5 * 10) / 0.5);
  assert.equal(farmSeconds({ winRate: 1 }, {}, 4), 0);
  assert.equal(farmSeconds({ winRate: 0, avgSeconds: 3 }, {}, 4), 0);
  assert.equal(farmSeconds({ winRate: 1, avgSeconds: 3 }, {}, 0), 0);
});

test("addFarmGeneratorIncome prices income-based generators at the rates before the fights", () => {
  const before = { saveProfile: "steam", waxOverdriveUnlocked: true, fundamentals: {},
    currencies: { Wax: 0 }, totalBattleEarnedCurrencies: { Wax: 1_000_000 } };
  // The farm raised battle income tenfold; its generator time still earns at 100 Wax/s.
  const after = { ...before, totalBattleEarnedCurrencies: { Wax: 10_000_000 } };
  const stats = { maxHp: 1, attack: 1, attackSpeed: 1000 };
  const { state, stats: kept } = addFarmGeneratorIncome({ state: after, stats, seconds: 10, ratesFrom: before });
  assert.equal(Number(state.currencies.Wax), 1000);
  assert.deepEqual(state.totalBattleEarnedCurrencies, after.totalBattleEarnedCurrencies);
  assert.equal(kept, stats);
  assert.equal(addFarmGeneratorIncome({ state: after, stats, seconds: 0 }).state, after);
});

test("Battle Speedup halves the wait after a loss until it runs out", () => {
  const row = { winRate: 0.5, avgSeconds: 5, timeoutRate: 0 };
  const boosted = remainingSeconds => ({ ...row, battleSpeedup: { multiplier: 2, remainingSeconds } });
  assert.equal(expectedSecondsPerWin(row, {}), 20);
  assert.ok(Math.abs(expectedSecondsPerWin(boosted(1e6), {}) - 15) < 1e-9);
  // Afterwards the same fights take twice as long: (10 + 5) / 0.5.
  assert.equal(expectedSecondsPerWin(boosted(60), {}, 60), 30);
  const partly = expectedSecondsPerWin(boosted(15), {});
  assert.ok(partly > 15 && partly < 30);
  assert.ok(Math.abs(farmSeconds(boosted(1e6), {}, 4) - 60) < 1e-9);
  // The second win starts with 2 s left and takes 6 s: 2 s at double speed and 4 s at normal speed.
  const sure = { winRate: 1, avgSeconds: 4, battleSpeedup: { multiplier: 2, remainingSeconds: 6 } };
  assert.equal(farmSeconds(sure, {}, 2), 4 + 6);
  // Timeouts end at the same limit at any speed: (1 + 270 + 0.9 * 5 + 1) / 0.1.
  const wall = { winRate: 0.1, timeoutRate: 0.9, timeoutSeconds: 300, avgSeconds: 271, battleSpeedup: { multiplier: 2, remainingSeconds: 1000 } };
  assert.ok(Math.abs(expectedSecondsPerWin(wall, {}, 1000) - 2765) < 1e-6);
  // One speedup covers the whole farm, not each win again.
  assert.ok(farmSeconds(boosted(15), {}, 10) > 9 * 25);
});

test("the time to a win matches repeated attempts, also when the speedup ends on the way", () => {
  const player = { maxHp: 100, attack: 10, attackSpeed: 1000, accuracy: 100 };
  const rare = { id: "wall", maxHp: 60, attack: 22, attackSpeed: 1000, accuracy: 100, critChance: 20, critDamage: 200, dodge: 10 };
  const steam = { universeId: "mv-original", erasedSketchIds: [], eraserDivisor: 2 };
  const likely = { ...rare, maxHp: 50, dodge: 20 };
  for (const [enemy, remainingSeconds] of [[rare, 0], [rare, 40], [rare, 1e6], [likely, 0], [likely, 8]]) {
    const assumptionsAt = left => ({ steam, ...(left > 0 && { battleSpeedup: { multiplier: 2, remainingSeconds: left } }) });
    const options = { player, enemy, maxSeconds: 60, seed: "time" };
    const row = runMonteCarlo({ ...options, trials: 6000, assumptions: assumptionsAt(remainingSeconds) });
    assert.ok(row.winRate > 0.02 && row.winRate < 0.7, String(row.winRate));
    const estimate = timeToWin(row, {});
    const fights = new Map();
    let trial = 0;
    const times = Array.from({ length: 1200 }, () => {
      for (let elapsed = 0; ;) {
        const left = Math.max(0, Math.ceil(remainingSeconds - elapsed));
        if (!fights.has(left)) fights.set(left, createSeededFight({ ...options, seed: `check${left}`, assumptions: assumptionsAt(left) }));
        const fight = fights.get(left)(trial++);
        elapsed += fight.seconds;
        if (fight.winner === "player") return elapsed;
        elapsed += elapsed < remainingSeconds ? 5 : 10;
      }
    });
    for (const [key, share] of [["p50", 0.5], ["p90", 0.9], ["p99", 0.99]]) {
      // Many fights end at exactly the same time, so the goal lies between winning before and by the estimate.
      const [before, by] = [-1e-6, 1e-6].map(gap => times.filter(time => time <= estimate[key] + gap).length / times.length);
      assert.ok(before < share + 0.06 && by > share - 0.06, `${remainingSeconds} ${key}: ${before} to ${by} won within ${estimate[key]} s`);
    }
  }
});

test("without a sampled win the times are lower bounds from the interval", () => {
  const none = timeToWin({ winRate: 0, winRateCi95: { upper: 0.037 }, timeoutRate: 0, lossSeconds: [5] }, {});
  assert.equal(none.lowerBound, true);
  assert.equal(none.p50, 18 * 15);
  assert.equal(timeToWin({ winRate: 0 }, {}), null);
  const sure = timeToWin({ winRate: 1, winSeconds: [4] }, {});
  assert.deepEqual(sure, { p50: 4, p90: 4, p99: 4, lowerBound: false });
});

test("unwon fights report the share of enemy health left", () => {
  const result = runMonteCarlo({ trials: 50, seed: "left", player: { maxHp: 25, attack: 10, attackSpeed: 1000, accuracy: 100 },
    enemy: { id: "wall", maxHp: 100, attack: 10, attackSpeed: 1000, accuracy: 100 } });
  assert.equal(result.winRate, 0);
  assert.ok(result.enemyHpLeft.closest > 0.6 && result.enemyHpLeft.median < 0.9, JSON.stringify(result.enemyHpLeft));
  assert.equal(runMonteCarlo({ trials: 5, player: { maxHp: 100, attack: 100 }, enemy: { maxHp: 1, attack: 1 } }).enemyHpLeft, undefined);
});
