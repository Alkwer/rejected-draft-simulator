import fs from "node:fs";
import path from "node:path";
import { decodeSaveText } from "./save.js";
import { serializeSave } from "./web-core.js";

export function verifiedSnapshot(text, id) {
  const stored = JSON.parse(text);
  if (serializeSave(stored).saveHash !== id) throw new Error("Snapshot content does not match its saved identity.");
  return decodeSaveText(text);
}

export function replaceLibraryFile(dir, file, value) {
  const temp = fs.mkdtempSync(path.join(dir, ".writing-"));
  try {
    const staged = path.join(temp, file);
    fs.writeFileSync(staged, JSON.stringify(value));
    fs.renameSync(staged, path.join(dir, file));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function preserveSnapshotFiles(dir, files) {
  const backup = fs.mkdtempSync(path.join(dir, ".recovery-"));
  for (const file of files) {
    try { fs.copyFileSync(path.join(dir, file), path.join(backup, file)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}
