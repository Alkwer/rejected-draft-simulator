import fs from "node:fs";
import { findGameArchive, findSteamInstall, withAsarFile } from "./steam-install.js";

const SKETCH_DIR = "dist/assets/sketches";
// The game names two drawings differently from their catalog entries.
const FILE_NAMES = { chunknorris: "chunkynorris", edinkson: "inkson" };

const artKey = (name) => {
  const key = String(name).toLowerCase().replace(/[^a-z0-9]/g, "");
  return Object.hasOwn(FILE_NAMES, key) ? FILE_NAMES[key] : key;
};

/**
 * Reads the first drawing of each sketch from the player's own Steam install.
 * The drawings belong to the game, so they stay in memory and are never copied into this project.
 */
export function createSketchArt({ steamDir, findInstall = findSteamInstall } = {}) {
  let archive = null;
  let version = null;
  let drawings = new Map();

  function load() {
    try {
      if (!archive || !fs.existsSync(archive)) {
        const install = findInstall({ steamDir });
        archive = install && findGameArchive(install.dir);
      }
      if (!archive) throw new Error("No Steam install found.");
      const { mtimeMs, size } = fs.statSync(archive);
      const current = `${archive}:${mtimeMs}:${size}`;
      if (current === version) return;
      const next = new Map();
      withAsarFile(archive, (read, list) => {
        for (const file of list(SKETCH_DIR)) {
          // Sketches with evolving art are numbered from 0. The rest have a single file without a number.
          const [, name, stage = "0"] = /^(.+?)(?:_(\d+))?\.jpg$/.exec(file) ?? [];
          if (name && stage === "0") next.set(artKey(name), read(`${SKETCH_DIR}/${file}`, null));
        }
      });
      drawings = next;
      version = current;
    } catch {
      // Drawings are decoration. Without a readable install the page shows blank cards.
      archive = version = null;
      drawings = new Map();
    }
  }

  return {
    /** Checks the install again, so a game update brings its new drawings on the next page load. */
    available(ids) {
      load();
      return [...new Set(ids)].filter((id) => drawings.has(artKey(id)));
    },
    read(id) {
      if (!version) load();
      return drawings.get(artKey(id)) ?? null;
    },
  };
}
