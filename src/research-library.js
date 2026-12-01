import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseCombatLogImport } from "./calibration.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { runMonteCarlo } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { createSteamFightForecast } from "./steam-fight-forecast.js";
import { getStatsBySource } from "./save-analysis.js";
import { decodeSaveText, isSteamSave, sketchIds } from "./save.js";
import { serializeSave } from "./web-core.js";
import { requestError } from "./web-request-limits.js";
import { confidenceInterval95 } from "./combat/math.js";

export const DEFAULT_LIBRARY = fileURLToPath(new URL("../.local/research-library", import.meta.url));
const hash = text => createHash("sha256").update(text).digest("hex");
const isId = id => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);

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

function readEntries(root, kind, warnings) {
  const dir = path.join(root, kind);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(isId).flatMap(id => {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, id, "entry.json"), "utf8"));
      if (!entry || (kind === "snapshots" ? entry.id !== id || typeof entry.importedAt !== "string"
        : typeof entry.targetId !== "string" || !["win","loss","timeout"].includes(entry.outcome))) throw new Error("Invalid entry");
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
  const metadata = { id, name: label(name) || "Snapshot", tags: label(tags), note: label(note, 1000),
    decision: label(decision, 500), importedAt: new Date().toISOString(), savedAt: save.meta?.savedAt ?? state.lastSaveTime ?? null,
    gameVersion: save.meta?.gameVersion ?? null, schema: save.version ?? null, edition: isSteamSave(save) ? "steam" : "web",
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
  const sections = save => ({ stats: getStatsBySource(save.state, "auto"), currencies: save.state.currencies,
    fundamentals: save.state.fundamentals, upgrades: save.state.shopLevels, victories: save.state.sketchVictories,
    runVictories: save.state.sketchRunVictories, board: { sketches: sketchIds(save.state.availableSketches) } });
  const a = sections(left), b = sections(right);
  return Object.keys(a).flatMap(section => [...new Set([...Object.keys(a[section] ?? {}), ...Object.keys(b[section] ?? {})])].sort()
    .flatMap(key => {
      const before = a[section]?.[key] ?? null, after = b[section]?.[key] ?? null;
      return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ section, key, before, after }];
    }));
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
    return Object.fromEntries(headings.map((key, j) => [key, cells[j]]));
  });
}

export function importObservations(root, { text, snapshotId }) {
  if (typeof text !== "string" || !text.trim()) throw requestError("Choose observations to import.");
  if (snapshotId) readSnapshot(root, snapshotId);
  const input = /^[\s\uFEFF]*[\[{]/.test(text) ? text : JSON.stringify(csvRecords(text.trim()));
  const { logs, diagnostics } = parseCombatLogImport(input);
  const issues = [...diagnostics.issues];
  const occurrences = new Map();
  let created = 0, duplicates = 0;
  logs.forEach((log, index) => {
    if (!log.targetId || log.outcome === "unknown" || log.outcomeConflict || log.durationInvalid) {
      issues.push({ record: index + 1, code: "invalid_outcome_target_or_duration" }); return;
    }
    if (log.playerStatsInvalid || log.targetStatsInvalid) {
      issues.push({ record: log.index + 1, code: "invalid_combat_stats" }); return;
    }
    const raw = log.raw;
    const probability = raw.forecastWinRate;
    const winRate = probability == null || probability === "" ? null
      : ["string","number"].includes(typeof probability) && String(probability).trim() ? Number(probability) : NaN;
    if (winRate !== null && (!Number.isFinite(winRate) || winRate < 0 || winRate > 1)) {
      issues.push({ record: index + 1, code: "invalid_forecast_probability" }); return;
    }
    const horizon = raw.maxSeconds == null || raw.maxSeconds === "" ? null
      : ["string","number"].includes(typeof raw.maxSeconds) ? Number(raw.maxSeconds) : NaN;
    if ((horizon !== null && (!Number.isFinite(horizon) || horizon <= 0))
        || (raw.setupId != null && typeof raw.setupId !== "string")
        || (raw.modelVersion != null && !["string","number"].includes(typeof raw.modelVersion))) {
      issues.push({ record: index + 1, code: "invalid_setup_model_or_horizon" }); return;
    }
    const setup = raw.setupId || snapshotId || (log.playerStats && Object.keys(log.playerStats).length && log.combatAssumptions
      ? hash(serializeSave({ playerStats: log.playerStats, combatAssumptions: log.combatAssumptions }).json) : null);
    const entry = { targetId: log.targetId, build: log.buildId, patch: log.patchVersion, schema: log.saveVersion,
      setup: setup || null, model: raw.modelVersion == null ? null : String(raw.modelVersion), outcome: log.outcome, seconds: Number.isFinite(log.seconds) ? log.seconds : null,
      winRate, encounterId: log.encounterId, snapshotId: snapshotId || null, reason: log.reason, note: raw.note ?? null,
      maxSeconds: horizon };
    const canonical = serializeSave({ entry, raw }).json;
    const occurrence = (occurrences.get(canonical) ?? 0) + 1;
    occurrences.set(canonical, occurrence);
    const id = hash(log.encounterId ? "encounter:" + log.encounterId : canonical + ":" + occurrence);
    if (publish(root, "observations", id, { "entry.json": entry, "source.json": raw })) created++;
    else {
      const old = JSON.parse(fs.readFileSync(path.join(root, "observations", id, "entry.json"), "utf8"));
      if (serializeSave(old).json === serializeSave(entry).json) duplicates++;
      else issues.push({ record: index + 1, code: "conflicting_encounter_id" });
    }
  });
  return { created, duplicates, issues };
}

export function libraryOverview(root) {
  const warnings = [];
  const snapshots = readEntries(root, "snapshots", warnings).sort((a,b) => a.importedAt.localeCompare(b.importedAt));
  const observations = readEntries(root, "observations", warnings);
  const groups = new Map();
  let ungrouped = 0;
  for (const o of observations) {
    if (!o.build || !o.setup || !o.model || o.winRate === null || !(o.maxSeconds > 0) || o.seconds == null
        || (o.outcome === "timeout" && o.seconds < o.maxSeconds)) { ungrouped++; continue; }
    const key = JSON.stringify([o.build, o.patch, o.schema, o.targetId, o.setup, o.model, o.maxSeconds]);
    if (!groups.has(key)) groups.set(key, { targetId: o.targetId, build: o.build, patch: o.patch, schema: o.schema, setup: o.setup, model: o.model,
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
