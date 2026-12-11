import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { runBatchLoadouts } from "../src/batch-loadouts.js";
import { resolveTargetId } from "../src/cli-convenience.js";
import { runtimeSteamCatalog } from "../src/game-data-update.js";
import { readSaveFile } from "../src/save.js";
import { readGameBundle } from "../src/sketch-data.js";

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

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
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
  const bundle = readGameBundle(values.data ?? runtimeSteamCatalog());
  const targetId = resolveTargetId(values.target, bundle.sketches);
  const config = JSON.parse(readFileSync(values.loadouts, "utf8"));
  const output = await runBatchLoadouts({
    save, bundle, targetId, config, seconds, workers, replicates, trials, redrawTrials, maxSeconds, seed,
  });
  console.log(JSON.stringify(output, null, 2));
}

function numberOption(values, name, fallback, max, { min = 1, whole = true } = {}) {
  const value = Number(values[name] ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max || whole && !Number.isInteger(value)) {
    throw new Error(`--${name} must be a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
  }
  return value;
}
