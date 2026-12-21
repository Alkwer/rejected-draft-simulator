// Repeat the controlled native scenarios on the installed Steam build and compare them with the model.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { gunzipSync, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runtimeSteamCatalog } from "../src/game-data-update.js";
import { summarizeNativeSeries } from "../src/native-series.js";
import { defaultSteamSaveDir, findActiveSteamSave } from "../src/save.js";
import { readGameBundle } from "../src/sketch-data.js";
import { findSteamInstall } from "../src/steam-install.js";

const { values } = parseArgs({ options: {
  save: { type: "string" }, "steam-dir": { type: "string" }, data: { type: "string" }, out: { type: "string" },
  only: { type: "string" }, repeats: { type: "string" }, parallel: { type: "string", default: "2" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("Usage: node scripts/run-native-suite.js --out <new folder> [--save <slot copy>] [--steam-dir <game>] [--data <catalog>] [--only baseline,counter] [--repeats N] [--parallel 1-4]");
  process.exit(0);
}
const parallel = Number(values.parallel);
const repeats = values.repeats === undefined ? null : Number(values.repeats);
if (!values.out) throw Error("Choose a new output folder with --out.");
if (!Number.isInteger(parallel) || parallel < 1 || parallel > 4) throw Error("--parallel must be from 1 to 4.");
if (repeats !== null && (!Number.isInteger(repeats) || repeats < 1 || repeats > 100)) throw Error("--repeats must be from 1 to 100.");

const suite = JSON.parse(fs.readFileSync(new URL("../fixtures/native-suite.json", import.meta.url), "utf8"));
const wanted = values.only?.split(",").map(name => name.trim());
const scenarios = suite.scenarios.filter(({ name }) => !wanted || wanted.includes(name));
if (!scenarios.length || (wanted && scenarios.length !== wanted.length)) throw Error("Unknown scenario in --only.");
const install = findSteamInstall({ steamDir: values["steam-dir"] });
if (!install) throw Error("Rejected Draft was not found. Pass --steam-dir.");
const catalog = values.data ?? runtimeSteamCatalog();
const source = values.save ?? findActiveSteamSave(defaultSteamSaveDir());
if (!source) throw Error("No Steam slot found. Pass --save.");
const { dataMetadata } = readGameBundle(catalog);

fs.mkdirSync(values.out);
const recorder = fileURLToPath(new URL("./record-native-fights.js", import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "rd-native-suite-"));
const failures = [];
try {
  // The recorder works on this copy; the player's slot is only read here.
  const slot = path.join(work, "slot.json");
  fs.copyFileSync(source, slot);
  const queue = [...scenarios];
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    for (let scenario = queue.shift(); scenario; scenario = queue.shift()) {
      const { name, targetId, maxSeconds, universeId } = scenario;
      const overrides = path.join(work, name + ".json");
      fs.writeFileSync(overrides, JSON.stringify({ playerStats: { ...suite.playerStats, ...scenario.playerStats }, ...(universeId && { universeId }) }));
      const code = await run([recorder, install.dir, catalog, slot, targetId, String(maxSeconds),
        String(repeats ?? scenario.repeats), path.join(values.out, name), overrides], name);
      if (code !== 0) failures.push(name);
    }
  }));
} finally {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}

const records = [];
for (const { name } of scenarios) {
  const folder = path.join(values.out, name);
  if (!fs.existsSync(folder)) continue;
  const trials = fs.readdirSync(folder).filter(file => file.endsWith("-native.json.gz")).map(file => Number.parseInt(file, 10)).sort((a, b) => a - b);
  for (const trial of trials) {
    const { setupHash, forecast } = JSON.parse(fs.readFileSync(path.join(folder, trial + "-forecast.json"), "utf8"));
    const observed = JSON.parse(gunzipSync(fs.readFileSync(path.join(folder, trial + "-native.json.gz"))).toString());
    if (observed.setupHash !== setupHash) throw Error(`Setup mismatch in ${name} trial ${trial}.`);
    records.push({ scenario: name, trial, setupHash, forecast, observed: { ...observed, censored: observed.seconds >= forecast.maxSeconds } });
  }
}
const evidence = path.join(values.out, "evidence.jsonl.gz");
fs.writeFileSync(evidence, gzipSync(records.map(record => JSON.stringify(record)).join("\n") + "\n"));
const summary = summarizeNativeSeries(records);
fs.writeFileSync(path.join(values.out, "summary.json"), JSON.stringify({ build: dataMetadata.buildId, gameVersion: dataMetadata.gameVersion, summary }, null, 2) + "\n");
console.table(summary.map(row => ({ scenario: row.scenario, target: row.targetId, fights: row.fights,
  "forecast W/L/T %": row.expected.map(p => (100 * p).toFixed(1)).join(" / "), "native W/L/T": row.observed.join(" / "),
  "p outcome": row.outcomeP.toFixed(3), "in p10-p90": `${row.within}/${row.terminal}`, "p duration": row.durationP?.toFixed(3) ?? "-", verdict: row.verdict })));
console.log(`Evidence: ${evidence}`);
if (failures.length) console.error(`Recorder failed for: ${failures.join(", ")}`);
process.exitCode = failures.length ? 1 : summary.some(row => row.verdict === "review") ? 2 : 0;

function run(args, name) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => process.stdout.write(`[${name}] ${bytes}`));
    child.once("error", reject);
    child.once("exit", resolve);
  });
}
