import fs from "node:fs";
import path from "node:path";
import { writeJsonFileAtomic } from "./atomic-file.js";
import { decodeSaveText } from "./save.js";
import { serializeSave } from "./web-core.js";

export function verifiedSnapshot(text, id) {
  const stored = JSON.parse(text);
  if (serializeSave(stored).saveHash !== id) throw new Error("Snapshot content does not match its saved identity.");
  return decodeSaveText(text);
}

export function replaceLibraryFile(dir, file, value) {
  writeJsonFileAtomic(path.join(dir, file), value);
}

export function preserveSnapshotFiles(dir, files) {
  const backup = fs.mkdtempSync(path.join(dir, ".recovery-"));
  for (const file of files) {
    try { fs.copyFileSync(path.join(dir, file), path.join(backup, file)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}
