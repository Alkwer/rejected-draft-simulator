import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { redrawQPresetsFixture } from "../fixtures/redraw-q-presets.js";
import { generateAutoPreset } from "../src/preset-generator.js";
import { planRedrawQPresetsParallel } from "../src/q-presets-worker.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import {
  allowedMinimumFrontier,
  farmFreshBoard,
  finalizeRedrawQPresets,
  planRedrawQPresets,
  presetFightPriorities,
  validatePresetLoadout,
} from "../src/redraw-q-presets.js";

const projectRoot = path.resolve(import.meta.dirname, "..");

test("presetFightPriorities skips priority 0 sketches and orders higher priority first", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const start = nextRedrawStart(state, state.playerStats);
  const priorities = presetFightPriorities({ r1: 0, r2: 5, f1: 2, guaranteedSketchSelections: {} }, sketches);
  assert.deepEqual(priorities, { r1: 0, r2: 5, f1: 2 });
  const farm = farmFreshBoard({
    sketches, start, saved: state, board: ["r1", "r2", "f1"], priorities, maxSeconds: 5, waitSeconds: 0,
  });
  assert.deepEqual(farm.maxed, ["r2", "f1"]);
});

test("validatePresetLoadout rejects non-objects and warns about unknown sketch IDs", () => {
  const { sketches } = redrawQPresetsFixture();
  assert.throws(() => validatePresetLoadout([], sketches, "bad"), /JSON object/);
  const check = validatePresetLoadout({
    autoBoosterSketches: ["r1", "missing_sketch"],
    autoSwapperSketches: ["unknown_swap"],
    bogus_priority: 3,
  }, sketches, "sample");
  assert.equal(check.ok, true);
  assert.ok(check.warnings.some(w => w.includes("missing_sketch")));
  assert.ok(check.warnings.some(w => w.includes("unknown_swap")));
  assert.ok(check.warnings.some(w => w.includes("priority key")));
});

test("allowedMinimumFrontier explores masterpiece minimums when enabled and within threshold", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const extendedSketches = {
    ...sketches,
    m1: { id: "m1", name: "m1", rarity: "masterpiece", rewards: [], currencyRewards: [], stats: { maxHp: 1, attack: 0, attackSpeed: 3000 } },
    m2: { id: "m2", name: "m2", rarity: "masterpiece", rewards: [], currencyRewards: [], stats: { maxHp: 1, attack: 0, attackSpeed: 3000 } },
  };
  const extendedState = {
    ...state,
    glossaryUnlocks: Object.keys(extendedSketches),
    fundamentals: {
      ...state.fundamentals,
      masterpieceRarity: 1,
      masterpieceSketches: 1,
      targetedRedrawMinChance: 0.05,
    },
    guaranteedSketchSelections: {
      rough: [],
      framed: [],
      opus: [],
      masterpiece: ["m1"],
    },
  };
  const frontier = allowedMinimumFrontier({ sketches: extendedSketches, state: extendedState });
  assert.ok(frontier.some(point => point.masterpiece >= 1), `expected masterpiece>=1 in frontier: ${JSON.stringify(frontier)}`);
});

test("mixed zero-Q and positive-Q boards rank by expectedQ instead of falling behind weaker positive rows", () => {
  const finalized = finalizeRedrawQPresets({
    rows: [
      { preset: "steady-small", minimums: "1/0/0/0", allowed: true, boards: 10, maxed: 2, qBasis: "synthesis", qLog10: 5, geometricMeanQ: "1e5", expectedQ: "1e5" },
      { preset: "high-ev-mixed", minimums: "2/0/0/0", allowed: true, boards: 10, maxed: 2, qBasis: "synthesis", qLog10: null, geometricMeanQ: "0", expectedQ: "1e9" },
      { preset: "all-zero", minimums: "3/0/0/0", allowed: true, boards: 10, maxed: 1, qBasis: "synthesis", qLog10: null, geometricMeanQ: "0", expectedQ: "0" },
    ],
    threshold: 0.05,
    boards: 10,
    basis: "projected",
    qHorizonSeconds: 3600,
  });
  assert.equal(finalized.best.preset, "high-ev-mixed");
  assert.deepEqual(finalized.rows.map(r => r.preset), ["high-ev-mixed", "steady-small", "all-zero"]);
  assert.equal(finalized.rows[2].qRatioToBest, 0);
});

test("farmFreshBoard applies autoSwapperSketches when Creative Pivot is unlocked", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const pivotState = { ...state, sketchSwapperUnlocked: true, fundamentals: { ...state.fundamentals, swapperUses: 0 } };
  const start = nextRedrawStart(pivotState, pivotState.playerStats);
  const farm = farmFreshBoard({
    sketches, start, saved: pivotState,
    loadout: { autoSwapperSketches: ["rough_wall"] },
    board: ["rough_wall", "f1"],
    maxSeconds: 5, waitSeconds: 0, seed: "pivot-swap-test",
  });
  assert.equal(farm.pivoted?.length, 1);
  assert.equal(farm.pivoted[0].from, "rough_wall");
  assert.notEqual(farm.pivoted[0].to, "rough_wall");
  assert.ok(farm.board.includes(farm.pivoted[0].to));
});

test("planRedrawQPresetsParallel matches serial results across multiple workers", async () => {
  const { sketches, state } = redrawQPresetsFixture();
  const options = {
    sketches, state, baseStats: state.playerStats, boards: 6, maxSeconds: 5, waitSeconds: 0,
    seed: "parallel-parity",
    candidates: [
      { name: "a", minimums: { rough: 2, framed: 1 } },
      { name: "b", minimums: { rough: 3, framed: 1 } },
    ],
    presets: [
      { name: "save", loadout: {} },
      { name: "f1", loadout: { guaranteedSketchSelections: { rough: [], framed: ["f1"] } } },
    ],
  };
  const serial = planRedrawQPresets(options);
  const progressEvents = [];
  const parallel = await planRedrawQPresetsParallel({
    ...options,
    workers: 2,
    onProgress: (row, meta) => progressEvents.push({ preset: row.preset, ...meta }),
  });
  assert.equal(parallel.workersUsed, 2);
  assert.equal(progressEvents.length, 4);
  const { workersUsed: _omit, ...parallelWithoutMeta } = parallel;
  assert.deepEqual(parallelWithoutMeta, serial);
});

test("generateAutoPreset builds a game-ready Auto-*.json preset for Most Q and target goals", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const withSlow = {
    ...sketches,
    slow_trap: {
      id: "slow_trap", name: "slow_trap", rarity: "rough",
      rewards: [{ statName: "attackSpeed", amount: 5000 }],
      currencyRewards: [],
      stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    },
  };
  const extendedState = { ...state, glossaryUnlocks: Object.keys(withSlow) };
  const qResult = generateAutoPreset({ sketches: withSlow, state: extendedState, baseStats: extendedState.playerStats, goal: "most_q" });
  assert.equal(qResult.status, "ok");
  assert.equal(qResult.preset.slow_trap, 0);
  assert.ok(Array.isArray(qResult.preset.autoBoosterSketches));
  assert.ok(Array.isArray(qResult.preset.autoEraserSketches));
  assert.ok(Array.isArray(qResult.preset.autoSwapperSketches));
  assert.ok(qResult.summary.recommendedMinimums.length > 0);

  const targetResult = generateAutoPreset({
    sketches: withSlow, state: extendedState, baseStats: extendedState.playerStats, goal: "target", targetId: "f1",
  });
  assert.equal(targetResult.status, "ok");
  assert.equal(targetResult.preset.f1, 5);
  assert.ok(targetResult.preset.guaranteedSketchSelections.framed.includes("f1"));
});

test("CLI exports Markdown for --plan-q-presets, --generate-preset, --list-targets and --inspect-save", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-cli-md-"));
  try {
    const { sketches, state } = redrawQPresetsFixture();
    const catalog = path.join(dir, "sketches.json");
    const save = path.join(dir, "save.json");
    const outPreset = path.join(dir, "generated.json");
    fs.writeFileSync(catalog, JSON.stringify({ sketches }));
    fs.writeFileSync(save, JSON.stringify({ meta: { profile: "steam" }, state }));

    const run = (...extra) => spawnSync(process.execPath, ["src/cli.js", "--save", save, "--data", catalog, ...extra], {
      cwd: projectRoot, encoding: "utf8",
    });

    const qMd = run("--plan-q-presets", "--boards", "4", "--max-seconds", "5", "--redraw-candidates", "2/1/0/0", "--export", "markdown");
    assert.equal(qMd.status, 0, qMd.stderr);
    assert.match(qMd.stdout, /^# Most Q redraw settings/m);
    assert.match(qMd.stdout, /\| Preset \| Minimums \|/);

    const genMd = run("--generate-preset", "--preset-goal", "most_q", "--out", outPreset, "--export", "markdown");
    assert.equal(genMd.status, 0, genMd.stderr);
    assert.match(genMd.stdout, /^# Generated Auto Preset/m);
    assert.ok(fs.existsSync(outPreset));
    const savedPreset = JSON.parse(fs.readFileSync(outPreset, "utf8"));
    assert.ok(savedPreset.guaranteedSketchSelections);

    const targetsMd = run("--list-targets", "--export", "markdown");
    assert.equal(targetsMd.status, 0, targetsMd.stderr);
    assert.match(targetsMd.stdout, /^# Targets/m);

    const inspectMd = run("--inspect-save", "--export", "markdown");
    assert.equal(inspectMd.status, 0, inspectMd.stderr);
    assert.match(inspectMd.stdout, /^# Save inspection/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
