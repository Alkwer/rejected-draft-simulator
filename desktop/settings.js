// @ts-check
import fs from "node:fs";
import path from "node:path";

export const OPACITIES = [1, 0.85, 0.7, 0.55];
export const MIN_WIDTH = 240;
const MAX_WIDTH = 900;
const MARGIN = 16;

/** @typedef {{ x: number, y: number, width: number, height: number }} Area */
/** @typedef {{ x: number | null, y: number | null, width: number, opacity: number, clickThrough: boolean, introduced: boolean }} Settings */

/** Unknown or damaged values fall back to the defaults. @param {any} saved @returns {Settings} */
export function normalizeSettings(saved) {
  const { x, y, width, opacity, clickThrough, introduced } = saved ?? {};
  const placed = Number.isInteger(x) && Number.isInteger(y);
  return {
    x: placed ? x : null, y: placed ? y : null,
    width: Number.isInteger(width) ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)) : 340,
    opacity: OPACITIES.includes(opacity) ? opacity : 1,
    clickThrough: clickThrough === true, introduced: introduced === true,
  };
}

/** @param {string} file */
export function readSettings(file) {
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return normalizeSettings(null);
  }
}

/** @param {string} file @param {Settings} settings */
export function writeSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(settings));
  fs.renameSync(`${file}.tmp`, file);
}

/**
 * Where to put the window: its last place if that is still on a screen, otherwise the top right corner of the main one.
 * @param {Pick<Settings, "x" | "y" | "width">} settings @param {number} height @param {Area[]} screens The main screen comes first.
 */
export function placeWindow({ x, y, width }, height, screens) {
  const inside = (/** @type {Area} */ area) => x != null && y != null
    && x + width / 2 >= area.x && x + width / 2 < area.x + area.width && y >= area.y && y < area.y + area.height;
  if (x != null && y != null && screens.some(inside)) return { x, y, width, height };
  const [main] = screens;
  return { x: main.x + main.width - width - MARGIN, y: main.y + MARGIN, width, height };
}
