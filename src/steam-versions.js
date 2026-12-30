// @ts-check
// Game versions whose synthesis and softcap rules this simulator reproduces.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./data-dir.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";

// Synthesis, milestone thresholds and softcap rules checked against Steam builds 26933131 and 27080706.
// Builds 27189221 (v0.9781) and 27222381 (v0.9782) matched the projected pending Q rate across consecutive native autosaves.
const BUNDLED = new Set(["0.9773", "0.978", "0.9781", "0.9782"]);
// A newer version counts once the engine parity check has matched its production on this computer.
export const VERIFIED_GAME_PATH = path.resolve(process.env.REJECTED_DRAFT_VERIFIED_GAME || path.join(DATA_DIR, "verified-game.json"));
const REREAD_MS = 1000;
/** @type {Set<string>} */
const trusted = new Set();
/** @type {{ at: number, version: string | null }} */
let local = { at: -Infinity, version: null };

/** @param {unknown} version */
const normalize = version => String(version ?? "").replace(/^v/i, "").replace(/\.0$/, "");

/** Saves and catalogs may write the same version with or without the v prefix. @param {unknown} a @param {unknown} b */
export const sameGameVersion = (a, b) => normalize(a) === normalize(b);

/** The version checked on this computer, if this model checked it. @param {string} [file] */
export function readVerifiedGame(file = VERIFIED_GAME_PATH) {
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    return record?.modelVersion === ANALYSIS_MODEL_VERSION && typeof record.gameVersion === "string" ? normalize(record.gameVersion) : null;
  } catch { return null; } // No check yet, or an unreadable record. Both leave the version unverified.
}

/** @param {{ gameVersion: string, buildId?: string | null, rendererBuildId?: string | null, scenarios: number }} game @param {string} [file] */
export function recordVerifiedGame(game, file = VERIFIED_GAME_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staging = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(staging, JSON.stringify({ ...game, modelVersion: ANALYSIS_MODEL_VERSION, checkedAt: new Date().toISOString() }, null, 2) + "\n");
  fs.renameSync(staging, file);
  local = { at: -Infinity, version: null };
}

/** Let this process forecast a version that is still being checked. @param {unknown} version */
export function trustSteamVersion(version) {
  trusted.add(normalize(version));
}

/** @param {unknown} version */
export function isVerifiedSteamVersion(version) {
  const name = normalize(version);
  if (!name) return false;
  if (BUNDLED.has(name) || trusted.has(name)) return true;
  // Forecasts ask thousands of times, so read the record at most once a second.
  const now = performance.now();
  if (now - local.at > REREAD_MS) local = { at: now, version: readVerifiedGame() };
  return local.version === name;
}
