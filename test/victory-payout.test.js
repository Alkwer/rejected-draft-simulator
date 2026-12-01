import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chooseBoardFight } from "../src/board-farm.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { runMonteCarlo } from "../src/combat.js";
import { enemyFromSketch } from "../src/combat/steam-encounter.js";
import { findRedrawFarmRoutes } from "../src/redraw-farm-routes.js";
import { projectVictories, simulateRoute } from "../src/route.js";
import { createStrategyPlan } from "../src/strategy-planner.js";
import { createWebAnalysis } from "../src/web-core.js";

const playerStats = { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 };
const maxSeconds = 1.5;
const trials = 64;

function sketch(id, maxHp, reward, currency, rarity = "rough") {
  return { id, name: id, rarity, stats: { maxHp, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    rewards: reward ? [{ statName: "attack", amount: reward }] : [],
    currencyRewards: currency ? [{ name: "Graphite", amount: currency }] : [] };
}

function options(fundamentals = {}, overrides = {}) {
  const sketches = { helper: sketch("helper", 1, 15, 10), target: sketch("target", 20, 0, 100, "masterpiece") };
  const state = { saveProfile: "steam", lastOpenedGameVersion: "v0.9773", gameMode: "madman",
    playerStats, availableSketches: Object.keys(sketches), sketchVictories: {}, sketchRunVictories: {}, currencies: { Graphite: 0 },
    fundamentals: { maxVictories: 2, rewardDecay: 0, ...fundamentals }, ...overrides };
  return { state, sketches, baseStats: playerStats, targetId: "target", maxSeconds, trials };
}

function sampleBoard({ state, sketches }) {
  return Object.values(sketches).map(sketch => ({ id: sketch.id, ...runMonteCarlo({
    player: state.playerStats, enemy: enemyFromSketch(sketch), assumptions: combatAssumptionsFromSave(state), maxSeconds, trials, seed: "payout",
  }) }));
}

test("the fight, strategy, redraw, dashboard, and CLI agree on the credited payout and availability", t => {
  const directory = mkdtempSync(join(tmpdir(), "rejected-draft-payout-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const data = join(directory, "catalog.json");
  const savePath = join(directory, "save.json");
  for (const overkillMultiplier of [0, 1]) {
    const args = options({ overkillMultiplier });
    const expectedCredits = overkillMultiplier ? 2 : 1;
    const expectedWallet = expectedCredits * 10;
    const targetAvailable = expectedCredits === 1;
    const rows = sampleBoard(args);
    assert.equal(rows[0].wins, trials);
    assert.deepEqual(rows[0].winCreditCounts, overkillMultiplier ? { 10: trials } : undefined);
    const route = simulateRoute({ ...args, routeIds: ["helper"], includeStepCombat: true, includeProjectedState: true });
    assert.equal(route.steps[0].victoryCredits, expectedCredits);
    assert.equal(route.projectedState.sketchVictories.helper, expectedCredits);
    assert.equal(route.projectedState.availableSketches.includes("target"), targetAvailable);
    assert.equal(route.currencies.Graphite, expectedWallet);
    assert.equal(route.target.availableAfterRoute, targetAvailable);

    const creditsOnly = projectVictories({ ...args, ids: ["helper"] });
    assert.equal(creditsOnly.state.sketchVictories.helper, 1);
    assert.deepEqual(creditsOnly.state.availableSketches, ["helper", "target"]);

    const currentRun = { targets: rows };
    const strategy = createStrategyPlan({ ...args, currentRun });
    assert.equal(strategy.runEV.currencies.Graphite.battleExpectedPerRun, expectedWallet);
    assert.equal(strategy.stopFarming.decision === "farm_until_step", targetAvailable);
    const redraw = findRedrawFarmRoutes({ ...args, boards: [args.state.availableSketches] });
    assert.equal(redraw.status, targetAvailable ? "found" : "unsupported_culling");
    if (targetAvailable) assert.equal(redraw.plans[0].victoryCredits, 1);

    const save = { version: 87, meta: { profile: "steam" }, state: args.state };
    const dashboard = createWebAnalysis({ ...args, save, routeIds: ["helper"], includeRedrawFarmPlan: false });
    assert.equal(dashboard.routePreview.currencies.Graphite, expectedWallet);
    assert.equal(dashboard.routePreview.targetAvailableAfterRoute, targetAvailable);
    const boardFight = dashboard.activeSketches.find(row => row.id === "helper");
    assert.equal(boardFight.winRate, 1);
    assert.deepEqual(boardFight.winCreditCounts, overkillMultiplier ? { 10: boardFight.trials } : undefined);

    writeFileSync(data, JSON.stringify({ sketches: args.sketches }));
    writeFileSync(savePath, JSON.stringify(save));
    const result = spawnSync(process.execPath, ["src/cli.js", "--save", savePath, "--data", data,
      "--target", "target", "--route", "helper", "--trials", String(trials), "--max-seconds", String(maxSeconds), "--json"],
    { encoding: "utf8", cwd: new URL("..", import.meta.url) });
    assert.equal(result.status, 0, result.stderr);
    const { route: cli } = JSON.parse(result.stdout);
    assert.equal(cli.steps[0].victoryCredits, expectedCredits);
    assert.equal(cli.currencies.Graphite, expectedWallet);
    assert.equal(cli.target.availableAfterRoute, targetAvailable);
  }
});

test("run EV uses Victory Lap and preserves the option of a single-credit route", () => {
  const args = options({}, { victoryLapActive: true });
  args.sketches.target.stats.maxHp = 5;
  const rows = sampleBoard(args);
  assert.equal(rows[0].winCreditCounts[2], trials);
  const report = createStrategyPlan({ ...args, currentRun: { targets: rows } }).runEV;
  assert.equal(report.routeSeconds, 1);
  assert.equal(report.currencies.Graphite.battleExpectedPerRun, 20);
  assert.equal(report.sketches.find(row => row.id === "target").routeWinRate, 0);
  const creditsOnly = simulateRoute({ ...args, routeIds: ["helper"], routeUnit: "credit" });
  assert.equal(creditsOnly.steps[0].victoryCredits, 1);
  assert.equal(creditsOnly.currencies.Graphite, 10);
  assert.equal(creditsOnly.target.availableAfterRoute, true);
});

test("run EV weights a mixed payout and the opportunity to fight the next opponent", () => {
  const args = options({ overkillMultiplier: 1 });
  const currentRun = { targets: [
    { id: "helper", winRate: 1, p90Seconds: 1, winCreditCounts: { 1: 32, 2: 32 } },
    { id: "target", winRate: 1, p90Seconds: 1, winCreditCounts: { 1: 64 } },
  ] };
  const { runEV } = createStrategyPlan({ ...args, currentRun, farmSeconds: 1 });
  const helper = runEV.sketches.find(row => row.id === "helper");
  const target = runEV.sketches.find(row => row.id === "target");
  assert.equal(helper.expectedCurrencies.Graphite, 15);
  assert.equal(runEV.currencies.Graphite.battleWindowExpected, 15);
  assert.ok(target.routeWinRate > 0.4 && target.routeWinRate < 0.6);
  assert.ok(Math.abs(runEV.routeSeconds - (1 + target.routeWinRate)) < 1e-6);
  assert.equal(runEV.currencies.Graphite.battleExpectedPerRun, 15 + target.expectedCurrencies.Graphite);
});

test("redraw distinguishes payable branches when an excess Overkill payout removes the target", () => {
  const args = options({ overkillMultiplier: 1 });
  args.state.playerStats = args.baseStats = { ...playerStats, critChance: 50, critDmg: 300 };
  args.sketches.helper.stats.maxHp = 10;
  const redraw = findRedrawFarmRoutes({ ...args, boards: [args.state.availableSketches] });
  assert.equal(redraw.status, "found");
  assert.equal(redraw.skippedCulling, true);
  assert.equal(redraw.plans[0].victoryCredits, 1);
  assert.equal(redraw.plans[0].payoutRequirements[0].credits, 1);
  assert.ok(redraw.plans[0].payoutChance > 0 && redraw.plans[0].payoutChance < 1);
  const route = simulateRoute({ ...args, routeIds: ["helper"] });
  assert.equal(route.steps[0].targetMayBeRemoved, true);
  assert.equal(route.target.availabilityUncertain, true);
  assert.equal(route.target.availableAfterRoute, false);
});

test("two variable payouts can jointly remove a target that survives either high payout alone", () => {
  const args = options({ overkillMultiplier: 1, maxVictories: 6 });
  args.state.playerStats = args.baseStats = { ...playerStats, critChance: 50, critDmg: 300 };
  args.sketches.helper = sketch("helper", 10, 0, 0);
  const single = simulateRoute({ ...args, routeIds: ["helper"] });
  const payouts = single.steps[0].victoryCreditOptions.map(outcome => outcome.credits);
  assert.deepEqual(payouts, [1, 3]);
  assert.equal(single.target.availableAfterRoute, true);
  const route = simulateRoute({ ...args, routeIds: ["helper", "helper"] });
  assert.equal(route.target.availabilityUncertain, true);
  assert.equal(route.target.availabilityReasonAfterRoute, "payout_may_remove_target");
  assert.equal(route.target.availableAfterRoute, false);
});

test("an exhausted payout search keeps an unverified route out of guaranteed plans", () => {
  const args = options({ overkillMultiplier: 1, maxVictories: 1000 });
  args.state.playerStats = args.baseStats = { ...playerStats, critChance: 50, critDmg: 300 };
  args.sketches.helper = sketch("helper", 10, 0, 0);
  const route = simulateRoute({ ...args, trials: 300, routeIds: Array(6).fill("helper") });
  assert.equal(route.target.availableAfterRoute, false);
  assert.equal(route.target.availabilityReasonAfterRoute, "payout_search_limit");
});

test("board batches report the whole range and probability of reaching the credit limit", () => {
  const args = options({ maxVictories: 4 });
  args.sketches.helper = sketch("helper", 1, 1, 0);
  const row = { id: "helper", winRate: 1, avgSeconds: 1, winCreditCounts: { 1: 60, 4: 40 } };
  const { batch } = chooseBoardFight([row], args);
  assert.equal(batch.wins, 2);
  assert.deepEqual(batch.victoryLimitOdds, { chanceByWins: 0.64, earliestWins: 1, latestWins: 4, wins: 2 });
});
