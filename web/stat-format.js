// @ts-check
// Catalog records use code keys and raw integers. These helpers turn them into the labels and numbers the dashboard shows.
const statLabels = {
  maxHp: "Max HP",
  hp: "HP",
  armorPen: "Armor penetration",
  attackSpeed: "Attack speed",
  minDamage: "Min damage",
  maxDamage: "Max damage",
  critChance: "Crit chance",
  critDamage: "Crit damage",
  critDmg: "Crit damage",
};

export function statLabel(key) {
  const text = String(key ?? "");
  if (Object.hasOwn(statLabels, text)) return statLabels[text];
  const words = text
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .replace(/\bhp\b/g, "HP")
    .replace(/\bdmg\b/g, "damage");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Lowercase inline form of `statLabel` for embedding inside sentences (e.g. "max HP", "leap chance"). */
export function statLabelInline(key) {
  const label = statLabel(key);
  return /^HP\b/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatAmount(value) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return String(value ?? "");
  if (Math.abs(number) >= 1e9) return number.toExponential(2).replace("e+", "e");
  return grouped.format(number);
}
