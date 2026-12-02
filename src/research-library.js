import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { historicalCombatAssumptions, normalizeCombatLogEntry, parseCombatLogImport } from "./calibration.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { runMonteCarlo } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { createSteamFightForecast } from "./steam-fight-forecast.js";
import { getStatsBySource, steamSaveGameVersion, validateDataCompatibility } from "./save-analysis.js";
import { decodeSaveText, isSteamSave, sketchIds } from "./save.js";
import { serializeSave } from "./web-core.js";
import { requestError } from "./web-request-limits.js";
import { confidenceInterval95 } from "./combat/math.js";

export const DEFAULT_LIBRARY = fileURLToPath(new URL("../.local/research-library", import.meta.url));
const hash = text => createHash("sha256").update(text).digest("hex");
const isId = id => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonAsync = async file => JSON.parse(await fs.promises.readFile(file, "utf8"));
const entryIndexes = new Map();
const INDEX_RECHECK_MS = 60_000;

function publish(root, kind, id, files) {
  const parent = path.join(root, kind);
  fs.mkdirSync(parent, { recursive: true });
  const dir = path.join(parent, id);
  if (fs.existsSync(dir)) return false;
  const temp = fs.mkdtempSync(path.join(parent, ".writing-"));
  try {
    for (const [file, value] of Object.entries(files)) fs.writeFileSync(path.join(temp, file), JSON.stringify(value));
    try { fs.renameSync(temp, dir); }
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

function addLegacyConditions(entry, raw) {
  const log = normalizeCombatLogEntry(raw);
  entry.conditions = combatConditions(log);
  if (!raw?.setupId && !entry.snapshotId) entry.setup = null;
}

function readEntries(root, kind, warnings) {
  const dir = path.join(root, kind);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(isId).flatMap(id => {
    try {
      const location = path.join(dir, id);
      const entry = validEntry(readJson(path.join(location, "entry.json")), kind, id);
      if (kind === "observations" && !Object.hasOwn(entry, "conditions")) {
        addLegacyConditions(entry, readJson(path.join(location, "source.json")));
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

export function storeSnapshot(root, { name, tags, note, decision, saveText }) {
  if (typeof saveText !== "string") throw requestError("Choose a save export.");
  let save;
  try { save = decodeSaveText(saveText); } catch (error) { throw requestError(error.message); }
  const { saveHash: id } = serializeSave(save);
  const state = save.state;
  const steam = isSteamSave(save);
  const gameVersion = steam ? steamSaveGameVersion(save) : save.meta?.gameVersion ?? null;
  const versionWarning = steam ? validateDataCompatibility({ save }).find(warning => warning.code === "conflicting_save_version")?.message : null;
  const metadata = { id, name: label(name) || "Snapshot", tags: label(tags), note: label(note, 1000),
    decision: label(decision, 500), importedAt: new Date().toISOString(), savedAt: save.meta?.savedAt ?? state.lastSaveTime ?? null,
    gameVersion, ...(versionWarning && { versionWarning }), schema: save.version ?? null, edition: steam ? "steam" : "web",
    metrics: { ...Object.fromEntries(Object.entries(getStatsBySource(state,"auto")).map(([k,v])=>["Stat · "+k,v])),
      ...Object.fromEntries(Object.entries(state.currencies ?? {}).map(([k,v])=>["Currency · "+k,v])) },
    redraw: state.redrawCount ?? null, q: state.currencies?.Quintessence ?? state.quintessence ?? null };
  return { id, created: publish(root, "snapshots", id, { "entry.json": metadata, "save.json": save }) };
}

export function readSnapshot(root, id) {
  if (!isId(id)) throw requestError("Choose a saved snapshot.");
  try { return JSON.parse(fs.readFileSync(path.join(root, "snapshots", id, "save.json"), "utf8")); }
  catch (error) { throw requestError("The chosen snapshot is missing or unreadable.", error.code === "ENOENT" ? 404 : 422); }
}

export function snapshotDifferences(left, right) {
  const sections = ({ state }) => ({
    stats: getStatsBySource(state, "auto"), currencies: state.currencies,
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

// RFC-style quoted cells preserve embedded commas, quotes and line breaks.
function csvRecords(text) {
  const rows = [];
  let row = [], cell = "", quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === "," || ch === "\n" || ch === "\r") {
      row.push(cell); cell = ""; closed = false;
      if (ch !== ",") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (closed || ch === '"') throw requestError("Invalid quoted CSV cell.");
    else cell += ch;
  }
  if (quoted) throw requestError("Unclosed CSV quote.");
  row.push(cell);
  if (row.some(Boolean)) rows.push(row);
  const headings = rows.shift()?.map(x => x.trim());
  if (!headings?.includes("targetId") || !headings.includes("outcome") || new Set(headings).size !== headings.length) {
    throw requestError("CSV needs unique headings including targetId and outcome.");
  }
  return rows.map((cells, i) => {
    if (cells.length !== headings.length) throw requestError("Unexpected column count in CSV record " + (i + 2));
    return Object.fromEntries(headings.map((key, j) => {
      const value = cells[j];
      if (!value || !structuredObservationFields.has(key)) return [key, value];
      try { return [key, JSON.parse(value)]; }
      catch { return [key, value]; }
    }));
  });
}

const structuredObservationFields = new Set(["playerStats", "targetStats", "combatAssumptions",
  "playerImmunities", "playerVulnerability", "immunities", "vulnerability"]);

function parseObservations(text, filename) {
  const extension = typeof filename === "string" ? path.extname(filename).toLowerCase() : "";
  const csv = () => parseCombatLogImport(JSON.stringify(csvRecords(text.trim())));
  if (extension === ".csv") return csv();
  if ([".jsonl", ".ndjson"].includes(extension)) return parseCombatLogImport(text, { jsonl: true });
  if (extension === ".json" || /^[\s\uFEFF]*[\[{]/.test(text)) return parseCombatLogImport(text);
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

function completeConditions(conditions) {
  return conditions && [conditions.playerStats, conditions.targetStats].every(stats =>
    Number.isFinite(stats?.maxHp) && stats.maxHp > 0
    && Number.isFinite(stats.attack) && stats.attack >= 0
    && Number.isFinite(stats.attackSpeed) && stats.attackSpeed > 0)
    && Boolean(historicalCombatAssumptions(conditions.combatAssumptions));
}

function sourceDifferences(before, after, beforeLog, afterLog) {
  const { conditions: beforeConditions, ...beforeEntry } = before;
  const { conditions: afterConditions, ...afterEntry } = after;
  const compare = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(key => !isDeepStrictEqual(a[key] ?? null, b[key] ?? null));
  const recordedConditions = beforeConditions ?? combatConditions(beforeLog);
  return [
    ...compare(beforeEntry, afterEntry),
    ...Object.keys(afterConditions).filter(key => !isDeepStrictEqual(recordedConditions[key], afterConditions[key])),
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
    const position = { [diagnostics.format === "jsonl" ? "line" : "record"]: log.index + 1 };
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
  return summarizeLibrary(snapshots, observations, warnings);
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
          const entry = validEntry(await readJsonAsync(path.join(location, "entry.json")), kind, id);
          if (kind === "observations" && !Object.hasOwn(entry, "conditions")) {
            addLegacyConditions(entry, await readJsonAsync(path.join(location, "source.json")));
          }
          index.entries.set(id, { entry });
        } catch {
          index.entries.set(id, { warning: "Unreadable " + kind + " entry " + id });
        }
      }));
    }
    index.stamp = stamp;
    index.checkedAt = performance.now();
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
  return [...index.entries.values()];
}

export async function indexedLibraryOverview(root) {
  const [snapshotItems, observationItems] = await Promise.all(["snapshots", "observations"].map(kind => indexedEntries(root, kind)));
  const entries = items => items.flatMap(item => item.entry ? [item.entry] : []);
  const warnings = [...snapshotItems, ...observationItems].flatMap(item => item.warning ? [item.warning] : []);
  return summarizeLibrary(entries(snapshotItems), entries(observationItems), warnings);
}

function summarizeLibrary(snapshotEntries, observations, warnings) {
  const snapshots = snapshotEntries.map(entry => {
    if (entry.versionWarning) warnings.push(entry.name + " · " + entry.versionWarning);
    const savedAt = typeof entry.savedAt === "number" || typeof entry.savedAt === "string" ? new Date(entry.savedAt).getTime() : NaN;
    return { ...entry, chronologicalAt: Number.isFinite(savedAt) ? savedAt : Date.parse(entry.importedAt) };
  }).sort((a, b) => a.chronologicalAt - b.chronologicalAt || a.importedAt.localeCompare(b.importedAt));
  const groups = new Map();
  let ungrouped = 0;
  for (const o of observations) {
    if (!o.build || !completeConditions(o.conditions) || !o.model || !Number.isFinite(o.winRate) || !(o.maxSeconds > 0) || o.seconds == null
        || (o.outcome === "timeout" && o.seconds < o.maxSeconds)) { ungrouped++; continue; }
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
  return { snapshots, observations: observations.length, ungrouped, profiles, warnings };
}
