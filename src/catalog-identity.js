// @ts-check
import { createHash } from "node:crypto";

export function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

export function archivedCatalogText(catalog) {
  return JSON.stringify(catalog) + "\n";
}

function sortedKeys(key, value) {
  if (key === "availableSketches" || !value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
}

export function catalogFingerprint({ sketches = {}, dataMetadata = null, shopUpgrades, skillTree }, { legacy = false } = {}) {
  const metadata = dataMetadata && !legacy ? Object.fromEntries(Object.entries(dataMetadata).filter(([key]) => key !== "capturedAt")) : dataMetadata;
  // Sketch, shop and skill ordering affect redraw sampling and the planner's tie breaks.
  return sha256(JSON.stringify({ sketches: Object.entries(sketches), dataMetadata: metadata,
    shopUpgrades: shopUpgrades && Object.entries(shopUpgrades),
    ...(skillTree && { skillTree: Object.entries(skillTree) }) }, sortedKeys));
}

export function matchesCatalogFingerprint(bundle, expected, actual = catalogFingerprint(bundle)) {
  return expected === actual || expected === catalogFingerprint(bundle, { legacy: true });
}
