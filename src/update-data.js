import path from "node:path";
import { diffSteamCombatMechanics } from "./combat-mechanics-snapshot.js";
import { catalogRevisions, resolveCatalogFile, diffCatalogs } from "./catalog-history.js";
import { readGameBundle } from "./sketch-data.js";

import {
  checkGameDataFreshness,
  runtimeSteamCatalog,
  LEGACY_DATA_PATH,
  updateGameData,
} from "./game-data-update.js";

const HELP = `Usage: npm run update-data -- [options]

Without options, refreshes the local catalog from the installed Steam build.

Operations, one at a time:
  --check                     Compare the catalog with the installed build
  --fail-if-stale             Like --check, with exit code 2 for a stale catalog
  --history                   List archived catalog revisions
  --diff <revision>           Show catalog changes since an archived revision
  --mechanics-diff <revision> Show combat mechanics changes since an archived revision

Options:
  --steam-dir <folder>        Use this Steam installation of the game
  --game-url <url>            Use the legacy web page instead of Steam
  --data <file>               Use this catalog file
  --no-offline                Fail instead of keeping the cached catalog
  --json                      Print the result as JSON
  --help                      Show this help`;

const args = Object.create(null);
let gameUrl;
const jsonOutput = process.argv.slice(2).includes("--json");

try {
  Object.assign(args, parseArgs(process.argv.slice(2)));
  gameUrl = args["game-url"];
  const steamDir = args["steam-dir"];
  const offlineFallback = !args["no-offline"];
  const dataPath = path.resolve(args.data ?? (gameUrl ? LEGACY_DATA_PATH : runtimeSteamCatalog()));
  if (steamDir === true || gameUrl === true || (steamDir && gameUrl)) {
    throw new Error("Select a Steam folder with --steam-dir <folder> or a legacy page with --game-url <url>.");
  }
  if (args["fail-if-stale"] !== undefined && args["fail-if-stale"] !== true) {
    throw new Error("--fail-if-stale does not take a value.");
  }
  if (args.help) {
    console.log(HELP);
  } else if (args["mechanics-diff"]) {
    const old = readGameBundle(resolveCatalogFile(dataPath, args["mechanics-diff"]));
    console.log(JSON.stringify(diffSteamCombatMechanics(old.combatMechanics, readGameBundle(dataPath).combatMechanics), null, 2));
  } else if (args.history || args.diff) {
    if (args.diff === true) throw new Error("--diff requires a catalog revision from --history.");
    const warnings = [];
    const result = args.diff
      ? diffCatalogs(readGameBundle(resolveCatalogFile(dataPath, args.diff)), readGameBundle(dataPath))
      : catalogRevisions(dataPath, { warnings }).map(v => ({ ...v, path: resolveCatalogFile(dataPath, v.id) }));
    for (const warning of warnings) console.warn(warning);
    console.log(JSON.stringify(result, null, 2));
  } else if (args.check || args["fail-if-stale"]) {
    const freshness = await checkGameDataFreshness({ gameUrl, steamDir, dataPath });
    const failedCheck = Boolean(args["fail-if-stale"] && freshness.stale);
    printResult(freshness, jsonOutput, !failedCheck);
    if (failedCheck) process.exitCode = 2;
  } else {
    const result = await updateGameData({ gameUrl, steamDir, dataPath, offlineFallback });
    printResult(result, jsonOutput);
  }
} catch (error) {
  const payload = { ok: false, error: error.message ?? String(error) };
  if (jsonOutput) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.error(payload.error);
  }
  process.exitCode = 1;
}

function printResult(result, json, ok = true) {
  if (json) {
    console.log(JSON.stringify({ ...result, ok }, null, 2));
    return;
  }

  if ("stale" in result) {
    if (result.stale) {
      for (const warning of result.warnings) console.log(`- ${warning.message}`);
    } else {
      console.log(gameUrl ? "Local data matches the legacy web assets." : "Local data matches the installed Steam build.");
    }
    return;
  }

  if (result.offline) {
    console.log(`Offline fallback: using cached data at ${result.dataPath}`);
    console.log(`Reason: ${result.error}`);
    return;
  }

  console.log(`${result.updated ? "Updated" : "Already current"}: ${result.dataPath}`);
  if (result.previous) console.log("Archived previous catalog: " + result.previous.path + " (" + result.previous.changes.length + " changes)");
  if (result.metadata.buildId) console.log(`Steam build: ${result.metadata.buildId}`);
  console.log(`Game version: ${result.metadata.gameVersion ?? "unknown"}`);
  console.log(`Save version: ${result.metadata.saveVersion ?? "unknown"}`);
  console.log(`Sketch asset: ${result.metadata.asset}`);
  console.log(`Main asset: ${result.metadata.mainAsset}`);
}

function parseArgs(argv) {
  const switches = new Set(["check", "fail-if-stale", "no-offline", "json", "history", "help"]);
  const values = new Set(["game-url", "steam-dir", "data", "diff", "mechanics-diff"]);
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const key = token.slice(2);
    if (!token.startsWith("--") || !(switches.has(key) || values.has(key))) throw new Error("Unknown argument " + token);
    if (switches.has(key)) parsed[key] = true;
    else {
      const next = argv[++index];
      if (!next || next.startsWith("--")) throw new Error(token + " requires a value.");
      parsed[key] = next;
    }
  }
  if ([parsed.check || parsed["fail-if-stale"], parsed.history, parsed.diff, parsed["mechanics-diff"]].filter(Boolean).length > 1)
    throw new Error("Choose one update, check, history or difference operation.");
  if (parsed["steam-dir"] && parsed["game-url"]) throw new Error("Choose one Steam or legacy source.");
  return parsed;
}
