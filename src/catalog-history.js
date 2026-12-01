import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

function historyFolder(file) {
  return path.join(path.dirname(file), "." + path.basename(file) + ".history");
}

export function archiveCatalog(file, catalog) {
  const text = JSON.stringify(catalog) + "\n";
  const id = createHash("sha256").update(text).digest("hex");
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
  const archived = path.join(historyFolder(file), id + ".json");
  if (!fs.existsSync(archived)) throw Object.assign(new Error("This catalog revision is unavailable."), { status: 404 });
  return archived;
}

const historyIndexes = new Map();

// Keep compact names and metadata. A changed file is indexed again on its next read.
export function catalogRevisions(file, { previousNames, warnings = [] } = {}) {
  const folder = historyFolder(file);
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
        const { metadata, sketches } = JSON.parse(fs.readFileSync(archived, "utf8"));
        if (!metadata || !sketches || Array.isArray(sketches)) throw new Error("Missing catalog records");
        entry = { stamp, revision: { id, gameVersion: metadata.gameVersion, buildId: metadata.buildId, capturedAt: metadata.capturedAt },
          names: Object.entries(sketches).map(([key, sketch]) => [key, sketch.name]) };
        index.set(name, entry);
      }
      revisions.push(entry.revision);
      if (previousNames) for (const [key, label] of entry.names) previousNames(key, label);
    } catch (error) {
      index.delete(name);
      warnings.push(`Unreadable catalog revision ${id}: ${error.message}`);
    }
  }
  return revisions.sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)) || b.id.localeCompare(a.id));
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
    if (oldOrder.length === newOrder.length && oldOrder.every(id => Object.hasOwn(after[section] ?? {}, id))
        && oldOrder.some((id, i) => newOrder[i] !== id)) changes.push({ field: section + ".order", before: oldOrder, after: newOrder });
  }
  return changes;
}
