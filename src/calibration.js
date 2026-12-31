import { createSeededFight, runMonteCarlo, simulateFight } from "./combat.js";
import { createRng } from "./rng.js";
import { toNumber } from "./save.js";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { buildSteamEnemy, enemyFromSketch } from "./combat/steam-encounter.js";
import { percentile } from "./combat/math.js";
import { STEAM_UNIVERSES } from "./combat/steam-universes.js";
import { fightOutcomeEvidence } from "./fight-outcome.js";
import { combatStatNumber, invalidCombatStats, isRecord } from "../web/save-format.js";

export const GAME_DATA_VERSIONS = {
  "v0.874": {
    saveVersion: 52,
    capturedAt: "2026-05-20",
    targets: {
      duct_taped_banana: {
        name: "Duct-Taped Banana",
        rarity: "masterpiece",
        stats: {
          maxHp: 3300000000000,
          attack: 100000000000,
          attackSpeed: 1900,
          bananaPeelChance: 9000,
          dodge: 44,
          isolation: 99,
          absorb: 95,
        },
        vulnerability: ["bleedChance", 25],
        immunities: [
          "blackFlameChance",
          "brittleChance",
          "hypnotizeChance",
          "poisonChance",
        ],
      },
      rose_window: {
        name: "Rose Window",
        rarity: "masterpiece",
        stats: {
          maxHp: 60000000000000,
          attack: 600000000,
          armor: 2000000000000,
          attackSpeed: 1200,
          hypnotizeChance: 1200,
          thornsChance: 6000000000,
          opacity: 96,
          freezeChance: 60000,
          regen: 2000000000000,
          remedy: 12,
        },
        vulnerability: ["freezeChance", 300],
        immunities: [
          "blackFlameChance",
          "bleedChance",
          "brittleChance",
          "curseChance",
          "hypnotizeChance",
          "irradiateChance",
          "plagueChance",
          "poisonChance",
          "slowChance",
        ],
      },
      mobius_strip: {
        name: "Mobius Strip",
        rarity: "masterpiece",
        stats: {
          maxHp: 600000000,
          attack: 300000000,
          attackSpeed: 300,
          absorb: 100,
          burnChance: 300,
          burnDamage: 30000000,
          remedy: 60,
          opacity: 30,
        },
        vulnerability: ["burnChance", 3],
        immunities: [
          "balloonChance",
          "bleedChance",
          "brittleChance",
          "counter",
          "curseChance",
          "electrocuteChance",
          "energyWaveChance",
          "frailtyChance",
          "freezeChance",
          "hinderChance",
          "hypnotizeChance",
          "irradiateChance",
          "parryDmg",
          "plagueChance",
          "poisonChance",
          "slowChance",
        ],
      },
    },
  },
  "v0.881": {
    saveVersion: 52,
    capturedAt: "2026-05-20",
    targets: {
      duct_taped_banana: {
        name: "Duct-Taped Banana",
        rarity: "masterpiece",
        stats: {
          maxHp: 3300000000000,
          attack: 100000000000,
          attackSpeed: 1900,
          bananaPeelChance: 9000,
          dodge: 44,
          isolation: 99,
          absorb: 95,
        },
        vulnerability: ["bleedChance", 25],
        immunities: [
          "blackFlameChance",
          "brittleChance",
          "hypnotizeChance",
          "poisonChance",
        ],
      },
      rose_window: {
        name: "Rose Window",
        rarity: "masterpiece",
        stats: {
          maxHp: 60000000000000,
          attack: 600000000,
          armor: 2000000000000,
          attackSpeed: 1200,
          hypnotizeChance: 1200,
          thornsChance: 6000000000,
          opacity: 96,
          freezeChance: 60000,
          regen: 2000000000000,
          remedy: 12,
        },
        vulnerability: ["freezeChance", 300],
        immunities: [
          "blackFlameChance",
          "bleedChance",
          "brittleChance",
          "curseChance",
          "hypnotizeChance",
          "irradiateChance",
          "plagueChance",
          "poisonChance",
          "slowChance",
        ],
      },
      mobius_strip: {
        name: "Mobius Strip",
        rarity: "masterpiece",
        stats: {
          maxHp: 600000000,
          attack: 300000000,
          attackSpeed: 300,
          absorb: 100,
          burnChance: 300,
          burnDamage: 30000000,
          remedy: 60,
          opacity: 30,
        },
        vulnerability: ["burnChance", 3],
        immunities: [
          "balloonChance",
          "bleedChance",
          "brittleChance",
          "counter",
          "curseChance",
          "electrocuteChance",
          "energyWaveChance",
          "frailtyChance",
          "freezeChance",
          "hinderChance",
          "hypnotizeChance",
          "irradiateChance",
          "parryDmg",
          "plagueChance",
          "poisonChance",
          "slowChance",
        ],
      },
    },
  },
};

GAME_DATA_VERSIONS["main-CLD-lYso.js"] = {
  saveVersion: 52,
  capturedAt: "2026-05-22",
  targets: GAME_DATA_VERSIONS["v0.881"].targets,
};

GAME_DATA_VERSIONS["main-B8xwsW5G.js"] = {
  saveVersion: 52,
  capturedAt: "2026-05-23",
  targets: GAME_DATA_VERSIONS["v0.881"].targets,
};

GAME_DATA_VERSIONS["main-Dmswlyp_.js"] = {
  saveVersion: 52,
  capturedAt: "2026-05-24",
  targets: GAME_DATA_VERSIONS["v0.881"].targets,
};

const steamSnapshot = JSON.parse(readFileSync(new URL("../fixtures/sketch-snapshots.json", import.meta.url), "utf8"));
GAME_DATA_VERSIONS[steamSnapshot.gameVersion] = steamSnapshot;
// v0.9781 shipped the same sentinel records and save schema as v0.9782.
GAME_DATA_VERSIONS["v0.9781"] = { ...steamSnapshot, gameVersion: "v0.9781", buildId: "27189221", capturedAt: "2026-12-07" };
const v0978SteamSnapshot = JSON.parse(readFileSync(new URL("../fixtures/sketch-snapshots-v0978.json", import.meta.url), "utf8"));
GAME_DATA_VERSIONS[v0978SteamSnapshot.gameVersion] = v0978SteamSnapshot;
const previousSteamSnapshot = JSON.parse(readFileSync(new URL("../fixtures/sketch-snapshots-v09773.json", import.meta.url), "utf8"));
GAME_DATA_VERSIONS[previousSteamSnapshot.gameVersion] = previousSteamSnapshot;
// The two older builds shipped identical sentinel records and the same save schema.
GAME_DATA_VERSIONS["v0.9772"] = {
  ...previousSteamSnapshot, gameVersion: "v0.9772", buildId: "26885190", capturedAt: "2026-11-24",
};

export const KNOWN_REGRESSION_SCENARIOS = [
  {
    id: "duct_raw_attack_kills_underbuilt_player",
    targetId: "duct_taped_banana",
    expectedWinner: "enemy",
    maxSeconds: 10,
    player: {
      maxHp: 1000000,
      attack: 1,
      attackSpeed: 1000,
      accuracy: 100,
      minDamage: 100,
      maxDamage: 100,
    },
  },
  {
    id: "rose_armor_regen_wall_stalls_low_damage_player",
    targetId: "rose_window",
    expectedWinner: "timeout",
    expectedDiagnosis: "armor_wall",
    maxSeconds: 5,
    player: {
      maxHp: 1000000000000,
      attack: 1,
      attackSpeed: 1000,
      accuracy: 100,
      minDamage: 100,
      maxDamage: 100,
    },
  },
  {
    id: "mobius_fast_attack_kills_low_hp_player",
    targetId: "mobius_strip",
    expectedWinner: "enemy",
    maxSeconds: 5,
    player: {
      maxHp: 1000000,
      attack: 0,
      attackSpeed: 1000,
      accuracy: 100,
      minDamage: 100,
      maxDamage: 100,
    },
  },
];

const SAVE_LOG_KEYS = [
  "combatLog",
  "combatLogs",
  "battleLog",
  "battleLogs",
  "fightLog",
  "fightLogs",
  "fightHistory",
  "combatHistory",
  "recentCombatResults",
];
const INVALID_COMBAT_LOG_JSON = Symbol("invalid combat log JSON");

export function parseCombatLogText(text) {
  return parseCombatLogImport(text).logs;
}

export function parseCombatLogImport(text, { jsonl = false } = {}) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return { logs: [], diagnostics: { format: "empty", accepted: 0, rejected: 0, issues: [] } };
  const issues = [];
  const parsed = jsonl ? INVALID_COMBAT_LOG_JSON : parseJsonLike(trimmed);
  let logs;
  if (parsed !== INVALID_COMBAT_LOG_JSON) {
    logs = normalizeLogCollection(parsed, "external", (index) => issues.push({
      record: index + 1, code: "invalid_combat_log_record",
    }));
    if (parsed == null || typeof parsed !== "object") issues.push({ record: 1, code: "invalid_combat_log_record" });
  } else {
    logs = String(text).split(/\r?\n/).flatMap((lineText, index) => {
      if (!lineText.trim()) return [];
      const line = index + 1;
      const raw = parseJsonLike(lineText.trim());
      const log = normalizeLogEntry(raw, "external", index, null);
      if (log) return [log];
      issues.push({ line, code: raw === INVALID_COMBAT_LOG_JSON ? "invalid_combat_log_json" : "invalid_combat_log_record" });
      return [];
    });
  }

  return { logs, diagnostics: { format: parsed !== INVALID_COMBAT_LOG_JSON ? "json" : jsonl || logs.length ? "jsonl" : "invalid",
    accepted: logs.length, rejected: issues.length, issues } };
}

export function extractCombatLogs(save) {
  const state = save?.state ?? save ?? {};
  const logs = [];

  for (const key of SAVE_LOG_KEYS) {
    if (state[key] == null) continue;
    logs.push(...normalizeLogCollection(state[key], key));
  }

  return logs;
}

export function createCalibrationReport({
  save,
  sketches = {},
  targetId = null,
  player = {},
  externalLogs = [],
  externalLogDiagnostics = null,
  trials = 1000,
  maxSeconds = 300,
  seed = "calibration",
  dataMetadata = null,
} = {}) {
  const saveLogs = extractCombatLogs(save);
  const normalizedExternalLogs = normalizeLogCollection(externalLogs, "external");
  const allLogs = [...saveLogs, ...normalizedExternalLogs];
  const filteredLogs = targetId ? allLogs.filter((log) => log.targetId === targetId) : allLogs;
  const gameDataVersion = firstString(dataMetadata?.gameVersion);
  const warnings = [];

  if (externalLogDiagnostics?.rejected) {
    const lines = externalLogDiagnostics.issues.flatMap(({ line }) => Number.isInteger(line) ? [line] : []);
    const positions = lines.length ? ` Invalid lines: ${lines.join(", ")}.` : "";
    warnings.push({ code: "combat_log_import_rejected",
      message: `Accepted ${externalLogDiagnostics.accepted} and rejected ${externalLogDiagnostics.rejected} external combat log record(s).${positions}` });
  }
  if (save?.state?.combatLoggingEnabled === false) {
    warnings.push({
      code: "combat_logging_disabled",
      message: "Save has combatLoggingEnabled=false, so real fight history may be empty.",
    });
  }
  if (allLogs.length === 0) {
    warnings.push({
      code: "no_combat_logs",
      message: "No combat logs were found in the save or external log input.",
    });
  } else if (targetId && filteredLogs.length === 0) {
    warnings.push({
      code: "no_logs_for_target",
      message: `Combat logs exist, but none match target ${targetId}.`,
    });
  }

  const fallbackAssumptions = combatAssumptionsFromSave(save);
  const encounters = new Map();
  const matchingIds = new Set(filteredLogs.map(log => log.encounterId).filter(Boolean));
  for (const log of allLogs) {
    if (targetId && log.targetId !== targetId && !matchingIds.has(log.encounterId)) continue;
    const { platform, historicalAssumptions, exclusion } = calibrationObservationContext(log, dataMetadata);
    const patchExclusion = patchTuningExclusion(log.patchVersion, gameDataVersion)
      ?? (dataMetadata?.buildId != null && log.buildId != null && String(dataMetadata.buildId) !== log.buildId ? "calibration_build_mismatch" : null)
      ?? (dataMetadata?.saveVersion != null && log.saveVersion != null && String(dataMetadata.saveVersion) !== log.saveVersion ? "calibration_schema_mismatch" : null)
      ?? (platform === "steam" && dataMetadata?.buildId != null && log.buildId == null ? "calibration_build_unknown" : null);
    const encounterPlatform = historicalAssumptions?.steam ? "steam" : "web";
    const target = resolveCalibrationEnemy(log, sketches[log.targetId], {
      catalogMatches: patchExclusion === null && (!dataMetadata?.platform || dataMetadata.platform === encounterPlatform),
      historicalAssumptions,
    });
    const tuningExclusion = (log.outcomeConflict ? "calibration_encounter_conflict" : patchExclusion)
      ?? exclusion
      ?? target.exclusion;
    const key = log.encounterId ?? log;
    const copies = encounters.get(key) ?? [];
    copies.push({ log, historicalAssumptions, target, tuningExclusion });
    encounters.set(key, copies);
  }
  let tuningIndex = 0;
  const comparisons = [...encounters.values()].map((copies, index) => {
    const { log, historicalAssumptions, target, tuningExclusion } = selectEncounterCopy(copies, targetId);
    // Diagnostic-only fights cannot change the RNG sequence used for tuning.
    const simulationIndex = tuningExclusion ? index : tuningIndex++;
    const comparison = compareLogToSimulation({
      log,
      target,
      fallbackPlayer: tuningExclusion ? player : {},
      assumptions: historicalAssumptions ?? fallbackAssumptions,
      trials,
      maxSeconds,
      seed: `${seed}:${simulationIndex}:${log.targetId ?? "unknown"}`,
      collectDamageWindow: tuningExclusion === null,
    });
    return {
      ...comparison,
      ...(log.encounterId && { encounterId: log.encounterId }),
      patchVersion: log.patchVersion, buildId: log.buildId, saveVersion: log.saveVersion,
      ...(log.durationInvalid && { durationIssue: "invalid_observed_duration" }),
      tuningExclusion,
    };
  });
  const deviations = comparisons.flatMap((comparison) => comparison.deviations);
  const tuningWarnings = {
    calibration_build_mismatch: "the logged Steam build differs from the catalog",
    calibration_build_unknown: "the Steam build of the observation is unknown",
    calibration_schema_mismatch: "the logged save schema differs from the catalog",
    calibration_player_stats_invalid: "the recorded player stats contain invalid values",
    calibration_encounter_conflict: "copies of the same encounter contain conflicting evidence",
    calibration_catalog_patch_missing: "the sketch catalog has no game patch metadata",
    calibration_log_patch_missing: "the logs specify no game patch",
    calibration_log_patch_mismatch: `the logs specify a different game patch than the catalog (${gameDataVersion})`,
    calibration_player_stats_missing: "the logs lack the recorded player health, attack, or attack speed needed for tuning",
    calibration_combat_assumptions_missing: "the logs lack per-fight combat settings",
    calibration_combat_assumptions_invalid: "the per-fight combat settings are incomplete or invalid for the combat engine",
    calibration_target_stats_incomplete: "the recorded target stats are incomplete or invalid and cannot be confirmed against the matching catalog and encounter settings",
    calibration_target_stats_missing: "the logs and catalog lack complete target health, attack, or attack speed",
  };
  const invalidTimes = comparisons.filter(comparison => comparison.durationIssue).length;
  if (invalidTimes) warnings.push({ code: "invalid_observed_duration", count: invalidTimes,
    message: `Ignored invalid observed durations for ${invalidTimes} encounter(s).` });
  for (const [code, reason] of Object.entries(tuningWarnings)) {
    const count = comparisons.filter((comparison) => comparison.tuningExclusion === code).length;
    if (count > 0) {
      warnings.push({
        code,
        count,
        message: `Excluded ${count} combat log(s) from tuning because ${reason}.`,
      });
    }
  }

  return {
    mode: "calibration",
    gameDataVersion,
    saveVersion: save?.version ?? null,
    logs: {
      total: allLogs.length,
      fromSave: saveLogs.length,
      external: normalizedExternalLogs.length,
      ...(externalLogDiagnostics && { import: externalLogDiagnostics }),
      used: comparisons.length,
      duplicates: filteredLogs.length - comparisons.length,
      tuningEligible: comparisons.filter((comparison) => comparison.tuningExclusion === null).length,
      targetFilter: targetId,
      combatLoggingEnabled: save?.state?.combatLoggingEnabled ?? null,
    },
    comparisons,
    deviations,
    tuning: suggestCalibrationTuning(comparisons),
    patchSanity: checkPatchSanity({ sketches, dataMetadata }),
    regression: runKnownRegressionScenarios({ sketches }),
    warnings,
  };
}

function selectEncounterCopy(copies, targetId) {
  if (copies.length === 1) return copies[0];
  const eligible = copies.filter((item) => !item.tuningExclusion);
  const candidates = targetId ? copies.filter(({ log }) => log.targetId === targetId) : copies;
  const score = ({ log, tuningExclusion }) => Number(!tuningExclusion) * 8
    + Number(log.outcome !== "unknown") * 2 + Number(Number.isFinite(log.seconds)) * 2 + Number(Boolean(log.damageBreakdown));
  const selected = candidates.reduce((best, entry) => score(entry) > score(best) ? entry : best);
  const breakdown = { player: {}, enemy: {} };
  let damageConflict = false;
  for (const { log } of eligible) {
    for (const side of Object.keys(breakdown)) {
      for (const [key, value] of Object.entries(log.damageBreakdown?.[side] ?? {})) {
        if (Object.hasOwn(breakdown[side], key) && breakdown[side][key] !== value) damageConflict = true;
        breakdown[side][key] = value;
      }
    }
  }
  const conflicts = ["targetId", "patchVersion", "buildId", "saveVersion", "outcome", "seconds"].some((key) => {
    const known = copies.map(({ log }) => log[key]).filter((value) =>
      value != null && value !== "unknown" && !Number.isNaN(value));
    return new Set(known).size > 1;
  }) || eligible.some((entry) => !isDeepStrictEqual(combatAssumptionEvidence(entry), combatAssumptionEvidence(selected))
    || !isDeepStrictEqual(combatEnemyEvidence(entry), combatEnemyEvidence(selected))
    || !isDeepStrictEqual(entry.log.playerStats, selected.log.playerStats)
    || !isDeepStrictEqual(canonicalStringSet(entry.log.playerImmunities), canonicalStringSet(selected.log.playerImmunities))
    || !isDeepStrictEqual(canonicalVulnerability(entry.log.playerVulnerability), canonicalVulnerability(selected.log.playerVulnerability)));
  if (conflicts || damageConflict) return { ...selected, tuningExclusion: "calibration_encounter_conflict" };
  return eligible.some(({ log }) => log.damageBreakdown)
    ? { ...selected, log: { ...selected.log, damageBreakdown: breakdown } } : selected;
}

function combatAssumptionEvidence({ historicalAssumptions }) {
  const { flowStateKnownTargetIds, steam, battleSpeedup, ...assumptions } = historicalAssumptions;
  const { universeId, erasedSketchIds, eraserDivisor, buffStackCapBonuses, seppukuRules } = steam ?? {};
  return {
    ...assumptions,
    flowStateKnownTargetIds: canonicalStringSet(flowStateKnownTargetIds),
    ...(steam && {
      steam: {
        ...(steam.parryEnemyOverkill && { parryEnemyOverkill: true }),
        universeId, erasedSketchIds: canonicalStringSet(erasedSketchIds), eraserDivisor,
        buffStackCapBonuses: { Haste: buffStackCapBonuses.Haste, Inspiration: buffStackCapBonuses.Inspiration },
        seppukuRules: seppukuRules.map(({ mode, conditions }) => ({
          mode, conditions: conditions.map(({ stat, threshold }) => ({ stat, threshold })),
        })),
      },
      battleSpeedup: battleSpeedup ? { multiplier: battleSpeedup.multiplier, remainingSeconds: battleSpeedup.remainingSeconds } : null,
    }),
  };
}

function combatEnemyEvidence({ historicalAssumptions, target }) {
  const { id, immunities, vulnerability, isPreciseErased, ...stats } =
    buildSteamEnemy(target.enemy, historicalAssumptions?.steam);
  return {
    id,
    ...numericObject(stats),
    isPreciseErased: Boolean(isPreciseErased),
    immunities: canonicalStringSet(immunities),
    vulnerability: canonicalVulnerability(vulnerability),
  };
}

function canonicalStringSet(values) {
  return [...new Set(values ?? [])].sort();
}

function canonicalVulnerability(value) {
  return value?.length ? [value[0], Number(value[1]) || 1] : null;
}

export function suggestCalibrationTuning(comparisons = []) {
  const statusRatios = [];
  const reflectRatios = [];
  const durationRatios = [];

  for (const comparison of comparisons) {
    if (comparison.tuningExclusion) continue;
    const damageWindow = comparison.simulated?.damageWindow;
    pushRatio(statusRatios, damageWindow?.status?.observed, damageWindow?.status?.median);
    pushRatio(reflectRatios, damageWindow?.reflect?.observed, damageWindow?.reflect?.median);

    if (comparison.actual?.outcome === "timeout" || comparison.predicted?.medianCensored) continue;
    const actualSeconds = toNumber(comparison.actual?.seconds, NaN);
    const simulatedSeconds = toNumber(comparison.simulated?.summary?.medianSeconds, NaN)
      || toNumber(comparison.simulated?.fight?.seconds, NaN);
    pushRatio(durationRatios, actualSeconds, simulatedSeconds);
  }

  return {
    statusTickMultiplier: summarizeRatios(statusRatios, "status_tick_multiplier"),
    thornsCounterMultiplier: summarizeRatios(reflectRatios, "thorns_counter_multiplier"),
    durationMultiplier: summarizeRatios(durationRatios, "duration_multiplier"),
  };
}

function patchTuningExclusion(logPatch, catalogPatch) {
  if (!catalogPatch) return "calibration_catalog_patch_missing";
  if (!logPatch) return "calibration_log_patch_missing";
  return logPatch === catalogPatch ? null : "calibration_log_patch_mismatch";
}

const steamObservationBuilds = new Set(Object.values(GAME_DATA_VERSIONS)
  .filter(version => version.platform === "steam").map(version => String(version.buildId)));

export function calibrationObservationContext(log, dataMetadata) {
  const knownPatch = Object.hasOwn(GAME_DATA_VERSIONS, log.patchVersion) ? GAME_DATA_VERSIONS[log.patchVersion] : null;
  const declaredPlatform = log.platform ?? log.raw?.platform ?? log.raw?.metadata?.platform;
  const platform = knownPatch ? knownPatch.platform ?? "web"
    : steamObservationBuilds.has(log.buildId) ? "steam"
      : log.patchVersion === dataMetadata?.gameVersion && dataMetadata?.platform ? dataMetadata.platform
        : ["steam", "web"].includes(declaredPlatform) ? declaredPlatform : null;
  const historicalAssumptions = historicalCombatAssumptions(log.combatAssumptions, platform);
  const exclusion = !hasLoggedPlayerStats(log.playerStats) ? "calibration_player_stats_missing"
    : log.playerStatsInvalid ? "calibration_player_stats_invalid"
      : log.combatAssumptions === undefined ? "calibration_combat_assumptions_missing"
        : historicalAssumptions ? null : "calibration_combat_assumptions_invalid";
  return { platform, historicalAssumptions, exclusion };
}

export function historicalCombatAssumptions(assumptions, platform) {
  if (!Number.isFinite(assumptions?.combatSpeedMultiplier) || assumptions.combatSpeedMultiplier <= 0 ||
      typeof assumptions.flowStateActive !== "boolean") return null;
  if (assumptions.flowStateActive && (!Number.isFinite(assumptions.flowStateLevel) || assumptions.flowStateLevel < 0 ||
      !isStringList(assumptions.flowStateKnownTargetIds))) return null;

  const { combatSpeedMultiplier, flowStateActive, flowStateLevel, flowStateKnownTargetIds, steam, battleSpeedup } = assumptions;
  const base = {
    combatSpeedMultiplier,
    flowStateActive,
    ...(flowStateActive && { flowStateLevel, flowStateKnownTargetIds }),
  };
  if (steam == null) {
    const bonus = assumptions.inspirationCapBonus;
    if (platform === "steam" || battleSpeedup != null || (bonus != null && (!Number.isFinite(bonus) || bonus < 0))) return null;
    return { ...base, ...(bonus != null && { inspirationCapBonus: bonus }) };
  }
  if (platform === "web") return null;
  if (battleSpeedup != null && (!Number.isFinite(battleSpeedup.multiplier) || battleSpeedup.multiplier <= 0 ||
      !Number.isFinite(battleSpeedup.remainingSeconds) || battleSpeedup.remainingSeconds <= 0)) return null;
  return validSteamEncounterSettings(steam) ? { ...base, steam, battleSpeedup } : null;
}

function validSteamEncounterSettings(steam) {
  return typeof steam.universeId === "string" && Object.hasOwn(STEAM_UNIVERSES, steam.universeId)
    && isStringList(steam.erasedSketchIds) && Number.isFinite(steam.eraserDivisor) && steam.eraserDivisor > 0
    && Number.isFinite(steam.buffStackCapBonuses?.Haste) && Number.isFinite(steam.buffStackCapBonuses?.Inspiration)
    && Array.isArray(steam.seppukuRules) && steam.seppukuRules.every((rule) =>
      ["all", "any"].includes(rule?.mode) && Array.isArray(rule.conditions) && rule.conditions.length > 0
      && rule.conditions.every((condition) => {
        const { stat, threshold } = condition ?? {};
        if (typeof stat !== "string" || !stat || !Number.isSafeInteger(threshold)) return false;
        return stat === "playerHp" || stat === "enemyHp" ? threshold >= 0 && threshold <= 100 : threshold >= 1;
      }));
}

function isStringList(values) {
  return Array.isArray(values) && values.every((value) => typeof value === "string" && value.trim().length > 0);
}

export function checkPatchSanity({
  sketches = {},
  dataMetadata = null,
  version = null,
  tolerance = 1e-9,
} = {}) {
  const selectedVersion = version ?? dataMetadata?.gameVersion ?? latestGameDataVersion();
  const expected = Object.hasOwn(GAME_DATA_VERSIONS, selectedVersion) ? GAME_DATA_VERSIONS[selectedVersion] : null;
  const failures = [];

  if (!expected) {
    failures.push({
      code: "unknown_game_version",
      version: selectedVersion,
      message: `No sanity snapshot exists for game data version ${selectedVersion}.`,
    });
    return {
      ok: false,
      version: selectedVersion,
      dataVersion: dataMetadata?.gameVersion ?? null,
      checkedTargets: 0,
      failures,
    };
  }

  if (dataMetadata?.buildId != null && expected.buildId != null && String(dataMetadata.buildId) !== expected.buildId) {
    failures.push({
      code: "build_id_mismatch", version: selectedVersion, expected: expected.buildId, actual: dataMetadata.buildId,
      message: `Expected build ${expected.buildId} for ${selectedVersion}, got ${dataMetadata.buildId}.`,
    });
  }
  const saveVersion = dataMetadata?.saveVersion ?? null;
  if (saveVersion !== null && expected.saveVersion != null && saveVersion !== expected.saveVersion) {
    failures.push({
      code: "save_version_mismatch",
      version: selectedVersion,
      expected: expected.saveVersion,
      actual: saveVersion,
      message: `Expected save version ${expected.saveVersion} for ${selectedVersion}, got ${saveVersion}.`,
    });
  }

  for (const [targetId, target] of Object.entries(expected.targets)) {
    const actual = sketches[targetId];
    if (!actual) {
      failures.push({
        code: "missing_target",
        targetId,
        message: `Missing target ${targetId} in sketch data.`,
      });
      continue;
    }

    if (actual.rarity !== target.rarity) {
      failures.push({
        code: "rarity_mismatch",
        targetId,
        expected: target.rarity,
        actual: actual.rarity,
      });
    }

    compareStats({ targetId, expected: target.stats, actual: actual.stats ?? {}, tolerance, failures });
    compareArray({ targetId, field: "immunities", expected: target.immunities, actual: actual.immunities, failures });
    compareArray({ targetId, field: "vulnerability", expected: target.vulnerability, actual: actual.vulnerability, failures });
  }

  return {
    ok: failures.length === 0,
    version: selectedVersion,
    dataVersion: dataMetadata?.gameVersion ?? null,
    saveVersion,
    checkedTargets: Object.keys(expected.targets).length,
    failures,
  };
}

export function runKnownRegressionScenarios({
  sketches = {},
  scenarios = KNOWN_REGRESSION_SCENARIOS,
} = {}) {
  const results = scenarios.map((scenario) => {
    const target = sketches[scenario.targetId];
    if (!target) {
      return {
        id: scenario.id,
        targetId: scenario.targetId,
        pass: false,
        reason: "missing_target",
      };
    }

    const fight = simulateFight({
      rng: createRng(`regression:${scenario.id}`),
      player: scenario.player,
      enemy: {
        id: target.id,
        name: target.name,
        ...target.stats,
        immunities: target.immunities,
        vulnerability: target.vulnerability,
      },
      maxSeconds: scenario.maxSeconds ?? 300,
    });
    const pass = fight.winner === scenario.expectedWinner
      && (!scenario.expectedDiagnosis || fight.timeoutDiagnosis === scenario.expectedDiagnosis);

    return {
      id: scenario.id,
      targetId: scenario.targetId,
      expectedWinner: scenario.expectedWinner,
      actualWinner: fight.winner,
      expectedDiagnosis: scenario.expectedDiagnosis ?? null,
      actualDiagnosis: fight.timeoutDiagnosis ?? null,
      seconds: round(fight.seconds),
      pass,
      reason: fight.reason,
    };
  });

  return {
    total: results.length,
    passed: results.filter((item) => item.pass).length,
    failed: results.filter((item) => !item.pass).length,
    results,
  };
}

function compareLogToSimulation({
  log,
  target,
  fallbackPlayer,
  assumptions,
  trials,
  maxSeconds,
  seed,
  collectDamageWindow,
}) {
  const playerStats = hasLoggedPlayerStats(log.playerStats) ? log.playerStats : fallbackPlayer;
  const { enemy, exclusion } = target;
  const deviations = [];

  if (!hasLoggedPlayerStats(playerStats) || !enemy) {
    return {
      logIndex: log.index,
      targetId: log.targetId,
      sourceKey: log.sourceKey,
      actual: actualSummary(log),
      predicted: { outcome: "unknown", winRate: null },
      simulated: null,
      deviations: [
        {
          code: exclusion ?? "missing_stats",
          targetId: log.targetId,
          message: exclusion === "calibration_target_stats_incomplete"
            ? "Cannot compare combat log because the partial target snapshot could not be verified against the matching catalog and encounter settings."
            : "Cannot compare combat log because complete player or target stats are missing.",
        },
      ],
    };
  }

  const player = {
    ...playerStats,
    immunities: log.playerImmunities ?? fallbackPlayer?.immunities ?? [],
    vulnerability: log.playerVulnerability !== undefined ? log.playerVulnerability : fallbackPlayer?.vulnerability ?? null,
  };
  const summary = runMonteCarlo({
    assumptions,
    player,
    enemy,
    trials,
    maxSeconds,
    seed,
  });
  const fight = simulateFight({
    assumptions,
    rng: createRng(`${seed}:single`),
    player,
    enemy,
    maxSeconds,
  });
  const damageWindow = collectDamageWindow
    ? simulateDamageWindow(log, { player, enemy, assumptions, trials, maxSeconds, seed })
    : null;
  const predicted = {
    outcome: predictedOutcome(summary),
    winRate: summary.winRate,
    timeoutRate: summary.timeoutRate,
    medianSeconds: summary.medianSeconds,
    medianCensored: summary.medianCensored,
    topVictoryCause: topKey(summary.victoryCauses),
    topDefeatCause: topKey(summary.defeatCauses),
  };

  // Compare outcomes only when the observation establishes the result at the simulated horizon.
  const outsideHorizon = log.outcome === "timeout"
    ? Number.isFinite(log.seconds) && log.seconds < maxSeconds
    : Number.isFinite(log.seconds) && log.seconds >= maxSeconds;
  if (!outsideHorizon && log.outcome !== "unknown" && predicted.outcome !== "uncertain" && log.outcome !== predicted.outcome) {
    deviations.push({
      code: "outcome_mismatch",
      targetId: log.targetId,
      actual: log.outcome,
      predicted: predicted.outcome,
      winRate: round(summary.winRate),
      message: `Observed ${log.outcome}, but simulation predicted ${predicted.outcome}.`,
    });
  }

  const durationDeviation = !predicted.medianCensored && log.outcome !== "timeout" &&
    compareDuration(log.seconds, summary.medianSeconds);
  if (durationDeviation) {
    deviations.push({
      code: "duration_mismatch",
      targetId: log.targetId,
      ...durationDeviation,
    });
  }

  const causeDeviation = !outsideHorizon && compareCause(log.reason, summary);
  if (causeDeviation) {
    deviations.push({
      code: "cause_mismatch",
      targetId: log.targetId,
      ...causeDeviation,
    });
  }

  return {
    logIndex: log.index,
    targetId: log.targetId,
    sourceKey: log.sourceKey,
    actual: actualSummary(log),
    predicted,
    simulated: {
      summary,
      ...(damageWindow && { damageWindow }),
      fight: {
        winner: fight.winner,
        reason: fight.reason,
        seconds: fight.seconds,
        damageBreakdown: fight.damageBreakdown,
        deathCause: fight.deathCause,
        timeoutDiagnosis: fight.timeoutDiagnosis ?? null,
      },
    },
    deviations,
  };
}

function simulateDamageWindow(log, { player, enemy, assumptions, trials, maxSeconds, seed }) {
  const { damageBreakdown, seconds, outcome } = log;
  if (!damageBreakdown || !Number.isFinite(seconds) || seconds <= 0 || seconds > maxSeconds || trials < 2) return null;
  const status = damageBreakdown.enemy.status;
  const reflectKeys = ["reflect", "parry"].filter((key) => Object.hasOwn(damageBreakdown.player, key));
  const reflect = reflectKeys.reduce((total, key) => total + damageBreakdown.player[key], 0);
  if (!(status > 0) && !(reflect > 0)) return null;

  // The simulator stops before an event at its cutoff. A completed log includes any final hit at that time.
  const completesAtBoundary = outcome === "win" || outcome === "loss";
  const horizon = completesAtBoundary ? seconds + 1e-9 : seconds;
  const fight = createSeededFight({ player, enemy, assumptions, maxSeconds: horizon, seed });
  const statusSamples = [];
  const reflectSamples = [];
  let comparableTrials = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    const result = fight(trial);
    if (result.seconds < seconds - 1e-9) continue;
    comparableTrials += 1;
    if (status > 0) statusSamples.push(result.damageBreakdown.enemy.status);
    if (reflect > 0) reflectSamples.push(reflectKeys.reduce((total, key) => total + result.damageBreakdown.player[key], 0));
  }
  return {
    seconds, trials, comparableTrials,
    status: describeDamageSamples(statusSamples, status),
    reflect: describeDamageSamples(reflectSamples, reflect),
  };
}

function describeDamageSamples(samples, observed) {
  if (samples.length < 2) return null;
  samples.sort((a, b) => a - b);
  return { observed, p10: percentile(samples, 0.1), median: median(samples), p90: percentile(samples, 0.9) };
}

function resolveCalibrationEnemy(log, sketch, { catalogMatches, historicalAssumptions }) {
  const catalogEnemy = invalidCombatStats(sketch?.stats).length === 0 ? enemyFromSketch(sketch, log.targetId) : null;
  const hasRecordedStats = Object.keys(log.targetStats).length > 0;
  const recordedModifiers = {
    ...(log.immunities !== undefined && { immunities: log.immunities }),
    ...(log.vulnerability !== undefined && { vulnerability: log.vulnerability }),
  };
  const effective = catalogEnemy && catalogMatches && historicalAssumptions
    ? buildSteamEnemy(catalogEnemy, historicalAssumptions.steam)
    : null;
  if (!log.targetStatsInvalid && invalidCombatStats(log.targetStats).length === 0) {
    return {
      enemy: {
        ...(effective?.isPreciseErased && { isPreciseErased: true }),
        ...log.targetStats,
        id: log.targetId,
        immunities: effective?.immunities ?? [],
        vulnerability: effective?.vulnerability ?? null,
        ...recordedModifiers,
      },
      exclusion: historicalAssumptions?.steam && !effective && (log.immunities === undefined || log.vulnerability === undefined)
        ? "calibration_target_stats_incomplete" : null,
    };
  }
  if (!log.targetStatsInvalid && !hasRecordedStats && Object.keys(recordedModifiers).length === 0) {
    return catalogEnemy
      ? { enemy: { ...catalogEnemy, ...recordedModifiers }, exclusion: null }
      : { enemy: null, exclusion: "calibration_target_stats_missing" };
  }

  // Recorded stats are effective encounter values. Verify the partial snapshot
  // after applying historical Steam modifiers, then simulate the same values.
  if (!log.targetStatsInvalid && effective) {
    const statsMatch = Object.entries(log.targetStats).every(([key, value]) =>
      key === "isPreciseErased" ? value === Boolean(effective[key]) : value === combatStatNumber(effective[key]));
    const immunitiesMatch = log.immunities === undefined
      || JSON.stringify([...log.immunities].sort()) === JSON.stringify([...(effective.immunities ?? [])].sort());
    const vulnerabilityMatches = log.vulnerability === undefined
      || JSON.stringify(log.vulnerability ?? []) === JSON.stringify(effective.vulnerability ?? []);
    if (statsMatch && immunitiesMatch && vulnerabilityMatches) return { enemy: effective, exclusion: null };
  }
  if (!log.targetStatsInvalid && !hasRecordedStats && catalogEnemy) {
    return { enemy: { ...catalogEnemy, ...recordedModifiers }, exclusion: "calibration_target_stats_incomplete" };
  }
  return { enemy: null, exclusion: "calibration_target_stats_incomplete" };
}

export function historicalFightEnemy(observation, sketch, { catalogMatches, historicalAssumptions }) {
  const { targetStats, targetStatsInvalid, immunities, vulnerability } = observation;
  const hasRecordedSetup = invalidCombatStats(targetStats).length === 0;
  if (!catalogMatches && (!hasRecordedSetup || targetStatsInvalid)) return null;
  const { enemy, exclusion } = resolveCalibrationEnemy(
    { targetId: observation.targetId, targetStats: targetStats ?? {}, targetStatsInvalid, immunities, vulnerability },
    sketch, { catalogMatches, historicalAssumptions },
  );
  if (exclusion || !enemy) return null;
  if (historicalAssumptions.steam?.erasedSketchIds.includes(observation.targetId) && enemy.source !== "catalog") {
    return { ...enemy, isPreciseErased: true };
  }
  return enemy;
}

export function normalizeCombatLogEntry(raw) {
  return normalizeLogEntry(raw, "external", 0, null);
}

function normalizeLogCollection(value, sourceKey, onInvalid) {
  const wrappedEntries = [value?.logs, value?.entries, value?.history].find(Array.isArray);
  const entries = wrappedEntries ?? unwrapLogCollection(value);
  const collectionPatch = wrappedEntries
    ? firstString(value.patchVersion, value.gameVersion, value.metadata?.gameVersion, value.version)
    : null;
  return entries.flatMap((entry, index) => {
    const log = normalizeLogEntry(entry, sourceKey, index, collectionPatch, wrappedEntries ? value : null);
    if (log) return [log];
    onInvalid?.(index);
    return [];
  });
}

function unwrapLogCollection(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "object") {
    const objectValues = Object.values(value);
    if (objectValues.every((item) => item && typeof item === "object")) return objectValues;
    return [value];
  }
  return [];
}

function normalizeLogEntry(raw, sourceKey, index, collectionPatch, collection) {
  if (!raw || typeof raw !== "object") return null;
  const target = raw.target ?? raw.sketch ?? raw.enemy ?? {};
  const targetId = firstString(
    raw.targetId,
    raw.sketchId,
    raw.enemyId,
    raw.id,
    target.id,
  );
  const targetName = firstString(raw.targetName, raw.sketchName, raw.enemyName, target.name);
  const outcomeEvidence = fightOutcomeEvidence(raw);
  const duration = normalizeSeconds(raw);
  const durationInvalid = raw.durationInvalid === true || duration < 0 || (!Number.isFinite(duration)
    && ["seconds", "durationSeconds", "fightSeconds", "elapsedSeconds", "timeSeconds", "durationMs", "elapsedMs", "timeMs"]
      .some(key => raw[key] != null && !(typeof raw[key] === "number" && Number.isNaN(raw[key]))));
  const seconds = durationInvalid ? NaN : duration;
  const playerStats = raw.playerStats ?? raw.player?.stats ?? raw.attackerStats;
  const targetStats = raw.targetStats ?? raw.enemyStats ?? raw.defenderStats ?? target.stats;
  const { stats: recordedTargetStats, invalid: targetStatsInvalid } = normalizeTargetStats(targetStats);
  const targetImmunities = raw.immunities ?? targetStats?.immunities ?? target.immunities;
  const targetVulnerability = [raw.vulnerability, targetStats?.vulnerability, target.vulnerability]
    .find((value) => value !== undefined);
  const invalidModifiers = (targetImmunities != null && !isStringList(targetImmunities))
    || (targetVulnerability != null && !Array.isArray(targetVulnerability));
  const damageBreakdown = normalizeDamageBreakdown(raw.damageBreakdown ?? raw.damage ?? raw.breakdown);

  if (!targetId && !targetName && outcomeEvidence.outcome === "unknown" && !outcomeEvidence.outcomeConflict && !Number.isFinite(seconds)) {
    return null;
  }

  return {
    sourceKey,
    index,
    encounterId: firstString(raw.encounterId),
    targetId,
    targetName,
    ...outcomeEvidence,
    seconds,
    reason: firstString(raw.reason, raw.cause, raw.deathCause, raw.resultReason, raw.outcomeReason),
    durationInvalid,
    playerStats: numericObject(playerStats),
    playerStatsInvalid: raw.playerStatsInvalid === true || normalizeTargetStats(playerStats).invalid,
    targetStats: recordedTargetStats,
    targetStatsInvalid: raw.targetStatsInvalid === true || targetStatsInvalid || invalidModifiers,
    playerImmunities: [raw.playerImmunities, playerStats?.immunities, raw.player?.immunities].find(Array.isArray),
    playerVulnerability: firstVulnerability(raw.playerVulnerability, playerStats?.vulnerability, raw.player?.vulnerability),
    immunities: [raw.immunities, targetStats?.immunities, target.immunities].find(Array.isArray),
    vulnerability: firstVulnerability(raw.vulnerability, targetStats?.vulnerability, target.vulnerability),
    combatAssumptions: Object.hasOwn(raw, "combatAssumptions") ? raw.combatAssumptions : raw.assumptions,
    damageBreakdown,
    patchVersion: firstString(raw.patchVersion, raw.gameVersion, raw.version) ?? collectionPatch,
    platform: firstString(raw.platform, raw.metadata?.platform, collection?.platform, collection?.metadata?.platform),
    buildId: versionId("buildId"),
    saveVersion: versionId("saveVersion"),
    raw,
  };

  function versionId(key) {
    const value = raw[key] ?? raw.metadata?.[key] ?? collection?.[key] ?? collection?.metadata?.[key];
    return value == null ? null : String(value);
  }
}

function firstVulnerability(...values) {
  return values.find((value) => value === null || Array.isArray(value));
}

function normalizeSeconds(raw) {
  const direct = firstFinite(raw.seconds, raw.durationSeconds, raw.fightSeconds, raw.elapsedSeconds, raw.timeSeconds);
  if (Number.isFinite(direct)) return direct;
  const ms = firstFinite(raw.durationMs, raw.elapsedMs, raw.timeMs);
  return Number.isFinite(ms) ? ms / 1000 : NaN;
}

function normalizeDamageBreakdown(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    player: damageNumbers(raw.player ?? raw.takenByPlayer ?? raw.playerTaken),
    enemy: damageNumbers(raw.enemy ?? raw.target ?? raw.takenByEnemy ?? raw.enemyTaken),
  };
}

function damageNumbers(raw) {
  return Object.fromEntries(Object.entries(numericObject(raw)).filter(([, amount]) => amount >= 0));
}

function actualSummary(log) {
  return {
    outcome: log.outcome,
    seconds: Number.isFinite(log.seconds) ? log.seconds : null,
    reason: log.reason ?? null,
    damageBreakdown: log.damageBreakdown,
  };
}

export function predictedOutcome(summary) {
  if (summary.winRate >= 0.65) return "win";
  if (summary.timeoutRate >= 0.5) return "timeout";
  const lossRate = Number.isFinite(summary.lossRate)
    ? summary.lossRate
    : Math.max(0, 1 - summary.winRate - (summary.timeoutRate ?? 0));
  if (lossRate >= 0.65) return "loss";
  return "uncertain";
}

function compareDuration(actualSeconds, simulatedMedianSeconds) {
  if (!Number.isFinite(actualSeconds) || !Number.isFinite(simulatedMedianSeconds) || simulatedMedianSeconds <= 0) return null;
  const ratio = actualSeconds / simulatedMedianSeconds;
  const deltaSeconds = actualSeconds - simulatedMedianSeconds;
  if (Math.abs(deltaSeconds) < 2 && Math.abs(1 - ratio) < 0.35) return null;
  return {
    actualSeconds: round(actualSeconds),
    simulatedMedianSeconds: round(simulatedMedianSeconds),
    ratio: round(ratio),
    message: `Observed duration differs from simulated median by ${round(deltaSeconds)}s.`,
  };
}

function compareCause(reason, summary) {
  const normalized = normalizeCause(reason);
  if (!normalized) return null;
  const combined = new Set([
    ...Object.keys(summary.defeatCauses ?? {}),
    ...Object.keys(summary.timeoutDiagnoses ?? {}),
    ...Object.keys(summary.deathCauses ?? {}),
  ]);
  if (combined.has(normalized)) return null;
  if (normalized === "status_damage" && (combined.has("status_damage") || combined.has("opacity_remedy_wall"))) return null;
  if (normalized === "thorns_counter" && (combined.has("reflect_damage") || combined.has("thorns_counter"))) return null;
  return {
    observedCause: normalized,
    simulatedCauses: [...combined].sort(),
    message: `Observed cause ${normalized} was not present in simulation causes.`,
  };
}

function normalizeCause(reason) {
  const text = String(reason ?? "").toLowerCase();
  if (!text) return null;
  if (/burn|bleed|poison|status|dot/.test(text)) return "status_damage";
  if (/thorn|counter|reflect|parry/.test(text)) return "thorns_counter";
  if (/regen/.test(text)) return "regen_wall";
  if (/armor/.test(text)) return "armor_wall";
  if (/dodge|accuracy|miss|banana/.test(text)) return "dodge_accuracy_wall";
  if (/timeout|stall/.test(text)) return "stall";
  if (/attack|hit|raw|direct/.test(text)) return "raw_attack";
  return text.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function summarizeRatios(ratios, code) {
  const clean = ratios.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (clean.length === 0) {
    return {
      code,
      value: null,
      sampleCount: 0,
      confidence: "none",
    };
  }
  const value = round(median(clean));
  return {
    code,
    value,
    sampleCount: clean.length,
    min: round(clean[0]),
    max: round(clean[clean.length - 1]),
    confidence: clean.length >= 5 ? "medium" : "low",
  };
}

function compareStats({ targetId, expected, actual, tolerance, failures }) {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const stat of [...keys].sort()) {
    const expectedValue = toNumber(expected[stat], NaN);
    const actualValue = toNumber(actual[stat], NaN);
    if (approximatelyEqual(actualValue, expectedValue, tolerance)) continue;
    failures.push({
      code: "stat_mismatch",
      targetId,
      stat,
      expected: expectedValue,
      actual: actualValue,
    });
  }
}

function compareArray({ targetId, field, expected = [], actual = [], failures }) {
  const normalizedExpected = JSON.stringify(normalizeArray(expected));
  const normalizedActual = JSON.stringify(normalizeArray(actual));
  if (normalizedExpected === normalizedActual) return;
  failures.push({
    code: `${field}_mismatch`,
    targetId,
    expected,
    actual,
  });
}

function numericObject(raw = {}) {
  if (!raw || typeof raw !== "object") return {};
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && !value.trim()) continue;
    const number = toNumber(value, NaN);
    if (Number.isFinite(number)) result[key] = number;
  }
  return result;
}

function normalizeTargetStats(raw) {
  if (raw == null) return { stats: {}, invalid: false };
  if (!isRecord(raw)) return { stats: {}, invalid: true };

  const metadataKeys = ["id", "name", "rarity", "source", "immunities", "vulnerability"];
  const entries = [];
  let invalid = false;
  for (const [key, value] of Object.entries(raw)) {
    if (metadataKeys.includes(key)) continue;
    if (key === "isPreciseErased" && typeof value === "boolean") {
      entries.push([key, value]);
      continue;
    }
    const number = combatStatNumber(value);
    if (key === "isPreciseErased" || !Number.isFinite(number)) invalid = true;
    else entries.push([key, number]);
  }
  return { stats: Object.fromEntries(entries), invalid };
}

function hasLoggedPlayerStats(stats) {
  return Number.isFinite(stats?.maxHp) && stats.maxHp > 0
    && Number.isFinite(stats.attack) && stats.attack >= 0
    && Number.isFinite(stats.attackSpeed) && stats.attackSpeed > 0;
}

function pushRatio(target, observed, simulated) {
  if (!Number.isFinite(observed) || !Number.isFinite(simulated)) return;
  if (observed <= 0 || simulated <= 0) return;
  target.push(observed / simulated);
}

function topKey(counts = {}) {
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function firstFinite(...values) {
  for (const value of values) {
    const number = toNumber(value, NaN);
    if (Number.isFinite(number)) return number;
  }
  return NaN;
}

function parseJsonLike(text) {
  if (!text) return INVALID_COMBAT_LOG_JSON;
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(Buffer.from(text, "base64").toString("utf8"));
    } catch {
      return INVALID_COMBAT_LOG_JSON;
    }
  }
}

function normalizeArray(value) {
  if (value == null) return [];
  const array = Array.isArray(value) ? value : [value];
  return array.map((item) => {
    if (Array.isArray(item)) return normalizeArray(item);
    return item;
  });
}

function approximatelyEqual(actual, expected, tolerance) {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return actual === expected;
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(actual - expected) <= scale * tolerance;
}

function latestGameDataVersion() {
  return steamSnapshot.gameVersion;
}

function median(values) {
  if (values.length === 0) return NaN;
  const middle = Math.floor(values.length / 2);
  if (values.length % 2) return values[middle];
  return (values[middle - 1] + values[middle]) / 2;
}

function round(value) {
  if (!Number.isFinite(value) || Number.isInteger(value)) return value;
  return Math.round(value * 1e6) / 1e6;
}
