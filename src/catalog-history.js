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

export function catalogRevisions(file) {
  const folder = historyFolder(file);
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => {
    const id = name.slice(0, -5);
    const { metadata } = JSON.parse(fs.readFileSync(resolveCatalogFile(file, id), "utf8"));
    return { id, gameVersion: metadata.gameVersion, buildId: metadata.buildId, capturedAt: metadata.capturedAt };
  }).sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)) || b.id.localeCompare(a.id));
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
