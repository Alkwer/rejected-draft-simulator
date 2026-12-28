import assert from "node:assert/strict";
import test from "node:test";

import { runFightSeries, runMonteCarlo } from "../src/combat.js";
import { expectedSecondsPerWin } from "../src/farm-timing.js";
import { chainedFightOdds, chainsFights } from "../src/fight-chain.js";
import { boardChainNote } from "../web/board-odds.js";

const state = { saveProfile: "steam", autoChallengeActive: true, autoChallengeUnlocked: true, glossaryUnlocks: [] };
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
    [{}, 1, 1], [{}, 5, 0]]) {
    assert.equal(chainedFightOdds({ ...options, state: { ...state, ...change }, row: { ...row, winRate }, remaining }), null);
  }
});

test("farm time follows the chained odds, and the board names a gap above sampling noise", () => {
  const row = { winRate: 1, avgSeconds: 5, chained: { winRate: 0.5, avgSeconds: 4, timeoutRate: 0 } };
  assert.equal(expectedSecondsPerWin(row, {}), (4 + 0.5 * 10) / 0.5);
  assert.equal(boardChainNote(row), "Auto Challenge 50.0%");
  assert.equal(boardChainNote({ winRate: 1, chained: { winRate: 0.97 } }), "");
  assert.equal(boardChainNote({ winRate: 1 }), "");
});
