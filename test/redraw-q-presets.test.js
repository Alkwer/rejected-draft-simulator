import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { redrawQPresetsFixture } from "../fixtures/redraw-q-presets.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { analyzeTargetedRedrawLimits } from "../src/redraw-planner.js";
import { allowedMinimumFrontier, farmFreshBoard, farmQMultipliers, planRedrawQPresets, presetLoadout } from "../src/redraw-q-presets.js";
import { pinnacleMultiplier, rarityVictoryConceptMultiplier } from "../src/steam-quintessence.js";

const projectRoot = path.resolve(import.meta.dirname, "..");
const guarantee = (...framed) => ({ guaranteedSketchSelections: { rough: [], framed } });

test("the minimum frontier keeps only the highest settings Targeted Redraw allows", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const frontier = allowedMinimumFrontier({ sketches, state });
  assert.deepEqual(frontier, [
    { rough: 6, framed: 2, opus: 0, masterpiece: 0 },
    { rough: 4, framed: 3, opus: 0, masterpiece: 0 },
  ]);
  const allowed = minimums => analyzeTargetedRedrawLimits({ sketches, state, minimums }).enabled;
  for (const point of frontier) {
    assert.equal(allowed(point), true);
    assert.equal(allowed({ ...point, rough: point.rough + 1 }), false);
  }
  // A Framed guarantee makes higher minimums reachable.
  const guaranteed = allowedMinimumFrontier({ sketches, state: { ...state, ...guarantee("f1") } });
  assert.ok(guaranteed.some(point => point.framed === 3 && point.rough > 4));
  // Without Framed sketches only Rough minimums remain.
  const roughOnly = { ...state, fundamentals: { ...state.fundamentals, framedRarity: 0 } };
  assert.deepEqual(allowedMinimumFrontier({ sketches, state: roughOnly }), [{ rough: 6, framed: 0, opus: 0, masterpiece: 0 }]);
});

test("presets replace only the loadout fields they define", () => {
  const state = { autoEraserSketches: ["x"], autoBoosterSketches: ["y"], ...guarantee("f1"), banishedSketchSelections: { rough: ["r1"] } };
  assert.deepEqual(presetLoadout(state, { autoBoosterSketches: ["z"], r1: 3 }), { ...guarantee("f1"),
    banishedSketchSelections: { rough: ["r1"] }, autoBoosterSketches: ["z"], autoEraserSketches: ["x"] });
  assert.deepEqual(presetLoadout(state), presetLoadout(state, {}));
});

test("a fresh board farm maxes every sketch it wins and skips walls", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const start = nextRedrawStart(state, state.playerStats);
  const farm = farmFreshBoard({ sketches, start, saved: state, board: ["r1", "rough_wall", "f1"], maxSeconds: 5, waitSeconds: 0 });
  assert.deepEqual(farm.maxed, ["r1", "f1"]);
  assert.equal(farm.size, 3);
  assert.deepEqual(farm.maxedByRarity, { scrap: 0, rough: 1, framed: 1, opus: 0, masterpiece: 0 });
  assert.deepEqual(farm.victoriesByRarity, { scrap: 0, rough: 2, framed: 2, opus: 0, masterpiece: 0 });
});

test("a fresh board farm fights only sketches the lookahead reveals", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const saved = { ...state, fundamentals: { ...state.fundamentals, lookahead: 1 } };
  const start = nextRedrawStart(saved, saved.playerStats);
  const farm = board => farmFreshBoard({ sketches, start, saved, board, maxSeconds: 5, waitSeconds: 0 }).maxed;
  // Catalog order puts the wall before f1, and the wall can never be beaten.
  assert.deepEqual(farm(["rough_wall", "f1"]), []);
  assert.deepEqual(farm(["r1", "f1", "rough_wall"]), ["r1"]);
  assert.deepEqual(farm(["r1", "r2", "f1"]), ["r1", "r2", "f1"]);
});

test("overkill payouts shorten the farm instead of adding a fight per victory credit", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const farm = overkillMultiplier => {
    const saved = { ...state, fundamentals: { ...state.fundamentals, maxVictories: 50, overkillMultiplier } };
    return farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board: ["r1"], maxSeconds: 5, waitSeconds: 0 });
  };
  const single = farm(0);
  const overkill = farm(1000);
  assert.deepEqual([single.maxed, overkill.maxed], [["r1"], ["r1"]]);
  assert.equal(overkill.victoriesByRarity.rough, 50);
  assert.ok(overkill.seconds < single.seconds / 5, `${overkill.seconds} vs ${single.seconds}`);
});

test("farm Q multipliers combine Pinnacle with the unlocked rarity victory boosts", () => {
  const { state } = redrawQPresetsFixture();
  const farm = { maxed: ["r1", "f1"], victoriesByRarity: { rough: 2, framed: 2, opus: 2 } };
  const q = farmQMultipliers(state, farm);
  assert.ok(Math.abs(q.pinnacle - 2 * Math.log10(1.0102)) < 1e-12);
  // Wax starts from 1000 saved victories and Charcoal from none; the Opus boost is locked.
  const concepts = Math.log10((1 + 1002e-5) / (1 + 1000e-5)) + Math.log10(1 + 2 * 3e-5);
  assert.ok(Math.abs(q.concepts - concepts) < 1e-12);
  assert.equal(q.total, q.pinnacle + q.concepts);
  assert.equal(pinnacleMultiplier({ maxVictories: 2 }, 5), 1);
  assert.equal(rarityVictoryConceptMultiplier({}, "Wax", 1000), 1);
  assert.equal(rarityVictoryConceptMultiplier({ coffeeRarityVictoryConceptBoost: 1 }, "Coffee", 1000), 1.05);
});

test("presets are ranked on the same boards and blocked loadouts are reported", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const run = () => planRedrawQPresets({ sketches, state, baseStats: state.playerStats, boards: 30, maxSeconds: 5,
    seed: "rank", candidates: [{ name: "low", minimums: { rough: 2, framed: 1 } }],
    presets: [{ name: "wall", loadout: guarantee("framed_wall") }, { name: "f1", loadout: guarantee("f1") },
      { name: "two", loadout: guarantee("f1", "f2") }] });
  const plan = run();
  assert.equal(plan.status, "ranked");
  assert.deepEqual(plan.rows.map(row => [row.preset, row.allowed]), [["f1", true], ["wall", true], ["two", false]]);
  const [f1, wall, blocked] = plan.rows;
  assert.equal(plan.best, f1);
  assert.equal(f1.boards, 30);
  assert.ok(f1.maxed > wall.maxed);
  assert.equal(f1.qVersusBest, 0);
  assert.ok(wall.qVersusBest < 0);
  assert.deepEqual(blocked.reasons, ["targeted_redraw_guarantee_capacity_exceeded"]);
  assert.equal(blocked.boards, undefined);
  assert.deepEqual(run(), plan);
});

test("without candidates every frontier setting is farmed", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const plan = planRedrawQPresets({ sketches, state, baseStats: state.playerStats, boards: 4, maxSeconds: 5 });
  assert.deepEqual(plan.rows.map(row => row.minimums).sort(), ["4/3/0/0", "6/2/0/0"]);
  assert.ok(plan.rows.every(row => row.allowed && row.boards === 4 && row.minimumChance >= 0.08));
  assert.equal(planRedrawQPresets({ sketches, state: { ...state, saveProfile: "web" } }).status, "steam_only");
});

test("CLI compares preset files for the most Q without a target", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-q-presets-"));
  try {
    const { sketches, state } = redrawQPresetsFixture();
    const catalog = path.join(dir, "sketches.json");
    const save = path.join(dir, "save.json");
    // Windows short paths contain ~, the separator between preset files.
    const preset = path.join(dir, "Auto~F1.json");
    fs.writeFileSync(catalog, JSON.stringify({ sketches }));
    fs.writeFileSync(save, JSON.stringify({ meta: { profile: "steam" }, state }));
    fs.writeFileSync(preset, JSON.stringify({ r1: 1, ...guarantee("f1") }));
    const run = (...extra) => spawnSync(process.execPath, ["src/cli.js", "--save", save, "--data", catalog,
      "--plan-q-presets", "--boards", "6", "--max-seconds", "5", "--redraw-candidates", "2/1/0/0~9/9/0/0", ...extra],
    { cwd: projectRoot, encoding: "utf8" });
    const json = run("--preset-files", `${preset}~wall=${preset}`, "--json");
    assert.equal(json.status, 0, json.stderr);
    const plan = JSON.parse(json.stdout).redrawQPresets;
    assert.deepEqual(plan.rows.map(row => [row.preset, row.minimums, row.allowed]), [
      ["Auto~F1", "2/1/0/0", true], ["wall", "2/1/0/0", true], ["Auto~F1", "9/9/0/0", false], ["wall", "9/9/0/0", false],
    ]);
    const text = run();
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /save {15}2\/1\/0\/0 .* maxed .* best/);
    assert.match(text.stdout, /9\/9\/0\/0 .* blocked/);
    assert.match(text.stdout, /Best: save with 2\/1\/0\/0/);
    assert.equal(run("--boards", "0").status, 1);
    assert.equal(run("--preset-files", path.join(dir, "missing.json")).status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
