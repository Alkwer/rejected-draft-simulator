import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { redrawQPresetsFixture } from "../fixtures/redraw-q-presets.js";
import {
  renderCurrentRunMarkdown, renderPatchSanityMarkdown, renderSaveInspectionMarkdown, renderStrategyPlanMarkdown,
} from "../src/cli-markdown.js";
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
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { formatDecisionMarkdown } from "../web/decision-export.js";
import { renderPatchDiff } from "../web/patch-diff.js";

const projectRoot = path.resolve(import.meta.dirname, "..");

test("presetFightPriorities skips priority 0 sketches and orders lower priority numbers first", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const start = nextRedrawStart(state, state.playerStats);
  const priorities = presetFightPriorities({ r1: 0, r2: 5, f1: 2, guaranteedSketchSelections: {} }, sketches);
  assert.deepEqual(priorities, { r1: 0, r2: 5, f1: 2 });
  const farm = farmFreshBoard({
    sketches, start, saved: state, board: ["r1", "r2", "f1"], priorities, maxSeconds: 5, waitSeconds: 0,
  });
  assert.deepEqual(farm.maxed, ["f1", "r2"]);
});

test("a fresh board fights sketches without a number last, as Steam does", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const start = nextRedrawStart(state, state.playerStats);
  const maxed = (/** @type {Record<string, number> | null} */ priorities) => farmFreshBoard({
    sketches, start, saved: state, board: ["r1", "r2", "f1"], priorities, maxSeconds: 5, waitSeconds: 0,
  }).maxed;
  assert.deepEqual(maxed({ f1: 3 }), ["f1", "r1", "r2"]);
  assert.deepEqual(maxed({ r2: 2, f1: 1 }), ["f1", "r2", "r1"]);
  assert.deepEqual(maxed(null), ["r1", "r2", "f1"], "without any number the catalog order stays");
});

test("comparing redraw settings uses the fight priorities in the save", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const skipAll = Object.fromEntries(Object.keys(sketches).map(id => [id, 0]));
  const maxed = (/** @type {object} */ extra, loadout = {}) => planRedrawQPresets({ sketches, state: { ...state, ...extra }, baseStats: state.playerStats,
    presets: [{ name: "save", loadout }], candidates: [{ minimums: { rough: 2, framed: 1 } }], boards: 2, trials: 8, maxSeconds: 5, waitSeconds: 0 }).rows[0].maxed;
  const saved = { portfolioPriorityUnlocked: true, sketchPriorities: skipAll };
  assert.ok(maxed({}) > 0);
  assert.equal(maxed(saved), 0);
  assert.equal(maxed({ ...saved, portfolioPriorityUnlocked: false }), maxed({}), "numbers do nothing before the skill is bought");
  const numbered = Object.fromEntries(Object.keys(sketches).map(id => [id, 1]));
  assert.equal(maxed(saved, numbered), maxed({}), "a preset replaces the numbers it has");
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
  // Sketch Swapper is the 37th tool in catalog order, so 37 Free Tools keep it unlocked through the redraw.
  const pivotState = { ...state, sketchSwapperUnlocked: true, fundamentals: { ...state.fundamentals, swapperUses: 0, freeTools: 37 } };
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

test("farmFreshBoard auto swappers follow the game's Creative Pivot eligibility rules", () => {
  const { sketches: base, state } = redrawQPresetsFixture();
  const sketches = {
    ...base,
    s1: { ...base.r1, id: "s1", name: "s1", rarity: "scrap" },
    s2: { ...base.r1, id: "s2", name: "s2", rarity: "scrap" },
  };
  const pivotState = {
    ...state, glossaryUnlocks: Object.keys(sketches), sketchSwapperUnlocked: true,
    fundamentals: { ...state.fundamentals, swapperUses: 3, scrapRarity: 10, freeTools: 37 },
  };
  const farm = (saved, loadout, board) => ({
    pivoted: farmFreshBoard({
      sketches, start: nextRedrawStart(saved, saved.playerStats), saved, loadout, board,
      maxSeconds: 5, waitSeconds: 0, seed: "pivot-rules",
    }).pivoted ?? [],
  });
  // A guaranteed sketch keeps its slot.
  const guaranteed = farm(pivotState, {
    autoSwapperSketches: ["f1"], guaranteedSketchSelections: { rough: [], framed: ["f1"] },
  }, ["f1", "r1"]);
  assert.deepEqual(guaranteed.pivoted, []);
  // The original universe cannot pivot Scrap sketches.
  const scrap = farm(pivotState, { autoSwapperSketches: ["s1"] }, ["s1", "r1"]);
  assert.deepEqual(scrap.pivoted, []);
  // mv-hard-5 pivots into the next rarity, and back into the same rarity once that pool is empty.
  const hard = { ...pivotState, multiverse: { currentUniverseId: "mv-hard-5" } };
  const promoted = farm(hard, { autoSwapperSketches: ["r1"] }, ["r1", "r2"]);
  assert.equal(sketches[promoted.pivoted[0].to].rarity, "framed");
  const fallback = farm(hard, { autoSwapperSketches: ["r1"] }, ["r1", "f1", "f2", "f3", "framed_wall"]);
  assert.equal(fallback.pivoted.length, 1);
  assert.equal(sketches[fallback.pivoted[0].to].rarity, "rough");
});

test("farmFreshBoard swaps once the farm buys Sketch Swapper, before the swapped sketch is beaten", () => {
  const { sketches: base, state } = redrawQPresetsFixture();
  const sketches = { ...base, wax: { ...base.r1, id: "wax", name: "wax", currencyRewards: [{ name: "Wax", amount: 1e40 }] } };
  const saved = { ...state, glossaryUnlocks: Object.keys(sketches), sketchSwapperUnlocked: true,
    fundamentals: { ...state.fundamentals, swapperUses: 0, freeTools: 0, lookahead: 5 } };
  const farm = board => farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board,
    loadout: { autoSwapperSketches: ["rough_wall"] }, trials: 8, maxSeconds: 8, waitSeconds: 0, seed: "bought-swapper" });
  // The redraw locks Sketch Swapper. The wall stays until a win pays for it in Wax.
  assert.deepEqual(farm(["r1", "rough_wall"]).pivoted ?? [], []);
  const bought = farm(["wax", "rough_wall"]);
  assert.equal(bought.pivoted.length, 1);
  assert.equal(bought.pivoted[0].from, "rough_wall");
  assert.ok(bought.maxed.includes(bought.pivoted[0].to));
  // The swap moves a slot between rarities and keeps maxed sketches out of the Empty Gallery counts.
  assert.equal(bought.phases.filter(phase => phase.availableSketchCountsByRarity).at(-1).availableSketchCountsByRarity.rough, 0);
});

test("farmFreshBoard swaps a beatable sketch as soon as Sketch Swapper is bought, before fighting it", () => {
  const { sketches: base, state } = redrawQPresetsFixture();
  // Wax comes first in catalog order, so its win pays for Sketch Swapper before r2 is fought.
  const sketches = { wax: { ...base.r1, id: "wax", name: "wax", currencyRewards: [{ name: "Wax", amount: 1e40 }] }, ...base };
  const saved = { ...state, glossaryUnlocks: Object.keys(sketches), sketchSwapperUnlocked: true,
    fundamentals: { ...state.fundamentals, swapperUses: 0, freeTools: 0, lookahead: 5 } };
  const farm = farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board: ["wax", "r2"],
    loadout: { autoSwapperSketches: ["r2"] }, trials: 8, maxSeconds: 8, waitSeconds: 0, seed: "bought-swapper" });
  assert.equal(farm.pivoted?.[0]?.from, "r2");
  assert.ok(!farm.maxed.includes("r2"));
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

test("generateAutoPreset never skips, banishes or swaps away an attack-slowing target", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const withSlow = {
    ...sketches,
    slow_framed: {
      id: "slow_framed", name: "slow_framed", rarity: "framed",
      rewards: [{ statName: "attackSpeed", amount: 5000 }],
      currencyRewards: [],
      stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    },
  };
  const extendedState = {
    ...state,
    glossaryUnlocks: Object.keys(withSlow),
    fundamentals: { ...state.fundamentals, framedBanishSlots: 3, swapperUses: 5 },
  };
  const result = generateAutoPreset({
    sketches: withSlow, state: extendedState, baseStats: extendedState.playerStats, goal: "target", targetId: "slow_framed",
  });
  assert.equal(result.status, "ok");
  assert.equal(result.preset.slow_framed, 5);
  assert.ok(result.preset.guaranteedSketchSelections.framed.includes("slow_framed"));
  assert.ok(!result.preset.banishedSketchSelections.framed.includes("slow_framed"));
  assert.ok(!result.preset.autoSwapperSketches.includes("slow_framed"));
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

test("mixed-Q ranking uses one transitive metric independent of input order and keeps qRatioToBest <= 1", () => {
  const baseRows = [
    { preset: "A", minimums: "1/0/0/0", allowed: true, boards: 10, maxed: 2, qBasis: "synthesis", qLog10: 8, geometricMeanQ: "1e8", expectedQ: "1e8" },
    { preset: "B", minimums: "2/0/0/0", allowed: true, boards: 10, maxed: 2, qBasis: "synthesis", qLog10: 7, geometricMeanQ: "1e7", expectedQ: "1e12" },
    { preset: "C", minimums: "3/0/0/0", allowed: true, boards: 10, maxed: 2, qBasis: "synthesis", qLog10: null, geometricMeanQ: "0", expectedQ: "1e10" },
  ];
  const permutations = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  for (const order of permutations) {
    const res = finalizeRedrawQPresets({
      rows: order.map(i => ({ ...baseRows[i] })),
      threshold: 0.05, boards: 10, basis: "projected", qHorizonSeconds: 3600,
    });
    assert.equal(res.rankingMetric, "expectedQ");
    assert.deepEqual(res.rows.map(r => r.preset), ["B", "C", "A"]);
    assert.equal(res.best.preset, "B");
    for (const row of res.rows) assert.ok(row.qRatioToBest <= 1, `expected qRatioToBest <= 1 for ${row.preset}, got ${row.qRatioToBest}`);
  }
});

test("planRedrawQPresetsParallel preserves custom STEAM_SHOP_CATALOG across worker threads", async () => {
  const { sketches, state } = redrawQPresetsFixture();
  const customSketches = {
    ...sketches,
    r1: { ...sketches.r1, currencyRewards: [{ name: "Graphite", amount: 10 }] },
    tough_rough: {
      id: "tough_rough", name: "tough_rough", rarity: "rough",
      rewards: [], currencyRewards: [],
      stats: { maxHp: 50, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    },
  };
  const customShop = {
    CUSTOM_ATK: { id: "CUSTOM_ATK", statName: "attack", perLevel: 50, currency: "Graphite", baseCost: 1, costMultiplier: 10, hidden: false },
  };
  const customState = {
    ...state,
    glossaryUnlocks: Object.keys(customSketches),
    currencies: { Graphite: 10 },
    shopLevels: {},
  };
  customState[STEAM_SHOP_CATALOG] = customShop;
  const options = {
    sketches: customSketches,
    state: customState,
    baseStats: customState.playerStats,
    boards: 4,
    maxSeconds: 5,
    waitSeconds: 0,
    seed: "shop-catalog-worker",
    candidates: [
      { name: "c1", minimums: { rough: 2, framed: 0 } },
      { name: "c2", minimums: { rough: 3, framed: 0 } },
    ],
    presets: [{ name: "save", loadout: { guaranteedSketchSelections: { rough: ["r1", "tough_rough"], framed: [] } } }],
  };
  const single = await planRedrawQPresetsParallel({ ...options, workers: 1 });
  const multi = await planRedrawQPresetsParallel({ ...options, workers: 2 });
  assert.equal(multi.workersUsed, 2);
  assert.deepEqual(multi.rows, single.rows);
});

test("generateAutoPreset reads actual ${rarity}BanishSlots fundamentals when no prior banishes exist", () => {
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
  const extendedState = {
    ...state,
    glossaryUnlocks: Object.keys(withSlow),
    banishedSketchSelections: { rough: [], framed: [], opus: [], masterpiece: [] },
    fundamentals: { ...state.fundamentals, roughBanishSlots: 2 },
  };
  const generated = generateAutoPreset({ sketches: withSlow, state: extendedState, baseStats: extendedState.playerStats, goal: "most_q" });
  assert.equal(generated.status, "ok");
  assert.equal(generated.preset.banishedSketchSelections.rough.length, 2);
  assert.ok(generated.preset.banishedSketchSelections.rough.includes("slow_trap"));
});

test("Markdown reports read the save analysis, patch sanity and current run schemas", () => {
  const progress = { totalVictories: 1, maxVictories: 3 };
  const inspection = renderSaveInspectionMarkdown({
    saveVersion: "v0.9782",
    run: {
      phase: "farming",
      active: {
        target: { id: "f1", rarity: "framed", rewardProgress: progress },
        defeated: [{ id: "r1" }], hidden: [],
        remaining: [{ id: "r2", rarity: "rough", rewardProgress: progress }, { id: "f2", rarity: "framed", rewardProgress: progress }],
      },
    },
    stats: { recommendedSource: "battleStats" },
    warnings: [],
  });
  assert.match(inspection, /\*\*Phase:\*\* farming/);
  assert.match(inspection, /\*\*Target:\*\* f1 \[framed\] 1\/3/);
  assert.match(inspection, /\*\*Remaining unbeaten:\*\* 2/);
  assert.match(inspection, /\| r2 \| rough \| 1\/3 \|/);

  const sanity = renderPatchSanityMarkdown({
    ok: false, version: "v0.9782", checkedTargets: 5,
    failures: [
      { code: "stat_mismatch", targetId: "rose_window", stat: "maxHp", expected: 10, actual: 12 },
      { code: "missing_target", targetId: "imp_joker", message: "Missing target imp_joker in sketch data." },
    ],
  });
  assert.match(sanity, /\*\*Checked targets:\*\* 5/);
  assert.match(sanity, /\| stat_mismatch \| rose_window \| rose_window\.maxHp: expected 10, got 12 \|/);
  assert.match(sanity, /\| missing_target \| imp_joker \| Missing target imp_joker in sketch data\. \|/);

  const run = renderCurrentRunMarkdown({
    currentRun: { targets: [{ id: "f1", rarity: "framed", winRate: 0.4, p90Seconds: 12, topFailure: "dodge" }] },
    statSource: "battleStats",
  });
  assert.match(run, /\| f1 \| framed \| 40\.0% \| 12\.0s \| dodge \|/);
});

test("Markdown exporters and patch-diff renderer use actual planner and catalog schemas", () => {
  const strategyMd = renderStrategyPlanMarkdown({
    target: { id: "duct_taped_banana", name: "Duct-Taped Banana" },
    statSource: "battleStats",
    strategicPlan: {
      approach: { decision: "ready", winRate: { current: 0.72, target: 0.5 } },
      softcap: { decision: "redraw", reason: "softcap far away" },
      farmPlan: { decision: "farm_now" },
      opusValues: [{ id: "vinchy", name: "Vinchy", score: 12.5, currencyScore: 4, bestStats: [{ statName: "attack", amount: 25 }] }],
    },
  });
  assert.match(strategyMd, /Approach decision:\*\* \*\*ready\*\*/);
  assert.match(strategyMd, /72\.0% \/ target 50\.0%/);
  assert.match(strategyMd, /Vinchy \| 12\.5 \| 4 \| attack \+25/);

  const decisionMd = formatDecisionMarkdown({
    replayIdentity: { modelVersion: "33" },
    target: { id: "f1", name: "Framed One" },
    result: { winRate: 0.85, wins: 85, trials: 100, p90Seconds: 12.4 },
    recommendation: { action: "fight_target", targetName: "Framed One" },
    activeSketches: [{ id: "r1", name: "Rough One", rarity: "rough", winRate: 1, p90Seconds: 1.2 }],
  });
  assert.match(decisionMd, /Model version:\*\* 33/);
  assert.match(decisionMd, /85\.0% \(85\/100 trials\) \(p90: 12\.4s\)/);
  assert.match(decisionMd, /\| Rough One \| rough \| 100\.0% \| 1\.2s \|/);

  // Minimal DOM stub to verify renderPatchDiff renders diffCatalogs { field, before, after } entries.
  const created = [];
  const makeNode = (tag) => {
    const node = { tag, textContent: "", className: "", children: [], hidden: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; } };
    created.push(node);
    return node;
  };
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: makeNode };
  try {
    const container = makeNode("div");
    renderPatchDiff(container, {
      previousVersion: "v0.9781",
      currentVersion: "v0.9782",
      catalogChanges: [{ field: "sketches.f1.stats.maxHp", before: 100, after: 120 }],
      mechanicsDiff: { changes: [] },
    });
    const listItems = created.filter(n => n.tag === "li").map(n => n.textContent);
    assert.deepEqual(listItems, ["sketches.f1.stats.maxHp: 100 -> 120"]);
  } finally {
    globalThis.document = previousDocument;
  }
});
