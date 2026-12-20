import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { planAllPercent } from "../src/all-percent-plan.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { projectPostRedrawSkillPurchases } from "../src/steam-skill-tree.js";
import { runSimulationJob } from "../src/simulation-job-worker.js";

function fixture(overrides = {}) {
  const tree = {};
  for (const [id, price, multiplier] of [["a", 51, 1], ["b", 33, 1], ["c", 19, 1], ["d", 16, 2], ["e", 14, 1]]) {
    tree[id] = { id, name: id, baseCost: String(price), costMultiplier: String(multiplier), maxLevel: 3 };
  }
  return {
    saveProfile: "steam", playerStats: { maxHp: 1, attack: 1, attackSpeed: 10 },
    skillTreeBuyAllUnlocked: true, skillTreeBuyPercentUnlocked: true, skillLevels: {},
    quintessence: "1000", pendingQuintessence: "1e90", redrawCount: 1,
    [STEAM_SKILL_CATALOG]: tree, ...overrides,
  };
}

test("ALL % replays the shortest exact sequence, including repeats, against the wallet alone", () => {
  const state = fixture();
  const plan = planAllPercent({ state });
  assert.equal(plan.status, "exact");
  assert.equal(plan.budgetQ, "1e3");
  assert.deepEqual(plan.steps.map(step => step.percent), [6, 9, 9]);
  assert.deepEqual(plan.manual, []);
  const buy = (current, percent) => projectPostRedrawSkillPurchases(current, {
    alreadyRedrawn: true, budgetQuintessence: current.quintessence,
    strategy: percent ? "buy-all-percent" : "cheapest", percentBuyAmount: percent,
  }).state;
  const target = buy(state);
  let current = state;
  for (const step of plan.steps) {
    current = buy(current, step.percent);
    assert.equal(current.quintessence, step.remainingQ);
  }
  assert.deepEqual(current.skillLevels, target.skillLevels);
  for (let first = 1; first <= 9; first++) {
    for (let second = 1; second <= 9; second++) {
      assert.notDeepEqual(buy(buy(state, first), second).skillLevels, target.skillLevels);
    }
  }
  assert.deepEqual(state, fixture());
  assert.equal(planAllPercent({ state, maxExpansions: 1 }).status, "limited");
});

test("ALL % distinguishes locked, empty and projected budgets, applying the redraw payout once", () => {
  const state = fixture({ quintessence: "0", pendingQuintessence: "2000", gameMode: "speedrun", activeTime: 120 });
  assert.equal(planAllPercent({ state }).status, "empty");
  assert.equal(planAllPercent({ state, afterRedraw: true }).budgetQ, "1e3");
  for (const flag of ["skillTreeBuyAllUnlocked", "skillTreeBuyPercentUnlocked"]) {
    assert.equal(planAllPercent({ state: fixture({ [flag]: false }) }).status, "locked");
  }
  assert.equal(planAllPercent({ state: fixture({ saveProfile: "steam-demo" }) }).status, "unavailable");
  assert.equal(planAllPercent({ state: fixture({ quintessence: "invalid" }) }).status, "unavailable");
  const badPending = fixture({ pendingQuintessence: "invalid" });
  assert.equal(planAllPercent({ state: badPending }).status, "exact");
  assert.equal(planAllPercent({ state: badPending, afterRedraw: true }).status, "unavailable");
});

test("ALL % never spends on a lower priority skill outside the cheapest-first target", () => {
  const state = fixture({ skillLevels: { "fund-buy-all-filter": 1 }, skillTreeAllPurchasePriorities: { cheap: 2 } });
  state[STEAM_SKILL_CATALOG] = {
    priority: { id: "priority", name: "First", baseCost: "1000", costMultiplier: "1", maxLevel: 1 },
    cheap: { id: "cheap", name: "Second", baseCost: "1", costMultiplier: "1", maxLevel: 1 },
  };
  const plan = planAllPercent({ state });
  assert.equal(plan.status, "partial");
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.manual, [{ id: "priority", name: "First", levels: 1, afterLevel: 1 }]);
  assert.equal(plan.remainingQ, plan.budgetQ);
});

test("ALL % returns only missing manual levels and respects excluded skills at huge budgets", async () => {
  const state = fixture({
    quintessence: "1e500", skillLevels: { "fund-buy-all-filter": 1 },
    skillTreeAllPurchasePriorities: { c: 0 },
  });
  const skillTree = state[STEAM_SKILL_CATALOG];
  skillTree.a.baseCost = "1e499";
  const plan = await runSimulationJob("all-percent", { state, skillTree });
  assert.equal(plan.status, "partial");
  assert.equal(plan.budgetQ, "1e500");
  assert.equal(plan.bought, 9);
  assert.equal(plan.targetLevels, 12);
  assert.deepEqual(plan.manual, [{ id: "a", name: "a", levels: 3, afterLevel: 3 }]);
});

test("ALL % CLI reads the supplied catalog and exports both budget modes", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-all-percent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = fixture({ quintessence: "0", pendingQuintessence: "1000" });
  const save = path.join(dir, "save.json");
  const data = path.join(dir, "data.json");
  fs.writeFileSync(save, JSON.stringify({ state }));
  fs.writeFileSync(data, JSON.stringify({ sketches: {}, skillTree: state[STEAM_SKILL_CATALOG] }));
  const run = (...args) => execFileSync(process.execPath, ["src/cli.js", "--save", save, "--data", data,
    "--plan-all-percent", ...args], { encoding: "utf8" });
  assert.equal(JSON.parse(run("--json")).status, "empty");
  assert.match(run("--after-redraw", "--markdown"), /ALL 6%[\s\S]+ALL 9%[\s\S]+ALL 9%/);
});
