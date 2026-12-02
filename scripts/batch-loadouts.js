import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { catalogFingerprint } from "../src/catalog-identity.js";
import { resolveTargetId } from "../src/cli-convenience.js";
import { runtimeSteamCatalog } from "../src/game-data-update.js";
import { ANALYSIS_MODEL_VERSION } from "../src/model-version.js";
import { isFullSteamSave, readSaveFile } from "../src/save.js";
import { readGameBundle } from "../src/sketch-data.js";
import { compareWhatIf } from "../src/what-if.js";

const DIMENSIONS = ["routeIds", "boostedIds", "erasedIds", "guaranteedIds", "meditation", "minimums"];
const MAX_COMBINATIONS = 4096;
const HELP = `Usage: node scripts/batch-loadouts.js --save FILE --target ID --loadouts FILE [options]

  --data FILE         Steam catalog, defaults to the current catalog
  --seconds N         Wall-clock budget for workers (default 60)
  --workers N         Maximum concurrent workers (default 1–4 based on available CPUs)
  --replicates N      Independent ranking samples (default 3)
  --trials N          Fight trials requested per comparison and replicate (default 256)
  --redraw-trials N   Draws requested per comparison and replicate (default 500)
  --max-seconds N     In-game time limit for each fight (default 300)
  --seed TEXT         Base seed (default batch-loadouts)

Results and coverage are written as JSON.`;

if (isMainThread) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  parentPort.on("message", ({ candidate, seed, index, replicate }) => {
    let sample;
    try {
      const result = compareWhatIf({ ...workerData, seed, loadouts: candidate ? [candidate] : [] });
      if (result.status !== "ok") {
        sample = { status: result.status, reason: result.reason };
      } else {
        const { fight, redraw } = result.rows[candidate ? 1 : 0];
        sample = {
          status: fight.status,
          reason: fight.reason,
          winRate: fight.status === "ok" ? fight.winRate : null,
          winRateBounds: fight.payoutForecast ? {
            lower: fight.payoutForecast.winRateLower,
            upper: fight.payoutForecast.winRateUpper,
            unexaminedProbability: fight.payoutForecast.unexaminedProbability,
          } : fight.lower == null ? null : { lower: fight.lower, upper: fight.upper },
          fightTrials: result.budget.fightTrials,
          redrawTrials: result.budget.redrawTrials,
          redrawStatus: redraw.status,
          targetRedrawChance: redraw.targetChance ?? null,
          fullRedrawChance: redraw.loadoutChance ?? null,
        };
      }
    } catch (error) {
      if (error.status !== 400) throw error;
      sample = { status: "invalid", reason: error.message };
    }
    parentPort.postMessage({ candidate: index, replicate, ...sample });
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    ...Object.fromEntries(["save", "target", "loadouts", "data", "seconds", "workers", "replicates", "trials",
      "redraw-trials", "max-seconds", "seed"].map(name => [name, { type: "string" }])),
  } });
  if (values.help) {
    console.log(HELP);
    return;
  }
  for (const name of ["save", "target", "loadouts"]) if (!values[name]?.trim()) {
    throw new Error(`--${name} is required. Run with --help for usage.`);
  }
  const seconds = numberOption(values, "seconds", 60, 86400, { min: 0.001, whole: false });
  const workers = numberOption(values, "workers", Math.min(4, availableParallelism()), 32);
  const replicates = numberOption(values, "replicates", 3, 100, { min: 2 });
  const trials = numberOption(values, "trials", 256, 512);
  const redrawTrials = numberOption(values, "redraw-trials", 500, 2000);
  const maxSeconds = numberOption(values, "max-seconds", 300, 1800, { min: 0.001, whole: false });
  const seed = values.seed ?? "batch-loadouts";
  const save = readSaveFile(values.save);
  if (!isFullSteamSave(save)) throw new Error("Load a full Steam save to compare loadouts.");
  const bundle = readGameBundle(values.data ?? runtimeSteamCatalog());
  const targetId = resolveTargetId(values.target, bundle.sketches);
  if (!Object.hasOwn(bundle.sketches, targetId)) throw new Error(`Unknown target: ${values.target}`);
  const candidates = loadCandidates(JSON.parse(readFileSync(values.loadouts, "utf8")));
  const settings = { save, sketches: bundle.sketches, shopUpgrades: bundle.shopUpgrades, targetId, trials, redrawTrials, maxSeconds };
  const budget = { seconds, workers, replicates, trials, redrawTrials, maxSeconds, seed };
  const result = await runPool(candidates, settings, budget);
  const ranking = rankCandidates(candidates, result.samples, replicates);
  console.log(JSON.stringify({
    targetId, targetName: bundle.sketches[targetId].name ?? targetId,
    catalogHash: catalogFingerprint(bundle), modelVersion: ANALYSIS_MODEL_VERSION, budget,
    coverage: { combinations: candidates.length - 1, totalCandidatesIncludingSaved: candidates.length,
      plannedSamples: candidates.length * replicates, completedSamples: result.samples.length,
      elapsedSeconds: result.elapsedSeconds, workersUsed: result.workersUsed, timedOut: result.timedOut },
    ...ranking,
  }, null, 2));
}

function numberOption(values, name, fallback, max, { min = 1, whole = true } = {}) {
  const value = Number(values[name] ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max || whole && !Number.isInteger(value)) {
    throw new Error(`--${name} must be a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
  }
  return value;
}

function loadCandidates(config) {
  if (Array.isArray(config)) config = { loadouts: config };
  if (!config || typeof config !== "object" || Object.keys(config).some(key => !["loadouts", "base", "matrix"].includes(key))) {
    throw new Error("Use a JSON loadout array or an object containing loadouts, base, and matrix.");
  }
  const { loadouts = [], base = {}, matrix = {} } = config;
  if (!Array.isArray(loadouts) || !isRecord(base) || !isRecord(matrix)
      || Object.keys(matrix).some(key => !DIMENSIONS.includes(key))
      || Object.values(matrix).some(values => !Array.isArray(values) || !values.length)) {
    throw new Error("Enter explicit loadouts and nonempty lists of alternatives for supported matrix fields.");
  }
  const dimensions = DIMENSIONS.filter(key => Object.hasOwn(matrix, key));
  const matrixCount = dimensions.length ? dimensions.reduce((product, key) => product * matrix[key].length, 1) : 0;
  if (loadouts.length + matrixCount < 1 || loadouts.length + matrixCount > MAX_COMBINATIONS) {
    throw new Error(`Choose from 1 to ${MAX_COMBINATIONS} combinations before adding the saved setup.`);
  }
  const candidates = [null, ...loadouts];
  if (loadouts.some(loadout => !isRecord(loadout))) throw new Error("Each loadout must be a JSON object.");
  if (matrixCount) {
    const expanded = dimensions.reduce((rows, key) => rows.flatMap(row =>
      matrix[key].map(value => ({ ...row, [key]: value }))), [base]);
    candidates.push(...expanded.map((row, index) => ({ ...row, name: `Matrix ${index + 1}` })));
  }
  return candidates.map((candidate, index) => candidate && ({ ...candidate, name: candidate.name ?? `Loadout ${index}` }));
}

function isRecord(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

async function runPool(candidates, settings, { workers, replicates, seconds, seed }) {
  const pool = [];
  const samples = [];
  const total = candidates.length * replicates;
  const started = performance.now();
  let next = 0;
  let timer;
  let stop = false;
  let timedOut = false;
  function dispatch(worker) {
    if (stop || next >= total) return;
    const index = next % candidates.length;
    const replicate = Math.floor(next++ / candidates.length) + 1;
    worker.postMessage({ candidate: candidates[index], index, replicate, seed: `${seed}:replicate:${replicate}` });
  }
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => { timedOut = true; resolve(); }, seconds * 1000);
      for (let index = 0; index < Math.min(workers, candidates.length); index++) {
        const worker = new Worker(new URL(import.meta.url), { workerData: settings });
        pool.push(worker);
        worker.on("error", reject);
        worker.on("exit", code => {
          if (!stop) reject(new Error(`A batch worker exited early with code ${code}.`));
        });
        worker.on("message", sample => {
          if (stop) return;
          samples.push(sample);
          if (samples.length === total) resolve();
          else dispatch(worker);
        });
        dispatch(worker);
      }
    });
  } finally {
    stop = true;
    clearTimeout(timer);
    await Promise.all(pool.map(worker => worker.terminate()));
  }
  return { samples, elapsedSeconds: (performance.now() - started) / 1000, timedOut, workersUsed: pool.length };
}

function rankCandidates(candidates, samples, replicates) {
  const byReplicate = Array.from({ length: replicates }, () => []);
  const byCandidate = candidates.map(() => []);
  for (const sample of samples) {
    byReplicate[sample.replicate - 1].push(sample);
    byCandidate[sample.candidate].push(sample);
  }
  const complete = byReplicate.flatMap((rows, index) => rows.length === candidates.length ? [index + 1] : []);
  const completeSet = new Set(complete);
  const ranks = candidates.map(() => []);
  const uniqueLeaders = [];
  for (const replicate of complete) {
    const observations = byReplicate[replicate - 1];
    const ranked = observations.filter(sample => Number.isFinite(sample.winRate))
      .sort((a, b) => b.winRate - a.winRate || a.candidate - b.candidate);
    const leadingRate = ranked[0]?.winRate;
    const partialCouldTie = observations.some(sample => sample.status === "partial"
      && (sample.winRateBounds?.upper ?? 1) >= leadingRate);
    if (leadingRate > (ranked[1]?.winRate ?? -1) && !partialCouldTie) uniqueLeaders.push(ranked[0].candidate);
    let rank;
    for (const [index, sample] of ranked.entries()) {
      if (sample.winRate !== ranked[index - 1]?.winRate) rank = index + 1;
      ranks[sample.candidate].push({ replicate, rank });
    }
  }
  const details = candidates.map((loadout, index) => {
    const observations = byCandidate[index].sort((a, b) => a.replicate - b.replicate);
    const rates = observations.filter(sample => Number.isFinite(sample.winRate)
      && (!complete.length || completeSet.has(sample.replicate))).map(sample => sample.winRate);
    return {
      id: index, loadout: loadout ?? { name: "Saved setup" }, completedSamples: observations.length,
      rankedSamples: rates.length, meanWinRate: rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : null,
      rankRange: ranks[index].length ? [Math.min(...ranks[index].map(row => row.rank)), Math.max(...ranks[index].map(row => row.rank))] : null,
      ranks: ranks[index],
      samples: observations.map(({ candidate, ...sample }) => sample),
    };
  });
  return {
    stability: {
      completeReplicates: complete,
      rankingBasis: complete.length ? "complete_replicates" : "provisional_available_samples",
      stableLeaderId: complete.length >= 2 && uniqueLeaders.length === complete.length
        && new Set(uniqueLeaders).size === 1 ? uniqueLeaders[0] : null,
    },
    rankings: details.sort((a, b) => (b.meanWinRate ?? -1) - (a.meanWinRate ?? -1) || a.id - b.id),
  };
}
