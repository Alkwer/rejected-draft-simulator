import assert from "node:assert/strict";
import test from "node:test";
import { createRunRecommendation } from "../src/cli-convenience.js";

function recommend(opponents, { targetId, state = {}, baseStats = { attack: 100 }, balances = {} } = {}) {
  const sketches = {};
  const targets = opponents.map(({ id, amount = 10, rewards = [{ statName: "attack", amount }], currencyRewards = [], ...row }) => {
    sketches[id] = { id, rewards, currencyRewards, rarity: "rough" };
    return { id, winRate: 1, avgSeconds: 5, trials: 100, ...row };
  });
  const rewardContext = { sketches, baseStats, state: {
    availableSketches: Object.keys(sketches), currencies: balances, ...state,
  } };
  return createRunRecommendation({ currentRun: { targets }, targetId, rewardContext });
}

test("similar favorable opponents compete on marginal reward per second", () => {
  const slow = { id: "a_wyvern", avgSeconds: 6 };
  const quick = { id: "z_shield", avgSeconds: 1, winRate: 0.96 };
  assert.equal(recommend([slow, quick]).targetId, quick.id);
  assert.equal(recommend([slow, { ...quick, winRate: 0.94 }]).targetId, slow.id);
  assert.equal(recommend([{ ...slow, amount: 150 }, quick]).targetId, slow.id);
  assert.equal(recommend([slow, { ...quick, hidden: true }]).targetId, slow.id);
  assert.equal(recommend([slow, { ...quick, remainingToMax: 0 }]).targetId, slow.id);
  assert.equal(recommend([slow, quick], { targetId: slow.id }).targetId, slow.id);
  assert.equal(recommend([slow, quick], { state: { sketchVictories: { z_shield: 100 } } }).targetId, slow.id);
});

test("a projected alternative overtakes the chosen farm as its rewards decay", () => {
  const decision = recommend([{ id: "z_first", amount: 20 }, { id: "a_next", amount: 2.55 }],
    { state: { sketchVictories: { z_first: 5 } } });
  assert.equal(decision.targetId, "z_first");
  assert.equal(decision.batch.reason, "better_alternative");
  assert.equal(decision.batch.wins, 2);
  assert.equal(decision.batch.counter, 7);
});

test("board reward pace includes the distinct recovery times after losses and timeouts", () => {
  const quick = { id: "quick", winRate: 0.96, avgSeconds: 1 };
  const steady = { id: "steady", winRate: 1, avgSeconds: 1.2 };
  const state = { fundamentals: { deathRecovery: 10, fleePenalty: 1 } };
  assert.equal(recommend([quick, steady], { state }).targetId, "steady");
  assert.equal(recommend([{ ...quick, timeoutRate: 0.04 }, steady], { state }).targetId, "quick");
});

test("single opponent stops at diminishing returns or the saved cap", () => {
  const only = [{ id: "only" }];
  assert.equal(recommend(only).batch.reason, "diminishing_rewards");
  assert.deepEqual(recommend(only, { state: { fundamentals: { maxVictories: 20 }, sketchVictories: { only: 19 } } }).batch,
    { wins: 1, reason: "victory_limit", counter: 20, limit: 20 });
  assert.deepEqual(recommend([{ id: "no_payout", rewards: [] }]).batch, { wins: 1, reason: "board_progress" });
});

test("the next currency payout is valued against the player's current balance", () => {
  const options = ["Gold", "Ink"].map((name) => ({ id: name, rewards: [], currencyRewards: [{ name, amount: 10 }] }));
  assert.equal(recommend(options, { balances: { Gold: 1e6, Ink: 0 } }).targetId, "Ink");
  assert.equal(recommend(options, { balances: { Gold: 0, Ink: 1e6 } }).targetId, "Gold");
});

test("long profitable batches ask for a fresh forecast while risky fights stop after a single win", () => {
  const opponent = { id: "farm", amount: 0.01 };
  const state = { saveProfile: "steam", fundamentals: { maxVictories: 200, rewardDecay: 0 } };
  assert.deepEqual(recommend([opponent], { state }).batch, { wins: 25, counter: 25, limit: 200, reason: "recheck" });
  assert.deepEqual(recommend([{ ...opponent, winRate: 0.25 }], { state }).batch, { wins: 1, reason: "risky_fight" });
});

test("Steam batches count winning fights and cap individual Overkill payouts", () => {
  const state = { saveProfile: "steam", fundamentals: { maxVictories: 20, rewardDecay: 0 }, sketchVictories: { farm: 14 } };
  const opponent = { id: "farm", amount: 0.1, winCreditCounts: { 2: 100 } };
  assert.deepEqual(recommend([opponent], { state }).batch, { wins: 3, reason: "victory_limit", counter: 20, limit: 20 });
  assert.deepEqual(recommend([{ ...opponent, winCreditCounts: { 1000: 100 } }], { state }).batch,
    { wins: 1, reason: "victory_limit", counter: 20, limit: 20 });
  const caps = recommend([{ ...opponent, winCreditCounts: { 1000: 100 } }, { id: "other", amount: 0.15 }], {
    state: { ...state, sketchVictories: { farm: 19 } },
  });
  assert.equal(caps.targetId, "other");
});

test("a huge reward wallet preserves the ranking of useful stat rewards", () => {
  const strong = { id: "strong", amount: 100, currencyRewards: [{ name: "Photon", amount: 1 }] };
  const weak = { id: "weak", amount: 1, currencyRewards: [{ name: "Photon", amount: 100 }] };
  for (const opponents of [[weak, strong], [strong, weak]]) {
    const plan = recommend(opponents, { balances: { Photon: "1e400" } });
    assert.equal(plan.targetId, "strong");
  }
});
