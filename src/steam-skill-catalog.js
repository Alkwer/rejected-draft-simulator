// @ts-check
// Keep installed skill tree definitions separate from user-supplied save fields.
export const STEAM_SKILL_CATALOG = Symbol("Steam skill tree catalog");

const RARITIES = new Set(["scrap", "rough", "framed", "opus", "masterpiece"]);
const DECIMAL_AMOUNT = /^\+?(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i;

function normalizeDecimalAmount(raw) {
  const match = String(raw).trim().match(DECIMAL_AMOUNT);
  if (!match) return null;
  const [whole, fraction = ""] = match[1].split(".");
  const digits = whole + fraction;
  const first = digits.search(/[1-9]/);
  const scale = Number(match[2] ?? 0);
  if (!Number.isSafeInteger(scale)) return null;
  if (first < 0) return { mantissa: 0, exponent: 0, text: "0" };
  let mantissa = Number(`${digits[first]}.${digits.slice(first + 1, first + 17)}`);
  let exponent = scale + (whole.length - first - 1);
  while (mantissa >= 10) { mantissa /= 10; exponent++; }
  while (mantissa < 1) { mantissa *= 10; exponent--; }
  if (!Number.isFinite(mantissa) || !Number.isSafeInteger(exponent)) return null;
  return { mantissa, exponent, text: `${mantissa}e${exponent}` };
}

function splitTopLevelObjects(arrayBody) {
  const objects = [];
  let start = -1;
  let depth = 0;
  let quote = "";
  for (let i = 0; i < arrayBody.length; i++) {
    const ch = arrayBody[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        objects.push(arrayBody.slice(start + 1, i));
        start = -1;
      }
    }
  }
  return objects;
}

function parseObjectFields(body) {
  const fields = new Map();
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let i = 0; i <= body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (i === body.length || (!depth && ch === ",")) {
      const segment = body.slice(start, i).trim();
      if (segment) {
        const match = /^([\w$]+)\s*:\s*([\s\S]+)$/.exec(segment);
        if (match) fields.set(match[1], match[2].trim());
      }
      start = i + 1;
    } else if ("[{(".includes(ch)) depth++;
    else if ("]})".includes(ch)) depth--;
  }
  return fields;
}

function unquote(raw) {
  if (!raw || raw[0] !== '"' || raw[raw.length - 1] !== '"') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseDecimalAmount(raw) {
  if (!raw) return null;
  const wrapped = /^new [\w$]+\(([^)]+)\)$/.exec(raw)?.[1]?.trim() ?? raw.trim();
  const text = wrapped[0] === '"' ? unquote(wrapped) : wrapped;
  return text == null ? null : normalizeDecimalAmount(text);
}

function parseRarityLock(raw) {
  if (!raw) return undefined;
  const match = /^\{([\s\S]*)\}$/.exec(raw);
  if (!match) return null;
  const fields = parseObjectFields(match[1]);
  const rarity = unquote(fields.get("rarity"));
  const count = Number(fields.get("count"));
  if (!rarity || !RARITIES.has(rarity) || !Number.isSafeInteger(count) || count < 1) return null;
  return { rarity, count };
}

export function parseSteamSkillTree(source) {
  const start = source.search(/\[\{id:"root",name:/);
  if (start < 0) throw new Error("Missing Steam skill tree definitions.");
  let depth = 0;
  let quote = "";
  let end = -1;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) throw new Error("Incomplete Steam skill tree definitions.");

  const catalog = {};
  const records = splitTopLevelObjects(source.slice(start + 1, end));
  if (!records.length) throw new Error("Missing Steam skill tree definitions.");
  for (const body of records) {
    const fields = parseObjectFields(body);
    const id = unquote(fields.get("id"));
    const name = unquote(fields.get("name"));
    const effectType = unquote(fields.get("effectType"));
    const maxLevel = Number(fields.get("maxLevel"));
    const effectPerLevel = Number(fields.get("effectPerLevel"));
    const baseCost = parseDecimalAmount(fields.get("baseCost"));
    const costMultiplier = parseDecimalAmount(fields.get("costMultiplier"));
    const rawParent = fields.get("parentId");
    const parentId = rawParent === "null" || rawParent === undefined ? null : unquote(rawParent);
    const category = fields.has("category") ? unquote(fields.get("category")) : undefined;
    const rarityLock = fields.has("rarityLock") ? parseRarityLock(fields.get("rarityLock")) : undefined;
    const sketchLockId = fields.has("sketchLockId") ? unquote(fields.get("sketchLockId")) : undefined;

    if (!id || !name || !effectType || Object.hasOwn(catalog, id)
      || !Number.isSafeInteger(maxLevel) || maxLevel < 1
      || !Number.isFinite(effectPerLevel)
      || !baseCost || !costMultiplier
      || baseCost.mantissa <= 0
      || (costMultiplier.exponent < 0 || (costMultiplier.exponent === 0 && costMultiplier.mantissa < 1))
      || (rawParent !== "null" && rawParent !== undefined && !parentId)
      || (fields.has("category") && !category)
      || (fields.has("rarityLock") && !rarityLock)
      || (fields.has("sketchLockId") && !sketchLockId)) {
      throw new Error(`Unsupported Steam skill tree node: ${id ?? "(unknown)"}`);
    }
    catalog[id] = {
      id,
      name,
      maxLevel,
      effectPerLevel,
      effectType,
      baseCost: baseCost.text,
      costMultiplier: costMultiplier.text,
      parentId,
      ...(category && { category }),
      ...(rarityLock && { rarityLock }),
      ...(sketchLockId && { sketchLockId }),
    };
  }
  return catalog;
}
