import { readAmount, reportAmount } from "./quintessence-amount.js";
import { toNumber } from "./save.js";
import { isDecimalAmountText } from "./steam-quintessence.js";

const DEFAULT_TARGET_WIN_RATE = 0.5;
export const DEFAULT_REWARD_WEIGHTS = {
  quintessence: 1,
  currency: 1,
  combat: 1,
  opus: 1,
  masterpiece: 1,
  winRate: 1,
  p90: 1,
  risk: 1,
  redraw: 1,
};

export const STRATEGY_PROFILES = Object.freeze([
  {
    id: "farm-q",
    label: "Farm Q",
    defaultMode: "safe-farm",
    targetWinRate: 0.5,
    goal: { type: "quintessence", multiplier: 10, minimum: 1000 },
    rewardWeights: { quintessence: 1.8, currency: 0.8, combat: 0.7, opus: 1.2, masterpiece: 0.5, risk: 1.2 },
  },
  {
    id: "farm-photon",
    label: "Farm Photon",
    defaultMode: "greedy-farm",
    targetWinRate: 0.45,
    goal: { type: "currency", currency: "Photon", multiplier: 10, minimum: 1000 },
    rewardWeights: { quintessence: 0.7, currency: 1.9, combat: 0.6, opus: 1.3, masterpiece: 0.4, risk: 0.7 },
  },
  {
    id: "farm-gold-leaf",
    label: "Farm Gold Leaf",
    defaultMode: "greedy-farm",
    targetWinRate: 0.45,
    goal: { type: "currency", currency: "Gold Leaf", multiplier: 10, minimum: 1000 },
    rewardWeights: { quintessence: 0.7, currency: 1.9, combat: 0.6, opus: 1.3, masterpiece: 0.4, risk: 0.7 },
  },
  {
    id: "farm-acrylic",
    label: "Farm Acrylic",
    defaultMode: "greedy-farm",
    targetWinRate: 0.45,
    goal: { type: "currency", currency: "Acrylic", multiplier: 10, minimum: 1000 },
    rewardWeights: { quintessence: 0.7, currency: 1.9, combat: 0.6, opus: 1.3, masterpiece: 0.4, risk: 0.7 },
  },
  {
    id: "3-masterpiece",
    label: "3 Masterpiece",
    defaultMode: "redraw-fishing",
    targetWinRate: 0.5,
    goal: { type: "masterpiece_count", count: 3 },
    rewardWeights: { quintessence: 0.5, currency: 0.6, combat: 1.2, opus: 1.1, masterpiece: 1.8, risk: 1, redraw: 1.5 },
  },
  {
    id: "4-masterpiece",
    label: "4 Masterpiece",
    defaultMode: "redraw-fishing",
    targetWinRate: 0.55,
    goal: { type: "masterpiece_count", count: 4 },
    rewardWeights: { quintessence: 0.5, currency: 0.5, combat: 1.4, opus: 1.1, masterpiece: 2, risk: 1.1, redraw: 1.7 },
  },
  {
    id: "transcendent-paragon",
    label: "Transcendent Paragon",
    defaultMode: "boss-approach",
    targetWinRate: 0.6,
    targetId: "transcendent_paragon",
    goal: { type: "target_win_rate" },
    rewardWeights: { quintessence: 0.4, currency: 0.2, combat: 2, opus: 0.8, masterpiece: 1.5, risk: 1.2, redraw: 0.8 },
  },
]);

export const STRATEGY_MODES = Object.freeze([
  {
    id: "safe-farm",
    label: "Safe farm",
    rewardMultipliers: { currency: 0.95, combat: 0.9, winRate: 1.6, p90: 1.5, risk: 1.7 },
  },
  {
    id: "greedy-farm",
    label: "Greedy farm",
    rewardMultipliers: { currency: 1.6, combat: 1.05, winRate: 0.65, p90: 0.45, risk: 0.35 },
  },
  {
    id: "boss-approach",
    label: "Boss approach",
    rewardMultipliers: { currency: 0.15, combat: 2, winRate: 1.1, p90: 0.8, risk: 0.9 },
  },
  {
    id: "redraw-fishing",
    label: "Redraw fishing",
    rewardMultipliers: { currency: 0.25, combat: 0.7, winRate: 0.9, p90: 0.7, risk: 0.7, redraw: 2 },
  },
]);

const PROFILE_BY_ID = Object.fromEntries(STRATEGY_PROFILES.map((profile) => [profile.id, profile]));
const MODE_BY_ID = Object.fromEntries(STRATEGY_MODES.map((mode) => [mode.id, mode]));

export function parseStrategyCurrencyGoals(value) {
  return readCurrencyGoals(value, false);
}

function readCurrencyGoals(value, requireSupportedAmount) {
  if (isBlank(value)) return {};
  const entries = typeof value === "string" ? value.split(",").map(fragment => {
    const match = fragment.match(/^([^=:]+)[=:](.*)$/);
    return [match?.[1]?.trim(), match?.[2]?.trim(), fragment.trim()];
  }) : typeof value === "object" && !Array.isArray(value) ? Object.entries(value)
    .map(([currency, amount]) => [currency.trim(), amount, currency]) : [[null, null, String(value)]];
  const goals = new Map();
  const invalid = [];
  for (const [currency, value, fragment] of entries) {
    const amount = isBlank(value) ? null : readAmount(value);
    const unsupported = !requireSupportedAmount && isDecimalAmountText(value);
    if (!currency || goals.has(currency) || (!amount && !unsupported)) {
      invalid.push(JSON.stringify(fragment));
    } else {
      goals.set(currency, amount == null ? value.trim() : reportAmount(amount));
    }
  }
  if (invalid.length) throw new Error(`Invalid currency goal: ${invalid.join(", ")}. Enter unique currency=amount pairs, such as Photon=1000.`);
  return Object.fromEntries(goals);
}

export function validateStrategyInputs(options = {}) {
  const errors = [];
  const checked = callback => {
    try { return callback(); } catch (error) { errors.push(error.message); }
  };
  const goalCurrencies = checked(() => readCurrencyGoals(options.goalCurrencies ?? options.goalCurrency, true));
  const rawQuintessence = options.goalQuintessence ?? options.goalQ;
  const goalQuintessence = checked(() => {
    if (isBlank(rawQuintessence)) return null;
    const goal = readAmount(rawQuintessence);
    if (!goal) throw new Error(`Invalid Quintessence goal: ${JSON.stringify(rawQuintessence)}. Enter a non-negative amount.`);
    return reportAmount(goal);
  });
  const strategyProfile = checked(() => inputProfileId(options.strategyProfile ?? options.profile));
  const strategyMode = checked(() => {
    const raw = options.strategyMode ?? options.mode;
    return isBlank(raw) ? null : resolveStrategyMode(raw).id;
  });
  const compareProfiles = checked(() => {
    const raw = options.compareProfiles ?? options.profileIds;
    const values = isBlank(raw) ? [] : typeof raw === "string" ? raw.split(",")
      : raw && typeof raw === "object" ? Object.values(raw) : [raw];
    return values.map(value => inputProfileId(value, false)).filter(Boolean);
  });
  const targetWinRate = checked(() => {
    const raw = options.targetWinRate;
    if (isBlank(raw)) return null;
    const rate = numericInput(raw);
    if (!(rate > 0 && rate < 1)) throw new Error(`Invalid target win rate: ${JSON.stringify(raw)}. Enter a probability greater than 0 and less than 1.`);
    return rate;
  });
  const softcapSeconds = checked(() => {
    const raw = options.softcapSeconds;
    if (isBlank(raw)) return null;
    const seconds = numericInput(raw);
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`Invalid time to softcap: ${JSON.stringify(raw)}. Enter a non-negative number of seconds.`);
    return seconds;
  });
  if (errors.length) throw new Error(errors.join(" "));
  return { goalCurrencies, goalQuintessence, strategyProfile, strategyMode, compareProfiles, targetWinRate, softcapSeconds };
}

function isBlank(value) {
  return value == null || typeof value === "string" && !value.trim();
}

function numericInput(value) {
  return typeof value === "number" || isDecimalAmountText(value) ? Number(value) : NaN;
}

function inputProfileId(value, allowCustom = true) {
  if (isBlank(value)) return null;
  const id = typeof value === "string" ? normalizeProfileId(value) : "";
  if (Object.hasOwn(PROFILE_BY_ID, id) || allowCustom && id === "custom") return id;
  throw new Error(`Unknown strategy profile: ${JSON.stringify(value)}.`);
}

export function resolveStrategyProfile(value, { targetId } = {}) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const id = normalizeProfileId(value.id);
    const base = Object.hasOwn(PROFILE_BY_ID, id) ? PROFILE_BY_ID[id] : createCustomProfile({ targetId });
    return {
      ...base,
      ...value,
      id: normalizeProfileId(value.id ?? base.id),
      rewardWeights: { ...base.rewardWeights, ...value.rewardWeights },
    };
  }
  const id = inputProfileId(value);
  return id == null || id === "custom" ? createCustomProfile({ targetId }) : PROFILE_BY_ID[id];
}

export function resolveTargetWinRate(profile, override) {
  if (profile == null || typeof profile !== "object") profile = resolveStrategyProfile(profile);
  return toNumber(override ?? profile.targetWinRate, DEFAULT_TARGET_WIN_RATE);
}

export function resolveStrategyMode(value) {
  if (isBlank(value)) return MODE_BY_ID["greedy-farm"];
  const id = typeof value === "string" ? normalizeProfileId(value) : "";
  if (Object.hasOwn(MODE_BY_ID, id)) return MODE_BY_ID[id];
  throw new Error(`Unknown strategy mode: ${JSON.stringify(value)}.`);
}

function createCustomProfile({ targetId } = {}) {
  return {
    id: "custom",
    label: targetId ? `Custom: ${targetId}` : "Custom",
    defaultMode: "greedy-farm",
    targetWinRate: DEFAULT_TARGET_WIN_RATE,
    goal: { type: "custom" },
    rewardWeights: DEFAULT_REWARD_WEIGHTS,
  };
}

function normalizeProfileId(value) {
  if (!value || value === true) return "";
  return String(value)
    .trim()
    .toLowerCase()
    .replaceAll("_", "-")
    .replace(/\s+/g, "-");
}
