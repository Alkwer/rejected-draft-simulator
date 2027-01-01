import assert from "node:assert/strict";
import test from "node:test";
import { createMonteCarloAccumulator, MAX_FIGHT_EVENTS, runMonteCarlo, runMonteCarloWinRate } from "../src/combat.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { createFarmForecastPool, forecastThreads } from "../src/farm-forecast-worker.js";

const player = { maxHp: 90, attack: 25, attackSpeed: 1000, critChance: 25, poisonChance: 100, accuracy: 10 };
const enemy = { id: "mixed", source: "catalog", maxHp: 100, attack: 23, attackSpeed: 1000, critChance: 25, dodge: 15 };

test("parallel farm forecasts reproduce seeded trials and reuse only identical fight inputs across requests", (t) => {
  const cache = new Map();
  const settings = { concurrency: 3, startupThresholdMs: 0, cache };
  const first = createFarmForecastPool(settings);
  const next = createFarmForecastPool(settings);
  t.after(() => { first.close(); next.close(); });
  const options = { player, enemy, seed: "parity", trials: 1021, maxSeconds: 4.5 };
  const expected = runMonteCarloWinRate(options);
  assert.ok(expected > 0 && expected < 1);
  assert.equal(first.forecast(options), expected);
  assert.equal(next.forecast(structuredClone(options)), expected);
  assert.equal(cache.size, 1);
  for (const change of [{ seed: "retry" }, { trials: 253 }, { maxSeconds: 1 }, { player: { ...player, attack: 2 } },
    { enemy: { ...enemy, maxHp: 25 } }, { assumptions: combatAssumptionsFromSave({ saveProfile: "steam" }) }]) {
    const updated = { ...options, ...change };
    assert.equal(next.forecast(updated), runMonteCarloWinRate(updated));
  }
  assert.equal(cache.size, 7);
});

test("farm forecasts use a quarter of the processors, at most four, unless SIMULATOR_THREADS overrides it", () => {
  assert.deepEqual([2, 4, 8, 12, 16, 32].map(parallelism => forecastThreads({ parallelism, env: {} })), [1, 1, 2, 3, 4, 4]);
  assert.equal(forecastThreads({ parallelism: 16, env: { SIMULATOR_THREADS: "8" } }), 8);
  assert.equal(forecastThreads({ parallelism: 4, env: { SIMULATOR_THREADS: "12" } }), 4);
  for (const invalid of ["0", "-2", "1.5", "many", ""]) {
    assert.equal(forecastThreads({ parallelism: 16, env: { SIMULATOR_THREADS: invalid } }), 4);
  }
});

test("rare critical wins have the expected frequency of empty 100-fight samples", () => {
  const options = {
    player: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100, critChance: 1 },
    enemy: { maxHp: 12, attack: 1e6, attackSpeed: 1400, minDamage: 100, maxDamage: 100, accuracy: 100 },
    assumptions: combatAssumptionsFromSave({ saveProfile: "steam" }), maxSeconds: 5, trials: 100,
  };
  const groups = 600;
  let empty = 0;
  for (let group = 0; group < groups; group++) {
    if (runMonteCarloWinRate({ ...options, seed: `critical-sample-${group}` }) === 0) empty++;
  }
  // There is exactly one opportunity to crit before the lethal enemy attack.
  const expected = 0.99 ** options.trials;
  assert.ok(Math.abs(empty / groups - expected) < 0.07, `${empty}/${groups} empty samples`);
});

test("win-rate-only simulation matches each seeded prefix containing wins, losses and timeouts", () => {
  const options = { player, enemy, seed: "parity", maxSeconds: 4.5 };
  const full = runMonteCarlo({ ...options, trials: 64 });
  assert.ok(full.wins > 0 && full.losses > 0 && full.timeouts > 0);
  for (let trials = 0; trials <= full.trials; trials += 1) {
    assert.equal(runMonteCarloWinRate({ ...options, trials }), runMonteCarlo({ ...options, trials }).winRate);
  }
});

test("win-rate-only simulation preserves Steam encounter scaling, Seppuku and victory-credit semantics", () => {
  const assumptions = combatAssumptionsFromSave({
    saveProfile: "steam",
    erasedSketchIds: [enemy.id],
    multiverse: { currentUniverseId: "mv-easy-2" },
    victoryLapActive: true,
    skillLevels: { "fund-seppuku": "1" },
    seppukuConfig: { enabled: true, rules: [{ conditions: [{ stat: "timeInBattle", threshold: 5 }] }] },
  });
  const options = { player, enemy, assumptions, seed: "parity", trials: 1024 };
  const short = runMonteCarlo({ ...options, maxSeconds: 4.5 });
  const long = runMonteCarlo({ ...options, maxSeconds: 5.5 });
  assert.ok(short.wins > 0 && short.losses > 0 && short.timeouts > 0);
  assert.equal(long.reasons.seppuku, short.timeouts);
  assert.equal(long.winCreditCounts[2], long.wins);
  assert.equal(runMonteCarloWinRate({ ...options, maxSeconds: 4.5 }), short.winRate);
  assert.equal(runMonteCarloWinRate({ ...options, maxSeconds: 5.5 }), long.winRate);
});

test("resumed trials start fresh and read the current player and combat assumptions", () => {
  const player = { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 };
  const enemy = { id: "target", maxHp: 50, attack: 5, attackSpeed: 1000 };
  const assumptions = { flowStateActive: true, flowStateLevel: 50, flowStateKnownTargetIds: new Set() };
  const simulation = createMonteCarloAccumulator({ player, enemy, assumptions, maxSeconds: 1 });

  simulation.advanceTo(3);
  assert.equal(simulation.finish().timeouts, 3);

  player.attack = 60;
  assumptions.flowStateKnownTargetIds.add(enemy.id);
  simulation.advanceTo(6);
  const results = simulation.finish();
  assert.equal(results.wins, 3);
  assert.equal(results.timeouts, 3);
  assert.equal(results.avgSeconds, 0.75);
});

test("a fight against endlessly growing enemy Haste counts as unfinished instead of failing", () => {
  const assumptions = combatAssumptionsFromSave({ saveProfile: "steam" });
  const enemy = { id: "runaway", maxHp: 12000, attack: 160, attackSpeed: 1100, hasteChance: 10000 };
  const wall = { maxHp: 600, attack: 0, attackSpeed: 2750, armor: 1e6, regen: 1 };
  const options = { enemy, seed: "haste", trials: 2, maxSeconds: 300, assumptions };
  const result = runMonteCarlo({ ...options, player: wall });
  assert.equal(result.timeouts, 2);
  assert.deepEqual(result.timeoutDiagnoses, { haste_runaway: 2 });
  assert.equal(result.avgSeconds, 300);
  assert.equal(runMonteCarloWinRate({ ...options, player: wall }), 0);
  // A win before the Haste gets out of hand still counts.
  assert.equal(runMonteCarloWinRate({ ...options, player: { ...wall, attack: 5000 } }), 1);
});

test("extreme imported stats end with an explicit error instead of stalling the worker", () => {
  const assumptions = combatAssumptionsFromSave({ saveProfile: "steam" });
  const idle = { maxHp: 100, attack: 0, attackSpeed: 1000 };
  for (const fighter of [{ ...idle, attackSpeed: 1e-9 }, { ...idle, multiStrikeChance: 1e9 }]) {
    const started = performance.now();
    assert.throws(() => runMonteCarloWinRate({ player: fighter, enemy: idle, seed: "budget", trials: 1, maxSeconds: 5, assumptions }),
      new RegExp(`exceeded ${MAX_FIGHT_EVENTS.toLocaleString("en-US")} combat events`));
    assert.ok(performance.now() - started < 10000);
  }
});
