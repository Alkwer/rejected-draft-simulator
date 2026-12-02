import {
  projectVictories,
  SECRET_STASH_COST,
  SHOP_UPGRADES,
  upgradeCost,
} from "./route.js";
import { currencyGeneratorIncome } from "./currency-generators.js";
import { addAmounts, amountLogValue, amountRatio, currencyGap, forecastQuintessence, quintessenceGap, quintessencePerSecond, readAmount, reportAmount,
  scaleAmount, subtractAmounts } from "./quintessence-amount.js";
import { RewardProjectionError } from "./rewards.js";
import { isFullSteamSave, toNumber } from "./save.js";
import {
  areStatUpgradesAvailable, missingUpgradeSkill, SECRET_STASH_ID, shopUpgradesForState, spendUpgradeCurrency, upgradeSpend,
} from "./shop-upgrades.js";
import { createSteamStatProjection } from "./steam-stat-projection.js";

const SPECIAL_CURRENCIES = ["Photon", "Gold Leaf"];
const DEFAULT_FARM_SECONDS = 3600;

const DEFAULT_STAT_WEIGHTS = {
  maxHp: 0.8,
  attack: 2.2,
  attackSpeed: 2,
  minDamage: 1.2,
  maxDamage: 1.2,
  armor: 1,
  armorPen: 2,
  regen: 1,
  accuracy: 1.6,
  burnDamage: 2.4,
  poisonChance: 1.6,
  slowChance: 1.4,
  frailtyChance: 1.8,
  freezeChance: 2,
  blockChance: 1.5,
  hasteChance: 1.6,
  energyWaveChance: 1.5,
};

export function createEconomyPlan({
  state = {},
  baseStats = isFullSteamSave(state) ? state.playerStats : state.currentRunStats ?? state.battleStats ?? state.playerStats,
  sketches = {},
  currentRows = [],
  targetStatWeights = {},
  rewardWeights = {},
  goalCurrencies = {},
  goalQuintessence = null,
  farmSeconds = DEFAULT_FARM_SECONDS,
  softcap = null,
  softcapSeconds = null,
  referenceTimeMs = Date.now(),
  runEV = null,
  profile = null,
} = {}) {
  const windowSeconds = Math.max(0, toNumber(farmSeconds, DEFAULT_FARM_SECONDS));
  const stats = numericObject(baseStats);
  const currencies = state.currencies ?? {};
  const shopUpgrades = analyzeShopUpgrades({
    state,
    stats,
    currencies,
    targetStatWeights,
    rewardWeights,
  });
  const purchasePlan = createPurchasePlan(shopUpgrades, currencies, state);
  const generatorEV = createGeneratorEV({ state, windowSeconds });
  const savedSoftcapSeconds = resolveSoftcapSeconds(state, softcapSeconds, referenceTimeMs);
  const ownSoftcap = !softcap && forecastQuintessence(state, Math.max(windowSeconds, savedSoftcapSeconds ?? 0)).projection;
  const effectiveSoftcapSeconds = softcap ? softcap.secondsToSoftcap
    : ownSoftcap && ownSoftcap.status !== "unsupported" ? ownSoftcap.secondsToSoftcap
      : !ownSoftcap || softcapSeconds != null ? savedSoftcapSeconds : null;
  const softcapEV = createSoftcapEV({
    state,
    seconds: effectiveSoftcapSeconds,
    runEV,
    softcap,
    modelReason: ownSoftcap?.reason,
  });
  const secretStash = createSecretStashEV({
    state,
    shopUpgrades,
    generatorEV,
    profile,
  });
  const specialCurrencies = createSpecialCurrencyModels({
    state,
    goalCurrencies,
    runEV,
    generatorEV,
  });
  const currencyForecasts = createCurrencyForecasts({
    state,
    goalCurrencies,
    runEV,
    generatorEV,
  });
  const wastedRewards = detectWastedRewards({
    state,
    stats,
    sketches,
    currentRows,
    targetStatWeights,
    goalCurrencies,
  });
  const bottlenecks = detectCurrencyBottlenecks({
    state,
    goalCurrencies,
    shopUpgrades,
    generatorEV,
    runEV,
    specialCurrencies,
    goalQuintessence,
  });

  return {
    shopUpgrades,
    purchasePlan,
    softcapEV,
    generatorEV,
    secretStash,
    specialCurrencies,
    currencyForecasts,
    wastedRewards,
    bottlenecks,
  };
}

function analyzeShopUpgrades({ state, stats, currencies, targetStatWeights, rewardWeights }) {
  const fundamentals = state.fundamentals ?? {};
  const shopLevels = numericObject(state.shopLevels ?? {});
  const secretStashUnlocked = isSecretStashUnlocked(state);
  const steam = isFullSteamSave(state);
  const shopAvailable = areStatUpgradesAvailable(state);
  return Object.values(shopUpgradesForState(state, SHOP_UPGRADES))
    .map((upgrade) => {
      const level = Math.max(0, Math.floor(toNumber(shopLevels[upgrade.id])));
      const capped = upgrade.maxLevel != null && level >= upgrade.maxLevel;
      const requiredSkillId = missingUpgradeSkill(state, upgrade, secretStashUnlocked);
      const hiddenLocked = Boolean(requiredSkillId);
      const nextCost = capped ? null : upgradeCost({ upgrade, level, fundamentals, state });
      const cost = Number.isFinite(nextCost) ? nextCost : null;
      const { current: currentCurrency, ready: canAfford } = currencyGap(currencies[upgrade.currency], cost, roundNumber);
      const statWeight = statUpgradeWeight({ statName: upgrade.statName, targetStatWeights, rewardWeights });
      const effect = capped ? { multiplier: 1, percent: 0 } : steam
        ? steamUpgradeEffect({ state, stats, upgrade, level }) : marginalUpgradeEffect({ upgrade, level });
      const statGain = effect?.statGain;
      const marginalEffect = { multiplier: effect?.multiplier ?? null, percent: effect?.percent ?? null };
      const affordable = shopAvailable && cost != null && canAfford === true && !hiddenLocked && !capped;
      const marginalStatGain = steam ? statGain ?? null : marginalUpgradeStatGain({ stats, upgrade, marginalEffect });
      const score = statWeight * Math.max(0, marginalEffect.percent ?? Math.log1p(statGain ?? 0) * 100);
      const roi = cost > 0 ? score / Math.log10(10 + cost) : 0;
      const recommendation = capped
        ? "capped"
        : !shopAvailable
          ? "locked_universe"
        : hiddenLocked
          ? requiredSkillId === SECRET_STASH_ID ? "locked_secret_stash" : "locked_required_skill"
          : cost == null || !effect
            ? "outside_numeric_range"
          : affordable && roi >= 0.15
            ? "buy_now"
            : canAfford === false && (!steam || score > 0)
              ? "delay_until_currency"
              : "low_roi";
      return {
        id: upgrade.id,
        statName: upgrade.statName,
        currency: upgrade.currency,
        level,
        nextLevel: capped ? null : level + 1,
        maxLevel: upgrade.maxLevel ?? null,
        cost,
        ...(cost != null && upgradeSpend(state, cost) !== cost && { spend: upgradeSpend(state, cost) }),
        currentCurrency,
        affordable,
        hidden: Boolean(upgrade.hidden),
        hiddenLocked,
        ...(upgrade.requiredSkillId && upgrade.requiredSkillId !== SECRET_STASH_ID && { requiredSkillId: upgrade.requiredSkillId }),
        capped,
        marginalEffect,
        marginalStatGain: marginalStatGain == null ? capped ? 0 : null : roundNumber(marginalStatGain),
        score: roundNumber(score),
        roi: roundNumber(roi),
        recommendation,
      };
    })
    .sort((a, b) => {
      const recommendationRank = { buy_now: 4, delay_until_currency: 3, locked_secret_stash: 2, low_roi: 1, capped: 0 };
      return (recommendationRank[b.recommendation] ?? 0) - (recommendationRank[a.recommendation] ?? 0)
        || toNumber(b.roi) - toNumber(a.roi)
        || String(a.id).localeCompare(String(b.id));
    });
}

function createPurchasePlan(shopUpgrades, currencies, state) {
  const remaining = { ...currencies };
  const buyNow = [];
  const delay = [];
  for (const item of shopUpgrades) {
    if (item.recommendation !== "buy_now" && item.recommendation !== "delay_until_currency") continue;
    const { current: currentCurrency, ready } = currencyGap(remaining[item.currency], item.cost);
    if (ready === false) {
      delay.push(item);
    } else if (ready === true && item.recommendation === "buy_now") {
      buyNow.push({ ...item, currentCurrency });
      spendUpgradeCurrency(state, remaining, item.currency, item.cost);
    }
  }
  const locked = shopUpgrades.filter((item) => item.recommendation === "locked_secret_stash");
  const capped = shopUpgrades.filter((item) => item.recommendation === "capped");
  return {
    decision: buyNow.length > 0 ? "buy_now" : delay.length > 0 ? "delay_until_currency" : locked.length > 0 ? "unlock_secret_stash" : "no_purchase",
    buyNow,
    delay: delay.slice(0, 8).map((item) => ({
      ...item, currentCurrency: reportAmount(readAmount(remaining[item.currency] ?? 0)),
      affordable: false, recommendation: "delay_until_currency",
    })),
    locked: locked.slice(0, 8),
    capped: capped.slice(0, 8),
  };
}

function createGeneratorEV({ state, windowSeconds }) {
  const currencies = {};
  for (const [currency, { baseRate, multiplier, perSecond }] of Object.entries(currencyGeneratorIncome(state))) {
    currencies[currency] = {
      baseRate: roundNumber(baseRate),
      multiplier: roundNumber(multiplier),
      perSecond: roundNumber(perSecond),
      windowExpected: reportAmount(scaleAmount(readAmount(perSecond), windowSeconds), roundNumber),
    };
  }
  return {
    windowSeconds,
    currencies,
    totalPerSecondValue: roundNumber(Object.values(currencies).reduce((sum, item) => sum + logValue(item.perSecond), 0)),
  };
}

function createSoftcapEV({ state, seconds, runEV, softcap, modelReason }) {
  if (seconds == null || !Number.isFinite(toNumber(seconds))) {
    return {
      decision: softcap?.decision ?? "unknown",
      reason: softcap?.reason ?? modelReason ?? "softcap_time_missing",
      secondsToSoftcap: null,
      waitQuintessence: null,
      waitCurrencies: {},
      waitValue: softcap?.waitValue ?? null,
      runValue: runEV?.totalValuePerRun ?? runEV?.totalValue ?? softcap?.runValue ?? null,
    };
  }
  const waitSeconds = Math.max(0, toNumber(seconds));
  const generator = createGeneratorEV({ state, windowSeconds: waitSeconds });
  const waitCurrencies = Object.fromEntries(Object.entries(generator.currencies).map(([currency, item]) => [currency, {
    expected: roundNumber(item.windowExpected),
    perSecond: item.perSecond,
  }]));
  const q = forecastQuintessence(state, waitSeconds);
  const waitQuintessence = q.accrued;
  const waitQValue = amountLogValue(waitQuintessence);
  const waitValue = waitQValue == null ? null : waitQValue
    + Object.values(waitCurrencies).reduce((sum, item) => sum + logValue(item.expected), 0);
  const runValue = runEV?.totalValuePerRun ?? runEV?.totalValue ?? softcap?.runValue ?? 0;
  const reached = waitSeconds === 0;
  return {
    decision: softcap?.decision ?? (reached ? "softcap_reached" : waitValue == null ? "unknown"
      : waitValue >= runValue ? "wait_softcap" : "finish_current_run"),
    reason: softcap?.reason ?? (reached ? "softcap_time_elapsed" : waitValue == null ? modelReason ?? "quintessence_income_unknown"
      : waitValue >= runValue ? "wait_value_beats_run" : "run_value_beats_wait"),
    secondsToSoftcap: roundNumber(waitSeconds),
    waitQuintessence: reportAmount(waitQuintessence, roundNumber),
    ...(q.projection && { quintessenceBasis: "pending" }),
    waitCurrencies,
    waitValue: roundNumber(waitValue),
    runValue: roundNumber(runValue),
  };
}

function createSecretStashEV({ state, shopUpgrades, generatorEV, profile }) {
  const unlocked = isSecretStashUnlocked(state);
  const gap = quintessenceGap(state.quintessence, SECRET_STASH_COST, roundNumber);
  const hiddenUpgrades = shopUpgrades
    .filter((item) => item.hidden && !item.requiredSkillId)
    .map((item) => ({
      ...item,
      materiality: secretUpgradeMateriality({ item, profile, generatorEV }),
    }))
    .sort((a, b) => materialityRank(b.materiality) - materialityRank(a.materiality) || toNumber(b.roi) - toNumber(a.roi));
  const qps = isFullSteamSave(state) ? null : quintessencePerSecond(state);
  return {
    cost: SECRET_STASH_COST,
    currentQuintessence: gap.current,
    missingQuintessence: gap.missing,
    unlocked,
    canUnlock: unlocked || gap.ready,
    paybackSeconds: roundNumber(amountRatio(gap.missing, qps)),
    hiddenUpgrades,
    materialUpgrades: hiddenUpgrades.filter((item) => item.materiality !== "low").slice(0, 5),
  };
}

function createSpecialCurrencyModels({ state, goalCurrencies, runEV, generatorEV }) {
  const result = {};
  for (const currency of SPECIAL_CURRENCIES) {
    result[currency] = {
      ...createCurrencyForecast({ state, goal: goalCurrencies?.[currency],
        required: Object.hasOwn(goalCurrencies ?? {}, currency), currency, runEV, generatorEV }),
      generatorPerSecond: generatorEV.currencies?.[currency] ? generatorEV.currencies[currency].perSecond : 0,
      runPerSecond: reportAmount(battleCurrencyPerSecond({ currency, runEV }), roundNumber),
      model: currency === "Photon" ? "late_game_milestone_currency" : "rare_milestone_currency",
    };
  }
  return result;
}

function createCurrencyForecasts({ state, goalCurrencies, runEV, generatorEV }) {
  const currencies = new Set([
    ...Object.keys(goalCurrencies ?? {}),
    ...Object.keys(runEV?.currencies ?? {}),
    ...SPECIAL_CURRENCIES,
  ]);
  return [...currencies]
    .map((currency) => {
      const explicitGoal = goalCurrencies?.[currency];
      const hasGoal = Object.hasOwn(goalCurrencies ?? {}, currency);
      const goal = hasGoal ? explicitGoal : scaleAmount(readAmount(state.currencies?.[currency] ?? 0), 10);
      return { currency, ...createCurrencyForecast({ state, goal, required: true, currency, runEV, generatorEV }) };
    })
    .filter((item) => item.ready == null || item.goal != null || readAmount(item.perSecond)?.m > 0 ||
      readAmount(item.expectedPerRun)?.m > 0)
    .sort((a, b) => {
      if (a.secondsToGoal == null && b.secondsToGoal != null) return 1;
      if (a.secondsToGoal != null && b.secondsToGoal == null) return -1;
      return readAmount(b.missing ?? 0).compare(readAmount(a.missing ?? 0)) || String(a.currency).localeCompare(String(b.currency));
    });
}

function createCurrencyForecast({ state, goal, required, currency, runEV, generatorEV }) {
  const gap = currencyGap(state.currencies?.[currency], goal, roundNumber, required);
  const perSecond = combinedCurrencyPerSecond({ currency, runEV, generatorEV });
  const item = runEV?.currencies?.[currency];
  const rawExpected = item?.expectedPerRun ?? item?.expected ?? 0;
  const expected = item?.passiveExpectedPerRun === null ? null : readAmount(rawExpected);
  return {
    ...gap,
    perSecond: reportAmount(perSecond, roundNumber),
    expectedPerRun: reportAmount(readAmount(rawExpected), roundNumber),
    secondsToGoal: roundNumber(amountRatio(gap.missing, perSecond)),
    runsToGoal: roundNumber(amountRatio(gap.missing, expected)),
  };
}

function detectWastedRewards({ sketches, currentRows, state, stats, targetStatWeights, goalCurrencies }) {
  const wasted = [];
  for (const row of currentRows) {
    if (row.hidden) continue;
    const sketch = sketches[row.id];
    if (!sketch) continue;
    let rewards = sketch.rewards ?? [];
    if (isFullSteamSave(state)) {
      try {
        rewards = projectVictories({ state, baseStats: stats, sketches, ids: [row.id] }).lastReward?.statRewards ?? [];
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        rewards = [];
      }
    }
    for (const reward of rewards) {
      const interval = reward.statName === "attackSpeed";
      const amount = toNumber(reward.amount);
      const gain = interval ? -amount : amount;
      const statWeight = toNumber(targetStatWeights[reward.statName], DEFAULT_STAT_WEIGHTS[reward.statName] ?? 0.25);
      if (gain <= 0) {
        wasted.push(wastedReward(row, "zero_or_negative_reward", `${reward.statName} ${roundNumber(amount)}`));
      } else if (statWeight <= 0.05) {
        wasted.push(wastedReward(row, "low_marginal_stat", reward.statName));
      }
    }
    for (const reward of sketch.currencyRewards ?? []) {
      const amount = readAmount(reward.amount);
      const goal = readAmount(goalCurrencies?.[reward.name]);
      if (!amount?.m) {
        wasted.push(wastedReward(row, "zero_or_negative_reward", `${reward.name} ${roundNumber(toNumber(reward.amount))}`));
      } else if (!goal?.m && amount.e < 0) {
        wasted.push(wastedReward(row, "tiny_non_goal_currency", reward.name));
      }
    }
  }
  return uniqueBy(wasted, (item) => `${item.id}:${item.reason}:${item.detail}`).slice(0, 12);
}

function detectCurrencyBottlenecks({ state, goalCurrencies, shopUpgrades, generatorEV, runEV, specialCurrencies, goalQuintessence }) {
  const bottlenecks = [];
  const currencies = state.currencies ?? {};
  for (const [currency, goal] of Object.entries(goalCurrencies ?? {})) {
    const { current, missing, ready } = currencyGap(currencies[currency], goal, roundNumber, true);
    if (ready !== false) continue;
    const perSecond = combinedCurrencyPerSecond({ currency, runEV, generatorEV });
    bottlenecks.push({
      type: "currency_goal",
      currency,
      reason: "goal_currency_missing",
      current,
      missing,
      perSecond: reportAmount(perSecond, roundNumber),
      secondsToClear: roundNumber(amountRatio(missing, perSecond)),
      severity: amountBottleneckSeverity(missing, perSecond),
    });
  }

  for (const item of shopUpgrades) {
    if (item.recommendation !== "delay_until_currency" || item.cost == null) continue;
    const { current, missing } = currencyGap(currencies[item.currency], item.cost, roundNumber);
    const perSecond = combinedCurrencyPerSecond({ currency: item.currency, runEV, generatorEV });
    bottlenecks.push({
      type: "shop_upgrade",
      currency: item.currency,
      reason: "upgrade_currency_shortfall",
      upgradeId: item.id,
      current,
      missing,
      perSecond: reportAmount(perSecond, roundNumber),
      secondsToClear: roundNumber(amountRatio(missing, perSecond)),
      severity: amountBottleneckSeverity(missing, perSecond) * 0.6,
    });
  }

  const qGap = quintessenceGap(state.quintessence, goalQuintessence, roundNumber);
  if (qGap.ready === false) {
    const forecast = forecastQuintessence(state, 3600, qGap.missing);
    const qps = forecast.rate;
    bottlenecks.push({
      type: "quintessence_goal",
      currency: "Quintessence",
      reason: "quintessence_missing",
      current: qGap.current,
      missing: qGap.missing,
      perSecond: reportAmount(qps, roundNumber),
      secondsToClear: forecast.projection ? roundNumber(forecast.projection.secondsToPendingGoal ?? null) : roundNumber(amountRatio(qGap.missing, qps)),
      ...(forecast.projection && { payout: "redraw", modelReason: forecast.projection.reason }),
      severity: amountBottleneckSeverity(qGap.missing, qps) * 0.8,
    });
  }

  for (const [currency, model] of Object.entries(specialCurrencies ?? {})) {
    if (model.ready !== false) continue;
    const exists = bottlenecks.some((item) => item.currency === currency && item.reason === "goal_currency_missing");
    if (!exists) {
      bottlenecks.push({
        type: "special_currency",
        currency,
        reason: "special_currency_missing",
        current: model.current,
        missing: model.missing,
        perSecond: model.perSecond,
        secondsToClear: model.secondsToGoal,
        severity: amountBottleneckSeverity(model.missing, readAmount(model.perSecond)) * 0.9,
      });
    }
  }

  return bottlenecks
    .sort((a, b) => toNumber(b.severity) - toNumber(a.severity) || String(a.currency).localeCompare(String(b.currency)))
    .map((item) => ({ ...item, severity: roundNumber(item.severity) }))
    .slice(0, 12);
}

function statUpgradeWeight({ statName, targetStatWeights, rewardWeights }) {
  const targetWeight = toNumber(targetStatWeights[statName], DEFAULT_STAT_WEIGHTS[statName] ?? 0.6);
  return targetWeight * Math.max(0.25, toNumber(rewardWeights.combat, 1));
}

function marginalUpgradeEffect({ upgrade, level }) {
  const oldMultiplier = 1 + upgrade.perLevel * level;
  const newMultiplier = 1 + upgrade.perLevel * (level + 1);
  const multiplier = upgrade.statName === "attackSpeed"
    ? oldMultiplier / newMultiplier
    : newMultiplier / oldMultiplier;
  const percent = upgrade.statName === "attackSpeed"
    ? (1 / multiplier - 1) * 100
    : (multiplier - 1) * 100;
  return {
    multiplier: roundNumber(multiplier),
    percent: roundNumber(percent),
  };
}

function steamUpgradeEffect({ state, stats, upgrade, level }) {
  const stat = upgrade.statName;
  const projected = { [stat]: toNumber(stats[stat]) };
  const current = projected[stat];
  const projection = createSteamStatProjection(state, projected, { trackGlossary: false });
  let delta;
  try {
    delta = projection.buyUpgrade(upgrade, level + 1);
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return null;
  }
  const next = projected[stat];
  const multiplier = current > 0 ? next / current : next === 0 ? 1 : null;
  const statGain = stat === "attackSpeed" ? -delta : delta;
  const relativeGain = stat === "attackSpeed" ? (next > 0 ? current / next - 1 : 0) : (current > 0 ? delta / current : null);
  const percent = relativeGain == null ? null : roundNumber(relativeGain * 100);
  return { multiplier: multiplier == null ? null : roundNumber(multiplier), percent, statGain };
}

function marginalUpgradeStatGain({ stats, upgrade, marginalEffect }) {
  const current = toNumber(stats[upgrade.statName]);
  if (upgrade.statName === "attackSpeed") return current * (1 - toNumber(marginalEffect.multiplier));
  return current * (toNumber(marginalEffect.multiplier) - 1);
}

function secretUpgradeMateriality({ item, profile, generatorEV }) {
  if (item.recommendation === "buy_now") return "high";
  if (item.currency === profile?.goal?.currency) return "high";
  if (item.currency === "Photon" || item.currency === "Gold Leaf") return "high";
  if (readAmount(generatorEV.currencies?.[item.currency]?.perSecond)?.m > 0 && toNumber(item.roi) > 0.05) return "medium";
  if (toNumber(item.score) > 0.5) return "medium";
  return "low";
}

function combinedCurrencyPerSecond({ currency, runEV, generatorEV }) {
  return addAmounts(battleCurrencyPerSecond({ currency, runEV }) ?? readAmount(0),
    readAmount(generatorEV.currencies?.[currency] ? generatorEV.currencies[currency].perSecond : 0));
}

function battleCurrencyPerSecond({ currency, runEV }) {
  const item = runEV?.currencies?.[currency];
  if (item?.battlePerSecond === null) return null;
  if (item?.battlePerSecond != null) return readAmount(item.battlePerSecond);
  return subtractAmounts(readAmount(item?.perSecond ?? 0),
    scaleAmount(readAmount(item?.passiveExpected ?? 0), 1 / Math.max(1, toNumber(runEV?.windowSeconds))));
}

function isSecretStashUnlocked(state) {
  const skillLevels = state.skillLevels ?? state.skills ?? {};
  return toNumber(skillLevels["stats-hidden-upgrades"]) > 0 || Boolean(state.secretStashUnlocked);
}

export function resolveSoftcapSeconds(state, override, referenceTimeMs) {
  const direct = override ?? state.secondsToSoftcap ?? state.softcapSeconds ?? state.nextSoftcapSeconds;
  if (direct != null) {
    const seconds = toNumber(direct, NaN);
    return Number.isFinite(seconds) ? Math.max(0, seconds) : null;
  }
  const timestamp = state.nextSoftcapAt ?? state.softcapAt;
  const deadlineMs = toNumber(timestamp, NaN);
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(referenceTimeMs)) return null;
  return Math.max(0, (deadlineMs - referenceTimeMs) / 1000);
}

function wastedReward(row, reason, detail) {
  return {
    id: row.id,
    name: row.name ?? row.id,
    rarity: row.rarity ?? "unknown",
    reason,
    detail,
  };
}

function amountBottleneckSeverity(missing, rate) {
  if (rate == null) return 0;
  if (rate.m === 0) return amountLogValue(missing) * 1000;
  const minimumRate = readAmount(1e-9);
  const effectiveRate = rate.compare(minimumRate) < 0 ? minimumRate : rate;
  const ratio = amountRatio(missing, effectiveRate);
  if (ratio != null) return Math.log10(1 + ratio);
  return Math.max(0, amountLogValue(missing) - effectiveRate.e - Math.log10(effectiveRate.m));
}

function materialityRank(value) {
  return { high: 3, medium: 2, low: 1 }[value] ?? 0;
}

function logValue(value) {
  return amountLogValue(value) ?? 0;
}

function numericObject(raw = {}) {
  const result = {};
  for (const [key, value] of Object.entries(raw ?? {})) result[key] = toNumber(value);
  return result;
}

function uniqueBy(items, getKey) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = getKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function roundNumber(value) {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return 0;
  const abs = Math.abs(value);
  if (abs >= 1e12 || abs < 1e-6) {
    const rounded = Number(value.toPrecision(12));
    return Number.isFinite(rounded) ? rounded : value;
  }
  return Math.round(value * 1e9) / 1e9;
}
