// @ts-check
// Keeps the settings of the followed slot between starts, and changes only their goal.
import fs from "node:fs";
import path from "node:path";
import { requestError } from "./web-request-limits.js";

/**
 * The saved settings, or null when there are none that still work.
 * @param {string} file @param {(settings: any) => void} validate Throws on settings that cannot be used.
 * @returns {Record<string, any> | null}
 */
export function readSlotSettings(file, validate) {
  try {
    const settings = JSON.parse(fs.readFileSync(file, "utf8"));
    validate(settings);
    return settings;
  } catch {
    return null;
  }
}

/** @param {string} file @param {Record<string, any>} settings */
export function writeSlotSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(settings));
  fs.renameSync(`${file}.tmp`, file);
}

/**
 * The same settings with another goal. Only a goal to beat a sketch names one. The others follow the board.
 * @param {Record<string, any>} settings @param {{ goal?: unknown, targetId?: unknown }} wanted @param {Record<string, any>} sketches
 */
export function withGoal({ autoTarget, ...settings }, { goal, targetId }, sketches) {
  if (goal === "target") {
    if (typeof targetId !== "string" || !Object.hasOwn(sketches, targetId)) throw requestError("Choose a sketch from the catalog.");
    return { ...settings, nextMoveGoal: goal, targetId };
  }
  if (goal !== "board" && goal !== "pending_q") throw requestError("Choose the board, a sketch or Quintessence as the goal.");
  return { ...settings, nextMoveGoal: goal, autoTarget: true };
}
