import assert from "node:assert/strict";
import test from "node:test";
import { createMonteCarloAccumulator, runMonteCarlo, runMonteCarloWinRate } from "../src/combat.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";

const player = { maxHp: 90, attack: 25, attackSpeed: 1000, critChance: 25, poisonChance: 100, accuracy: 10 };
const enemy = { id: "mixed", source: "catalog", maxHp: 100, attack: 23, attackSpeed: 1000, critChance: 25, dodge: 15 };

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
