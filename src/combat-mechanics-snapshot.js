import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const SCHEMA_VERSION = 1;
const IDENTIFIER = String.raw`[$\w]+`;
const NUMBER = String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const TARGETS = ["dark_tater", "cursed_marionette", "hyena_hulk", "sponge_mob", "transcendent_paragon"];

function uniqueMatch(source, expression) {
  const found = [...source.matchAll(expression)].map(match => match[1]);
  return found.length && found.every(value => value === found[0]) ? found[0] : null;
}

function assignmentOf(source, name) {
  if (!name) return "";
  const escaped = name.replaceAll("$", "\\$");
  const pattern = new RegExp(String.raw`(?:\b(?:const|let|var)\s+|[,;])\s*${escaped}\s*=\s*\([^()]*\)\s*=>\s*\{`, "g");
  const assignment = [...source.matchAll(pattern)];
  if (assignment.length !== 1) return "";
  const start = assignment[0].index + assignment[0][0].length - 1;
  const tokens = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[{}]/g;
  tokens.lastIndex = start;
  let depth = 0;
  for (let match = tokens.exec(source); match; match = tokens.exec(source)) {
    if (match[0] === "{") depth += 1;
    if (match[0] === "}" && --depth === 0) return source.slice(start, tokens.lastIndex);
  }
  return "";
}

function importedSkillFunction(storeSource, skillSource, localName) {
  if (!localName) return "";
  const bindings = /\bimport\s*\{([^}]+)\}\s*from\s*"\.\/data-skill-tree-[^"]+\.js"/.exec(storeSource)?.[1] ?? "";
  const imported = bindings.split(",").map(binding => binding.trim().split(/\s+as\s+/))
    .find(([name, local]) => (local ?? name) === localName)?.[0];
  if (!imported) return "";
  const exports = /\bexport\s*\{([^}]+)\}\s*;?\s*$/.exec(skillSource)?.[1] ?? "";
  const defined = exports.split(",").map(binding => binding.trim().split(/\s+as\s+/))
    .find(([name, exported]) => (exported ?? name) === imported)?.[0];
  return assignmentOf(skillSource, defined);
}

function hashSource(source) {
  return source ? createHash("sha256").update(source.replaceAll("\r\n", "\n")).digest("hex") : null;
}

function timer(loop, name) {
  const delay = uniqueMatch(loop, new RegExp(String.raw`\.${name}\s*\+\s*(${IDENTIFIER})`, "g"));
  if (!delay) return null;
  const value = uniqueMatch(loop, new RegExp(
    String.raw`(?:[,;]\s*|\b(?:const|let|var)\s+)${delay.replaceAll("$", "\\$")}\s*=\s*(${NUMBER})\s*/\s*${IDENTIFIER}`, "g",
  ));
  return value == null ? null : Number(value);
}

export function captureSteamCombatMechanics({ storeSource = "", sketchSource = "", skillSource = "", sketches = {} } = {}) {
  const loop = uniqueMatch(storeSource, /\bconsolidateCombatTick\s*:\s*([\s\S]*?)(?=,\s*startTrainingDummy\s*:)/g) ?? "";
  const resolveAttack = uniqueMatch(loop, new RegExp(String.raw`\bconst ${IDENTIFIER}=(${IDENTIFIER})\([^;]+\);\s*(?:if\()?\w+\(\),\w+\.featBattleFlags=\w+\.featBattleFlags`, "g"));
  const regenTick = uniqueMatch(loop, new RegExp(String.raw`=(${IDENTIFIER})\([^;]+?\)\.combatState,\w+\.lastRegenTick=`, "g"));
  const statusTick = uniqueMatch(loop, new RegExp(String.raw`\bconst ${IDENTIFIER}=(${IDENTIFIER})\([^;]+?\);\s*\w+=\w+\.combatState,\w+\.lastStatusTick=`, "g"));
  const attack = assignmentOf(storeSource, resolveAttack) || importedSkillFunction(storeSource, skillSource, resolveAttack);
  const regen = assignmentOf(storeSource, regenTick);
  const statuses = assignmentOf(storeSource, statusTick);
  const numberMatch = (source, expression) => {
    const value = uniqueMatch(source, new RegExp(expression, "g"));
    return value == null ? null : Number(value);
  };
  const constants = {
    regenTickMilliseconds: timer(loop, "lastRegenTick"),
    statusTickMilliseconds: timer(loop, "lastStatusTick"),
    counterDelayMilliseconds: numberMatch(loop, String.raw`\bconst ${IDENTIFIER}=(${NUMBER})/${IDENTIFIER};\s*\w+\.pendingCombatEffects\.push\(\{[^}]*type:"counter"`),
    slowPerStack: numberMatch(loop, String.raw`\(1\+${IDENTIFIER}\*(${NUMBER})\)\*\(1/\(1\+${IDENTIFIER}\*${NUMBER}\)\)\*\(${IDENTIFIER}>0\?`),
    hastePerStack: numberMatch(loop, String.raw`\(1\+${IDENTIFIER}\*${NUMBER}\)\*\(1/\(1\+${IDENTIFIER}\*(${NUMBER})\)\)\*\(${IDENTIFIER}>0\?`),
    bananaSlipAttackDelayMultiplier: numberMatch(loop, String.raw`\(1/\(1\+${IDENTIFIER}\*${NUMBER}\)\)\*\(${IDENTIFIER}>0\?(${NUMBER}):1\)`),
  };
  // The format suffix records the renderer's displayed unit, independent of any conversion detected in the combat code.
  const fields = Object.fromEntries([...sketchSource.matchAll(
    /\b(\w+):\{key:"\1",label:"[^"]*",baseValue:new [$\w]+\(([^)]+)\)[^{}]*format:\{decimals:(\d+),suffix:"([^"]*)"\}/g,
  )].map(([, field, base, decimals, suffix]) => [field, { base: Number.isFinite(Number(base)) ? Number(base) : base,
    decimals: Number(decimals), suffix }]).sort(([a], [b]) => a.localeCompare(b, "en")));
  const rawCapacity = uniqueMatch(skillSource, /[{,]\s*maxBattleSpeedup\s*:\s*([^,}]+)/g)?.trim();
  const base = rawCapacity && new RegExp("^" + NUMBER + "$", "i").test(rawCapacity) ? Number(rawCapacity) : null;
  const unit = uniqueMatch(skillSource, /\bkey\s*:\s*"maxBattleSpeedup"\s*,\s*format\s*:\s*"([^"]+)"/g);
  const fundamentals = { maxBattleSpeedup: { base: Number.isFinite(base) ? base : null, unit } };
  const functions = {
    consolidateCombatTick: hashSource(loop),
    resolveAttack: hashSource(attack),
    // Both branches of the adapter delegate the actual strike to the same function.
    attackImplementation: hashSource(assignmentOf(skillSource, uniqueMatch(attack, /\b([\w$]+)\(\.\.\.[\w$]+\)/g))),
    applyRegenerationTick: hashSource(regen),
    applyStatusTick: hashSource(statuses),
  };
  const fixtures = Object.fromEntries(TARGETS.filter(id => sketches[id]).map(id => {
    const { stats, immunities, vulnerability } = sketches[id];
    const speedsKnown = [constants.slowPerStack, constants.hastePerStack, constants.bananaSlipAttackDelayMultiplier]
      .every(Number.isFinite);
    const attackDelay = speedsKnown
      ? stats.attackSpeed * (1 + 10 * constants.slowPerStack) / (1 + 5 * constants.hastePerStack) * constants.bananaSlipAttackDelayMultiplier
      : null;
    return [id, { stats, immunities, vulnerability, timing: {
      attackDelayWith10Slow5HasteAndSlipMilliseconds: attackDelay,
      regenTickAtDoubleSpeedMilliseconds: constants.regenTickMilliseconds == null ? null : constants.regenTickMilliseconds / 2,
      statusTickAtDoubleSpeedMilliseconds: constants.statusTickMilliseconds == null ? null : constants.statusTickMilliseconds / 2,
    } }];
  }));
  return { schemaVersion: SCHEMA_VERSION, constants, fields, functions, fixtures, fundamentals };
}

export function diffSteamCombatMechanics(before, after) {
  if (!before) return { status: "baseline-missing", changes: [] };
  if (before.schemaVersion !== SCHEMA_VERSION || after?.schemaVersion !== SCHEMA_VERSION) {
    return { status: "incompatible", changes: [] };
  }
  const changes = [];
  function compare(field, oldValue, newValue) {
    if (isDeepStrictEqual(oldValue, newValue)) return;
    if (oldValue && newValue && typeof oldValue === "object" && typeof newValue === "object" &&
        !Array.isArray(oldValue) && !Array.isArray(newValue)) {
      for (const key of [...new Set([...Object.keys(oldValue), ...Object.keys(newValue)])].sort()) {
        compare(`${field}.${key}`, oldValue[key], newValue[key]);
      }
    } else {
      changes.push({ field, before: oldValue ?? null, after: newValue ?? null });
    }
  }
  for (const key of ["constants", "fields", "functions", "fixtures"]) compare(key, before[key], after[key]);
  // Earlier schema-1 snapshots predate the extraction of fundamental settings.
  compare("fundamentals", before.fundamentals ?? {}, after.fundamentals ?? {});
  return { status: "compared", changes };
}
