// @ts-check
import fs from "node:fs";
import path from "node:path";
import { archivedCatalogText, sha256 } from "./catalog-identity.js";

const jsonCatalogCache = new Map();

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function readOnlyGameBundle(dataPath) {
  if (path.extname(dataPath) === ".json") {
    const key = path.resolve(dataPath);
    const stat = fs.statSync(key, { bigint: true });
    const revision = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    let entry = jsonCatalogCache.get(key);
    if (!entry || entry.revision !== revision) {
      entry = { revision, bundle: deepFreeze(readGameBundle(key)) };
      if (jsonCatalogCache.size >= 4) jsonCatalogCache.delete(jsonCatalogCache.keys().next().value);
      jsonCatalogCache.set(key, entry);
    }
    return entry.bundle;
  }
  return readGameBundle(dataPath);
}

export function readGameBundle(dataPath) {
  if (path.extname(dataPath) === ".json") {
    const catalog = JSON.parse(fs.readFileSync(dataPath, "utf8"));
    const { metadata, sketches, shopUpgrades, skillTree, combatMechanics } = catalog;
    return { dataMetadata: metadata, sketches, catalogRevision: sha256(archivedCatalogText(catalog)),
      ...(combatMechanics && { combatMechanics }), ...(shopUpgrades && { shopUpgrades }),
      ...(skillTree && { skillTree }) };
  }
  // The updater replaces the source and its metadata one file at a time. Retry a read that
  // straddles a publication instead of pairing sketches with another revision's metadata.
  for (let attempt = 1; ; attempt++) {
    const source = fs.readFileSync(dataPath, "utf8");
    const dataMetadata = readDataMetadata(dataPath);
    if (!dataMetadata?.sourceSha256 || dataMetadata.sourceSha256 === sha256(source)) {
      return { sketches: parseSketches(source), dataMetadata };
    }
    if (attempt === 3) throw new Error("The web catalog does not match its metadata. Run npm run update-data again.");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

export function readSketchData(dataPath) {
  const source = fs.readFileSync(dataPath, "utf8");
  return path.extname(dataPath) === ".json" ? JSON.parse(source).sketches : parseSketches(source);
}

export function readDataMetadata(dataPath) {
  if (path.extname(dataPath) === ".json") {
    return fs.existsSync(dataPath) ? JSON.parse(fs.readFileSync(dataPath, "utf8")).metadata : null;
  }
  const metadataPath = path.resolve(path.dirname(dataPath), "metadata.json");
  if (!fs.existsSync(metadataPath)) return null;
  const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  return {
    gameVersion: metadata.gameVersion ?? null,
    saveVersion: metadata.saveVersion ?? null,
    asset: metadata.asset ?? null,
    capturedAt: metadata.capturedAt ?? null,
    ...metadata,
  };
}

export function parseSketches(source, { strict = false } = {}) {
  const sketches = {};
  const recordStart = /\{id:"([^"]+)",name:"([^"]+)"/g;
  let match;
  while ((match = recordStart.exec(source))) {
    const [, id, name] = match;
    const record = sketchFields(source, match.index);
    recordStart.lastIndex = record.end;
    const rarity = record.fields.get("rarity")?.match(/^"([^"]+)"$/)?.[1];
    const statsRaw = record.fields.get("stats")?.match(/^\{([\s\S]*)\}$/)?.[1];
    const rewardsRaw = record.fields.get("rewards")?.match(/^\[([\s\S]*)\]$/)?.[1];
    const currencyField = record.fields.get("currencyRewards");
    const currencyRaw = currencyField?.match(/^\[([\s\S]*)\]$/)?.[1] ?? "";
    if (!rarity || statsRaw == null || rewardsRaw == null || (currencyField != null && !/^\[[\s\S]*\]$/.test(currencyField))) {
      if (strict) throw new Error("Unrecognized Steam sketch fields in " + id);
      continue;
    }
    const { stats, vulnerability, immunities } = parseStats(statsRaw, strict, id);
    const rewards = parseRewards(rewardsRaw, strict);
    const currencyRewards = parseCurrencyRewards(currencyRaw, strict);
    if (strict && [rewardsRaw, currencyRaw].some(value =>
      value.replace(/\{[^{}]*\}/g, "").replace(/[,\s]/g, "") !== "")) {
      throw new Error(`Unsupported Steam reward in sketch ${id}.`);
    }
    if (strict && (rewards.length !== (rewardsRaw.match(/{/g) ?? []).length ||
        currencyRewards.length !== (currencyRaw.match(/{/g) ?? []).length)) {
      throw new Error(`Unsupported Steam reward in sketch ${id}.`);
    }
    sketches[id] = {
      id,
      name,
      rarity,
      stats,
      vulnerability,
      immunities,
      rewards,
      currencyRewards,
    };
  }

  return sketches;
}

// Split the known catalog object at its own commas. Nested reward objects and quoted descriptions can contain commas or braces.
function sketchFields(source, start) {
  const fields = new Map();
  let field = start + 1;
  let depth = 0;
  let quote = "";
  for (let i = field; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (!depth && (ch === "," || ch === "}")) {
      const pair = source.slice(field, i).match(/^\s*([\w$]+)\s*:\s*([\s\S]*)$/);
      if (pair) fields.set(pair[1], pair[2].trim());
      if (ch === "}") return { fields, end: i + 1 };
      field = i + 1;
    } else if ("[{(".includes(ch)) depth++;
    else if ("]})".includes(ch)) depth--;
  }
  throw new Error("Incomplete sketch catalog record.");
}

function parseStats(raw, strict, id) {
  const stats = {};
  const statRe = /([A-Za-z][A-Za-z0-9]*):new [A-Za-z_$][A-Za-z0-9_$]*\(([^)]+)\)|([A-Za-z][A-Za-z0-9]*):(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/g;
  let match;
  while ((match = statRe.exec(raw))) {
    const key = match[1] ?? match[3];
    if (key === "vulnerability" || key === "immunities") continue;
    stats[key] = parseAmount(match[2] ?? match[4], strict);
  }

  const vulnerabilityMatch = raw.match(/vulnerability:\["([^"]+)",([^\]]+)\]/);
  if (strict && raw.includes("vulnerability:") && (!vulnerabilityMatch || !vulnerabilityMatch[2].trim() || !Number.isFinite(Number(vulnerabilityMatch[2].replace(/^"|"$/g, ""))))) {
    throw new Error("Unrecognized Steam vulnerability in " + id);
  }
  const vulnerability = vulnerabilityMatch
    ? [vulnerabilityMatch[1], parseAmount(vulnerabilityMatch[2], strict)]
    : null;

  const immunitiesMatch = raw.match(/immunities:\[([^\]]*)\]/);
  if (strict && raw.includes("immunities:") && (!immunitiesMatch || !/^\s*(?:"[^"]+"(?:\s*,\s*"[^"]+")*)?\s*$/.test(immunitiesMatch[1]))) {
    throw new Error("Unrecognized Steam immunities in " + id);
  }
  const immunities = immunitiesMatch
    ? [...immunitiesMatch[1].matchAll(/"([^"]+)"/g)].map((item) => item[1])
    : [];

  if (strict && raw.replace(statRe, "").replace(vulnerabilityMatch?.[0] ?? "", "")
      .replace(immunitiesMatch?.[0] ?? "", "").replace(/[,\s]/g, "")) {
    throw new Error("Unrecognized Steam sketch stat expression.");
  }
  return { stats, vulnerability, immunities };
}

function parseRewards(raw, strict) {
  return [...raw.matchAll(/statName:"([^"]+)",amount:new [A-Za-z_$][A-Za-z0-9_$]*\(([^)]+)\)/g)].map((match) => ({
    statName: match[1],
    amount: parseAmount(match[2], strict),
  }));
}

function parseCurrencyRewards(raw, strict) {
  return [...raw.matchAll(/name:"([^"]+)",amount:new [A-Za-z_$][A-Za-z0-9_$]*\(([^)]+)\)/g)].map((match) => ({
    name: match[1],
    amount: parseAmount(match[2], strict),
  }));
}

function parseAmount(raw, strict) {
  const cleaned = String(raw).trim().replace(/^["']|["']$/g, "");
  const parsed = Number(cleaned);
  if (strict && !Number.isFinite(parsed)) throw new Error(`Unsupported Steam numeric value: ${raw}`);
  return Number.isFinite(parsed) ? parsed : 0;
}
