import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { redrawQPresetsFixture } from "../fixtures/redraw-q-presets.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { analyzeTargetedRedrawLimits } from "../src/redraw-planner.js";
import {
  allowedMinimumFrontier, estimateFarmQuintessence, farmFreshBoard, farmQMultipliers, planRedrawQPresets, presetLoadout,
} from "../src/redraw-q-presets.js";
import { prepareFarmTools } from "../src/long-farm-plan.js";
import { planRedrawQPresetsParallel } from "../src/q-presets-worker.js";
import { projectionStateFromSave } from "../src/save.js";
import { evaluateRedrawnBoardQ, runSimulationJob } from "../src/simulation-job-worker.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { Amount, pinnacleMultiplier, rarityVictoryConceptMultiplier } from "../src/steam-quintessence.js";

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

test("Victory Lap bought or kept free on redraw credits 2 + extra victories per win", () => {
  const { sketches, state } = redrawQPresetsFixture();
  // Steam unlocks the first freeTools in catalog order on redraw; Victory Lap is the 27th.
  const farm = (freeTools, victoryLapActive) => {
    const saved = { ...state, victoryLapUnlocked: true, victoryLapActive,
      fundamentals: { ...state.fundamentals, maxVictories: 30, extraVictoriesPerWin: 1, freeTools } };
    return farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board: ["r1"], maxSeconds: 5, waitSeconds: 0 });
  };
  const locked = farm(26, true);
  const free = farm(27, true);
  assert.deepEqual([locked.maxed, free.maxed], [["r1"], ["r1"]]);
  assert.equal(free.seconds * 3, locked.seconds);
  // A free active protocol keeps the switch the player left it on.
  assert.equal(farm(27, false).seconds, locked.seconds);
  // Buying the tool during a farm switches it on, like the game's shop.
  const bought = prepareFarmTools({ ...state, victoryLapUnlocked: false, currencies: { Ink: "1e12" } }, state.playerStats, sketches, ["r1"]);
  assert.deepEqual([bought.state.victoryLapUnlocked, bought.state.victoryLapActive, Number(bought.state.currencies.Ink)], [true, true, 0]);
  assert.deepEqual(bought.unlocked.map(tool => tool.id), ["VICTORY_LAP"]);
});

test("generators the redraw unlocks for free produce from the start of the synthesis forecast", () => {
  const { state } = synthesisFixture();
  // These sketches pay no currency, so only free generators can produce anything.
  const { sketches } = redrawQPresetsFixture();
  const forecast = freeTools => {
    const saved = { ...state, fundamentals: { ...state.fundamentals, freeTools } };
    const farm = farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board: ["r1"], maxSeconds: 5, waitSeconds: 0 });
    return estimateFarmQuintessence(saved, farm, { sketches, horizonSeconds: 3600 });
  };
  const locked = forecast(0);
  // The Graphite Pump and Wax Generator are the 3rd and 8th tools in catalog order.
  const free = forecast(8);
  assert.equal(Number(locked.projectedPendingQuintessence), 0);
  assert.ok(Number(free.projectedPendingQuintessence) > 0);
  assert.ok(free.projectedConceptMilestones.Graphite >= 1 && free.projectedConceptMilestones.Wax >= 1);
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
    // The largest sampled Q leads and every other row carries a paired range.
    assert.match(run("--preset-files", `${preset}~wall=${preset}`).stdout, /95% range/);
    const optimized = path.join(dir, "Auto-better.json");
    const search = spawnSync(process.execPath, ["src/cli.js", "--save", save, "--data", catalog, "--optimize-preset", "--optimize-minutes", "0.5",
      "--redraw-candidates", "2/1/0/0", "--max-seconds", "5", "--workers", "2", "--out", optimized, "--json"], { cwd: projectRoot, encoding: "utf8" });
    assert.equal(search.status, 0, search.stderr);
    const result = JSON.parse(search.stdout);
    assert.ok(["improved", "unconfirmed", "unchanged"].includes(result.status));
    assert.deepEqual(JSON.parse(fs.readFileSync(optimized, "utf8")), result.preset);
    assert.equal(run("--optimize-minutes", "0").status, 1);
    assert.equal(run("--q-horizon-hours", "0").status, 1);
    assert.equal(run("--preset-files", path.join(dir, "missing.json")).status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function synthesisFixture() {
  const { sketches, state } = redrawQPresetsFixture();
  const currencies = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
  const zeros = Object.fromEntries(currencies.map(name => [name, "0"]));
  const zeroMilestones = Object.fromEntries(currencies.map(name => [name, 0]));
  const sketch = (id, rarity, maxHp, currencyRewards = [], rewards = []) => ({
    id, name: id, rarity, rewards, currencyRewards,
    stats: { maxHp, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
  });
  const extendedSketches = {
    ...sketches,
    r1: sketch("r1", "rough", 1, [{ name: "Graphite", amount: 5000 }, { name: "Wax", amount: 5000 }]),
    r2: sketch("r2", "rough", 1, [{ name: "Graphite", amount: 5000 }]),
    f1: sketch("f1", "framed", 1, [{ name: "Graphite", amount: 5000 }]),
    f2: sketch("f2", "framed", 1, [{ name: "Graphite", amount: 5000 }]),
    f_milestone: sketch("f_milestone", "framed", 1, [{ name: "Wax", amount: 1e16 }]),
  };
  const extendedState = {
    ...state,
    lastOpenedGameVersion: "0.9782",
    gameMode: "standard",
    glossaryUnlocks: Object.keys(extendedSketches),
    glossaryMultiplier: 1,
    totalQuintessenceGained: "1e30",
    pendingQuintessence: "0",
    conceptualBridgeUnlocked: true,
    concepts: zeros,
    conceptMilestones: zeroMilestones,
    maxReachedConceptMilestones: { ...zeroMilestones, Graphite: 2, Wax: 4 },
    totalEarnedCurrencies: zeros,
    totalBattleEarnedCurrencies: zeros,
    availableSketchCountsByRarity: { scrap: 0, rough: 6, framed: 4, opus: 0, masterpiece: 0 },
    graphiteGeneratorUnlocked: true,
    waxGeneratorUnlocked: true,
    fundamentals: {
      ...state.fundamentals,
      framedSketches: 2,
      timeSkipsUnlocked: 0,
      generatorMultiplier: 1,
      timeAcceleration: 1,
      waxConceptBoost: 0,
    },
  };
  return { sketches: extendedSketches, state: extendedState };
}

test("full synthesis Q ranks Concept milestone unlocks ahead of raw Pinnacle count", () => {
  const { sketches, state } = synthesisFixture();
  const plan = planRedrawQPresets({
    sketches, state, baseStats: state.playerStats, boards: 12, maxSeconds: 5, waitSeconds: 0,
    qHorizonSeconds: 3600, seed: "synth-rank",
    candidates: [{ name: "c", minimums: { rough: 2, framed: 2 } }],
    presets: [
      { name: "more-pinnacle", loadout: guarantee("f1", "f2") },
      { name: "milestone", loadout: guarantee("f_milestone", "framed_wall") },
    ],
  });
  assert.equal(plan.status, "ranked");
  assert.equal(plan.qBasis, "synthesis");
  assert.equal(plan.best.preset, "milestone");
  const [winner, runnerUp] = plan.rows;
  assert.ok(winner.maxed < runnerUp.maxed, `expected milestone preset to max fewer sketches (${winner.maxed} vs ${runnerUp.maxed})`);
  assert.ok(winner.avgMilestones > runnerUp.avgMilestones);
  assert.ok(winner.qLog10 > runnerUp.qLog10 + 1);
  assert.ok(runnerUp.qRatioToBest < 0.1);
  assert.ok(winner.geometricMeanQ && winner.expectedQ);
  // Direct estimateFarmQuintessence check on a single board confirms Wax reaches milestone 4.
  const start = nextRedrawStart(state, state.playerStats);
  const farm = farmFreshBoard({ sketches, start, saved: state, board: ["r1", "f_milestone"], maxSeconds: 5, waitSeconds: 0 });
  const forecast = estimateFarmQuintessence(state, farm, { sketches, horizonSeconds: 3600 });
  assert.ok(forecast && forecast.projectedConceptMilestones.Wax >= 4);
});

test("slow fights above the adaptive floor re-probe up to 1800s within a time budget", () => {
  const { sketches, state } = synthesisFixture();
  // Starting Steam stats are 1 ATK / 3000ms attackSpeed, so 30 HP takes ~90s: times out at 60s, wins 100% at 1800s.
  const slowSketches = {
    ...sketches,
    slow_boss: {
      id: "slow_boss", name: "slow_boss", rarity: "opus",
      rewards: [], currencyRewards: [{ name: "Wax", amount: 1e16 }],
      stats: { maxHp: 30, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    },
  };
  const saved = {
    ...state,
    glossaryUnlocks: Object.keys(slowSketches),
    fundamentals: { ...state.fundamentals, maxVictories: 50 },
  };
  const start = nextRedrawStart(saved, saved.playerStats);
  // Below the 60s floor, slow_boss is skipped quickly without probing 1800s.
  const skipped = farmFreshBoard({ sketches: slowSketches, start, saved, board: ["slow_boss"], trials: 4, maxSeconds: 5, waitSeconds: 0 });
  assert.deepEqual(skipped.maxed, []);
  assert.deepEqual(skipped.partial, []);
  // At 60s, the adaptive 1800s probe wins and caps fights to the 30-minute budget (~18 wins, not 50).
  const farmed = farmFreshBoard({ sketches: slowSketches, start, saved, board: ["slow_boss"], trials: 4, maxSeconds: 60, waitSeconds: 0 });
  assert.deepEqual(farmed.maxed, []);
  assert.deepEqual(farmed.partial, ["slow_boss"]);
  assert.ok(farmed.victoriesByRarity.opus >= 1 && farmed.victoriesByRarity.opus < 50);
  assert.ok(farmed.seconds <= 2000, `expected slow boss farm capped near 1800s, got ${farmed.seconds}`);
  assert.ok(farmed.phases.some(phase => phase.currencyGains?.Wax));
});

test("attack-slowing sketches are deferred until after normal sketches", () => {
  const { state } = redrawQPresetsFixture();
  const ordered = {
    slow_debuff: {
      id: "slow_debuff", name: "slow_debuff", rarity: "rough",
      rewards: [{ statName: "attackSpeed", amount: 50000 }], currencyRewards: [],
      stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    },
    dps_check: {
      id: "dps_check", name: "dps_check", rarity: "rough",
      rewards: [], currencyRewards: [],
      // Starting Steam stats are 1 ATK / 3000ms (0.75-1.25 dmg): 1 HP takes <=6s (beats 8s limit), but after +50000ms it times out.
      stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
    },
  };
  const saved = { ...state, glossaryUnlocks: Object.keys(ordered), fundamentals: { ...state.fundamentals, lookahead: 5 } };
  const start = nextRedrawStart(saved, saved.playerStats);
  const farm = farmFreshBoard({ sketches: ordered, start, saved, board: ["slow_debuff", "dps_check"], trials: 8, maxSeconds: 8, waitSeconds: 0 });
  assert.deepEqual(farm.maxed, ["dps_check", "slow_debuff"]);
});

test("Adaptive Audit farms other sketches to the opening, Opuses to their threshold, then all to Max Victories", () => {
  const { state } = redrawQPresetsFixture();
  const sketch = (id, rarity, rewards = []) => ({
    id, name: id, rarity, rewards, currencyRewards: [],
    stats: { maxHp: 1, attack: 0, attackSpeed: 3000, minDamage: 100, maxDamage: 100 },
  });
  // The Opus slows attacks a little; the audit's Opus round still fights it.
  const sketches = { o1: sketch("o1", "opus", [{ statName: "attackSpeed", amount: 10 }]), r1: sketch("r1", "rough"), r2: sketch("r2", "rough") };
  const saved = { ...state, glossaryUnlocks: Object.keys(sketches),
    fundamentals: { ...state.fundamentals, maxVictories: 30, lookahead: 5 } };
  const farm = (board, audit) => farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board,
    trials: 8, maxSeconds: 8, waitSeconds: 0, audit });
  const steps = result => result.phases.filter(phase => phase.victories > 0).map(phase => `${phase.victoryRarity}:${phase.victories}`);

  const audited = farm(["o1", "r1", "r2"], { opening: 10, opus: 5 });
  assert.deepEqual(steps(audited), ["rough:10", "rough:10", "opus:5", "rough:20", "rough:20", "opus:25"]);
  assert.deepEqual([[...audited.maxed].sort(), audited.partial], [["o1", "r1", "r2"], []]);
  // Without the audit the attack-slowing Opus waits until every other sketch is maxed.
  assert.deepEqual(steps(farm(["o1", "r1", "r2"], null)), ["rough:30", "rough:30", "opus:30"]);
  // Boards without an Opus, and openings at Max Victories, farm as before.
  assert.deepEqual(farm(["r1", "r2"], { opening: 10, opus: 5 }), farm(["r1", "r2"], null));
  assert.deepEqual(farm(["o1", "r1", "r2"], { opening: 30, opus: 5 }), farm(["o1", "r1", "r2"], null));
});

test("CLI prints synthesis Q metrics and honors --q-horizon-hours", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-q-synth-"));
  try {
    const { sketches, state } = synthesisFixture();
    const catalog = path.join(dir, "sketches.json");
    const save = path.join(dir, "save.json");
    fs.writeFileSync(catalog, JSON.stringify({ sketches }));
    fs.writeFileSync(save, JSON.stringify({ meta: { profile: "steam" }, state }));
    const res = spawnSync(process.execPath, ["src/cli.js", "--save", save, "--data", catalog,
      "--plan-q-presets", "--boards", "4", "--max-seconds", "5", "--q-horizon-hours", "12",
      "--redraw-candidates", "2/2/0/0"], { cwd: projectRoot, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /12h synthesis Q/);
    assert.match(res.stdout, /Q \d+\.\d{2}e\d+ \(.* M \d+\.\d\)/);
    assert.match(res.stdout, /ranked by geometric mean Q/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("zero-Q synthesis forecasts stay on the synthesis scale and rank below small positive Q", () => {
  const { sketches, state } = synthesisFixture();
  const smallSketches = {
    ...sketches,
    f1: { ...sketches.f1, currencyRewards: [{ name: "Graphite", amount: 1618 }] },
    f2: { ...sketches.f2, currencyRewards: [] },
  };
  const saved = {
    ...state,
    multiverse: { currentUniverseId: "mv-original", resolvedEffects: { quintessenceSquaredMultiplier: -0.99 } },
    fundamentals: { ...state.fundamentals, roughRarity: 0, framedRarity: 0, framedSketches: 1 },
  };
  const plan = planRedrawQPresets({
    sketches: smallSketches, state: saved, baseStats: saved.playerStats, boards: 4, maxSeconds: 8, waitSeconds: 0,
    qHorizonSeconds: 20, seed: "zero-q-scale",
    candidates: [{ name: "one", minimums: { rough: 0, framed: 1 } }],
    presets: [
      { name: "zero-q", loadout: guarantee("f2") },
      { name: "tiny-q", loadout: guarantee("f1") },
    ],
  });
  assert.equal(plan.qBasis, "synthesis");
  assert.equal(plan.best.preset, "tiny-q");
  const [tiny, zero] = plan.rows;
  assert.equal(zero.qBasis, "synthesis");
  assert.equal(zero.qLog10, null);
  assert.equal(zero.geometricMeanQ, "0");
  assert.equal(zero.qRatioToBest, 0);
  // tiny-q earns < 1 Q (negative log10Q) and still beats zero-q on the synthesis scale.
  assert.ok(tiny.qLog10 != null && tiny.qLog10 < 0, `expected sub-1 Q log10, got ${tiny.qLog10}`);
});

test("synthesis forecasts include pending redraw Q in the next run's lifetime softcap base", () => {
  const { sketches, state } = synthesisFixture();
  const firstRun = {
    ...state,
    redrawCount: 0,
    totalQuintessenceGained: "0",
    pendingQuintessence: "1000",
  };
  const start = nextRedrawStart(firstRun, firstRun.playerStats);
  const farm = farmFreshBoard({ sketches, start, saved: firstRun, board: ["r1"], maxSeconds: 5, waitSeconds: 0 });
  const forecast = estimateFarmQuintessence(firstRun, farm, { sketches, horizonSeconds: 3600 });
  assert.ok(forecast, "first-run redraw with pending Q should produce a valid synthesis forecast");
  assert.equal(forecast.threshold, "1e3");
});

test("auto-redraw board Q treats the save as already redrawn and applies its auto tools", async () => {
  const { sketches, state } = synthesisFixture();
  const board = ["r1", "f_milestone"];
  const before = {
    ...state, redrawCount: 4, totalQuintessenceGained: "500", pendingQuintessence: "1000",
    autoBoosterSketches: ["f_milestone"],
  };
  // The save the game writes right after that redraw.
  const after = { ...before, redrawCount: 5, totalQuintessenceGained: "1500", pendingQuintessence: "0" };
  const save = (inner) => ({ meta: { profile: "steam" }, state: inner });

  const reference = (() => {
    const saved = projectionStateFromSave(save(before));
    const start = nextRedrawStart(saved, saved.playerStats);
    const farm = farmFreshBoard({
      sketches, start, saved, loadout: presetLoadout(saved), board, trials: 8, maxSeconds: 60, waitSeconds: 0, seed: "q",
    });
    return estimateFarmQuintessence(saved, farm, { sketches });
  })();
  assert.ok(reference?.projectedPendingQuintessence);
  assert.equal(reference.threshold, "1.5e3");

  const projected = evaluateRedrawnBoardQ({ sketches, save: save(after), board, seed: "q" });
  assert.equal(projected, reference.projectedPendingQuintessence);

  // A save written after the redraw keeps its redraw count, glossary decay and lifetime Q.
  const hard = { ...after, glossaryMultiplier: 0.5, multiverse: { currentUniverseId: "mv-hard-5" } };
  const redrawn = nextRedrawStart(hard, hard.playerStats, { alreadyRedrawn: true });
  assert.equal(redrawn.state.redrawCount, 5);
  assert.equal(redrawn.state.glossaryMultiplier, 0.5);
  assert.equal(nextRedrawStart(hard, hard.playerStats).state.redrawCount, 6);
  const farm = farmFreshBoard({ sketches, start: redrawn, saved: after, board, maxSeconds: 5, waitSeconds: 0 });
  const leftover = { ...after, pendingQuintessence: "1000" };
  assert.equal(estimateFarmQuintessence(leftover, farm, { sketches, alreadyRedrawn: true }).threshold, "1.5e3");
  assert.equal(estimateFarmQuintessence(leftover, farm, { sketches }).threshold, "2.5e3");

  // The drawn board's bonus and guaranteed sketches stay protected from auto swappers.
  const pivoting = {
    ...after, sketchSwapperUnlocked: true, autoSwapperSketches: ["rough_wall", "f1"],
    bonusSketchIds: ["rough_wall"], guaranteedSketchIds: ["f1"],
    fundamentals: { ...after.fundamentals, swapperUses: 3 },
  };
  const protectedStart = nextRedrawStart(pivoting, pivoting.playerStats, { alreadyRedrawn: true });
  const protectedFarm = farmFreshBoard({
    sketches, start: protectedStart, saved: pivoting, loadout: presetLoadout(pivoting), board: ["rough_wall", "f1", "r1"],
    maxSeconds: 5, waitSeconds: 0,
  });
  assert.deepEqual(protectedFarm.pivoted ?? [], []);

  // The same evaluation runs off the main thread.
  assert.equal(await runSimulationJob("board-q", { sketches, save: save(after), board, seed: "q" }), projected);

  // Auto Swapper takes the pivot the game pre-selected at this redraw.
  const swapping = { ...after, fundamentals: { ...after.fundamentals, freeTools: 37 } };
  const pivotQ = pivot => evaluateRedrawnBoardQ({ sketches, save: save({ ...swapping, sketchSwapperUnlocked: true,
    autoSwapperSketches: ["rough_wall"], preSelectedPivotSketches: { rough: [pivot] } }), board: ["rough_wall", "f_milestone"], seed: "q" });
  const pivotReference = (() => {
    const drawn = projectionStateFromSave(save({ ...swapping, sketchSwapperUnlocked: true, autoSwapperSketches: ["rough_wall"],
      preSelectedPivotSketches: { rough: ["r1"] } }));
    const farm = farmFreshBoard({ sketches, start: nextRedrawStart(drawn, drawn.playerStats, { alreadyRedrawn: true }), saved: drawn,
      loadout: presetLoadout(drawn), board: ["rough_wall", "f_milestone"], trials: 8, maxSeconds: 60, waitSeconds: 0, seed: "q", drawn });
    assert.deepEqual(farm.pivoted, [{ from: "rough_wall", to: "r1" }]);
    return estimateFarmQuintessence(drawn, farm, { sketches, alreadyRedrawn: true }).projectedPendingQuintessence;
  })();
  assert.equal(pivotQ("r1"), pivotReference);
  assert.notEqual(pivotQ("r2"), pivotReference);

  // An Adaptive Audit search farms the drawn board in the audit's stages.
  const opusSketches = { ...sketches, o1: { ...sketches.r1, id: "o1", name: "o1", rarity: "opus" } };
  const opusBoard = ["o1", "r1"];
  const capped = { ...after, glossaryUnlocks: [...after.glossaryUnlocks, "o1"],
    fundamentals: { ...after.fundamentals, maxVictories: 30, lookahead: 5 } };
  const audit = { opening: 10, opus: 5, max: 30 };
  const audited = (() => {
    const saved = projectionStateFromSave(save(capped));
    const start = nextRedrawStart(saved, saved.playerStats, { alreadyRedrawn: true });
    const farm = farmFreshBoard({
      sketches: opusSketches, start, saved, loadout: presetLoadout(saved), board: opusBoard, trials: 8, maxSeconds: 60,
      waitSeconds: 0, seed: "q", audit,
    });
    assert.deepEqual(farm.phases.filter(phase => phase.victories > 0).map(phase => phase.victoryRarity), ["rough", "opus", "rough", "opus"]);
    return estimateFarmQuintessence(saved, farm, { sketches: opusSketches, alreadyRedrawn: true }).projectedPendingQuintessence;
  })();
  assert.notEqual(evaluateRedrawnBoardQ({ sketches: opusSketches, save: save(capped), board: opusBoard, seed: "q" }), audited);
  assert.equal(await runSimulationJob("board-q", { sketches: opusSketches, save: save(capped), board: opusBoard, seed: "q", audit }), audited);
});

test("synthesis phases propagate new glossary discoveries in mv-easy-4", () => {
  const { sketches, state } = synthesisFixture();
  const mvEasy4 = {
    ...state,
    glossaryUnlocks: [],
    glossaryMultiplier: 1,
    multiverse: { currentUniverseId: "mv-easy-4", resolvedEffects: {} },
  };
  const start = nextRedrawStart(mvEasy4, mvEasy4.playerStats);
  const farm = farmFreshBoard({ sketches, start, saved: mvEasy4, board: ["r1"], maxSeconds: 5, waitSeconds: 0 });
  const withDiscovery = estimateFarmQuintessence(mvEasy4, farm, { sketches, horizonSeconds: 3600 });
  const withoutDiscovery = estimateFarmQuintessence(mvEasy4, {
    ...farm,
    phases: farm.phases.map(({ glossaryMultiplier: _omit, ...rest }) => rest),
  }, { sketches, horizonSeconds: 3600 });
  assert.ok(withDiscovery && withoutDiscovery);
  assert.ok(withDiscovery.log10Q > withoutDiscovery.log10Q + 1,
    `expected glossary discovery boost in mv-easy-4 (${withDiscovery.log10Q} vs ${withoutDiscovery.log10Q})`);
});

test("synthesis phases reflect mv-medium-2 culled sketches in empty-gallery Q bonuses", () => {
  const { sketches, state } = synthesisFixture();
  const mvMedium2 = {
    ...state,
    fundamentals: { ...state.fundamentals, attack: 100 },
    multiverse: {
      currentUniverseId: "mv-medium-2",
      resolvedEffects: { emptyGalleryQuintessenceMultiplier: 1 },
    },
  };
  const start = nextRedrawStart(mvMedium2, mvMedium2.playerStats);
  // Beating f1 (Framed) culls rough_wall (Rough) on first victory, emptying the 2-sketch gallery.
  const farm = farmFreshBoard({ sketches, start, saved: mvMedium2, board: ["f1", "rough_wall"], maxSeconds: 20, waitSeconds: 0 });
  const withCull = estimateFarmQuintessence(mvMedium2, farm, { sketches, horizonSeconds: 3600 });
  const withoutCull = estimateFarmQuintessence(mvMedium2, {
    ...farm,
    phases: farm.phases.map(({ availableSketchCountsByRarity: _omit, ...rest }) => rest),
  }, { sketches, horizonSeconds: 3600 });
  assert.ok(withCull && withoutCull);
  // emptyGalleryQuintessenceMultiplier = 1 doubles Q (+log10(2) ≈ +0.301).
  assert.ok(withCull.log10Q > withoutCull.log10Q + 0.25,
    `expected culled empty gallery to boost Q (${withCull.log10Q} vs ${withoutCull.log10Q})`);
});

test("evaluateRedrawnBoardQ honors saved sketchPriorities when Portfolio Priority is unlocked", () => {
  const { sketches, state } = synthesisFixture();
  const board = ["r1", "f_milestone"];
  const saveWith = (portfolioPriorityUnlocked, sketchPriorities) => ({
    meta: { profile: "steam" },
    state: {
      ...state,
      portfolioPriorityUnlocked,
      sketchPriorities,
      availableSketches: board,
    },
  });
  const unlockedSkipped = evaluateRedrawnBoardQ({
    sketches, save: saveWith(true, { r1: 1, f_milestone: 0 }), board, seed: "prio",
  });
  const unlockedEnabled = evaluateRedrawnBoardQ({
    sketches, save: saveWith(true, { r1: 1, f_milestone: 2 }), board, seed: "prio",
  });
  const lockedIgnored = evaluateRedrawnBoardQ({
    sketches, save: saveWith(false, { r1: 1, f_milestone: 0 }), board, seed: "prio",
  });
  assert.ok(Number(unlockedEnabled) > Number(unlockedSkipped) * 10,
    `expected skipping f_milestone via priority 0 to lower Q (${unlockedEnabled} vs ${unlockedSkipped})`);
  assert.equal(lockedIgnored, unlockedEnabled);
});

test("planRedrawQPresets models post-redraw Q skill purchases, unlocks stricter minimums, and matches parallel workers", async () => {
  const { sketches, state } = synthesisFixture();
  const skillTree = {
    root: {
      id: "root", name: "Rough Beginnings", maxLevel: 10, effectPerLevel: 1, effectType: "ROUGH_CHANCE",
      baseCost: "1e0", costMultiplier: "1e10", parentId: null,
    },
    "archive-1": {
      id: "archive-1", name: "Essence Refinement", maxLevel: 10, effectPerLevel: 500, effectType: "QUINTESSENCE_GAIN",
      baseCost: "1e29", costMultiplier: "1e2", parentId: "root",
    },
    "archive-targeted-redraw-min-chance": {
      id: "archive-targeted-redraw-min-chance", name: "Higher Expectations", maxLevel: 7, effectPerLevel: 1,
      effectType: "TARGETED_REDRAW_MIN_CHANCE", baseCost: "1e29", costMultiplier: "1e2", parentId: "root",
    },
  };
  const withPending = {
    ...state,
    quintessence: "0",
    pendingQuintessence: "5e31",
    totalQuintessenceGained: "1e30",
    skillLevels: { root: "1" },
    fundamentals: {
      ...state.fundamentals,
      quintessenceGain: 0,
      targetedRedrawMinChance: 0.25,
    },
    [STEAM_SKILL_CATALOG]: skillTree,
  };
  const candidates = [{ name: "tight", minimums: { rough: 5, framed: 2 } }];
  const probe = analyzeTargetedRedrawLimits({ sketches, state: withPending, minimums: candidates[0].minimums });
  // Place the initial threshold 1.5 percentage points above the candidate's chance so buying
  // 2 levels of Higher Expectations (-2% threshold) unlocks it.
  withPending.fundamentals.targetedRedrawMinChance = Math.min(0.99, probe.minimumChance + 0.015);
  const withSkills = planRedrawQPresets({
    sketches, state: withPending, baseStats: withPending.playerStats,
    candidates, boards: 6, maxSeconds: 5, waitSeconds: 0, qHorizonSeconds: 3600, seed: "q-skills",
  });
  const withoutSkills = planRedrawQPresets({
    sketches, state: withPending, baseStats: withPending.playerStats,
    candidates, boards: 6, maxSeconds: 5, waitSeconds: 0, qHorizonSeconds: 3600, seed: "q-skills",
    skillStrategy: "none",
  });
  const parallel = await planRedrawQPresetsParallel({
    sketches, state: withPending, baseStats: withPending.playerStats,
    candidates, boards: 6, maxSeconds: 5, waitSeconds: 0, qHorizonSeconds: 3600, seed: "q-skills",
    workers: 2,
  });

  // Without skill purchases the 25% threshold blocks 5/2/0/0; buying Higher Expectations lowers it so it unlocks.
  assert.equal(withoutSkills.rows[0].allowed, false);
  assert.equal(withSkills.rows[0].allowed, true);
  assert.ok(withSkills.skillPurchases?.applied);
  assert.ok(withSkills.minimumChanceThreshold < withoutSkills.minimumChanceThreshold);
  const { workersUsed: _w, ...parallelCore } = parallel;
  assert.deepEqual(parallelCore, withSkills);

  // On an allowed setting, buying Essence Refinement increases projected Q without double-counting softcap base.
  const open = [{ name: "open", minimums: { rough: 2, framed: 1 } }];
  const boughtOpen = planRedrawQPresets({
    sketches, state: withPending, baseStats: withPending.playerStats,
    candidates: open, boards: 6, maxSeconds: 5, waitSeconds: 0, qHorizonSeconds: 3600, seed: "q-open",
  });
  const plainOpen = planRedrawQPresets({
    sketches, state: withPending, baseStats: withPending.playerStats,
    candidates: open, boards: 6, maxSeconds: 5, waitSeconds: 0, qHorizonSeconds: 3600, seed: "q-open",
    skillStrategy: "none",
  });
  assert.ok(Amount.from(boughtOpen.best.geometricMeanQ).compare(Amount.from(plainOpen.best.geometricMeanQ)) > 0);
});

test("evaluateRedrawnBoardQ does not spend unspent Q from an already-redrawn save", () => {
  const { sketches, state } = synthesisFixture();
  const skillTree = {
    root: {
      id: "root", name: "Rough Beginnings", maxLevel: 10, effectPerLevel: 1, effectType: "ROUGH_CHANCE",
      baseCost: "1e0", costMultiplier: "1e10", parentId: null,
    },
    "archive-1": {
      id: "archive-1", name: "Essence Refinement", maxLevel: 10, effectPerLevel: 1000, effectType: "QUINTESSENCE_GAIN",
      baseCost: "1e1", costMultiplier: "1e1", parentId: "root",
    },
  };
  const board = ["r1", "f1"];
  const saveZero = { meta: { profile: "steam" }, state: { ...state, quintessence: "0", skillLevels: { root: "1" } } };
  const saveRich = { meta: { profile: "steam" }, state: { ...state, quintessence: "1e20", skillLevels: { root: "1" } } };
  const qZero = evaluateRedrawnBoardQ({ sketches, skillTree, save: saveZero, board, seed: "redrawn-q" });
  const qRich = evaluateRedrawnBoardQ({ sketches, skillTree, save: saveRich, board, seed: "redrawn-q" });
  assert.equal(qRich, qZero);
});
