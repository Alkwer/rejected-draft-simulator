import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { renameFileWithRetry } from "./atomic-file.js";
import { calibrationObservationContext, normalizeCombatLogEntry, parseCombatLogImport } from "./calibration.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { runMonteCarlo } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { DATA_DIR } from "./data-dir.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { createSteamFightForecast } from "./steam-fight-forecast.js";
import { getStatsBySource, steamSaveGameVersion, validateDataCompatibility } from "./save-analysis.js";
import { decodeSaveText, isSteamSave, sketchIds } from "./save.js";
import { serializeSave } from "./web-core.js";
import { requestError } from "./web-request-limits.js";
import { confidenceInterval95 } from "./combat/math.js";
import { preserveSnapshotFiles, replaceLibraryFile, verifiedSnapshot } from "./research-library-storage.js";
import { parseObservationCsv } from "./research-library-csv.js";

export const DEFAULT_LIBRARY = path.join(DATA_DIR, "research-library");
const hash = text => createHash("sha256").update(text).digest("hex");
const isId = id => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonAsync = async file => JSON.parse(await fs.promises.readFile(file, "utf8"));
const entryIndexes = new Map();
const timelinesByIndex = new WeakMap();
const profilesByIndex = new WeakMap();
const INDEX_RECHECK_MS = 60_000;

function publish(root, kind, id, files) {
  const parent = path.join(root, kind);
  fs.mkdirSync(parent, { recursive: true });
  const dir = path.join(parent, id);
  if (fs.existsSync(dir)) return false;
  const temp = fs.mkdtempSync(path.join(parent, ".writing-"));
  try {
    for (const [file, value] of Object.entries(files)) fs.writeFileSync(path.join(temp, file), JSON.stringify(value));
    try { renameFileWithRetry(temp, dir, { stopIfDestinationExists: true }); }
    catch (error) {
      if (["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code) && fs.existsSync(dir)) return false;
      throw error;
    }
    return true;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

function validEntry(entry, kind, id) {
  if (!entry || (kind === "snapshots" ? entry.id !== id || !Number.isFinite(Date.parse(entry.importedAt))
    : typeof entry.targetId !== "string" || !["win", "loss", "timeout"].includes(entry.outcome))) {
    throw new Error("Invalid library entry");
  }
  return entry;
}

function updateLegacyObservation(entry, raw) {
  const log = normalizeCombatLogEntry(raw);
  if (!log) throw new Error("Observation source is unreadable.");
  if (!Object.hasOwn(entry, "conditions")) {
    entry.conditions = combatConditions(log);
    if (!raw?.setupId && !entry.snapshotId) entry.setup = null;
  }
  entry.exclusion = observationExclusion(entry, { ...log, patchVersion: entry.patch, buildId: entry.build });
}

function snapshotWithAnnotation(location, entry) {
  try { return { ...entry, ...annotationFields(readJson(path.join(location, "annotation.json"))) }; }
  catch (error) {
    if (error.code !== "ENOENT") entry.annotationWarning = "Decision notes for " + entry.name + " could not be read.";
    return entry;
  }
}

function readEntries(root, kind, warnings) {
  const dir = path.join(root, kind);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(isId).flatMap(id => {
    try {
      const location = path.join(dir, id);
      let entry = validEntry(readJson(path.join(location, "entry.json")), kind, id);
      if (kind === "observations") {
        if (!Object.hasOwn(entry, "exclusion")) updateLegacyObservation(entry, readJson(path.join(location, "source.json")));
        entry.id = id;
      } else {
        readSnapshot(root, id);
        entry = snapshotWithAnnotation(location, entry);
      }
      return [entry];
    }
    catch { warnings.push("Unreadable " + kind + " entry " + id); return []; }
  });
}

function label(value, limit = 120) {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > limit) throw requestError("A label is too long or is not text.");
  return value.trim();
}

function annotationFields({ decision, note, group, outcome, followUpId, forecast }) {
  if (followUpId && !isId(followUpId)) throw requestError("Choose a saved follow-up snapshot.");
  let recordedForecast = null;
  if (forecast != null) {
    const { targetId, model, catalog, seed, maxSeconds, wins, trials } = forecast;
    if (!targetId || !model || !Number.isSafeInteger(trials) || trials < 1 || !Number.isSafeInteger(wins)
      || wins < 0 || wins > trials || !Number.isFinite(maxSeconds) || maxSeconds <= 0) {
      throw requestError("Invalid snapshot forecast.");
    }
    recordedForecast = { targetId: label(targetId, 150), model: label(model), catalog: label(catalog), seed: label(seed),
      maxSeconds, wins, trials };
  }
  return { decision: label(decision, 500), note: label(note, 1000), group: label(group), outcome: label(outcome, 1000),
    followUpId: followUpId || null, forecast: recordedForecast };
}

function snapshotMetadata(root, id) {
  if (!isId(id)) throw requestError("Choose a saved snapshot.");
  const location = path.join(root, "snapshots", id);
  try { return snapshotWithAnnotation(location, validEntry(readJson(path.join(location, "entry.json")), "snapshots", id)); }
  catch { throw requestError("Snapshot details are missing or unreadable.", 404); }
}

export function updateSnapshotAnnotation(root, { id, ...input }) {
  readSnapshot(root, id);
  const entry = snapshotMetadata(root, id);
  const changes = annotationFields(input);
  if (changes.followUpId) {
    readSnapshot(root, changes.followUpId);
    const followUp = snapshotMetadata(root, changes.followUpId);
    if (changes.followUpId === id || chronologicalAt(followUp) < chronologicalAt(entry)) {
      throw requestError("Choose a different snapshot from the same time or later.");
    }
  }
  replaceLibraryFile(path.join(root, "snapshots", id), "annotation.json", changes);
  const index = entryIndexes.get(path.resolve(root, "snapshots"));
  if (index) {
    delete entry.annotationWarning;
    index.entries.set(id, { entry: { ...entry, ...changes } });
    delete index.items;
    // Reconcile edits with any concurrent index refresh.
    if (index.pending) {
      void index.pending.then(() => {
        index.entries.delete(id);
        index.stamp = undefined;
      }, () => {});
    }
  }
  return changes;
}

function markdownText(value) {
  if (value == null || value === "") return "—";
  return (typeof value === "object" ? JSON.stringify(value) : String(value))
    .replace(/[\\`*_{}[\]<>#!|~&]/g, "\\$&").replace(/\r?\n/g, " ");
}

export function snapshotDecisionMarkdown(root, id) {
  const before = readSnapshot(root, id);
  const entry = snapshotMetadata(root, id);
  const lines = ["# " + markdownText(entry.name), "",
    "- Snapshot " + id, "- Group " + markdownText(entry.group),
    "- Decision " + markdownText(entry.decision), "- Notes " + markdownText(entry.note),
    "- Observed outcome " + markdownText(entry.outcome)];
  if (entry.forecast) {
    const forecast = entry.forecast;
    lines.push("", "## Forecast", "",
      "- Target " + markdownText(forecast.targetId),
      `- Wins ${forecast.wins}/${forecast.trials} (${(100 * forecast.wins / forecast.trials).toFixed(1)}%)`,
      "- Model " + markdownText(forecast.model), "- Catalog " + markdownText(forecast.catalog),
      "- Seed " + markdownText(forecast.seed), "- Fight limit " + forecast.maxSeconds + " s");
  }
  if (entry.followUpId) {
    const after = readSnapshot(root, entry.followUpId);
    const followUp = snapshotMetadata(root, entry.followUpId);
    lines.push("", "## Follow-up", "", "- Snapshot " + markdownText(followUp.name) + " · " + followUp.id);
    const differences = snapshotDifferences(before, after);
    if (!differences.length) lines.push("", "The tracked fields are identical.");
    else {
      lines.push("", "| Section | Field | First snapshot | Follow-up |", "| --- | --- | --- | --- |");
      for (const change of differences) lines.push("| " + [change.section, change.key, change.before, change.after].map(markdownText).join(" | ") + " |");
    }
  }
  return lines.join("\n") + "\n";
}

export function storeSnapshot(root, { name, tags, note, decision, group, saveText }) {
  if (typeof saveText !== "string") throw requestError("Choose a save export.");
  let save;
  try { save = decodeSaveText(saveText); } catch (error) { throw requestError(error.message); }
  const { saveHash: id } = serializeSave(save);
  const state = save.state;
  const steam = isSteamSave(save);
  const gameVersion = steam ? steamSaveGameVersion(save) : save.meta?.gameVersion ?? null;
  const versionWarning = steam ? validateDataCompatibility({ save }).find(warning => warning.code === "conflicting_save_version")?.message : null;
  const metadata = { id, name: label(name) || "Snapshot", tags: label(tags), note: label(note, 1000), group: label(group),
    decision: label(decision, 500), importedAt: new Date().toISOString(), savedAt: save.meta?.savedAt ?? state.lastSaveTime ?? null,
    gameVersion, ...(versionWarning && { versionWarning }), schema: save.version ?? null, edition: steam ? "steam" : "web",
    metrics: { ...Object.fromEntries(Object.entries(getStatsBySource(state,"auto")).map(([k,v])=>["Stat · "+k,v])),
      ...Object.fromEntries(Object.entries(state.currencies ?? {}).map(([k,v])=>["Currency · "+k,v])) },
    redraw: state.redrawCount ?? null, q: state.currencies?.Quintessence ?? state.quintessence ?? null };
  if (publish(root, "snapshots", id, { "entry.json": metadata, "save.json": save })) return { id, created: true };
  const location = path.join(root, "snapshots", id);
  const repairs = [];
  try { verifiedSnapshot(fs.readFileSync(path.join(location, "save.json"), "utf8"), id); }
  catch { repairs.push("save.json"); }
  try { validEntry(readJson(path.join(location, "entry.json")), "snapshots", id); }
  catch { repairs.push("entry.json"); }
  if (!repairs.length) return { id, created: false };
  preserveSnapshotFiles(location, ["entry.json", "save.json"]);
  for (const file of repairs) replaceLibraryFile(location, file, file === "save.json" ? save : metadata);
  const index = entryIndexes.get(path.resolve(root, "snapshots"));
  if (index) {
    index.entries.delete(id);
    index.stamp = undefined;
  }
  return { id, created: false, recovered: true };
}

export function readSnapshot(root, id) {
  if (!isId(id)) throw requestError("Choose a saved snapshot.");
  try { return verifiedSnapshot(fs.readFileSync(path.join(root, "snapshots", id, "save.json"), "utf8"), id); }
  catch (error) {
    throw requestError("The chosen snapshot is missing, damaged, or has changed. Import its original save again to recover it.",
      error.code === "ENOENT" ? 404 : 422);
  }
}

export function snapshotDifferences(left, right) {
  const sections = ({ state }) => ({
    stats: getStatsBySource(state, "auto"), currencies: {
      ...state.currencies, Quintessence: state.currencies?.Quintessence ?? state.quintessence,
    },
    quintessence: { pendingQuintessence: state.pendingQuintessence },
    fundamentals: state.fundamentals, upgrades: state.shopLevels, skills: state.skillLevels ?? state.skills,
    abilities: state.abilities, victories: state.sketchVictories, runVictories: state.sketchRunVictories,
    progress: { redrawCount: state.redrawCount, gameMode: state.gameMode, unlocks: sortedSketchIds(state.glossaryUnlocks),
      universe: state.multiverse?.currentUniverseId, reincarnations: state.multiverse?.totalReincarnations,
      universeEffects: state.multiverse?.resolvedEffects },
    tools: { disabledSkills: state.disabledSkills, activeTools: state.activeTools, victoryLapActive: state.victoryLapActive,
      preciseEraserUnlocked: state.preciseEraserUnlocked, rewardBoosterUnlocked: state.rewardBoosterUnlocked,
      meditation: state.activeMeditationBuffs, speedupSeconds: state.activeBattleSpeedupRemainingSeconds,
      autoRetryActive: state.autoRetryActive, autoChallengeActive: state.autoChallengeActive,
      seppuku: state.seppukuConfig },
    board: { sketches: sketchIds(state.availableSketches), erased: sortedSketchIds(state.erasedSketchIds),
      hidden: sortedSketchIds(state.hiddenSketches), retired: sortedSketchIds(state.multiverse?.retiredSketchIds),
      boosted: sortedSketchIds(state.boostedSketchIds), guaranteed: state.guaranteedSketchSelections,
      removalSeed: state.sketchRemovalSeed },
  });
  const a = sections(left), b = sections(right);
  return Object.keys(a).flatMap(section => [...new Set([...Object.keys(a[section] ?? {}), ...Object.keys(b[section] ?? {})])].sort()
    .flatMap(key => {
      const before = a[section]?.[key] ?? null, after = b[section]?.[key] ?? null;
      return isDeepStrictEqual(before, after) ? [] : [{ section, key, before, after }];
    }));
}

function sortedSketchIds(value) {
  return sketchIds(value)?.slice().sort();
}

export function compareSnapshots({ left, right, sketches, dataMetadata, targetId, trials = 128, seed = "snapshot-comparison", maxSeconds = 300 }) {
  const changes = snapshotDifferences(left, right);
  if (!targetId) return { changes };
  if (!Object.hasOwn(sketches, targetId) || !sketches[targetId]?.stats) throw requestError("Choose a target from the snapshots' catalog.");
  if (isSteamSave(left) !== isSteamSave(right)) throw requestError("Choose two snapshots of the same edition to compare fight odds.");
  const results = [left, right].map(save => {
    if (isSteamSave(save)) {
      let forecast;
      try { forecast = createSteamFightForecast({ save, sketches, dataMetadata, targetId, trials, seed, maxSeconds }); }
      catch (error) { throw requestError(error.message); }
      const winRate = forecast.probabilities.win;
      return { wins: Math.round(winRate * trials), trials, winRate, interval: confidenceInterval95(winRate, trials),
        medianSeconds: forecast.duration.medianSeconds, warnings: forecast.warnings };
    }
    const result = runMonteCarlo({ player: getStatsBySource(save.state, "auto"), enemy: enemyFromSketch(sketches[targetId], targetId),
      assumptions: combatAssumptionsFromSave(save), seed, trials, maxSeconds });
    return { wins: result.wins, trials, winRate: result.winRate, interval: confidenceInterval95(result.winRate, trials), medianSeconds: result.medianSeconds };
  });
  return { changes, targetId, results, model: ANALYSIS_MODEL_VERSION, catalog: dataMetadata?.buildId ?? dataMetadata?.gameVersion, seed, maxSeconds };
}

function parseObservations(text, filename) {
  const extension = typeof filename === "string" ? path.extname(filename).toLowerCase() : "";
  const csv = () => parseObservationCsv(text);
  if (extension === ".csv") return csv();
  if ([".jsonl", ".ndjson"].includes(extension)) return parseCombatLogImport(text, { jsonl: true });
  if (extension === ".json" || /^[\s\uFEFF]*[[{]/.test(text)) return parseCombatLogImport(text);
  // A malformed first line can still be followed by usable JSONL objects.
  const records = parseCombatLogImport(text, { jsonl: true });
  if (records.logs.length || records.diagnostics.issues.some(issue => issue.code === "invalid_combat_log_record")) return records;
  return csv();
}

function combatConditions(log) {
  if (!log) return {};
  const immunities = items => Array.isArray(items) ? [...new Set(items)].sort() : null;
  return {
    playerStats: log.playerStats ?? {}, targetStats: log.targetStats ?? {},
    playerImmunities: immunities(log.playerImmunities), playerVulnerability: log.playerVulnerability,
    targetImmunities: immunities(log.immunities), targetVulnerability: log.vulnerability,
    combatAssumptions: log.combatAssumptions ?? null,
  };
}

function observationExclusion(entry, log) {
  return calibrationObservationContext(log).exclusion
    ?? (!(log.targetStats?.maxHp > 0) || !(log.targetStats?.attack >= 0) || !(log.targetStats?.attackSpeed > 0)
      ? "calibration_target_stats_incomplete" : null)
    ?? (!entry.build ? "profile_build_missing" : null)
    ?? (!entry.model || !Number.isFinite(entry.winRate) ? "profile_forecast_missing" : null)
    ?? (!(entry.maxSeconds > 0) || entry.seconds == null || (entry.outcome === "timeout" && entry.seconds < entry.maxSeconds)
      ? "profile_timing_incomplete" : null);
}

function sourceDifferences(before, after, beforeLog, afterLog) {
  const compare = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(key => !isDeepStrictEqual(a[key] ?? null, b[key] ?? null));
  const recordedConditions = before.conditions ?? combatConditions(beforeLog);
  return [
    ...compare(before, after).filter(key => key !== "conditions" && key !== "exclusion"),
    ...compare(recordedConditions, after.conditions),
    ...compare({ damageBreakdown: beforeLog?.damageBreakdown }, { damageBreakdown: afterLog.damageBreakdown }),
  ];
}

export function importObservations(root, { text, snapshotId, filename }) {
  if (typeof text !== "string" || !text.trim()) throw requestError("Choose observations to import.");
  if (snapshotId) readSnapshot(root, snapshotId);
  const { logs, diagnostics } = parseObservations(text, filename);
  const issues = [...diagnostics.issues];
  const occurrences = new Map();
  let created = 0, duplicates = 0;
  logs.forEach(log => {
    const position = { [["jsonl", "csv"].includes(diagnostics.format) ? "line" : "record"]: log.index + 1 };
    if (!log.targetId || log.outcome === "unknown" || log.outcomeConflict || log.durationInvalid) {
      issues.push({ ...position, code: "invalid_outcome_target_or_duration" }); return;
    }
    if (log.playerStatsInvalid || log.targetStatsInvalid) {
      issues.push({ ...position, code: "invalid_combat_stats" }); return;
    }
    const raw = log.raw;
    const probability = raw.forecastWinRate;
    const winRate = probability == null || probability === "" ? null
      : ["string","number"].includes(typeof probability) && String(probability).trim() ? Number(probability) : NaN;
    if (winRate !== null && (!Number.isFinite(winRate) || winRate < 0 || winRate > 1)) {
      issues.push({ ...position, code: "invalid_forecast_probability" }); return;
    }
    const horizon = raw.maxSeconds == null || raw.maxSeconds === "" ? null
      : ["string","number"].includes(typeof raw.maxSeconds) ? Number(raw.maxSeconds) : NaN;
    if ((horizon !== null && (!Number.isFinite(horizon) || horizon <= 0))
        || (raw.setupId != null && typeof raw.setupId !== "string")
        || (raw.modelVersion != null && !["string","number"].includes(typeof raw.modelVersion))) {
      issues.push({ ...position, code: "invalid_setup_model_or_horizon" }); return;
    }
    const conditions = combatConditions(log);
    const setup = raw.setupId || snapshotId || null;
    const entry = { targetId: log.targetId, build: log.buildId, patch: log.patchVersion, schema: log.saveVersion,
      setup: setup || null, model: raw.modelVersion == null ? null : String(raw.modelVersion), outcome: log.outcome, seconds: Number.isFinite(log.seconds) ? log.seconds : null,
      winRate, encounterId: log.encounterId, snapshotId: snapshotId || null, reason: log.reason, note: raw.note ?? null,
      maxSeconds: horizon, conditions };
    // Keep the content-based ID stable for old imports without an encounter ID.
    const oldSetup = setup || (log.playerStats && Object.keys(log.playerStats).length && log.combatAssumptions
      ? hash(serializeSave({ playerStats: log.playerStats, combatAssumptions: log.combatAssumptions }).json) : null);
    const { conditions: _, ...originalEntry } = entry;
    const canonical = serializeSave({ entry: { ...originalEntry, setup: oldSetup }, raw }).json;
    const occurrence = (occurrences.get(canonical) ?? 0) + 1;
    occurrences.set(canonical, occurrence);
    const id = hash(log.encounterId ? "encounter:" + log.encounterId : canonical + ":" + occurrence);
    entry.exclusion = observationExclusion(entry, log);
    if (publish(root, "observations", id, { "entry.json": entry, "source.json": raw })) created++;
    else {
      if (!log.encounterId) {
        duplicates++;
        return;
      }
      const location = path.join(root, "observations", id);
      try {
        const old = readJson(path.join(location, "entry.json"));
        const oldLog = normalizeCombatLogEntry(readJson(path.join(location, "source.json")));
        // Historical automatic IDs summarized only the player and assumptions.
        if (!Object.hasOwn(old, "conditions") && !oldLog?.raw.setupId && !old.snapshotId) old.setup = null;
        const differences = sourceDifferences(old, entry, oldLog, log);
        if (!differences.length) duplicates++;
        else issues.push({ ...position, code: "conflicting_encounter_id", differences });
      } catch {
        issues.push({ ...position, code: "unreadable_encounter" });
      }
    }
  });
  issues.sort((a, b) => (a.line ?? a.record) - (b.line ?? b.record));
  return { created, duplicates, issues };
}

export function libraryOverview(root) {
  const warnings = [];
  const snapshots = readEntries(root, "snapshots", warnings);
  const observations = readEntries(root, "observations", warnings);
  return { ...summarizeProfiles(observations), snapshots: snapshotTimeline(snapshots, warnings), warnings };
}

async function entryDirectoryStamp(dir) {
  try {
    const stat = await fs.promises.stat(dir, { bigint: true });
    return `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

async function updateEntryIndex(dir, kind, index) {
  let stamp = await entryDirectoryStamp(dir);
  const recheck = performance.now() - index.checkedAt >= INDEX_RECHECK_MS;
  while (stamp !== index.stamp || recheck) {
    let names = [];
    if (stamp !== null) {
      try { names = await fs.promises.readdir(dir); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const ids = new Set(names.filter(isId));
    for (const id of index.entries.keys()) if (!ids.has(id)) index.entries.delete(id);
    // Entries are immutable after publish. Occasional rechecks also surface edits
    // and repairs made directly on disk outside the library.
    const missing = [...ids].filter(id => recheck || !index.entries.has(id));
    for (let start = 0; start < missing.length; start += 32) {
      await Promise.all(missing.slice(start, start + 32).map(async id => {
        const location = path.join(dir, id);
        try {
          let entry = validEntry(await readJsonAsync(path.join(location, "entry.json")), kind, id);
          if (kind === "observations") {
            if (!Object.hasOwn(entry, "exclusion")) updateLegacyObservation(entry, await readJsonAsync(path.join(location, "source.json")));
            entry.id = id;
          } else {
            try { entry = { ...entry, ...annotationFields(await readJsonAsync(path.join(location, "annotation.json"))) }; }
            catch (error) {
              if (error.code !== "ENOENT") entry.annotationWarning = "Decision notes for " + entry.name + " could not be read.";
            }
          }
          index.entries.set(id, { entry });
        } catch {
          index.entries.set(id, { warning: "Unreadable " + kind + " entry " + id });
        }
      }));
    }
    index.stamp = stamp;
    index.checkedAt = performance.now();
    delete index.items;
    stamp = await entryDirectoryStamp(dir);
    // Reconcile captures or deletions that occurred during the async read.
    if (stamp === index.stamp) break;
  }
}

async function indexedEntries(root, kind) {
  const dir = path.resolve(root, kind);
  const index = entryIndexes.get(dir) ?? { entries: new Map(), checkedAt: performance.now() };
  entryIndexes.delete(dir);
  entryIndexes.set(dir, index);
  if (entryIndexes.size > 8) entryIndexes.delete(entryIndexes.keys().next().value);
  index.pending ??= updateEntryIndex(dir, kind, index).finally(() => { delete index.pending; });
  await index.pending;
  return index.items ??= [...index.entries.values()];
}

const indexedWarnings = items => items.flatMap(item => item.warning ? [item.warning] : []);
const indexedValues = items => items.flatMap(item => item.entry ? [item.entry] : []);

async function indexedTimeline(root) {
  const items = await indexedEntries(root, "snapshots");
  if (!timelinesByIndex.has(items)) {
    const warnings = indexedWarnings(items);
    timelinesByIndex.set(items, { snapshots: snapshotTimeline(indexedValues(items), warnings), warnings });
  }
  return timelinesByIndex.get(items);
}

async function indexedProfiles(root) {
  const items = await indexedEntries(root, "observations");
  if (!profilesByIndex.has(items)) {
    profilesByIndex.set(items, { ...summarizeProfiles(indexedValues(items)), warnings: indexedWarnings(items) });
  }
  return profilesByIndex.get(items);
}

function chronologicalAt(entry) {
  const savedAt = typeof entry.savedAt === "number" || typeof entry.savedAt === "string" ? new Date(entry.savedAt).getTime() : NaN;
  return Number.isFinite(savedAt) ? savedAt : Date.parse(entry.importedAt);
}

function snapshotTimeline(snapshotEntries, warnings) {
  return snapshotEntries.map(entry => {
    if (entry.versionWarning) warnings.push(entry.name + " · " + entry.versionWarning);
    if (entry.annotationWarning) warnings.push(entry.annotationWarning);
    return { ...entry, chronologicalAt: chronologicalAt(entry) };
  }).sort((a, b) => a.chronologicalAt - b.chronologicalAt || a.importedAt.localeCompare(b.importedAt) || a.id.localeCompare(b.id));
}

function paginate(entries, requested, size = 25) {
  const page = Number(requested ?? 1);
  if (!Number.isSafeInteger(page) || page < 1) throw requestError("Choose a valid page.");
  const pages = Math.max(1, Math.ceil(entries.length / size));
  const current = Math.min(page, pages);
  return { entries: entries.slice((current - 1) * size, current * size), page: current, pages, total: entries.length };
}

function matchesGroup(snapshot, group) {
  return !group || snapshot.group?.toLowerCase().includes(group);
}

async function checkSnapshots(root, snapshots, warnings) {
  const integrityWarnings = await Promise.all(snapshots.map(async snapshot => {
    try { verifiedSnapshot(await fs.promises.readFile(path.join(root, "snapshots", snapshot.id, "save.json"), "utf8"), snapshot.id); }
    catch {
      return "Unreadable snapshot " + snapshot.name + " (" + snapshot.id.slice(0, 8) + "). Import its original save again to recover it.";
    }
    return null;
  }));
  warnings.push(...integrityWarnings.filter(Boolean));
}

export async function indexedLibraryOverview(root, options) {
  const [timeline, observed] = await Promise.all([indexedTimeline(root), indexedProfiles(root)]);
  const { snapshots } = timeline;
  const { warnings: observationWarnings, excluded, ...profiles } = observed;
  const warnings = [...timeline.warnings, ...observationWarnings];
  if (!options) {
    for (let start = 0; start < snapshots.length; start += 32) await checkSnapshots(root, snapshots.slice(start, start + 32), warnings);
    return { snapshots, excluded, ...profiles, warnings };
  }
  const group = label(options.group).toLowerCase();
  const matches = group ? snapshots.filter(snapshot => matchesGroup(snapshot, group)) : snapshots;
  const { entries, ...history } = paginate(matches, options.page);
  const endpoints = matches.length > 1 ? [matches[0], matches.at(-1)] : matches;
  const checked = [...new Set([...entries, ...endpoints])];
  await checkSnapshots(root, checked, warnings);
  const forList = ({ metrics: _metrics, ...rest }) => rest;
  return { ...profiles, snapshots: entries.map(forList), endpoints: endpoints.map(forList), history, warnings };
}

export async function libraryTrend(root, { metric, group, page }) {
  const timeline = await indexedTimeline(root);
  const groupQuery = label(group).toLowerCase();
  let trends = timeline.trends?.get(groupQuery);
  if (!trends) {
    const matches = groupQuery ? timeline.snapshots.filter(snapshot => matchesGroup(snapshot, groupQuery)) : timeline.snapshots;
    const metrics = new Set(["Quintessence"]);
    for (const snapshot of matches) {
      for (const key of Object.keys(snapshot.metrics ?? {})) metrics.add(key);
    }
    trends = { matches, metrics: [...metrics], recent: new Map() };
    timeline.trends ??= new Map();
    if (timeline.trends.size >= 8) timeline.trends.delete(timeline.trends.keys().next().value);
    timeline.trends.set(groupQuery, trends);
  }
  const requested = label(metric, 180);
  const selected = trends.metrics.includes(requested) ? requested : "Quintessence";
  let points = trends.recent.get(selected);
  if (!points) {
    points = trends.matches.flatMap(snapshot => {
      const value = selected === "Quintessence" ? snapshot.q : snapshot.metrics?.[selected];
      return value == null ? [] : [{ name: snapshot.name, chronologicalAt: snapshot.chronologicalAt, value }];
    });
    if (trends.recent.size >= 4) trends.recent.delete(trends.recent.keys().next().value);
    trends.recent.set(selected, points);
  }
  return { metric: selected, metrics: trends.metrics, ...paginate(points, page) };
}

export async function libraryExclusions(root, page) {
  return paginate((await indexedProfiles(root)).excluded, page);
}

export function readObservation(root, id) {
  if (!isId(id)) throw requestError("Choose an imported observation.");
  const location = path.join(root, "observations", id);
  try {
    const entry = validEntry(readJson(path.join(location, "entry.json")), "observations", id);
    const source = readJson(path.join(location, "source.json"));
    if (!Object.hasOwn(entry, "exclusion")) updateLegacyObservation(entry, source);
    return { id, entry, source };
  } catch { throw requestError("The chosen observation is missing or unreadable.", 404); }
}

function summarizeProfiles(observations) {
  const groups = new Map();
  const excluded = [];
  for (const o of observations) {
    if (o.exclusion) {
      excluded.push({ id: o.id, targetId: o.targetId, build: o.build, patch: o.patch, exclusion: o.exclusion });
      continue;
    }
    const conditionsId = hash(serializeSave(o.conditions).json);
    const key = JSON.stringify([o.build, o.patch, o.schema, o.targetId, o.setup ?? null, o.snapshotId, conditionsId, o.model, o.maxSeconds]);
    if (!groups.has(key)) groups.set(key, { targetId: o.targetId, build: o.build, patch: o.patch, schema: o.schema, setup: o.setup, conditionsId, model: o.model,
      maxSeconds: o.maxSeconds, count: 0, wins: 0, expectedWins: 0, times: [] });
    const g = groups.get(key);
    g.count++; g.expectedWins += o.winRate;
    if (o.outcome === "win" && o.seconds < o.maxSeconds) g.wins++;
    if (o.outcome !== "timeout" && o.seconds < o.maxSeconds) g.times.push(o.seconds);
  }
  const median = values => (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
  const profiles = [...groups.values()].map(({ times, ...g }) => {
    times.sort((a,b) => a-b);
    const center = median(times);
    const mad = median(times.map(t => Math.abs(t-center)).sort((a,b) => a-b));
    const interval = confidenceInterval95(g.wins / g.count, g.count), expected = g.expectedWins / g.count;
    return { ...g, interval, expected, review: expected < interval.lower || expected > interval.upper,
      additionalForTenPoints: Math.max(0, 97 - g.count),
      unusualDurations: times.length >= 5 && mad > 0 ? times.filter(t => Math.abs(t-center) > 3 * 1.4826 * mad).length : null };
  });
  return { observations: observations.length, ungrouped: excluded.length, profiles, excluded };
}
