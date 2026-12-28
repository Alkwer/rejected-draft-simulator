import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { STEAM_APP_ID, findSteamInstall, withGameArchive } from "./steam-install.js";
import { captureSteamCombatMechanics, diffSteamCombatMechanics } from "./combat-mechanics-snapshot.js";
import { archiveCatalog, diffCatalogs } from "./catalog-history.js";
import { parseSketches } from "./sketch-data.js";
import { parseSteamShop } from "./steam-shop-catalog.js";
import { parseSteamSkillTree } from "./steam-skill-catalog.js";
import { isDecimalAmountText } from "./steam-quintessence.js";
import { isRecord } from "../web/save-format.js";

function assetName(files, prefix) {
  const matches = Object.keys(files).filter((name) => name.startsWith(`assets/${prefix}-`) && name.endsWith(".js"));
  if (matches.length !== 1) throw new Error(`Expected one ${prefix} asset in the Steam renderer manifest.`);
  return matches[0];
}

function saveVersionFromStore(source) {
  const key = source.match(/\bversion:([\w$]+),skipHydration:/)?.[1];
  if (!key) throw new Error("Could not identify the Steam save schema.");
  const value = /^\d+$/.test(key) ? key : source.match(new RegExp(`(?:^|[,; ])${key.replaceAll("$", "\\$")}=(\\d+)(?=[,;])`))?.[1];
  if (!value) throw new Error("Could not resolve the Steam save schema version.");
  return Number(value);
}

function readSteamCatalog(install, now) {
  return withGameArchive(install.dir, (read) => {
    const pkg = JSON.parse(read("package.json"));
    const manifest = JSON.parse(read("dist/steam-build-renderer.json"));
    if (pkg.name !== "rejected-draft" || manifest.profile !== "steam" || manifest.target !== "renderer") {
      throw new Error("Select the full Steam installation of Rejected Draft.");
    }
    const asset = assetName(manifest.files, "data-sketches");
    const store = assetName(manifest.files, "game-store");
    const skillTree = assetName(manifest.files, "data-skill-tree");
    function verifiedText(member) {
      const source = read(`dist/${member}`);
      if (createHash("sha256").update(source).digest("hex") !== manifest.files[member]) {
        throw new Error(`Steam asset differs from its renderer manifest: ${member}`);
      }
      return source;
    }
    const source = verifiedText(asset);
    const storeSource = verifiedText(store);
    const skillSource = verifiedText(skillTree);
    const shopUpgrades = parseSteamShop(skillSource);
    const skillNodes = parseSteamSkillTree(skillSource);
    const gameVersion = [...source.matchAll(/"(v\d+\.\d+(?:\.\d+)*)"/g)].map((match) => match[1])
      .find((v) => pkg.version === v.slice(1) || pkg.version === `${v.slice(1)}.0`) ?? `v${pkg.version}`;
    // The full Steam profile uses the base records. Web/demo overrides live in the same bundle.
    const profile = source.match(/steam:\{id:"steam"([\s\S]*?)(?=,"steam-demo":|,web:\{)/)?.[1];
    if (!profile || !profile.includes("sketchStatOverrides:{}") || !profile.includes("sketchRewardOverrides:{}")
      || (profile.includes("skillNodeOverrides:") && !profile.includes("skillNodeOverrides:{}"))) {
      throw new Error("Unrecognized Steam sketch overrides. The previous catalog was preserved.");
    }
    const sketches = parseSketches(source, { strict: true });
    const ids = [...source.matchAll(/\{id:"([^"]+)",name:"/g)].map((m) => m[1]);
    if (!ids.length || ids.length !== Object.keys(sketches).length || ids.length !== (source.match(/,rewards:\[/g) ?? []).length ||
        ids.some((id) => !(sketches[id]?.stats.maxHp > 0 && sketches[id].stats.attackSpeed > 0))) {
      throw new Error("Incomplete Steam sketch catalog. The previous catalog was preserved.");
    }
    return {
      metadata: {
        platform: "steam", appId: STEAM_APP_ID, buildId: install.buildId, rendererBuildId: manifest.buildId,
        gameVersion, saveVersion: saveVersionFromStore(storeSource), asset: path.posix.basename(asset),
        mainAsset: path.posix.basename(assetName(manifest.files, "main")), storeAsset: path.posix.basename(store),
        shopAsset: path.posix.basename(skillTree),
        sourceUrl: `https://store.steampowered.com/app/${STEAM_APP_ID}/`, capturedAt: now().toISOString().slice(0, 10),
      },
      sketches, shopUpgrades, skillTree: skillNodes, combatMechanics: captureSteamCombatMechanics({ storeSource, sketchSource: source, skillSource, sketches }),
    };
  });
}

export function syncSteamCatalog({ dataPath, steamDir, roots, check = false, offlineFallback = true, now = () => new Date() }) {
  if (path.extname(dataPath) !== ".json") throw new Error("The Steam catalog path must end in .json.");
  const install = findSteamInstall({ steamDir, roots });
  let cached;
  if (fs.existsSync(dataPath)) {
    try {
      cached = JSON.parse(fs.readFileSync(dataPath, "utf8"));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  const local = cached?.metadata;
  if (!install) {
    const error = "Steam installation not found. Set REJECTED_DRAFT_STEAM_DIR or pass --steam-dir pointing to the game folder.";
    if (!check && offlineFallback && !steamCacheIssue(cached)) {
      return { updated: false, offline: true, metadata: local, dataPath, error };
    }
    const issue = cached && steamCacheIssue(cached);
    throw new Error(issue ? error + " Invalid cached field: " + issue : error);
  }
  const catalog = readSteamCatalog(install, now);
  const remote = catalog.metadata;
  const stale = Object.entries(remote).some(([key, value]) =>
    key !== "capturedAt" && !(key === "buildId" && value === null) && local?.[key] !== value) ||
    !isDeepStrictEqual(cached?.combatMechanics, catalog.combatMechanics) ||
    // Sketch order affects redraws, and shop/skill order can break ties in the planner.
    !isDeepStrictEqual(Object.entries(cached?.sketches ?? {}), Object.entries(catalog.sketches)) ||
    !isDeepStrictEqual(Object.entries(cached?.shopUpgrades ?? {}), Object.entries(catalog.shopUpgrades)) ||
    !isDeepStrictEqual(Object.entries(cached?.skillTree ?? {}), Object.entries(catalog.skillTree));
  if (check) {
    const warnings = stale ? [{ code: "steam_build_changed", message: "The local catalog differs from the installed Steam build." }] : [];
    return { stale, warnings, remote };
  }
  let previous;
  if (stale) {
    if (!steamCacheIssue(cached)) previous = { ...archiveCatalog(dataPath, cached), changes: diffCatalogs(cached, catalog),
      mechanicsChanges: diffSteamCombatMechanics(cached.combatMechanics, catalog.combatMechanics) };
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    const tmp = `${dataPath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(catalog, null, 2)}\n`);
      fs.renameSync(tmp, dataPath);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return { updated: stale, offline: false, metadata: stale ? remote : local, dataPath, ...(previous && { previous }) };
}

/**
 * Compare a catalog with the installed game without parsing the game's data. A hotfix can keep the version number,
 * so this compares builds. Returns null when no game is installed.
 * @param {{ metadata: Record<string, any> | null | undefined, steamDir?: string, roots?: string[] }} options
 */
export function installedSteamBuild({ metadata, steamDir, roots }) {
  const install = findSteamInstall({ steamDir, roots });
  if (!install) return null;
  const installed = withGameArchive(install.dir, (read) => {
    const manifest = JSON.parse(read("dist/steam-build-renderer.json"));
    return { buildId: install.buildId, rendererBuildId: manifest.buildId, gameVersion: `v${JSON.parse(read("package.json")).version}`.replace(/\.0$/, "") };
  });
  const stale = metadata?.rendererBuildId !== installed.rendererBuildId ||
    (installed.buildId !== null && metadata?.buildId !== installed.buildId);
  return { stale, installed };
}

function steamCacheIssue(catalog) {
  if (catalog?.metadata?.platform !== "steam") return "metadata.platform";
  if (!isRecord(catalog.sketches) || !Object.keys(catalog.sketches).length) return "sketches";
  for (const [id, sketch] of Object.entries(catalog.sketches)) {
    const field = "sketches." + id + ".";
    if (sketch?.id !== id) return field + "id";
    for (const key of ["name", "rarity"]) if (typeof sketch[key] !== "string") return field + key;
    for (const [key, label] of [["rewards", "statName"], ["currencyRewards", "name"]]) {
      if (!Array.isArray(sketch[key])) return field + key;
      for (const [index, reward] of sketch[key].entries()) {
        if (typeof reward?.[label] !== "string") return field + key + "[" + index + "]." + label;
        if (!Number.isFinite(reward.amount)) return field + key + "[" + index + "].amount";
      }
    }
    if (sketch.immunities !== undefined && (!Array.isArray(sketch.immunities) ||
        sketch.immunities.some(value => typeof value !== "string" || !value))) return field + "immunities";
    if (sketch.vulnerability != null && (!Array.isArray(sketch.vulnerability) || sketch.vulnerability.length !== 2 ||
        typeof sketch.vulnerability[0] !== "string" || !sketch.vulnerability[0] || !Number.isFinite(sketch.vulnerability[1]))) return field + "vulnerability";
    if (!isRecord(sketch.stats)) return field + "stats";
    for (const [key, value] of Object.entries(sketch.stats)) {
      if (!Number.isFinite(value)) return field + "stats." + key;
    }
    for (const key of ["maxHp", "attackSpeed"]) if (!(sketch.stats[key] > 0)) return field + "stats." + key;
  }
  if (!catalog.metadata.shopAsset && catalog.shopUpgrades === undefined) return null;
  if (!isRecord(catalog.shopUpgrades) || !Object.keys(catalog.shopUpgrades).length) return "shopUpgrades";
  for (const [id, upgrade] of Object.entries(catalog.shopUpgrades)) {
    const field = "shopUpgrades." + id + ".";
    if (upgrade?.id !== id) return field + "id";
    for (const key of ["statName", "currency"]) if (typeof upgrade[key] !== "string") return field + key;
    for (const key of ["baseCost", "costMultiplier", "perLevel"]) {
      if (!Number.isFinite(upgrade[key]) || upgrade[key] <= 0) return field + key;
    }
  }
  if (catalog.skillTree !== undefined) {
    if (!isRecord(catalog.skillTree) || !Object.keys(catalog.skillTree).length) return "skillTree";
    for (const [id, node] of Object.entries(catalog.skillTree)) {
      const field = "skillTree." + id + ".";
      if (node?.id !== id) return field + "id";
      for (const key of ["name", "effectType"]) if (typeof node[key] !== "string") return field + key;
      if (!Number.isSafeInteger(node.maxLevel) || node.maxLevel < 1) return field + "maxLevel";
      if (!Number.isFinite(node.effectPerLevel)) return field + "effectPerLevel";
      for (const key of ["baseCost", "costMultiplier"]) {
        if (!isDecimalAmountText(node[key])) return field + key;
      }
      if (node.parentId !== null && typeof node.parentId !== "string") return field + "parentId";
    }
  }
  return null;
}
