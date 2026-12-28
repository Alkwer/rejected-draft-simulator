// @ts-check
// Compare the installed game's Quintessence production with the forecast, in a separate process.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { forecastThreads } from "./farm-forecast-worker.js";

const SCRIPT = fileURLToPath(new URL("../scripts/check-engine-parity.js", import.meta.url));
const TIMEOUT_MS = 5 * 60_000;

/**
 * Resolves to true when every scenario matches, which records the game version as checked, and to false when one differs.
 * @param {{ dataPath: string, save: string, steamDir?: string, script?: string }} options @returns {Promise<boolean>}
 */
export function checkInstalledProduction({ dataPath, save, steamDir, script = SCRIPT }) {
  const child = spawn(process.execPath, [script, "--groups", "production", "--record", "--parallel", String(Math.min(16, forecastThreads())),
    "--data", dataPath, "--save", save, ...(steamDir ? ["--steam-dir", steamDir] : [])],
  { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, timeout: TIMEOUT_MS });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", text => { errors = (errors + text).slice(-4000); });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve(true);
      else if (code === 2) resolve(false);
      else if (signal) reject(new Error("The check took too long and was stopped."));
      else reject(new Error(/^Error: (.+)$/m.exec(errors)?.[1] ?? "The check could not run the game's code."));
    });
  });
}
