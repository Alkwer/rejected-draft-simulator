// Run the installed game's own combat code beside this simulator and compare thousands of fights.
// The game's files are extracted to a temporary folder and removed afterwards. Never commit them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { scaleArtist } from "../src/artist-plan.js";
import { STEAM_ARTISTS } from "../src/combat/steam-artists.js";
import { STEAM_UNIVERSES } from "../src/combat/steam-universes.js";
import { compareFights, compareProduction, joinChains, judgeParity, OUTCOMES } from "../src/engine-parity.js";
import { runtimeSteamCatalog } from "../src/game-data-update.js";
import { ANALYSIS_MODEL_VERSION } from "../src/model-version.js";
import { defaultSteamSaveDir, findActiveSteamSave, isFullSteamSave, readSaveFile } from "../src/save.js";
import { readGameBundle } from "../src/sketch-data.js";
import { findSteamInstall, withGameArchive } from "../src/steam-install.js";
import { recordVerifiedGame } from "../src/steam-versions.js";
import { productionScenarios } from "./engine-parity/production-scenarios.mjs";

const GROUPS = ["suite", "stats", "universes", "sketches", "artists", "chains", "production"];
const { values } = parseArgs({ options: {
  save: { type: "string" }, "steam-dir": { type: "string" }, data: { type: "string" }, out: { type: "string" },
  groups: { type: "string", default: GROUPS.join(",") }, only: { type: "string" }, fights: { type: "string", default: "1000" },
  seed: { type: "string", default: "engine-parity" }, parallel: { type: "string" }, record: { type: "boolean" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log(`Usage: node scripts/check-engine-parity.js [--groups ${GROUPS.join(",")}] [--only text] [--fights 1000] [--seed text]
  [--parallel 1-16] [--save <slot>] [--steam-dir <game>] [--data <catalog>] [--out report.json]
  [--record]  Allow Q forecasts for this game version once every production scenario matches.`);
  process.exit(0);
}
const fights = Number(values.fights);
const parallel = values.parallel === undefined ? Math.max(1, Math.min(12, Math.floor(os.availableParallelism() * 3 / 4))) : Number(values.parallel);
const groups = values.groups.split(",").map(name => name.trim());
if (!Number.isInteger(fights) || fights < 100 || fights > 100_000) throw Error("--fights must be from 100 to 100000.");
if (!Number.isInteger(parallel) || parallel < 1 || parallel > 16) throw Error("--parallel must be from 1 to 16.");
if (groups.some(name => !GROUPS.includes(name))) throw Error(`--groups accepts ${GROUPS.join(", ")}.`);
if (values.record && (!groups.includes("production") || values.only)) throw Error("--record needs the whole production group.");
if (values.out && fs.existsSync(values.out)) throw Error("Choose a new report file with --out.");

const install = findSteamInstall({ steamDir: values["steam-dir"] });
if (!install) throw Error("Rejected Draft was not found. Pass --steam-dir.");
const catalog = path.resolve(values.data ?? runtimeSteamCatalog());
const { sketches, dataMetadata } = readGameBundle(catalog);
const source = values.save ?? findActiveSteamSave(defaultSteamSaveDir());
if (!source) throw Error("No Steam slot found. Pass --save.");
const envelope = readSaveFile(source);
if (!isFullSteamSave(envelope)) throw Error("A full Rejected Draft Steam save is required.");
const wanted = ({ name }) => !values.only || name.includes(values.only);
const scenarios = listScenarios().filter(wanted);
const production = groups.includes("production") ? productionScenarios().filter(wanted) : [];
if (!scenarios.length && !production.length) throw Error("No scenario matches --only.");

const started = performance.now();
const work = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "rd-engine-parity-"));
const running = new Set();
let canceled = false;
let jobs = 0;

function cancelParity() {
  if (canceled) return;
  canceled = true;
  process.exitCode = 1;
  for (const child of running) {
    try { child.kill(); } catch { /* ignore */ }
  }
}
process.once("SIGTERM", cancelParity);
process.once("SIGINT", cancelParity);
if (process.send) process.once("disconnect", cancelParity);

try {
  const store = extractGame(path.join(work, "game"));
  const save = path.join(work, "slot.json");
  fs.writeFileSync(save, JSON.stringify(envelope));
  const game = job => runEngine("game.mjs", { ...job, store, save, seed: values.seed, fights }, true);
  const synthesis = await compareSynthesis(game);
  const capture = scenarios.length ? await game({ capture: true }) : null;
  const batches = Array.from({ length: Math.min(scenarios.length, parallel * 3) }, () => []);
  scenarios.forEach((scenario, index) => batches[index % batches.length].push(scenario));
  const compared = new Map();
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      const model = await runEngine("model.mjs", { scenarios: batch, capture, envelope, catalog, seed: values.seed, fights }, false);
      const played = batch.map((scenario, index) => ({ ...scenario, playerStats: model[index].playerStats }));
      const native = await game({ scenarios: played });
      played.forEach((scenario, index) => compared.set(scenario.name, { ...scenario,
        ...compareFights(joinChains(native[index], scenario.chainLength), joinChains(model[index], scenario.chainLength)) }));
    }
  }));
  report(judgeParity(scenarios.map(({ name }) => compared.get(name))), synthesis);
} catch (error) {
  if (!canceled) throw error;
} finally {
  const active = [...running];
  for (const child of active) {
    try { child.kill(); } catch { /* ignore */ }
  }
  await Promise.allSettled(active.map(child => (child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise(resolve => {
      const timer = setTimeout(resolve, 2000);
      timer.unref();
      child.once("close", () => { clearTimeout(timer); resolve(); });
    }))));
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}

// Production has no luck in it, so one run of each scenario is enough.
async function compareSynthesis(game) {
  if (!production.length) return [];
  const batches = Array.from({ length: Math.min(parallel, production.length) }, (_, first) => production.filter((_, index) => index % parallel === first));
  const results = await Promise.all(batches.map(batch => game({ production: true, scenarios: batch })));
  const played = production.map((_, index) => results[index % parallel][Math.floor(index / parallel)]);
  const model = await runEngine("model.mjs", { production: true, catalog,
    scenarios: production.map(({ skips, seconds, policy }, index) => ({ skips, seconds, policy, start: played[index].start })) }, false);
  return production.map(({ name, seconds }, index) => ({ name, live: Boolean(seconds),
    ...compareProduction(played[index].end, model[index], { live: Boolean(seconds) }) }));
}

function listScenarios() {
  const read = name => JSON.parse(fs.readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"));
  const suite = read("native-suite"), sweep = read("engine-parity");
  const base = { playerStats: suite.playerStats, universeId: "mv-original", maxSeconds: sweep.maxSeconds, balance: true };
  const each = (list, build) => list.flatMap(item => sweep.opponents.map(targetId => ({ ...base, targetId, ...build(item, targetId) })));
  return Object.entries({
    suite: () => suite.scenarios.map(({ name, targetId, maxSeconds, universeId = "mv-original", playerStats }) =>
      ({ name: `suite/${name}`, targetId, maxSeconds, universeId, playerStats: { ...suite.playerStats, ...playerStats }, balance: false })),
    stats: () => [
      ...each(Object.entries(sweep.playerStats), ([key, value], targetId) =>
        ({ name: `stats/${key}/${targetId}`, playerStats: { ...suite.playerStats, [key]: value } })),
      ...each([{ erased: true }, { flowStateLevel: 50 }], (extra, targetId) => ({ name: `stats/${Object.keys(extra)[0]}/${targetId}`, ...extra })),
    ],
    universes: () => Object.keys(STEAM_UNIVERSES).flatMap(universeId => [...sweep.opponents, sweep.vulnerableOpponent]
      .map(targetId => ({ ...base, universeId, targetId, name: `universes/${universeId}/${targetId}` }))),
    sketches: () => Object.values(sketches).filter(({ rarity }) => ["scrap", "rough", "framed", "opus", "masterpiece"].includes(rarity))
      .map(({ id }) => ({ ...base, targetId: id, name: `sketches/${id}` })),
    // Earlier wins make the Artist of the original universe stronger, so test one raised level too.
    artists: () => [...Object.keys(STEAM_ARTISTS).map(universeId => [universeId, 0]), ["mv-original", sweep.artistLevel]]
      .map(([universeId, level]) => ({ ...base, universeId, targetId: "mv-artist", name: `artists/${universeId}${level ? `-level-${level}` : ""}`,
        artist: { level, stats: scaleArtist(STEAM_ARTISTS[universeId].stats, level) } })),
    chains: () => sweep.chains.targetIds.flatMap((targetId, index) => [
      { name: "" }, { name: "-flow", flowStateLevel: 50 },
      // Clean Slate treats buffs and debuffs differently, so the player needs some buffs of their own.
      { name: "-clean-slate", cleanSlate: sweep.chains.cleanSlate[index % sweep.chains.cleanSlate.length],
        playerStats: { ...suite.playerStats, ...sweep.chains.buffs } },
    ].map(extra => ({ ...base, ...extra, targetId, chainLength: sweep.chains.length, name: `chains/${targetId}${extra.name}` }))),
  }).filter(([name]) => groups.includes(name)).flatMap(([, build]) => build());
}

// Copy the store and the modules it imports, checking each against the build manifest.
function extractGame(destination) {
  fs.mkdirSync(path.join(destination, "assets"), { recursive: true });
  fs.writeFileSync(path.join(destination, "package.json"), '{"type":"module"}');
  return withGameArchive(install.dir, read => {
    const manifest = JSON.parse(read("dist/steam-build-renderer.json"));
    if (manifest.buildId !== dataMetadata.rendererBuildId) throw Error("The catalog does not match the installed game. Run npm run update-data first.");
    const queue = [dataMetadata.storeAsset], copied = new Set();
    for (const asset of queue) {
      if (copied.has(asset)) continue;
      copied.add(asset);
      const bytes = read(`dist/assets/${asset}`, null);
      if (createHash("sha256").update(bytes).digest("hex") !== manifest.files[`assets/${asset}`]) throw Error(`${asset} does not match the game's manifest.`);
      fs.writeFileSync(path.join(destination, "assets", asset), bytes);
      for (const [, name] of bytes.toString("utf8").matchAll(/(?:from|import)\s*["']\.\/([\w.-]+\.js)["']/g)) queue.push(name);
    }
    return path.join(destination, "assets", dataMetadata.storeAsset);
  });
}

function runEngine(script, job, sandbox) {
  if (canceled) return Promise.reject(new Error("Parity check canceled."));
  const file = path.join(work, `job-${++jobs}.json`);
  fs.writeFileSync(file, JSON.stringify(job));
  const program = fileURLToPath(new URL(`./engine-parity/${script}`, import.meta.url));
  // The game's code may only read its own copy, the copied save and this job.
  const limits = sandbox ? ["--permission", `--allow-fs-read=${path.join(work, "*")}`, `--allow-fs-read=${program}`] : [];
  const child = spawn(process.execPath, [...limits, program, file], { cwd: work, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  running.add(child);
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* The child may have exited already. */ }
  const output = [];
  let errors = "";
  child.stdout.on("data", bytes => output.push(bytes));
  child.stderr.on("data", bytes => { errors = (errors + bytes).slice(-3000); });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => {
      running.delete(child);
      if (code) return reject(Error(`${script} stopped with code ${code}.\n${errors}`));
      try { resolve(JSON.parse(Buffer.concat(output).toString("utf8"))); }
      catch (cause) { reject(Error(`${script} returned an unreadable result.\n${errors}`, { cause })); }
    });
  });
}

function report(rows, synthesis) {
  const review = rows.filter(row => row.verdict === "review").sort((a, b) => Math.max(b.secondsDistance, b.marginDistance) - Math.max(a.secondsDistance, a.marginDistance));
  console.log(`Model ${ANALYSIS_MODEL_VERSION} against Steam ${dataMetadata.gameVersion}, build ${dataMetadata.buildId}`);
  console.log(`${rows.length + synthesis.length} scenarios, ${rows.length ? `${fights} fights or chains each per engine, ` : ""}${((performance.now() - started) / 1000).toFixed(0)} s`);
  if (rows.length) reportFights(rows, review);
  const apart = synthesis.filter(row => row.verdict === "review");
  if (synthesis.length) reportSynthesis(synthesis, apart);
  if (values.out) {
    fs.writeFileSync(values.out, JSON.stringify({ modelVersion: ANALYSIS_MODEL_VERSION, dataMetadata, fights, seed: values.seed, outcomes: OUTCOMES, rows, production: synthesis }, null, 2), { flag: "wx" });
  }
  if (review.length || apart.length) process.exitCode = 2;
  else if (values.record) {
    const { gameVersion, buildId, rendererBuildId } = dataMetadata;
    recordVerifiedGame({ gameVersion, buildId, rendererBuildId, scenarios: synthesis.length });
    console.log(`Q forecasts are on for ${gameVersion}.`);
  }
}

function reportSynthesis(rows, apart) {
  for (const { name, unsupported, differs, worst } of apart) {
    console.log(unsupported ? `REVIEW ${name}  the forecast does not support this state (${unsupported})`
      : `REVIEW ${name}  largest gap ${(worst.gap * 100).toPrecision(3)}% in ${worst.key}: game ${worst.game}, model ${worst.model}  [${differs.join(", ")}]`);
  }
  const largest = live => Math.max(0, ...rows.filter(row => row.live === live && row.worst).map(row => row.worst.gap));
  console.log(`${apart.length} of ${rows.length} production scenarios need review. Largest gap: ${(largest(false) * 100).toExponential(1)}% after Temporal Skips, ${(largest(true) * 100).toFixed(3)}% in live play.`);
}

function reportFights(rows, review) {
  const percent = value => (value * 100).toFixed(1).padStart(5);
  for (const { name, game, model, secondsDistance, marginDistance, differs } of review) {
    console.log(`REVIEW ${name}  win % game ${percent(game.shares[0])} model ${percent(model.shares[0])}` +
      `  mean s game ${game.meanSeconds.toFixed(2)} model ${model.meanSeconds.toFixed(2)}` +
      `  KS time ${secondsDistance.toFixed(3)} HP ${marginDistance.toFixed(3)}  [${differs.join(", ")}]`);
  }
  const mixed = rows.filter(({ game }) => game.shares[0] > 0.1 && game.shares[0] < 0.9);
  const gap = mixed.reduce((sum, { game, model }) => sum + Math.abs(game.shares[0] - model.shares[0]), 0) / Math.max(1, mixed.length);
  console.log(`${review.length} of ${rows.length} scenarios need review. ${mixed.length} have a 10–90% win chance, with a mean gap of ${(gap * 100).toFixed(2)} points.`);
}
