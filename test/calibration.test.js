import test from "node:test";
import assert from "node:assert/strict";

import {
  GAME_DATA_VERSIONS,
  KNOWN_REGRESSION_SCENARIOS,
  checkPatchSanity,
  createCalibrationReport,
  extractCombatLogs,
  parseCombatLogImport,
  parseCombatLogText,
  runKnownRegressionScenarios,
  suggestCalibrationTuning,
} from "../src/calibration.js";

const legacyCombatAssumptions = { combatSpeedMultiplier: 1, flowStateActive: false };

test("combat log import reports malformed and invalid records by their original line", () => {
  const imported = parseCombatLogImport('\n{"targetId":"dummy","outcome":"win"}\n{bad\n\n42\n');
  assert.equal(imported.logs.length, 1);
  assert.deepEqual(imported.diagnostics, { format: "jsonl", accepted: 1, rejected: 2, issues: [
    { line: 3, code: "invalid_combat_log_json" }, { line: 5, code: "invalid_combat_log_record" },
  ] });
  assert.equal(parseCombatLogImport(" \n ").diagnostics.format, "empty");
  assert.equal(parseCombatLogImport("not json").diagnostics.format, "invalid");
  assert.deepEqual(parseCombatLogImport('[{"targetId":"dummy"},null]').diagnostics.issues,
    [{ record: 2, code: "invalid_combat_log_record" }]);
  const report = createCalibrationReport({ externalLogs: imported.logs, externalLogDiagnostics: imported.diagnostics });
  assert.deepEqual(report.logs.import, imported.diagnostics);
  assert.match(report.warnings.find(({ code }) => code === "combat_log_import_rejected").message, /Invalid lines: 3, 5/);
});

test("calibration counts one encounter across save and export without merging anonymous fights", () => {
  const log = { encounterId: "fight-1", targetId: "dummy", patchVersion: "v0.874", outcome: "win", seconds: 1,
    playerStats: { maxHp: 10, attack: 100, attackSpeed: 1000 }, targetStats: { maxHp: 1, attack: 0, attackSpeed: 1000 },
    combatAssumptions: legacyCombatAssumptions };
  const options = { save: { state: { combatLog: [{ ...log, combatAssumptions: undefined }] } },
    dataMetadata: { gameVersion: "v0.874", platform: "web" }, trials: 2, maxSeconds: 3 };
  const report = createCalibrationReport({ ...options, externalLogs: parseCombatLogText(JSON.stringify(Array(4).fill(log))) });
  assert.equal(report.logs.total, 5);
  assert.equal(report.logs.duplicates, 4);
  assert.equal(report.logs.tuningEligible, 1);
  assert.equal(report.tuning.durationMultiplier.sampleCount, 1);
  assert.equal(report.tuning.durationMultiplier.confidence, "low");
  const anonymous = { ...log, encounterId: undefined };
  const different = createCalibrationReport({ ...options, externalLogs: [anonymous, anonymous, { ...log, encounterId: "fight-2" }] });
  assert.equal(different.logs.duplicates, 0);
  assert.equal(different.logs.tuningEligible, 3);
  const conflict = createCalibrationReport({ ...options, externalLogs: [log, { ...log, outcome: "loss" }] });
  assert.equal(conflict.logs.tuningEligible, 0);
  assert.equal(conflict.comparisons[0].tuningExclusion, "calibration_encounter_conflict");
  const mismatched = createCalibrationReport({ ...options, targetId: "dummy", externalLogs: [log, { ...log, targetId: "other" }] });
  assert.equal(mismatched.comparisons[0].tuningExclusion, "calibration_encounter_conflict");
  const richer = { ...log, damageBreakdown: { enemy: { status: 2 } } };
  const details = createCalibrationReport({ ...options, externalLogs: [log, richer] });
  assert.equal(details.comparisons[0].actual.damageBreakdown.enemy.status, 2);
  const damageConflict = createCalibrationReport({ ...options, externalLogs: [richer, { ...log, damageBreakdown: { enemy: { status: 5 } } }] });
  assert.equal(damageConflict.logs.tuningEligible, 0);
});
const steamCombatAssumptions = {
  ...legacyCombatAssumptions,
  steam: {
    universeId: "mv-original",
    erasedSketchIds: [],
    eraserDivisor: 2,
    buffStackCapBonuses: { Haste: 0, Inspiration: 0 },
    seppukuRules: [],
  },
};

test("extractCombatLogs normalizes save combat logs and external JSON logs", () => {
  const save = {
    version: 52,
    state: {
      combatLoggingEnabled: true,
      combatLog: [
        {
          sketchId: "duct_taped_banana",
          result: "defeat",
          durationMs: 12500,
          cause: "burn_over_time",
          playerStats: { maxHp: 100, attack: 10 },
          enemyStats: { maxHp: 1000, attack: 20 },
        },
      ],
    },
  };

  const logs = extractCombatLogs(save);

  assert.equal(logs.length, 1);
  assert.equal(logs[0].targetId, "duct_taped_banana");
  assert.equal(logs[0].outcome, "loss");
  assert.equal(logs[0].seconds, 12.5);
  assert.equal(logs[0].reason, "burn_over_time");
  assert.equal(logs[0].sourceKey, "combatLog");

  const external = parseCombatLogText(JSON.stringify({
    logs: [
      { targetId: "rose_window", winner: "player", seconds: 9.25 },
    ],
  }));

  assert.equal(external.length, 1);
  assert.equal(external[0].targetId, "rose_window");
  assert.equal(external[0].outcome, "win");
  assert.equal(external[0].sourceKey, "external");
});

test("parseCombatLogText classifies terminal HP codes and preserves legacy outcome aliases", () => {
  const entries = [
    { outcome: "player_hp_zero" },
    { result: "ENEMY_HP_ZERO" },
    { status: "player HP zero" },
    { reason: "enemy_hp_zero" },
    { outcome: "timeout_regen_wall" },
    { status: "stalled" },
    { winner: "attacker", result: "player_hp_zero" },
    { winner: "target" },
    { playerWon: false },
    { result: "Victory" },
    { status: "player_pending" },
    { status: "window_open" },
    { won: false, outcome: "timeout" },
    { won: false, reason: "timeout_armor_wall" },
    { won: false, outcome: "win" },
  ];
  const logs = parseCombatLogText(JSON.stringify(entries.map((entry) => ({
    targetId: "training_target",
    ...entry,
  }))));

  assert.deepEqual(logs.map(({ outcome }) => outcome), [
    "loss", "win", "loss", "win", "timeout", "timeout",
    "unknown", "loss", "loss", "win", "unknown", "unknown",
    "timeout", "timeout", "unknown",
  ]);
});

test("createCalibrationReport compares observed fights with simulation and flags deviations", () => {
  const sketches = {
    training_target: {
      id: "training_target",
      name: "Training Target",
      stats: { maxHp: 10, attack: 0, attackSpeed: 10000 },
      immunities: [],
      vulnerability: null,
    },
  };
  const save = {
    version: 52,
    state: {
      combatLoggingEnabled: true,
      combatLog: [
        {
          targetId: "training_target",
          outcome: "loss",
          seconds: 1,
          reason: "real_reflect_damage",
          playerStats: {
            maxHp: 1000,
            attack: 1000,
            attackSpeed: 1000,
            accuracy: 100,
            minDamage: 100,
            maxDamage: 100,
          },
          targetStats: { maxHp: 10, attack: 0, attackSpeed: 10000 },
          damageBreakdown: {
            player: { reflect: 500 },
            enemy: { direct: 10 },
          },
        },
      ],
    },
  };

  const report = createCalibrationReport({
    save,
    sketches,
    trials: 20,
    maxSeconds: 5,
    seed: "calibration-mismatch",
    dataMetadata: { gameVersion: "v0.874", saveVersion: 52 },
  });

  assert.equal(report.logs.total, 1);
  assert.equal(report.comparisons.length, 1);
  assert.equal(report.comparisons[0].actual.outcome, "loss");
  assert.equal(report.comparisons[0].predicted.outcome, "win");
  assert.ok(report.deviations.some((item) => item.code === "outcome_mismatch"));
  assert.equal(report.patchSanity.version, "v0.874");
});

test("calibration preserves both combatants' modifiers through external log import", () => {
  const stats = {
    maxHp: 10000,
    attack: 10,
    attackSpeed: 1000,
    accuracy: 100,
    minDamage: 100,
    maxDamage: 100,
    burnChance: 100,
    burnDamage: 10,
    poisonChance: 100,
    poisonDamage: 10,
  };
  const targetId = "training_target";
  const fallbackModifiers = { immunities: ["burnChance", "poisonChance"], vulnerability: ["burnChance", 9] };
  const nestedLog = {
    targetId,
    player: {
      ...fallbackModifiers,
      stats: { ...stats, immunities: ["poisonChance"], vulnerability: ["burnChance", 3] },
    },
    enemy: { ...fallbackModifiers, stats },
    enemyStats: { ...stats, immunities: ["poisonChance"], vulnerability: ["burnChance", 5] },
  };
  const entries = [
    nestedLog,
    {
      ...nestedLog,
      playerImmunities: [],
      playerVulnerability: null,
      immunities: [],
      vulnerability: [],
    },
    {
      targetId,
      player: { immunities: ["poisonChance"], vulnerability: ["burnChance", 3] },
      target: { immunities: ["poisonChance"], vulnerability: ["burnChance", 5] },
    },
    { targetId },
  ];
  const parsed = parseCombatLogText(JSON.stringify(entries));
  assert.deepEqual(parsed.map((entry) => [
    entry.playerImmunities, entry.playerVulnerability, entry.immunities, entry.vulnerability,
  ]), [
    [["poisonChance"], ["burnChance", 3], ["poisonChance"], ["burnChance", 5]],
    [[], null, [], []],
    [["poisonChance"], ["burnChance", 3], ["poisonChance"], ["burnChance", 5]],
    [undefined, undefined, undefined, undefined],
  ]);

  const options = {
    player: { ...stats, ...fallbackModifiers },
    sketches: { [targetId]: { stats, ...fallbackModifiers } },
    maxSeconds: 4,
    trials: 2,
  };
  const imported = createCalibrationReport({ ...options, externalLogs: parsed });
  const direct = createCalibrationReport({ ...options, externalLogs: entries });
  assert.deepEqual(imported, direct);
  assert.deepEqual(imported.comparisons.map(({ simulated }) => {
    const { player, enemy } = simulated.fight.damageBreakdown;
    return [player.status, enemy.status];
  }), [[180, 300], [120, 120], [180, 300], [0, 0]]);
});

test("calibration excludes censored simulated medians and observed timeouts from duration tuning", () => {
  const playerStats = { maxHp: 100, attack: 1, attackSpeed: 1000 };
  const log = { targetId: "wall", outcome: "win", seconds: 300, reason: "burn", gameVersion: "v0.874", playerStats,
    combatAssumptions: legacyCombatAssumptions };
  const report = createCalibrationReport({ save: { state: { combatLog: [log] } },
    sketches: { wall: { stats: { maxHp: 1000, attack: 0, attackSpeed: 1000 } } },
    trials: 5, maxSeconds: 5,
    dataMetadata: { gameVersion: "v0.874" } });
  assert.equal(report.logs.tuningEligible, 1);
  assert.equal(report.comparisons[0].predicted.medianCensored, true);
  assert.equal(report.comparisons[0].predicted.medianSeconds, 5);
  assert.equal(report.tuning.durationMultiplier.sampleCount, 0);
  assert.equal(report.deviations.some((item) => ["duration_mismatch", "outcome_mismatch", "cause_mismatch"].includes(item.code)), false);
  assert.equal(suggestCalibrationTuning([{ actual: { outcome: "timeout", seconds: 12 },
    simulated: { summary: { medianSeconds: 2 } } }]).durationMultiplier.value, null);
});

test("calibration keeps a completed median just below the horizon when half the trials time out", () => {
  const playerStats = { maxHp: 100, attack: 10, attackSpeed: 999.9999, critChance: 50, minDamage: 100, maxDamage: 100 };
  const report = createCalibrationReport({
    save: { state: { combatLog: [{ targetId: "wall", outcome: "win", seconds: 5, gameVersion: "v0.874", playerStats,
      combatAssumptions: legacyCombatAssumptions }] } },
    sketches: { wall: { stats: { maxHp: 15, attack: 0, attackSpeed: 8000 } } },
    trials: 2,
    maxSeconds: 1,
    seed: "1",
    dataMetadata: { gameVersion: "v0.874" },
  });

  const { predicted } = report.comparisons[0];
  assert.equal(predicted.timeoutRate, 0.5);
  assert.ok(Math.abs(predicted.medianSeconds - 0.9999999) < 1e-12);
  assert.equal(predicted.medianCensored, false);
  assert.equal(report.tuning.durationMultiplier.sampleCount, 1);
});

test("calibration keeps missing and incomplete player snapshots in diagnostics without using them for tuning", () => {
  const fight = { targetId: "wall", outcome: "win", seconds: 2, gameVersion: "v0.881",
    combatAssumptions: legacyCombatAssumptions };
  const playerStats = { maxHp: 100, attack: 10, attackSpeed: 1000, critChance: 50 };
  const options = {
    dataMetadata: { gameVersion: fight.gameVersion },
    sketches: { wall: { stats: { maxHp: 15, attack: 0, attackSpeed: 1000 } } },
    player: playerStats,
    trials: 8,
    maxSeconds: 10,
  };
  const recorded = { ...fight, playerStats };
  const report = createCalibrationReport({
    ...options,
    externalLogs: [fight, { ...fight, playerStats: { attack: 10 } },
      { ...fight, playerStats: { ...playerStats, attack: "" } }, recorded],
  });
  const recordedOnly = createCalibrationReport({ ...options, externalLogs: [recorded] });

  assert.equal(report.logs.used, 4);
  assert.equal(report.logs.tuningEligible, 1);
  assert.deepEqual(report.comparisons.map(({ tuningExclusion }) => tuningExclusion),
    ["calibration_player_stats_missing", "calibration_player_stats_missing", "calibration_player_stats_missing", null]);
  assert.ok(report.comparisons.every(({ simulated }) => simulated));
  assert.ok(report.warnings.some(({ code, count }) => code === "calibration_player_stats_missing" && count === 3));
  assert.deepEqual(report.comparisons[3].simulated, recordedOnly.comparisons[0].simulated);
  assert.deepEqual(report.tuning, recordedOnly.tuning);
});

test("calibration verifies partial enemy stats against the matching legacy catalog", () => {
  const gameVersion = "v0.874";
  const targetId = "duct_taped_banana";
  const target = GAME_DATA_VERSIONS[gameVersion].targets[targetId];
  const log = {
    targetId, gameVersion, outcome: "loss", seconds: 2,
    playerStats: { maxHp: 100, attack: 20, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    combatAssumptions: legacyCombatAssumptions,
  };
  const options = { sketches: { [targetId]: target }, dataMetadata: { platform: "web", gameVersion },
    trials: 20, maxSeconds: 5 };
  const compare = (entries) => createCalibrationReport({ ...options, externalLogs: entries });
  const catalog = compare([log]);
  const partial = compare([{ ...log, targetStats: { maxHp: "3.3e12" } }]);
  assert.equal(catalog.comparisons[0].simulated.summary.wins, 0);
  assert.deepEqual(partial.comparisons[0].simulated, catalog.comparisons[0].simulated);
  assert.equal(partial.logs.tuningEligible, 1);

  const entries = [
    { ...log, targetStats: { armor: 0 } },
    { ...log, targetStats: { maxHp: " " } },
    { ...log, targetStats: { maxHp: target.stats.maxHp, vulnerability: ["bleedChance", 7] } },
    { ...log, targetStats: { maxHp: target.stats.maxHp }, gameVersion: "v0.881" },
    { ...log, targetStats: { maxHp: 1, attack: 0, attackSpeed: 1000 } },
  ];
  const report = compare(parseCombatLogText(JSON.stringify(entries)));

  assert.equal(report.logs.tuningEligible, 1);
  assert.deepEqual(report.comparisons.map(({ tuningExclusion }) => tuningExclusion), [
    "calibration_target_stats_incomplete", "calibration_target_stats_incomplete", "calibration_target_stats_incomplete",
    "calibration_log_patch_mismatch", null,
  ]);
  assert.ok(report.comparisons.slice(0, 4).every(({ simulated }) => simulated === null));
  assert.equal(report.comparisons[4].simulated.summary.wins, 20);
  assert.equal(report.warnings.find(({ code }) => code === "calibration_target_stats_incomplete").count, 3);
  assert.deepEqual(report.comparisons[4].simulated, compare(entries.slice(-1)).comparisons[0].simulated);
});

test("calibration verifies partial Steam snapshots after applying encounter modifiers once", () => {
  const targetId = "wall";
  const gameVersion = checkPatchSanity().version;
  const fight = {
    targetId, gameVersion, outcome: "win", seconds: 3,
    playerStats: { maxHp: 100, attack: 25, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    combatAssumptions: {
      ...steamCombatAssumptions,
      steam: { ...steamCombatAssumptions.steam, universeId: "mv-brutal-1", erasedSketchIds: [targetId] },
    },
  };
  const options = {
    dataMetadata: { gameVersion, platform: "steam" },
    sketches: { [targetId]: { stats: { maxHp: 10, attack: 0, attackSpeed: 8000 } } },
    trials: 3, maxSeconds: 5,
  };
  const compare = (stats) => createCalibrationReport({ ...options, externalLogs: [{ ...fight, targetStats: stats }] });
  const catalog = compare(undefined);
  const partial = compare({ maxHp: 60, isPreciseErased: true });
  const recorded = compare({ maxHp: 60, attack: 0, attackSpeed: 8000, isPreciseErased: true });

  assert.equal(catalog.comparisons[0].predicted.medianSeconds, 3);
  assert.equal(partial.logs.tuningEligible, 1);
  assert.deepEqual(partial.comparisons[0].simulated, catalog.comparisons[0].simulated);
  assert.deepEqual(recorded.comparisons[0].simulated, catalog.comparisons[0].simulated);
  assert.equal(compare({ maxHp: 10 }).comparisons[0].tuningExclusion, "calibration_target_stats_incomplete");
  assert.equal(compare({ maxHp: 60, isPreciseErased: false }).logs.tuningEligible, 0);
  assert.equal(createCalibrationReport({ ...options, sketches: {}, externalLogs: [fight] })
    .comparisons[0].tuningExclusion, "calibration_target_stats_missing");
});

test("an invalid Steam attack interval does not interrupt calibration of other fights", () => {
  const stats = { maxHp: 100, attack: 5, attackSpeed: 1000 };
  const log = { targetId: "wall", gameVersion: checkPatchSanity().version, targetStats: stats, outcome: "loss",
    immunities: [], vulnerability: null, combatAssumptions: steamCombatAssumptions };
  const options = {
    save: { meta: { profile: "steam" }, state: {} },
    externalLogs: [{ ...log, playerStats: { ...stats, attackSpeed: 0 } }, { ...log, playerStats: stats }],
    trials: 2,
    maxSeconds: 5,
    dataMetadata: { gameVersion: log.gameVersion },
  };
  const report = createCalibrationReport(options);
  assert.equal(report.comparisons[0].simulated, null);
  assert.equal(report.comparisons[0].deviations[0].code, "missing_stats");
  assert.ok(report.comparisons[1].simulated);
  assert.equal(report.logs.tuningEligible, 1);
  const diagnostic = createCalibrationReport({ ...options, player: stats });
  assert.ok(diagnostic.comparisons[0].simulated);
  assert.deepEqual(diagnostic.tuning, report.tuning);
});

test("calibration tunes only matching patches after importing mixed external and save logs", () => {
  const fight = {
    targetId: "training_target",
    outcome: "win",
    seconds: 3,
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, critChance: 50 },
    targetStats: { maxHp: 15, attack: 0, attackSpeed: 1000 },
    combatAssumptions: legacyCombatAssumptions,
  };
  const save = {
    version: 52,
    meta: { gameVersion: "v0.881" },
    state: { combatLog: [{ ...fight, seconds: 20 }] },
  };
  const mixed = {
    metadata: { gameVersion: "v0.881" },
    logs: [{ ...fight, seconds: 30, patchVersion: "v0.874" }, fight],
  };
  const externalLogs = parseCombatLogText(Buffer.from(JSON.stringify(mixed)).toString("base64"));
  const options = { dataMetadata: { gameVersion: "v0.881", saveVersion: 52 }, trials: 8, maxSeconds: 50 };
  const report = createCalibrationReport({ ...options, save, externalLogs });
  const matchingOnly = createCalibrationReport({ ...options, externalLogs: [externalLogs[1]] });

  assert.equal(report.logs.used, 3);
  assert.equal(report.logs.tuningEligible, 1);
  assert.deepEqual(report.comparisons.map(({ patchVersion, tuningExclusion }) => [patchVersion, tuningExclusion]), [
    [null, "calibration_log_patch_missing"],
    ["v0.874", "calibration_log_patch_mismatch"],
    ["v0.881", null],
  ]);
  assert.ok(report.comparisons.every(({ simulated }) => simulated));
  assert.deepEqual(report.comparisons[2].simulated, matchingOnly.comparisons[0].simulated);
  assert.deepEqual(report.tuning, matchingOnly.tuning);
  assert.equal(report.tuning.durationMultiplier.sampleCount, 1);
  assert.ok(report.warnings.some(({ code, count }) => code === "calibration_log_patch_missing" && count === 1));
  assert.ok(report.warnings.some(({ code, count }) => code === "calibration_log_patch_mismatch" && count === 1));
});

test("calibration uses per-fight legacy timing from external logs and keeps current settings out of tuning", () => {
  const targetId = "wall";
  const gameVersion = "v0.874";
  const stats = { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 };
  const fight = { targetId, outcome: "win", seconds: 1, playerStats: stats };
  const assumptions = {
    combatSpeedMultiplier: 2,
    flowStateActive: true,
    flowStateLevel: 50,
    flowStateKnownTargetIds: [targetId],
  };
  const entries = {
    gameVersion,
    combatAssumptions: assumptions,
    logs: [fight, { ...fight, assumptions: { ...assumptions, flowStateLevel: null } }, { ...fight, assumptions }],
  };
  const externalLogs = parseCombatLogText(JSON.stringify(entries));
  const options = {
    dataMetadata: { gameVersion },
    sketches: { [targetId]: { stats: { maxHp: 1, attack: 0, attackSpeed: 8000 } } },
    trials: 3,
    maxSeconds: 5,
  };
  const save = { state: { fundamentals: { timeAcceleration: 5 } } };
  const report = createCalibrationReport({ ...options, externalLogs, save });
  const historicalOnly = createCalibrationReport({ ...options, externalLogs: [externalLogs[2]] });

  assert.equal(externalLogs[0].combatAssumptions, undefined);
  assert.deepEqual(externalLogs[2].combatAssumptions, assumptions);
  assert.deepEqual(report, createCalibrationReport({ ...options, externalLogs: entries, save }));
  assert.deepEqual(report.comparisons.map(({ tuningExclusion }) => tuningExclusion), [
    "calibration_combat_assumptions_missing", "calibration_combat_assumptions_invalid", null,
  ]);
  assert.deepEqual(report.comparisons.map(({ predicted }) => predicted.medianSeconds), [0.2, 0.2, 0.25]);
  assert.deepEqual(report.comparisons[2].simulated, historicalOnly.comparisons[0].simulated);
  assert.deepEqual(report.tuning, historicalOnly.tuning);
  assert.equal(report.tuning.durationMultiplier.value, 4);
  assert.ok(report.warnings.some(({ code, count }) => code === "calibration_combat_assumptions_missing" && count === 1));
  assert.ok(report.warnings.some(({ code, count }) => code === "calibration_combat_assumptions_invalid" && count === 1));
});

test("Steam calibration requires historical encounter settings and applies recorded eraser and battle speedup", () => {
  const targetId = "wall";
  const gameVersion = checkPatchSanity().version;
  const assumptions = {
    ...steamCombatAssumptions,
    battleSpeedup: { multiplier: 3, remainingSeconds: 2 },
    steam: { ...steamCombatAssumptions.steam, erasedSketchIds: [targetId] },
  };
  const fight = {
    targetId, gameVersion, outcome: "win", seconds: 1,
    playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
  };
  const options = {
    dataMetadata: { gameVersion },
    sketches: { [targetId]: { stats: { maxHp: 20, attack: 0, attackSpeed: 8000 } } },
    trials: 3,
    maxSeconds: 5,
  };
  const report = createCalibrationReport({
    ...options,
    save: { meta: { profile: "steam" }, state: { combatLog: [
      { ...fight, combatAssumptions: legacyCombatAssumptions },
      { ...fight, combatAssumptions: { ...assumptions, steam: { universeId: "mv-original" } } },
      { ...fight, combatAssumptions: { ...assumptions, battleSpeedup: { multiplier: 3 } } },
      { ...fight, combatAssumptions: assumptions },
    ] } },
  });
  const historicalOnly = createCalibrationReport({ ...options, externalLogs: [{ ...fight, combatAssumptions: assumptions }] });

  assert.equal(report.logs.tuningEligible, 1);
  assert.deepEqual(report.comparisons.map(({ tuningExclusion }) => tuningExclusion), [
    "calibration_combat_assumptions_invalid", "calibration_combat_assumptions_invalid", "calibration_combat_assumptions_invalid", null,
  ]);
  assert.deepEqual(report.comparisons.map(({ predicted }) => predicted.medianSeconds), [2, 2, 2, 1 / 3]);
  assert.deepEqual(report.comparisons[3].simulated, historicalOnly.comparisons[0].simulated);
  assert.deepEqual(report.tuning, historicalOnly.tuning);
  assert.equal(report.tuning.durationMultiplier.value, 3);
  const previousVersion = "v0.9772";
  const previous = createCalibrationReport({
    ...options, dataMetadata: { gameVersion: previousVersion },
    externalLogs: [
      { ...fight, gameVersion: previousVersion, combatAssumptions: legacyCombatAssumptions },
      { ...fight, gameVersion: previousVersion, combatAssumptions: assumptions },
    ],
  });
  assert.deepEqual(previous.comparisons.map(({ tuningExclusion }) => tuningExclusion),
    ["calibration_combat_assumptions_invalid", null]);
});

test("calibration needs catalog patch metadata even when a log matches the reference snapshot", () => {
  const { version: snapshotVersion } = checkPatchSanity();
  const report = createCalibrationReport({
    externalLogs: [{
      targetId: "training_target",
      outcome: "win",
      seconds: 3,
      gameVersion: snapshotVersion,
      playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
      targetStats: { maxHp: 1, attack: 0, attackSpeed: 1000 },
    }],
    trials: 2,
    maxSeconds: 5,
  });

  assert.equal(report.gameDataVersion, null);
  assert.equal(report.patchSanity.version, snapshotVersion);
  assert.ok(report.comparisons[0].simulated);
  assert.equal(report.comparisons[0].tuningExclusion, "calibration_catalog_patch_missing");
  assert.equal(report.logs.tuningEligible, 0);
  assert.equal(report.tuning.durationMultiplier.value, null);
  assert.ok(report.warnings.some(({ code, count }) => code === "calibration_catalog_patch_missing" && count === 1));
});

test("calibration derives damage ratios from a distribution over the observed window", () => {
  const stats = { maxHp: 1e6, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 };
  const log = {
    targetId: "dummy", patchVersion: "v0.874", outcome: "timeout", seconds: 3.5,
    playerStats: { ...stats, burnChance: 50, burnDamage: 10 },
    targetStats: { ...stats, thornsChance: 50 },
    combatAssumptions: legacyCombatAssumptions,
    damageBreakdown: { player: { reflect: 20 }, enemy: { status: 30 } },
  };
  const options = { dataMetadata: { platform: "web", gameVersion: log.patchVersion }, trials: 40, maxSeconds: 8 };
  const report = createCalibrationReport({ ...options, externalLogs: [log] });
  const { damageWindow, fight } = report.comparisons[0].simulated;
  assert.deepEqual(damageWindow, {
    seconds: 3.5, trials: 40, comparableTrials: 40,
    status: { observed: 30, p10: 10, median: 30, p90: 60 },
    reflect: { observed: 20, p10: 0, median: 1, p90: 3 },
  });
  assert.equal(fight.seconds, 8);
  assert.notEqual(fight.damageBreakdown.enemy.status, damageWindow.status.median);
  assert.equal(report.tuning.statusTickMultiplier.value, 1);
  assert.equal(report.tuning.thornsCounterMultiplier.value, 20);
  assert.equal(report.tuning.durationMultiplier.value, null);

  const excluded = createCalibrationReport({ ...options, externalLogs: [
    { ...log, seconds: undefined },
    { ...log, seconds: 0 },
    { ...log, seconds: 9 },
    { ...log, targetStats: { ...log.targetStats, maxHp: 1 } },
  ] });
  assert.equal(excluded.comparisons[3].simulated.damageWindow.comparableTrials, 0);
  assert.equal(excluded.tuning.statusTickMultiplier.sampleCount, 0);
  assert.equal(excluded.tuning.thornsCounterMultiplier.sampleCount, 0);
  const single = createCalibrationReport({ ...options, externalLogs: [log], trials: 1 });
  assert.equal(single.tuning.statusTickMultiplier.sampleCount, 0);
});

test("complete Steam target stats use effective catalog vulnerability and retain explicit null", () => {
  const targetId = "wall";
  const gameVersion = checkPatchSanity().version;
  const stats = { maxHp: 10000, attack: 0, attackSpeed: 1000 };
  const catalog = { name: "Wall", stats, immunities: ["poisonChance", "bleedChance"], vulnerability: ["burnChance", 3] };
  const assumptions = { ...steamCombatAssumptions, steam: { ...steamCombatAssumptions.steam, universeId: "mv-easy-2" } };
  const log = {
    encounterId: "steam-wall", targetId, gameVersion, outcome: "timeout", seconds: 3,
    playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, burnDamage: 10, burnChance: 100 },
    combatAssumptions: assumptions,
  };
  const options = { sketches: { [targetId]: catalog }, dataMetadata: { gameVersion, platform: "steam" }, trials: 3, maxSeconds: 5 };
  const withCatalog = createCalibrationReport({ ...options, externalLogs: [log] });
  const snapshot = { ...log, targetStats: { ...stats, maxHp: stats.maxHp * 100 } };
  const implicit = createCalibrationReport({ ...options, externalLogs: [snapshot] });
  const explicit = createCalibrationReport({ ...options, externalLogs: [{ ...snapshot, vulnerability: null }] });
  const damage = (report) => report.comparisons[0].simulated.fight.damageBreakdown.enemy.status;
  assert.ok(damage(explicit) > 0);
  assert.equal(damage(implicit), 30 * damage(explicit));
  assert.equal(damage(withCatalog), damage(implicit));

  const duplicate = createCalibrationReport({ ...options, externalLogs: [log, {
    ...snapshot,
    playerImmunities: [],
    playerVulnerability: null,
    immunities: ["bleedChance", "poisonChance"],
    vulnerability: ["burnChance", "30"],
    combatAssumptions: { ...assumptions, battleSpeedup: null },
  }] });
  assert.equal(duplicate.logs.duplicates, 1);
  assert.equal(duplicate.logs.tuningEligible, 1);
  const conflict = createCalibrationReport({ ...options, externalLogs: [log, { ...snapshot, vulnerability: null }] });
  assert.equal(conflict.comparisons[0].tuningExclusion, "calibration_encounter_conflict");
  const uncatalogued = createCalibrationReport({ ...options, sketches: {}, externalLogs: [snapshot] });
  assert.equal(uncatalogued.comparisons[0].tuningExclusion, "calibration_target_stats_incomplete");
  const recorded = createCalibrationReport({ ...options, sketches: {}, externalLogs: [{ ...snapshot, immunities: [], vulnerability: null }] });
  assert.equal(recorded.logs.tuningEligible, 1);
  const wrongPatch = createCalibrationReport({ ...options, externalLogs: [{ ...snapshot, gameVersion: "v0.9772" }] });
  assert.equal(damage(wrongPatch), damage(explicit));
  assert.equal(wrongPatch.logs.tuningEligible, 0);
});

test("suggestCalibrationTuning ignores unpaired damage and retains duration tuning", () => {
  const tuning = suggestCalibrationTuning([
    {
      actual: {
        seconds: 12,
        damageBreakdown: {
          enemy: { status: 300 },
          player: { reflect: 40 },
        },
      },
      simulated: {
        fight: {
          seconds: 10,
          damageBreakdown: {
            enemy: { status: 100 },
            player: { reflect: 20 },
          },
        },
        summary: {
          medianSeconds: 10,
        },
      },
    },
  ]);

  assert.equal(tuning.statusTickMultiplier.value, null);
  assert.equal(tuning.thornsCounterMultiplier.value, null);
  assert.equal(tuning.durationMultiplier.value, 1.2);
  assert.equal(tuning.statusTickMultiplier.sampleCount, 0);
});

test("checkPatchSanity validates versioned Duct, Rose and Mobius snapshots", () => {
  const expected = GAME_DATA_VERSIONS["v0.874"].targets;
  const sketches = Object.fromEntries(
    Object.entries(expected).map(([id, target]) => [
      id,
      {
        id,
        name: target.name,
        rarity: target.rarity,
        stats: { ...target.stats },
        immunities: [...target.immunities],
        vulnerability: target.vulnerability ? [...target.vulnerability] : null,
      },
    ]),
  );

  const pass = checkPatchSanity({
    sketches,
    dataMetadata: { gameVersion: "v0.874", saveVersion: 52 },
  });

  assert.equal(pass.ok, true);
  assert.equal(pass.checkedTargets, 3);
  assert.equal(pass.failures.length, 0);

  sketches.mobius_strip.stats.burnDamage = 1;
  const fail = checkPatchSanity({
    sketches,
    dataMetadata: { gameVersion: "v0.874", saveVersion: 52 },
  });

  assert.equal(fail.ok, false);
  assert.ok(fail.failures.some((item) => item.code === "stat_mismatch" && item.targetId === "mobius_strip"));
});

test("checkPatchSanity identifies Steam builds with identical sentinel records", () => {
  for (const [gameVersion, buildId] of [["v0.9772", "26885190"], ["v0.9773", "26933131"], ["v0.9781", "27189221"], ["v0.9782", "27222381"]]) {
    const sketches = GAME_DATA_VERSIONS[gameVersion].targets;
    assert.equal(checkPatchSanity({ sketches, dataMetadata: { gameVersion, buildId } }).ok, true);
    assert.equal(checkPatchSanity({ sketches, dataMetadata: { gameVersion, buildId: "unknown" } }).failures[0].code,
      "build_id_mismatch");
  }
  assert.equal(checkPatchSanity({ version: "constructor" }).failures[0].code, "unknown_game_version");
});

test("checkPatchSanity detects a conflicting save version when metadata supplies one", () => {
  const version = "v0.874";
  const { saveVersion, targets: sketches } = GAME_DATA_VERSIONS[version];
  const report = checkPatchSanity({ sketches, dataMetadata: { gameVersion: version, saveVersion: saveVersion + 1 } });

  assert.equal(report.ok, false);
  assert.equal(report.checkedTargets, Object.keys(sketches).length);
  assert.deepEqual(report.failures.map(({ code, expected, actual }) => ({ code, expected, actual })), [
    { code: "save_version_mismatch", expected: saveVersion, actual: saveVersion + 1 },
  ]);
  assert.equal(checkPatchSanity({ sketches, dataMetadata: { gameVersion: version } }).ok, true);
  assert.equal(checkPatchSanity({ sketches, version, dataMetadata: { saveVersion: null } }).ok, true);
  assert.equal(checkPatchSanity({ sketches, version }).ok, true);
});

test("runKnownRegressionScenarios protects calibrated save-like edge cases", () => {
  const expected = GAME_DATA_VERSIONS["v0.874"].targets;
  const sketches = Object.fromEntries(
    Object.entries(expected).map(([id, target]) => [
      id,
      {
        id,
        name: target.name,
        rarity: target.rarity,
        stats: { ...target.stats },
        immunities: [...target.immunities],
        vulnerability: target.vulnerability ? [...target.vulnerability] : null,
      },
    ]),
  );

  const result = runKnownRegressionScenarios({ sketches });

  assert.equal(result.total, KNOWN_REGRESSION_SCENARIOS.length);
  assert.equal(result.failed, 0);
  assert.ok(result.results.every((item) => item.pass));
});
