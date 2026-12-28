import assert from "node:assert/strict";
import test from "node:test";

import { runFightSeries, runMonteCarlo } from "../src/combat.js";
import { expectedSecondsPerWin } from "../src/farm-timing.js";
import { cleanSlateStatuses } from "../src/combat/statuses.js";
import { chainedFightOdds, chainsFights, cleanSlateRules } from "../src/fight-chain.js";
import { redrawQPresetsFixture } from "../fixtures/redraw-q-presets.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { farmFreshBoard } from "../src/redraw-q-presets.js";
import { boardChainNote } from "../web/board-odds.js";

const state = { saveProfile: "steam", autoChallengeActive: true, autoChallengeUnlocked: true };
// Every fight costs the player 40 of 100 health, so a fresh player always wins and the third chained fight is lost.
const player = { maxHp: 100, attack: 10, attackSpeed: 1000, accuracy: 100 };
const enemy = { id: "wall", maxHp: 45, attack: 10, attackSpeed: 1000, accuracy: 100 };
const options = { player, enemy, trials: 300, maxSeconds: 60, seed: "chain" };

test("a fight series carries health over a win and restarts after a loss", () => {
  assert.equal(runMonteCarlo(options).winRate, 1);
  const series = runFightSeries({ ...options, seriesLength: 300 });
  assert.equal(series.wins, 200);
  assert.equal(series.losses, 100);
});

test("a series of single fights matches the fresh forecast", () => {
  const close = { ...options, enemy: { ...enemy, attack: 22, critChance: 30, critDamage: 200 } };
  const fresh = runMonteCarlo(close);
  const single = runFightSeries({ ...close, seriesLength: 1 });
  assert.ok(fresh.winRate > 0 && fresh.winRate < 1);
  assert.equal(single.winRate, fresh.winRate);
  assert.ok(Math.abs(single.avgSeconds - fresh.avgSeconds) < 1e-9);
});

test("only an unlocked, active Auto Challenge with wins left chains fights", () => {
  const row = { winRate: 1, trials: 300 };
  assert.equal(chainsFights(state), true);
  assert.ok(chainedFightOdds({ ...options, state, row, remaining: 5 }).winRate < 0.8);
  for (const [change, remaining, winRate] of [[{ autoChallengeActive: false }, 5, 1], [{ autoChallengeUnlocked: false }, 5, 1],
    [{}, 1, 1], [{}, 5, 0.05]]) {
    assert.equal(chainedFightOdds({ ...options, state: { ...state, ...change }, row: { ...row, winRate }, remaining }), null);
  }
});

test("the first win of a series makes the sketch known for Flow State", () => {
  // One hit kills; the slower player takes a hit first unless Flow State halves the opening.
  const slow = { player: { maxHp: 100, attack: 100, attackSpeed: 1500, accuracy: 100 }, enemy: { id: "new", maxHp: 10, attack: 40, attackSpeed: 1000, accuracy: 100 },
    trials: 100, maxSeconds: 60, seed: "flow", seriesLength: 100 };
  assert.ok(runFightSeries({ ...slow, assumptions: { flowStateLevel: 0 } }).winRate < 0.8);
  assert.equal(runFightSeries({ ...slow, assumptions: { flowStateLevel: 50 } }).winRate, 1);
});

test("Clean Slate removes part of the player's buffs and debuffs after a win", () => {
  const statuses = { Haste: 5, Poison: 5, BananaSlip: 1 };
  const clean = (roll, rules) => cleanSlateStatuses(() => roll, statuses, { chance: 0.25, buffLoss: 0.25, debuffRemoval: 0.25, ...rules });
  assert.deepEqual(clean(0.2), { Haste: 3, Poison: 3, BananaSlip: 1 });
  assert.deepEqual(clean(0.3), statuses);
  assert.deepEqual(clean(0.2, { buffLoss: 0.1, debuffRemoval: 0.75 }), { Haste: 5, Poison: 1, BananaSlip: 1 });
  assert.deepEqual(clean(0, { chance: 0 }), statuses);
});

test("chained odds follow Clean Slate only while it is on", () => {
  const poisoned = { player: { ...player, maxHp: 1000 }, enemy: { id: "toad", maxHp: 45, attack: 1, attackSpeed: 1000, accuracy: 100, poisonChance: 30000 } };
  const odds = change => chainedFightOdds({ ...options, ...poisoned, row: { winRate: 1, trials: 300 }, state: { ...state, ...change } });
  const fundamentals = { cleanSlateProcChance: 100, cleanSlateBuffLoss: 0, cleanSlateDebuffRemoval: 100 };
  assert.equal(cleanSlateRules({ fundamentals }), null);
  assert.deepEqual(cleanSlateRules({ cleanSlateActive: true }), { chance: 0.25, buffLoss: 0.25, debuffRemoval: 0.25 });
  assert.deepEqual(odds({ fundamentals }), odds({}));
  const cleaned = odds({ cleanSlateActive: true, fundamentals });
  assert.ok(cleaned.winRate > odds({}).winRate + 0.05, `${cleaned.winRate} against ${odds({}).winRate}`);
});

test("a fresh board keeps the saved Auto Challenge switch in its farm times", () => {
  const { sketches, state: saved } = redrawQPresetsFixture();
  sketches.r1.stats = { ...sketches.r1.stats, maxHp: 45, attack: 9, attackSpeed: 1000 };
  saved.fundamentals.maxVictories = 20;
  const seconds = active => farmFreshBoard({ sketches, start: { ...nextRedrawStart(saved, saved.playerStats), stats: saved.playerStats },
    saved: { ...saved, autoChallengeUnlocked: true, autoChallengeActive: active }, board: ["r1"], trials: 100, waitSeconds: 0, includeMeditation: false })
    .phases.reduce((sum, phase) => sum + phase.seconds, 0);
  const fresh = seconds(false);
  assert.ok(fresh > 0);
  assert.ok(seconds(true) > fresh * 1.2, `${seconds(true)} against ${fresh}`);
});

test("farm time follows the chained odds, and the board names a gap above sampling noise", () => {
  const row = { winRate: 1, avgSeconds: 5, chained: { winRate: 0.5, avgSeconds: 4, timeoutRate: 0 } };
  assert.equal(expectedSecondsPerWin(row, {}), (4 + 0.5 * 10) / 0.5);
  assert.equal(boardChainNote(row), "Auto Challenge 50.0%");
  assert.equal(boardChainNote({ winRate: 1, chained: { winRate: 0.97 } }), "");
  assert.equal(boardChainNote({ winRate: 1 }), "");
});
