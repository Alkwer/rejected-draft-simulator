import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const projectRoot = path.resolve(import.meta.dirname, "..");
const fixtureSave = path.join(projectRoot, "fixtures", "synthetic-save.txt");

test("CLI prints a strategic plan as JSON", () => {
  const result = spawnSync(process.execPath, [
    "src/cli.js",
    "--save",
    fixtureSave,
    "--target",
    "duct",
    "--strategy-plan",
    "--goal-q",
    "1e6",
    "--goal-currency",
    "Graphite=100",
    "--softcap-seconds",
    "60",
    "--trials",
    "5",
    "--strategy-trials",
    "3",
    "--export",
    "json",
  ], {
    cwd: projectRoot,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.target.id, "duct_taped_banana");
  assert.equal(parsed.strategicPlan.assumptions.trials, 3);
  assert.equal(parsed.strategicPlan.approach.winRate.trials, 3);
  assert.equal(parsed.strategicPlan.approach.resources.quintessence.goal, 1e6);
  assert.equal(parsed.strategicPlan.approach.resources.currencies.Graphite.goal, 100);
  assert.equal(parsed.strategicPlan.softcap.timeSource, "manual");
  assert.equal(parsed.strategicPlan.economy.softcapEV.timeSource, "manual");
  assert.ok(parsed.strategicPlan.masterpieceRoll.decision);
  assert.ok(parsed.strategicPlan.economy);
  assert.ok(Array.isArray(parsed.strategicPlan.economy.purchasePlan.buyNow));
  assert.ok(Array.isArray(parsed.strategicPlan.economy.currencyForecasts));
});

test("CLI rejects individual malformed goals and unknown strategy profiles and modes", () => {
  const base = ["src/cli.js", "--save", fixtureSave, "--target", "duct", "--strategy-plan", "--trials", "1", "--json"];
  for (const [option, value, message] of [
    ["--goal-currency", "Photon=oops,Gold=200", /Invalid currency goal: "Photon=oops"/],
    ["--goal-q", "bad", /Invalid Quintessence goal: "bad"/],
    ["--strategy-profile", "imaginary", /Unknown strategy profile: "imaginary"/],
    ["--strategy-mode", "imaginary", /Unknown strategy mode: "imaginary"/],
    ["--compare-profiles", "farm-q,imaginary", /Unknown strategy profile: "imaginary"/],
  ]) {
    const result = spawnSync(process.execPath, [...base, option, value], { cwd: projectRoot, encoding: "utf8" });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, "");
  }
  const result = spawnSync(process.execPath, [...base, "--goal-q", "0", "--goal-currency", "Graphite=0",
    "--softcap-seconds", "0"], { cwd: projectRoot, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const { strategicPlan } = JSON.parse(result.stdout);
  assert.equal(strategicPlan.approach.resources.quintessence.goal, 0);
  assert.equal(strategicPlan.approach.resources.currencies.Graphite.goal, 0);
  assert.equal(strategicPlan.softcap.secondsToSoftcap, 0);
});

test("CLI rejects invalid strategy trial counts", () => {
  const base = ["src/cli.js", "--save", fixtureSave, "--target", "duct", "--strategy-plan", "--max-seconds", "1"];
  for (const values of [[], ["0"], ["1.5"], ["typo"], ["Infinity"]]) {
    const result = spawnSync(process.execPath, [...base, "--strategy-trials", ...values],
      { cwd: projectRoot, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--strategy-trials must be a positive integer/);
    assert.equal(result.stdout, "");
  }
});

test("strategy and redraw farm accept the same target probability range", () => {
  const base = ["src/cli.js", "--save", fixtureSave, "--target", "duct", "--max-seconds", "1", "--trials", "2", "--json"];
  for (const mode of ["--strategy-plan", "--redraw-farm"]) {
    for (const value of [[], ["0"], ["1"], ["50"], ["invalid"]]) {
      const result = spawnSync(process.execPath, [...base, mode, "--target-win-rate", ...value], { encoding: "utf8" });
      assert.equal(result.status, 1, `${mode} ${value}`);
      assert.match(result.stderr, /--target-win-rate must be a probability/);
    }
    const valid = spawnSync(process.execPath, [...base, mode, "--target-win-rate", "0.5"], { encoding: "utf8" });
    assert.equal(valid.status, 0, valid.stderr);
    const { strategicPlan, redrawFarmPlan } = JSON.parse(valid.stdout);
    assert.equal(strategicPlan?.assumptions.targetWinRate ?? redrawFarmPlan.goal, 0.5);
  }
});

test("CLI accepts strategy profile and profile comparison options", () => {
  const result = spawnSync(process.execPath, [
    "src/cli.js",
    "--save",
    fixtureSave,
    "--target",
    "duct",
    "--strategy-plan",
    "--strategy-profile",
    "farm-q",
    "--strategy-mode",
    "safe-farm",
    "--compare-profiles",
    "farm-q,3-masterpiece,transcendent-paragon",
    "--trials",
    "5",
    "--export",
    "json",
  ], {
    cwd: projectRoot,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.strategicPlan.profile.id, "farm-q");
  assert.equal(parsed.strategicPlan.profile.mode.id, "safe-farm");
  assert.deepEqual(parsed.strategicPlan.profileComparison.map((item) => item.id), [
    "farm-q",
    "3-masterpiece",
    "transcendent-paragon",
  ]);
});
