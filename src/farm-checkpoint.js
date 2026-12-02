import { validateSteamPlayerStats } from "../web/save-format.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { runMonteCarlo } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { freshFarmAssumptions } from "./long-farm-plan.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { validateDataCompatibility } from "./save-analysis.js";
import { steamFightSetup, validateSteamFightForecastInput } from "./steam-fight-forecast.js";

// Both sides use today's catalog and model, and the same opponent, trial seeds and horizon.
export function compareFarmCheckpoint({ checkpoint, currentSave, sketches, dataMetadata }) {
  const { settings, save } = checkpoint;
  function forecast(snapshot) {
    validateSteamFightForecastInput({ save: snapshot, ...settings, sketches, dataMetadata });
    const { player, assumptions } = steamFightSetup(snapshot, settings.targetId);
    const enemy = enemyFromSketch(sketches[settings.targetId], settings.targetId);
    const sample = runMonteCarlo({ ...settings, player, enemy,
      assumptions: settings.freshManual ? freshFarmAssumptions(snapshot.state, assumptions) : assumptions });
    return { player, winRate: sample.winRate, warnings: validateDataCompatibility({ save: snapshot, dataMetadata }) };
  }
  const before = forecast(save);
  const after = forecast(currentSave);
  const changes = [];
  for (const stat of new Set([...Object.keys(before.player), ...Object.keys(after.player)])) {
    const from = before.player[stat] ?? 0;
    const to = after.player[stat] ?? 0;
    if (Number.isFinite(from) && Number.isFinite(to) && from !== to) changes.push({ stat, from, to });
  }
  return { target: { id: settings.targetId, name: sketches[settings.targetId].name ?? settings.targetId }, before: before.winRate, after: after.winRate,
    trials: settings.trials, maxSeconds: settings.maxSeconds, modelVersion: ANALYSIS_MODEL_VERSION, changes,
    warnings: [...new Set([...before.warnings, ...after.warnings].map(warning => warning.message))] };
}

export function readFarmCheckpoint(file) {
  try {
    const bytes = fs.readFileSync(file);
    try {
      const checkpoint = JSON.parse(bytes.toString("utf8"));
      const settings = checkpoint?.settings;
      validateSteamPlayerStats(checkpoint?.save?.state?.playerStats);
      if (typeof checkpoint?.id === "string" && typeof checkpoint.slotName === "string" && checkpoint.slotName
          && typeof settings?.targetId === "string" && settings.targetId
          && typeof settings.seed === "string" && settings.seed && Number.isInteger(settings.trials) && settings.trials > 0
          && Number.isInteger(settings.maxSeconds) && settings.maxSeconds > 0 && Number.isFinite(Date.parse(checkpoint.pinnedAt))) return checkpoint;
    } catch {
      // Malformed JSON and invalid stats use the same backup-and-repin flow.
    }
    return { damaged: true, id: "damaged-" + createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function checkpointInfo(checkpoint) {
  if (!checkpoint || checkpoint.damaged) return checkpoint;
  const { id, pinnedAt, slotName, settings, targetName, projection, modelVersion } = checkpoint;
  return { id, pinnedAt, slotName, settings, targetName, projection, modelVersion };
}

export function writeFarmCheckpoint(file, data, previous) {
  const checkpoint = { ...data, id: randomUUID(), pinnedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + "." + checkpoint.id + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(checkpoint), { flag: "wx" });
    if (previous?.damaged) {
      const backup = file + "." + previous.id + "." + checkpoint.id + ".bak";
      fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return checkpointInfo(checkpoint);
}
