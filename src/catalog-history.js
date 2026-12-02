import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { archivedCatalogText, catalogFingerprint, matchesCatalogFingerprint, sha256 } from "./catalog-identity.js";

function historyFolder(file) {
  return path.join(path.dirname(file), "." + path.basename(file) + ".history");
}

function historyFolders(file) {
  const resolved = path.resolve(file);
  const folder = historyFolder(resolved);
  if (path.basename(path.dirname(resolved)) === ".local" && path.basename(resolved) === "steam-catalog.json") {
    // Older releases archived updates beside the shipped catalog.
    return [folder, historyFolder(path.join(path.dirname(path.dirname(resolved)), "data", "steam-catalog.json"))];
  }
  return [folder];
}

export function archiveCatalog(file, catalog) {
  const text = archivedCatalogText(catalog);
  const id = sha256(text);
  const folder = historyFolder(file);
  const target = path.join(folder, id + ".json");
  fs.mkdirSync(folder, { recursive: true });
  if (!fs.existsSync(target)) {
    const temporary = path.join(folder, randomUUID() + ".tmp");
    try {
      fs.writeFileSync(temporary, text, { flag: "wx" });
      try { fs.linkSync(temporary, target); } catch (error) { if (error.code !== "EEXIST") throw error; }
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  return { id, path: target };
}

export function resolveCatalogFile(file, id) {
  if (!id || id === "current") return file;
  if (!/^[a-f0-9]{64}$/.test(id)) throw Object.assign(new Error("Unknown catalog revision."), { status: 400 });
  for (const folder of historyFolders(file)) {
    const archived = path.join(folder, id + ".json");
    if (fs.existsSync(archived)) return archived;
  }
  throw Object.assign(new Error("This catalog revision is unavailable."), { status: 404 });
}

const historyIndexes = new Map();

// Keep compact names and metadata. A changed file is indexed again on its next read.
function indexedRevisions(folder, warnings) {
  if (!fs.existsSync(folder)) return [];
  let index = historyIndexes.get(folder);
  if (!index) {
    if (historyIndexes.size >= 4) historyIndexes.delete(historyIndexes.keys().next().value);
    historyIndexes.set(folder, index = new Map());
  }
  const names = new Set(fs.readdirSync(folder).filter(name => /^[a-f0-9]{64}\.json$/.test(name)));
  for (const name of index.keys()) if (!names.has(name)) index.delete(name);
  const revisions = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    const archived = path.join(folder, name);
    try {
      const stat = fs.statSync(archived, { bigint: true });
      const stamp = [stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(":");
      let entry = index.get(name);
      if (entry?.stamp !== stamp) {
        const { metadata, sketches, shopUpgrades } = JSON.parse(fs.readFileSync(archived, "utf8"));
        if (!metadata || !sketches || Array.isArray(sketches)) throw new Error("Missing catalog records");
        const bundle = { dataMetadata: metadata, sketches, shopUpgrades };
        entry = { stamp, revision: { id, gameVersion: metadata.gameVersion, buildId: metadata.buildId, capturedAt: metadata.capturedAt },
          path: archived, fingerprint: catalogFingerprint(bundle), legacyFingerprint: catalogFingerprint(bundle, { legacy: true }),
          names: Object.entries(sketches).map(([key, sketch]) => [key, sketch.name]) };
        index.set(name, entry);
      }
      revisions.push(entry);
    } catch (error) {
      index.delete(name);
      warnings.push(`Unreadable catalog revision ${id}: ${error.message}`);
    }
  }
  return revisions;
}

function compareRevisions(a, b) {
  return String(b.capturedAt).localeCompare(String(a.capturedAt)) || b.id.localeCompare(a.id);
}

function historyEntries(file, warnings) {
  return historyFolders(file).flatMap(folder => indexedRevisions(folder, warnings));
}

export function catalogRevisions(file, { previousNames, warnings = [] } = {}) {
  const revisions = new Map();
  for (const entry of historyEntries(file, warnings)) {
    if (revisions.has(entry.revision.id)) continue;
    revisions.set(entry.revision.id, entry.revision);
    if (previousNames) for (const [key, label] of entry.names) previousNames(key, label);
  }
  return [...revisions.values()].sort(compareRevisions);
}

export function findReplayCatalog(file, { catalogRevision, catalogHash, readBundle }) {
  if (catalogRevision != null && (typeof catalogRevision !== "string" || !/^[a-f0-9]{64}$/.test(catalogRevision))) {
    throw Object.assign(new Error("Unknown catalog revision."), { status: 400 });
  }
  // Prefer the recorded revision when present; the fingerprint also makes
  // histories created before revision IDs and timestamp-only refreshes replayable.
  if (catalogRevision && path.extname(file) === ".json") {
    for (const folder of historyFolders(file)) {
      try {
        const archived = readBundle(path.join(folder, catalogRevision + ".json"));
        if (matchesCatalogFingerprint(archived, catalogHash)) return { bundle: archived, archived: true };
      } catch {
        // The saved revision might be absent or damaged. Try the matching catalog by content.
      }
    }
  }
  try {
    const current = readBundle(file);
    if (matchesCatalogFingerprint(current, catalogHash)) return { bundle: current, archived: false };
  } catch {
    // A matching archived catalog can still replay when the current one is missing or damaged.
  }
  if (path.extname(file) === ".json") {
    const revisions = historyEntries(file, []).sort((a, b) => compareRevisions(a.revision, b.revision));
    for (const entry of revisions) {
      if (entry.fingerprint !== catalogHash && entry.legacyFingerprint !== catalogHash) continue;
      try {
        const archived = readBundle(entry.path);
        if (matchesCatalogFingerprint(archived, catalogHash)) return { bundle: archived, archived: true };
      } catch {
        // A catalog can go away while an old history is being resolved.
      }
    }
  }
  throw Object.assign(new Error("The catalog has changed and the matching revision is unavailable. Run a new analysis instead."), { status: 409 });
}

export function diffCatalogs(before, after) {
  const changes = [];
  function diff(field, oldValue, newValue) {
    if (isDeepStrictEqual(oldValue, newValue)) return;
    if ([oldValue, newValue].every(value => value && typeof value === "object" && !Array.isArray(value))) {
      for (const key of new Set([...Object.keys(oldValue), ...Object.keys(newValue)])) diff(field + "." + key, oldValue[key], newValue[key]);
    } else changes.push({ field, before: oldValue ?? null, after: newValue ?? null });
  }
  for (const section of ["sketches", "shopUpgrades"]) {
    diff(section, before[section] ?? {}, after[section] ?? {});
    const oldOrder = Object.keys(before[section] ?? {}), newOrder = Object.keys(after[section] ?? {});
    const commonBefore = oldOrder.filter(id => Object.hasOwn(after[section] ?? {}, id));
    const commonAfter = newOrder.filter(id => Object.hasOwn(before[section] ?? {}, id));
    if (commonBefore.some((id, i) => commonAfter[i] !== id)) changes.push({ field: section + ".order", before: oldOrder, after: newOrder });
  }
  return changes;
}
