import assert from "node:assert/strict";
import test from "node:test";

import { addFarmGeneratorIncome, farmSeconds } from "../src/farm-timing.js";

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
