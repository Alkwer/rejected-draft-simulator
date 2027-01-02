// @ts-check
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAYS_MS = [15, 45, 120];
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

/**
 * Renames `src` to `dest`, retrying transient Windows file locks (`EPERM`/`EBUSY`/`EACCES`).
 * @param {string} src
 * @param {string} dest
 * @param {{ renameSync?: typeof fs.renameSync, sleepMs?: (ms: number) => void, stopIfDestinationExists?: boolean }} [options]
 */
export function renameFileWithRetry(src, dest, {
  renameSync = fs.renameSync,
  sleepMs = (ms) => { Atomics.wait(sleepBuffer, 0, 0, ms); },
  stopIfDestinationExists = false,
} = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(src, dest);
      return;
    } catch (/** @type {any} */ error) {
      if (stopIfDestinationExists && fs.existsSync(dest)) throw error;
      if (!RETRY_CODES.has(error?.code) || attempt >= RETRY_DELAYS_MS.length) throw error;
      sleepMs(RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * Atomically writes text to `file` via a unique sibling temp file, retrying
 * transient Windows rename locks (`EPERM`/`EBUSY`/`EACCES`) and always
 * removing the temp file on failure.
 * @param {string} file
 * @param {string} contents
 * @param {{ renameSync?: typeof fs.renameSync, rmSync?: typeof fs.rmSync, sleepMs?: (ms: number) => void }} [options]
 */
export function writeTextFileAtomic(file, contents, options = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const rmSync = options.rmSync ?? fs.rmSync;
  try {
    fs.writeFileSync(temporary, contents, { flag: "wx" });
    renameFileWithRetry(temporary, file, options);
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Ignore cleanup errors (e.g. EBUSY/EPERM on Windows) so the original error is not masked.
    }
  }
}

/**
 * Atomically writes a JSON value to `file`.
 * @param {string} file
 * @param {unknown} value
 * @param {{ indent?: number, trailingNewline?: boolean, renameSync?: typeof fs.renameSync, sleepMs?: (ms: number) => void }} [options]
 */
export function writeJsonFileAtomic(file, value, { indent, trailingNewline = false, ...options } = {}) {
  const json = JSON.stringify(value, null, indent) + (trailingNewline ? "\n" : "");
  writeTextFileAtomic(file, json, options);
}
