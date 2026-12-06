import { targetProfile } from "./target-profile.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { getPlannerPlayerStats } from "./save-analysis.js";
import { sketchForEncounter } from "./combat/steam-encounter.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { meditationStatPool } from "./steam-meditation.js";
import { boosterRestriction, getPreciseEraserEligibility, getSketchFightEligibility, sketchToolUnlockState } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

const MEDITATION_EXCLUDED_STATS = new Set(["maxHp", "attack", "attackSpeed", "minDamage", "maxDamage"]);
const GUARANTEE_RARITIES = new Set(["rough", "framed", "opus", "masterpiece"]);
const STAT_SCORE_SCALE = {
  maxHp: 0.25,
  attack: 0.35,
  armor: 0.35,
  regen: 0.5,
};

export function analyzeBuildAdvice({
  sketches = {},
  state = {},
  assumptions = combatAssumptionsFromSave(state),
  targetId,
  baseStats = null,
  currentRows = [],
  limit = 8,
} = {}) {
  const target = sketchForEncounter(sketches[targetId], assumptions) ?? { id: targetId, name: targetId, stats: {} };
  const profile = targetProfile(target, targetId);
  const savedStats = baseStats ?? getPlannerPlayerStats(state, Boolean(assumptions.steam));
  const stats = numericObject(savedStats);
  const activeIds = state.availableSketches == null ? Object.keys(sketches) : normalizeList(state.availableSketches);
  const activeItems = getActiveRunItems({ sketches, state, targetId, profile, activeIds });
  const toolAvailability = {
    booster: sketchToolUnlockState(state, "booster"),
    eraser: sketchToolUnlockState(state, "eraser"),
  };
  const allRanked = rankSketches({
    sketches: Object.fromEntries(Object.entries(sketches).filter(([id]) => id !== targetId)),
    profile,
    state,
  });

  return {
    targetPlan: createTargetPlan({ target, profile, stats }),
    biggestProblems: detectBuildProblems({ stats, target, profile }),
    toolAvailability,
    tools: {
      guarantee: createGuaranteeAdvice({ ranked: allRanked, state, limit }),
      booster: createBoosterAdvice({ activeItems, state, currentRows, limit }),
      eraser: activeIds.length || state.availableSketches == null
        ? createEraserAdvice({ target: sketches[targetId], state }) : [],
      meditation: createMeditationAdvice({ sketches, state, targetId, profile, limit, activeIds }),
    },
    activeRun: {
      finish: activeItems.filter((item) => item.score > 0).slice(0, limit),
      hide: activeItems.filter((item) => item.score < 0).slice(0, limit),
      avoid: activeItems.filter((item) => item.score === 0).slice(0, limit),
      bestNextRewards: activeItems.filter((item) => item.score > 0).slice(0, limit),
    },
  };
}

function createTargetPlan({ target, profile, stats }) {
  return {
    id: target.id,
    name: target.name ?? target.id,
    strategy: profile.strategy,
    tags: profile.tags,
    priorityStats: Object.entries(profile.statWeights)
      .sort(([, a], [, b]) => b - a)
      .map(([stat, weight]) => ({
        stat,
        weight,
        current: roundNumber(toNumber(stats[stat])),
      })),
  };
}

function detectBuildProblems({ stats, target, profile }) {
  const problems = [];
  const targetStats = numericObject(target.stats ?? {});
  const attack = toNumber(stats.attack);
  const targetRegen = toNumber(targetStats.regen);
  const targetHp = toNumber(targetStats.maxHp);
  const targetAttack = toNumber(targetStats.attack);
  const targetArmor = toNumber(targetStats.armor);

  if (targetRegen > 0 && attack < targetRegen * 1.5 || targetHp > 0 && attack > 0 && attack < targetHp / 200) {
    problems.push(problem("damage_low", "attack", stats.attack, Math.max(targetRegen * 1.5, targetHp / 200), "Raw damage may be too low for this target's HP/regen."));
  }
  const targetArmorPenImmune = Array.isArray(target.immunities) && target.immunities.includes("armorPen");
  if (targetArmor > 0 && !targetArmorPenImmune && toNumber(stats.armorPen) < targetArmor * toNumber(profile.minimums.armorPenRatio, 0.5)) {
    problems.push(problem("armor_pen_low", "armorPen", stats.armorPen, targetArmor * toNumber(profile.minimums.armorPenRatio, 0.5), "Armor penetration is behind the target's armor."));
  }
  if (targetAttack > 0 && toNumber(stats.maxHp) < targetAttack * toNumber(profile.minimums.maxHpRatio, 5)) {
    problems.push(problem("sustain_low", "maxHp", stats.maxHp, targetAttack * toNumber(profile.minimums.maxHpRatio, 5), "Effective HP/sustain is the likely survival bottleneck."));
  }

  for (const [stat, threshold] of Object.entries(profile.minimums)) {
    if (stat.endsWith("Ratio")) continue;
    if (toNumber(stats[stat]) < threshold) {
      problems.push(problem(minimumProblemCode(stat), stat, stats[stat], threshold, `${stat} is below this target profile's practical floor.`));
    }
  }

  return problems
    .map((item) => ({ ...item, severity: roundNumber(item.target <= 0 ? 1 : Math.max(0, (item.target - item.current) / item.target)) }))
    .sort((a, b) => b.severity - a.severity)
    .slice(0, 8);
}

function problem(code, stat, current, target, message) {
  return {
    code,
    stat,
    current: roundNumber(toNumber(current)),
    target: roundNumber(toNumber(target)),
    message,
  };
}

function getActiveRunItems({ sketches, state, targetId, profile, activeIds }) {
  return rankSketches({
    sketches: Object.fromEntries(activeIds
      .filter((id) => id !== targetId)
      .filter((id) => getSketchFightEligibility(sketches[id], state).eligible)
      .map((id) => [id, sketches[id]])
      .filter(([, sketch]) => Boolean(sketch))),
    profile,
    state,
  });
}

function rankSketches({ sketches, profile, state }) {
  const hidden = new Set(normalizeList(state.hiddenSketches));
  return Object.values(sketches)
    .filter((sketch) => sketch && !hidden.has(sketch.id) && getSketchFightEligibility(sketch, state).reason !== "retired_sketch")
    .map((sketch) => scoreSketch({ sketch, profile, state }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return rarityRank(b.rarity) - rarityRank(a.rarity);
    });
}

function scoreSketch({ sketch, profile, state }) {
  const reasons = [];
  let score = rarityBaseScore(sketch.rarity);
  for (const reward of sketch.rewards ?? []) {
    const statName = reward.statName;
    const weight = toNumber(profile.statWeights[statName]);
    const amount = toNumber(reward.amount);
    if (weight <= 0 || amount === 0) continue;
    const contribution = signedLogAmount(amount) * weight * toNumber(STAT_SCORE_SCALE[statName], 1);
    score += contribution;
    reasons.push(`${statName} ${formatSigned(amount)}`);
  }

  for (const reward of sketch.currencyRewards ?? []) {
    const amount = toNumber(reward.amount);
    if (amount <= 0) continue;
    score += Math.log10(1 + amount) * 0.25;
    reasons.push(`${reward.name} ${formatSigned(amount)}`);
  }

  const selected = isGuaranteedSelected({ state, id: sketch.id });
  return {
    id: sketch.id,
    name: sketch.name ?? sketch.id,
    rarity: sketch.rarity ?? "unknown",
    score: roundNumber(score),
    alreadyGuaranteed: selected,
    reasons,
  };
}

function signedLogAmount(amount) {
  const magnitude = Math.log10(1 + Math.abs(amount));
  return amount >= 0 ? magnitude : -magnitude * 1.5;
}

function createGuaranteeAdvice({ ranked, state, limit }) {
  return ranked
    .filter((item) => item.score > 0)
    .filter((item) => GUARANTEE_RARITIES.has(item.rarity))
    .slice(0, limit)
    .map((item) => ({
      ...item,
      action: item.alreadyGuaranteed ? "keep_guaranteed" : "guarantee_if_slot_available",
    }));
}

function createBoosterAdvice({ activeItems, state, currentRows, limit }) {
  const boosted = new Set(normalizeList(state.boostedSketchIds));
  const maxUses = 1 + toNumber(state.fundamentals?.rewardBoosterUses);
  let remainingUses = Math.max(0, maxUses - boosted.size);
  const winRates = new Map(currentRows.filter((row) => !row.hidden && row.winRate != null)
    .map((row) => [row.id, toNumber(row.winRate, null)]));
  return activeItems
    .filter((item) => item.score > 0 && (boosted.has(item.id) || !boosterRestriction(item, state)))
    .sort((a, b) => Number(boosted.has(b.id)) - Number(boosted.has(a.id))
      || b.score * (winRates.get(b.id) ?? 0) - a.score * (winRates.get(a.id) ?? 0)
      || b.score - a.score)
    .slice(0, limit)
    .map((item) => {
      if (boosted.has(item.id)) return { ...item, action: "already_boosted" };
      const winRate = winRates.get(item.id) ?? null;
      if (remainingUses <= 0 || winRate === 0) return { ...item, action: "save_for_later", winRate, conditional: true };
      if (winRate == null) return { ...item, action: "verify_win_rate", winRate, conditional: true };
      remainingUses -= 1;
      return { ...item, action: "boost", winRate, conditional: true };
    });
}

function createEraserAdvice({ target, state }) {
  if (!target) return [];
  const erased = new Set(normalizeList(state.erasedSketchIds));
  const maxUses = 1 + toNumber(state.fundamentals?.preciseEraserUses);
  const remainingUses = Math.max(0, maxUses - erased.size);
  const availability = getSketchFightEligibility(target, state);
  const eligibility = availability.eligible ? getPreciseEraserEligibility(target, state) : availability;
  let action = "no_eraser_uses";
  let reason = "No Precise Eraser uses are currently available.";
  if (!availability.eligible) {
    action = "not_eligible";
    reason = eligibility.message;
  } else if (erased.has(target.id)) {
    action = "already_erased";
    reason = "Precise Eraser is already applied to the selected target.";
  } else if (!eligibility.eligible) {
    action = "not_eligible";
    reason = eligibility.message;
  } else if (remainingUses > 0) {
    action = "erase_target";
    reason = "Precise Eraser has the highest direct value on the selected target.";
  }

  return [{
    id: target.id,
    name: target.name ?? target.id,
    rarity: target.rarity ?? "unknown",
    action,
    reasonCode: eligibility.reason,
    reason,
  }];
}

function createMeditationAdvice({ sketches, state, targetId, profile, limit, activeIds }) {
  const hidden = new Set(normalizeList(state.hiddenSketches));
  return activeIds
    .filter((id) => id !== targetId && !hidden.has(id))
    .filter((id) => getSketchFightEligibility(sketches[id], state).reason !== "retired_sketch")
    .filter((id) => remainingSketchVictories(state, id) > 0 || toNumber(state.fundamentals?.beyondMaxVictories) > 0)
    .map((id) => meditationScore({ sketch: sketches[id], profile, state }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function meditationScore({ sketch, profile, state }) {
  if (!sketch) return { id: null, score: 0, stats: [] };
  const rawStats = Object.keys(sketch.stats ?? {});
  const eligible = isFullSteamSave(state)
    ? meditationStatPool(rawStats, state.fundamentals)
    : rawStats.filter((stat) => !MEDITATION_EXCLUDED_STATS.has(stat));
  const stats = eligible
    .filter((stat) => toNumber(profile.statWeights[stat]) > 0)
    .sort((a, b) => toNumber(profile.statWeights[b]) - toNumber(profile.statWeights[a]));
  const score = stats.reduce((sum, stat) => sum + toNumber(profile.statWeights[stat]), 0);
  return {
    id: sketch.id,
    name: sketch.name ?? sketch.id,
    rarity: sketch.rarity ?? "unknown",
    score: roundNumber(score),
    stats,
    action: "meditate_if_available",
  };
}

function isGuaranteedSelected({ state, id }) {
  return ["rough", "framed", "opus", "masterpiece"].some((rarity) => normalizeList(state.guaranteedSketchSelections?.[rarity]).includes(id));
}

function statToCode(stat) {
  return String(stat).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function minimumProblemCode(stat) {
  if (stat.endsWith("Chance")) return `${statToCode(stat.replace(/Chance$/, ""))}_low`;
  return `${statToCode(stat)}_low`;
}

function rarityBaseScore(rarity) {
  if (rarity === "masterpiece") return 0.8;
  if (rarity === "opus") return 0.5;
  if (rarity === "framed") return 0.2;
  if (rarity === "rough") return 0;
  return 0;
}

function rarityRank(rarity) {
  return { rough: 1, framed: 2, opus: 3, masterpiece: 4 }[rarity] ?? 0;
}

function numericObject(raw = {}) {
  const result = {};
  for (const [key, value] of Object.entries(raw ?? {})) result[key] = toNumber(value);
  return result;
}

function normalizeList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value instanceof Set) return [...value].filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === "object") return Object.values(value).filter(Boolean);
  return [];
}

function formatSigned(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return `${number >= 0 ? "+" : ""}${roundNumber(number)}`;
}

function roundNumber(value) {
  if (!Number.isFinite(value)) return 0;
  if (Number.isInteger(value)) return value;
  return Math.round(value * 1e6) / 1e6;
}
