import { runMonteCarlo } from "./combat.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { buildSteamEnemy } from "./combat/steam-encounter.js";
import { currencyFundamentalKey, generatorRates } from "./currency-generators.js";
import { addAmounts, readAmount, reportAmount, scaleAmount, subtractAmounts } from "./quintessence-amount.js";
import {
  applyStatReward, hasSteamLossPenalty, lossPenaltiesPerWin, steamCurrencyPerkWinsRemaining, steamLossPenalty, steamSketchRewards,
} from "./reward-amounts.js";
import { createRng } from "./rng.js";
import { COMBAT_DURATIONS, routeOutcome, summarizeRouteOutcomes } from "./route-payout-forecast.js";
import { isFullSteamSave, normalizeStats, toNumber } from "./save.js";
import { getPlannerPlayerStats } from "./save-analysis.js";
import { meditationStatPool, steamMeditationMultiplier } from "./steam-meditation.js";
import { Amount, InvalidProjection } from "./steam-quintessence.js";
import { applySteamVictoryAvailability, steamCapRemovesSketch } from "./steam-route-availability.js";
import {
  areStatUpgradesAvailable, canAffordUpgrade, missingUpgradeSkill, SECRET_STASH_COST, SECRET_STASH_ID, shopUpgradesForState,
  spendUpgradeCurrency, upgradeCost, upgradeSpend,
} from "./shop-upgrades.js";
import { applySteamVictoryStatChanges, createSteamStatProjection, isSteamRawStats, RewardProjectionError } from "./steam-stat-projection.js";
import { boosterRestriction, getPreciseEraserEligibility, getSketchFightEligibility } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";
import { victoryPayouts } from "./victory-payout.js";

export { currencyFundamentalKey, SECRET_STASH_COST, upgradeCost };

export const SHOP_UPGRADES = {
  upgrade_hp_graphite: {
    id: "upgrade_hp_graphite",
    statName: "maxHp",
    currency: "Graphite",
    baseCost: 2,
    costMultiplier: 1.625,
    perLevel: 0.06,
  },
  upgrade_atk_graphite: {
    id: "upgrade_atk_graphite",
    statName: "attack",
    currency: "Graphite",
    baseCost: 5,
    costMultiplier: 1.5,
    perLevel: 0.05,
  },
  upgrade_spd_graphite: {
    id: "upgrade_spd_graphite",
    statName: "attackSpeed",
    currency: "Graphite",
    baseCost: 10,
    costMultiplier: 2500,
    perLevel: 0.01,
    maxLevel: 25,
  },
  upgrade_secret_burn_damage_graphite: {
    id: "upgrade_secret_burn_damage_graphite",
    statName: "burnDamage",
    currency: "Graphite",
    baseCost: 1e40,
    costMultiplier: 10,
    perLevel: 0.2,
    maxLevel: 2500,
    hidden: true,
  },
  upgrade_secret_poison_wax: {
    id: "upgrade_secret_poison_wax",
    statName: "poisonChance",
    currency: "Wax",
    baseCost: 1e80,
    costMultiplier: 12,
    perLevel: 0.005,
    maxLevel: 50,
    hidden: true,
  },
  upgrade_secret_slow_charcoal: {
    id: "upgrade_secret_slow_charcoal",
    statName: "slowChance",
    currency: "Charcoal",
    baseCost: 1e100,
    costMultiplier: 15,
    perLevel: 0.025,
    maxLevel: 50,
    hidden: true,
  },
  upgrade_secret_frailty_coffee: {
    id: "upgrade_secret_frailty_coffee",
    statName: "frailtyChance",
    currency: "Coffee",
    baseCost: 1e80,
    costMultiplier: 18,
    perLevel: 0.005,
    maxLevel: 50,
    hidden: true,
  },
  upgrade_secret_freeze_ink: {
    id: "upgrade_secret_freeze_ink",
    statName: "freezeChance",
    currency: "Ink",
    baseCost: 1e60,
    costMultiplier: 20,
    perLevel: 0.005,
    maxLevel: 50,
    hidden: true,
  },
  upgrade_secret_block_marker: {
    id: "upgrade_secret_block_marker",
    statName: "blockChance",
    currency: "Marker",
    baseCost: 1e60,
    costMultiplier: 22,
    perLevel: 0.005,
    maxLevel: 50,
    hidden: true,
  },
  upgrade_secret_haste_acrylic: {
    id: "upgrade_secret_haste_acrylic",
    statName: "hasteChance",
    currency: "Acrylic",
    baseCost: 1e50,
    costMultiplier: 25,
    perLevel: 0.005,
    maxLevel: 50,
    hidden: true,
  },
  upgrade_secret_energywave_spray: {
    id: "upgrade_secret_energywave_spray",
    statName: "energyWaveChance",
    currency: "Spray",
    baseCost: 1e40,
    costMultiplier: 28,
    perLevel: 0.005,
    maxLevel: 50,
    hidden: true,
  },
};

const MEDITATION_EXCLUDED_STATS = new Set([
  "maxHp",
  "attack",
  "attackSpeed",
  "minDamage",
  "maxDamage",
]);

const PROJECTED_REMOVALS = Symbol("Sketches removed during the projected run");

function createRewardLedger(state, baseStats) {
  const stats = normalizeStats(baseStats);
  const victories = numericObject(state.sketchVictories ?? {});
  const runVictories = numericObject(state.sketchRunVictories ?? {});
  return {
    stats,
    projection: createSteamStatProjection(state, stats, { raw: isSteamRawStats(state, stats) }),
    currencies: currencyBag(state.currencies),
    totalEarnedCurrencies: currencyBag(state.totalEarnedCurrencies),
    totalBattleEarnedCurrencies: currencyBag(state.totalBattleEarnedCurrencies),
    victories,
    runVictories,
    fightState: { ...state, sketchVictories: victories, sketchRunVictories: runVictories },
    removedIds: new Set(state[PROJECTED_REMOVALS]),
    newWins: 0,
  };
}

function rewardLedgerState(ledger) {
  return {
    ...ledger.fightState,
    ...ledger.projection?.statePatch(),
    currencies: ledger.currencies,
    totalEarnedCurrencies: ledger.totalEarnedCurrencies,
    totalBattleEarnedCurrencies: ledger.totalBattleEarnedCurrencies,
    ...(ledger.removedIds.size && { [PROJECTED_REMOVALS]: [...ledger.removedIds] }),
  };
}

function routeFightEligibility(ledger, sketch, id) {
  const availability = getSketchFightEligibility(sketch, ledger.fightState);
  if (sketch?.id && !availability.eligible && availability.reason !== "retired_sketch"
      && remainingSketchVictories(ledger.fightState, id) <= 0) {
    return { eligible: false, reason: "max_victories" };
  }
  return availability;
}

function allowsHypotheticalVictory({ ledger, id, initialAvailability, requireAvailability, afterRedraw = false }) {
  // An explicitly hypothetical win can start off the board, and a redraw can bring back a culled sketch.
  return !requireAvailability && (afterRedraw || !ledger.removedIds.has(id))
    && !initialAvailability.eligible && initialAvailability.reason !== "retired_sketch";
}

/** Applies `count` lost fights, which may be an expected fraction. Returns the currency they took. */
function applyLossPenalty({ ledger, state, sketch, id, boosted, count }) {
  const penalty = count > 0 && ledger.projection
    ? steamLossPenalty({ state, sketch, victories: toNumber(ledger.victories[id]), boosted }) : null;
  if (!penalty) return [];
  for (const reward of sketch.rewards ?? []) {
    if (reward.statName === "immunities" || reward.statName === "vulnerability") continue;
    const amount = penalty.stat(reward) * count;
    if (amount !== 0) ledger.projection.applyLoss(reward.statName, amount);
  }
  const losses = [];
  for (const reward of sketch.currencyRewards ?? []) {
    const rawLoss = penalty.currency(reward) * count;
    const loss = Number.isFinite(rawLoss)
      ? readAmount(rawLoss)
      : (typeof penalty.currencyAmount === "function" ? scaleAmount(penalty.currencyAmount(reward), count) : null);
    const balance = readAmount(ledger.currencies[reward.name] ?? 0);
    if (!loss || !balance) throw new RewardProjectionError(`Projected ${reward.name} exceeds the numeric range.`);
    if (!loss.m || !balance.m) continue;
    ledger.currencies[reward.name] = reportAmount(subtractAmounts(balance, loss));
    losses.push({ name: reward.name, amount: reportAmount(loss.compare(balance) > 0 ? balance : loss) });
  }
  return losses;
}

/** State and stats after losing to a sketch. `count` is 1 for a defeat and 0.5 for fleeing. */
export function projectFightLoss({ state, baseStats, sketches, id, count = 1 }) {
  if (!hasSteamLossPenalty(state)) return { state, stats: baseStats };
  const ledger = createRewardLedger(state, baseStats);
  applyLossPenalty({ ledger, state, sketch: sketches[id], id, count,
    boosted: normalizeList(state.boostedSketchIds).includes(id) });
  return { state: rewardLedgerState(ledger), stats: ledger.stats };
}

function creditVictory({ ledger, state, sketches, id, boosted, availability, hypothetical, victoryCount = 1, losses = 0 }) {
  const sketch = sketches[id];
  const victoriesBefore = toNumber(ledger.victories[id]);
  const runVictoriesBefore = toNumber(ledger.runVictories[id]);
  if (remainingSketchVictories(state, id, victoriesBefore) <= 0) {
    return { status: "skipped_max_victories", victoriesBefore, runVictoriesBefore };
  }
  if (!availability.eligible && !hypothetical) {
    return { status: "skipped_unavailable", victoriesBefore, runVictoriesBefore };
  }
  const currencyLosses = applyLossPenalty({ ledger, state, sketch, id, boosted, count: losses });
  const fundamentals = state.fundamentals ?? {};
  const steamRewards = steamSketchRewards({ state, id, sketch, victoriesBefore, boosted, newWins: ledger.newWins, victoryCount });
  const rewardMultiplier = createRewardMultiplier({ victoriesBefore, boosted, fundamentals, steamRewards });
  const multiplier = rewardMultiplier.total;
  const statRewards = ledger.projection
    ? [...applySteamVictoryStatChanges(ledger.projection, state, id, sketch, steamRewards.statGain)]
      .map(([statName, amount]) => ({ statName, amount: roundNumber(amount), finalValue: roundNumber(ledger.stats[statName]) }))
    : applyRewardsToStats({ stats: ledger.stats, rewards: sketch.rewards, multiplier });
  const currencyRewards = applyCurrencyRewards({ ...ledger, rewards: sketch.currencyRewards, multiplier, fundamentals, steamRewards });
  ledger.victories[id] = victoriesBefore + victoryCount;
  ledger.runVictories[id] = runVictoriesBefore + victoryCount;
  ledger.newWins += 1;
  const availabilityChanges = availability.eligible ? applySteamVictoryAvailability({
    state: ledger.fightState, sketches, id, victoriesBefore, runVictoriesBefore, listIds: normalizeList,
  }) : [];
  for (const change of availabilityChanges) ledger.removedIds.add(change.id);
  return { status: "defeated", rarity: sketch.rarity ?? "unknown", victoriesBefore, runVictoriesBefore,
    rewardMultiplier: roundObject(rewardMultiplier), statRewards, currencyRewards,
    ...(currencyLosses.length && { currencyLosses }),
    ...(availabilityChanges.length && { availabilityChanges }) };
}

/**
 * `fights` maps sketch ids to their sampled fights. Where losing costs rewards, each win then also pays for
 * the defeats expected before it. Without it every fight is won.
 */
export function projectVictories({ state, baseStats, sketches, ids, boostedIds = [], requireAvailability = false, afterRedraw = false,
  steamVictoriesPerFight = 1, fights = {} }) {
  const tools = { boostedApplied: [], boostedSkipped: [] };
  const appliedIds = [];
  const skippedUnavailableIds = [];
  const skippedVictories = [];
  if (!ids.length && !boostedIds.length) return { state, stats: baseStats, tools, appliedIds, skippedUnavailableIds, skippedVictories };
  const ledger = createRewardLedger(state, baseStats);
  const boosters = applyRequestedBoosters({ requestedIds: boostedIds, sketches, state, ledger, tools });
  let lastReward;
  for (const id of ids) {
    if (!Object.hasOwn(sketches, id)) {
      skippedVictories.push({ id, reason: "unknown_sketch" });
      continue;
    }
    const sketch = sketches[id];
    const availability = routeFightEligibility(ledger, sketch, id);
    const hypothetical = allowsHypotheticalVictory({ ledger, id, initialAvailability: getSketchFightEligibility(sketch, state),
      requireAvailability, afterRedraw });
    const victoryCount = Math.min(remainingSketchVictories(state, id, ledger.victories[id]),
      steamVictoriesPerFight > 1 && ledger.projection ? Math.floor(steamVictoriesPerFight) : 1);
    lastReward = creditVictory({ ledger, state, sketches, id, boosted: boosters.has(id), availability, hypothetical, victoryCount,
      losses: Object.hasOwn(fights, id) ? lossPenaltiesPerWin(fights[id]) : 0 });
    if (lastReward.status === "defeated") appliedIds.push(id);
    else skippedVictories.push({ id, reason: availability.reason });
    if (lastReward.status === "skipped_unavailable") skippedUnavailableIds.push(id);
  }
  const perkWins = Math.min(ledger.newWins, steamCurrencyPerkWinsRemaining(state));
  return {
    stats: ledger.stats,
    tools,
    lastReward,
    appliedIds,
    skippedUnavailableIds,
    skippedVictories,
    state: { ...rewardLedgerState(ledger), ...(tools.boostedApplied.length && { boostedSketchIds: [...boosters] }),
      ...(perkWins && { currentUniverseBoostedCurrencyWins: toNumber(state.currentUniverseBoostedCurrencyWins) + perkWins }) },
  };
}

// Preserve unrounded balances and raw/effective stat projection between checkpoints.
export function projectRouteEconomy({ state, baseStats, waitSeconds = 0, buyUpgradeIds = [], purchaseLimit = Infinity }) {
  const ledger = createRewardLedger(state, baseStats);
  const { stats, projection, currencies, totalEarnedCurrencies } = ledger;
  const generatedCurrencies = {};
  const shop = { purchased: [], skipped: [], levels: numericObject(state.shopLevels ?? {}) };
  const secretStash = createSecretStashState({ state, buySecretStash: false });
  if (waitSeconds > 0) {
    addGeneratedCurrencies({ seconds: waitSeconds, state, currencies, totalEarnedCurrencies, generatedCurrencies });
  }
  buyAffordableUpgrades({ enabled: true, upgradeIds: buyUpgradeIds, stats, projection, currencies, shop,
    fundamentals: state.fundamentals ?? {}, state, secretStash, purchaseLimit });
  const purchases = shop.purchased.map(purchase => ({ ...purchase, spent: upgradeSpend(state, purchase.cost) }));
  return { state: { ...rewardLedgerState(ledger), shopLevels: shop.levels }, stats, generatedCurrencies, purchases };
}

export function simulateRoute(options = {}) {
  const route = simulateRoutePath(options);
  const target = route.target;
  if (!target) return route;
  if (!target.simulation || !route.steps.some(step => step.victoryCreditOptions?.length > 1)) {
    const outcome = routeOutcome(route);
    target.routeForecast = summarizeRouteOutcomes([{ ...outcome, probability: 1 }]);
    delete target[COMBAT_DURATIONS];
    return route;
  }

  // Each queued prefix carries its probability before subsequent victories
  // branch again. Reproject the board, rewards and combat for that prefix.
  const budget = Math.max(0, Math.min(16, options.payoutBranchLimit ?? 16,
    Math.floor(12000 / (Math.max(1, options.trials) * (route.steps.length + 1)))));
  const queue = [];
  const branches = [];
  const outcomes = [];
  let unexaminedProbability = 0;
  function record(path, prefixLength, probability) {
    const credits = path.steps.map(step => step.victoryCredits ?? null);
    for (let index = prefixLength; index < path.steps.length; index++) {
      const step = path.steps[index];
      if (step.status !== "defeated" || step.fightSimulation?.wins === 0) break;
      const payouts = step.victoryCreditOptions;
      if (!payouts) continue;
      for (const alternate of payouts.slice(1)) {
        const weight = probability * alternate.probability;
        queue.push({ prefix: [...credits.slice(0, index), alternate.credits], probability: weight });
        queue.sort((a, b) => b.probability - a.probability);
        if (queue.length > budget) unexaminedProbability += queue.pop().probability;
      }
      probability *= payouts[0].probability;
    }
    const outcome = routeOutcome(path);
    outcomes.push({ ...outcome, probability });
    const { available, routeComplete, reason, simulation } = outcome;
    branches.push({ credits, probability, available, routeComplete, reason,
      winRate: simulation?.winRate ?? null,
      ...(simulation && { winRateCi95: simulation.winRateCi95 }),
      ...(available && options.includePayoutStats && { stats: path.projectedStats }) });
  }
  record(route, 0, 1);
  for (let checked = 0; checked < budget && queue.length; checked++) {
    const { prefix, probability } = queue.shift();
    const alternate = simulateRoutePath({ ...options, includeStepForecasts: false, includeStepCombat: false,
      includeProjectedState: Boolean(options.includePayoutStats) }, prefix);
    record(alternate, prefix.length, probability);
  }
  unexaminedProbability += queue.reduce((total, item) => total + item.probability, 0);
  const complete = unexaminedProbability === 0;
  const targetCannotBecomeAvailable = ["hidden_sketch", "max_victories"].includes(target.availabilityReason)
    || target.availabilityReason === "sketch_not_available"
      && !route.steps.some(({ swapped }) => swapped?.to === target.id);
  const knownUnavailableReason = targetCannotBecomeAvailable ? target.availabilityReason : null;
  const forecast = summarizeRouteOutcomes(outcomes, unexaminedProbability, knownUnavailableReason);
  delete target[COMBAT_DURATIONS];
  const { availableProbability, availableProbabilityUpper, availabilityReasons } = forecast;
  const winRateLower = Math.min(1, branches.reduce((total, branch) => total + branch.probability * (branch.winRate ?? 0), 0));
  target.routeForecast = forecast;
  target.payoutForecast = { branches, complete, unexaminedProbability, availableProbability, availableProbabilityUpper,
    availabilityReasons, conditionalWinRate: forecast.winRate,
    winRate: complete || knownUnavailableReason ? winRateLower : null, winRateLower,
    winRateUpper: Math.min(availableProbabilityUpper, winRateLower + unexaminedProbability) };
  const removed = branches.some(branch => !branch.available);
  if (removed || !complete) {
    target.availableAfterRoute = false;
    target.availabilityUncertain = !knownUnavailableReason && (!complete || availableProbability > 0);
    const reasons = Object.keys(availabilityReasons);
    target.availabilityReasonAfterRoute = knownUnavailableReason ?? (!complete ? "payout_search_limit"
      : availableProbability === 0 && reasons.length === 1 ? reasons[0] : "payout_may_remove_target");
  }
  return route;
}

function simulateRoutePath({
  sketches = {},
  state = {},
  assumptions = combatAssumptionsFromSave(state),
  baseStats = null,
  routeIds = [],
  targetId = null,
  boostedIds = [],
  erasedIds = [],
  swapMap = {},
  meditation = null,
  buySecretStash = false,
  buyUpgrades = false,
  buyUpgradeIds = [],
  routeSeconds = 0,
  trials = 0,
  seed = "route",
  maxSeconds = 300,
  includeStepForecasts = false,
  includeStepCombat = false,
  includeProjectedState = false,
  routeUnit = "fight",
  requireAvailability = false,
} = {}, payoutPrefix = null) {
  const ids = normalizeList(routeIds);
  const includeTargetDurations = routeUnit === "fight" && ids.length > 0 && assumptions.victoryCredits?.overkillMultiplier > 0;
  const fundamentals = numericObject(state.fundamentals ?? {});
  const savedStats = baseStats ?? getPlannerPlayerStats(state, Boolean(assumptions.steam));
  const ledger = createRewardLedger(state, savedStats);
  const { stats, projection, currencies, totalEarnedCurrencies, totalBattleEarnedCurrencies, victories, runVictories } = ledger;
  const generatedCurrencies = {};
  const shopLevels = numericObject(state.shopLevels ?? {});
  const steps = [];
  const tools = {
    boostedApplied: [],
    boostedSkipped: [],
    erasedApplied: [],
    erasedSkipped: [],
    swappedApplied: [],
    swappedSkipped: [],
  };

  const secretStash = createSecretStashState({ state, buySecretStash });
  const shop = { purchased: [], skipped: [], levels: shopLevels };

  const boostedSet = applyRequestedBoosters({ requestedIds: boostedIds, sketches, state, ledger, tools });

  const erasedSet = applyRequestedErasers({
    requestedIds: normalizeList(erasedIds),
    existingIds: normalizeList(state.erasedSketchIds),
    sketches,
    state,
    fundamentals,
    tools,
  });

  const meditationResult = applyMeditation({
    stats,
    projection,
    sketch: meditation?.sketchId ? sketches[meditation.sketchId] : null,
    meditation,
    fundamentals,
    state,
  });

  if (toNumber(routeSeconds) > 0) {
    addGeneratedCurrencies({
      seconds: toNumber(routeSeconds),
      state,
      currencies,
      totalEarnedCurrencies,
      generatedCurrencies,
    });
  }

  buyAffordableUpgrades({
    enabled: buyUpgrades,
    upgradeIds: normalizeList(buyUpgradeIds),
    stats,
    projection,
    currencies,
    shop,
    fundamentals,
    state,
    secretStash,
  });

  const swapState = createSwapState({ existingIds: normalizeList(state.swappedSketchIds), swapMap,
    appliedMap: state.projectedSwapMap, fundamentals });
  const target = targetId ? buildTarget({ sketches, targetId, erasedSet, tools, steam: assumptions.steam }) : null;
  const targetAvailability = target ? getSketchFightEligibility(sketches[targetId], state) : null;
  const canForecastTarget = target && targetAvailability.reason !== "retired_sketch" && trials > 0;
  const opening = includeStepCombat ? { stats: roundObject(stats), battleCurrencies: roundObject(totalBattleEarnedCurrencies) } : null;
  const forecast = () => runMonteCarlo({ player: stats, enemy: target.stats, trials, maxSeconds, seed, assumptions,
    includeDurations: includeTargetDurations });
  let lastForecast;

  for (const originalId of ids) {
    const { id, swapped } = resolveSwap({ originalId, sketches, swapState, tools });
    if (swapped && !swapped.existing && ledger.fightState.availableSketches != null) {
      ledger.fightState.availableSketches = [...new Set(normalizeList(ledger.fightState.availableSketches)
        .map(boardId => boardId === originalId ? id : boardId))];
    }
    const sketch = sketches[id];
    const initialAvailability = getSketchFightEligibility(sketch, state);
    const availability = routeFightEligibility(ledger, sketch, id);
    const hypothetical = allowsHypotheticalVictory({ ledger, id, initialAvailability, requireAvailability });
    const usesFightPayout = routeUnit === "fight" && Boolean(ledger.projection);
    const samplesPayout = usesFightPayout && assumptions.victoryCredits?.overkillMultiplier > 0;
    const fightTarget = (includeStepCombat || samplesPayout) && trials > 0 && sketch?.stats
      && (availability.eligible || hypothetical)
      && remainingSketchVictories(state, id, ledger.victories[id]) > 0
      ? buildTarget({ sketches, targetId: id, erasedSet, tools, steam: assumptions.steam }) : null;
    const fightSimulation = fightTarget && runMonteCarlo({
      player: stats, enemy: fightTarget.stats, trials, maxSeconds, seed: `${seed}:step:${id}:${ledger.victories[id] ?? 0}`, assumptions,
    });
    const payouts = usesFightPayout ? victoryPayouts(ledger.fightState, id, fightSimulation?.winCreditCounts, assumptions.victoryCredits) : [];
    const victoryCount = payoutPrefix?.[steps.length] || payouts[0]?.credits || 1;
    const mayRemoveTarget = target && availability.eligible && payouts.length > 1 &&
      payouts.at(-1).credits >= remainingSketchVictories(state, id, ledger.victories[id]) &&
      routeFightEligibility(ledger, sketches[targetId], targetId).eligible &&
      (id === targetId || steamCapRemovesSketch({ state: ledger.fightState, sketches, id, targetId, listIds: normalizeList }));
    const step = sketch
      ? { originalId, id, name: sketch.name ?? id, swapped,
        ...creditVictory({ ledger, state, sketches, id, boosted: boostedSet.has(id), availability, hypothetical, victoryCount }) }
      : { originalId, id, status: "missing" };
    step.availableNow = initialAvailability.eligible;
    step.availableAtStep = availability.eligible;
    step.availabilityReason = availability.reason;
    step.conditional = ledger.newWins > 0 || targetAvailability?.eligible === false;
    if (fightSimulation) step.fightSimulation = fightSimulation;
    if (step.status === "defeated") {
      step.victoryCredits = victoryCount;
      if (payouts.length > 1) step.victoryCreditOptions = payouts;
      if (mayRemoveTarget) step.targetMayBeRemoved = true;
      buyAffordableUpgrades({ enabled: buyUpgrades, upgradeIds: normalizeList(buyUpgradeIds),
        stats, projection, currencies, shop, fundamentals, state, secretStash });
    }
    if (includeStepForecasts) {
      if (canForecastTarget && (!lastForecast || step.status === "defeated")) lastForecast = forecast();
      step.forecast = { winRate: lastForecast?.winRate, p90Seconds: lastForecast?.p90Seconds,
        p90Censored: lastForecast?.p90Censored, finalStats: roundObject(stats), currencies: roundObject(currencies) };
    }
    steps.push(step);
  }

  if (canForecastTarget) {
    const { durations, ...simulation } = lastForecast ?? forecast();
    target.simulation = simulation;
    if (durations) target[COMBAT_DURATIONS] = durations;
  }
  if (target) {
    const finalAvailability = routeFightEligibility(ledger, sketches[targetId], targetId);
    target.availableNow = targetAvailability.eligible;
    target.availabilityReason = targetAvailability.reason;
    target.availableAfterRoute = finalAvailability.eligible;
    target.availabilityReasonAfterRoute = finalAvailability.reason;
    target.conditional = ledger.newWins > 0 || !target.availableNow;
  }

  return {
    routeIds: ids,
    routeUnit,
    conditional: ledger.newWins > 0 || Boolean(target?.conditional),
    ...(opening && { opening }),
    finalStats: roundObject(stats),
    currencies: roundObject(currencies),
    totalEarnedCurrencies: roundObject(totalEarnedCurrencies),
    totalBattleEarnedCurrencies: roundObject(totalBattleEarnedCurrencies),
    generatedCurrencies: roundObject(generatedCurrencies),
    victories,
    runVictories,
    steps,
    tools,
    meditation: meditationResult,
    secretStash,
    shop,
    target,
    ...(includeProjectedState && {
      projectedStats: stats,
      projectedState: { ...rewardLedgerState(ledger), shopLevels, boostedSketchIds: [...boostedSet],
        erasedSketchIds: [...erasedSet], swappedSketchIds: [...swapState.swappedSet], projectedSwapMap: swapState.appliedMap,
        ...(meditationResult.applied && { activeMeditationBuffs: meditationResult.activeMeditationBuffs }),
        ...(ledger.newWins && steamCurrencyPerkWinsRemaining(state) > 0 && {
          currentUniverseBoostedCurrencyWins: toNumber(state.currentUniverseBoostedCurrencyWins) +
            Math.min(ledger.newWins, steamCurrencyPerkWinsRemaining(state)),
        }) },
    }),
  };
}

export function compareRoutes({
  sketches = {},
  state = {},
  baseStats = null,
  targetId,
  routes = [],
  trials = 1000,
  seed = "compare-routes",
  maxSeconds = 300,
  ...routeOptions
} = {}) {
  const compared = routes.map((route, index) => {
    const name = route.name ?? `route_${index + 1}`;
    const result = simulateRoute({
      sketches,
      state,
      baseStats,
      targetId,
      routeIds: route.ids ?? route.routeIds ?? [],
      trials,
      maxSeconds,
      seed,
      ...routeOptions,
      boostedIds: route.boostedIds ?? routeOptions.boostedIds,
      erasedIds: route.erasedIds ?? routeOptions.erasedIds,
      swapMap: route.swapMap ?? routeOptions.swapMap,
      meditation: route.meditation ?? routeOptions.meditation,
    });
    const forecast = result.target?.routeForecast ?? summarizeRouteOutcomes([{ ...routeOutcome(result), probability: 1 }]);
    return {
      name,
      ids: route.ids ?? route.routeIds ?? [],
      finalStats: result.finalStats,
      ...forecast,
      availabilityProbability: forecast.availableProbability,
      availabilityProbabilityUpper: forecast.availableProbabilityUpper,
      target: result.target,
      conditional: result.conditional,
      steps: result.steps,
      tools: result.tools,
      currencies: result.currencies,
    };
  });

  compared.sort((a, b) => {
    const reachable = Number(b.target?.availableAfterRoute === true) - Number(a.target?.availableAfterRoute === true);
    if (reachable) return reachable;
    const jointWinRate = route => route.target?.payoutForecast?.winRateLower ?? route.availabilityProbability * (route.winRate ?? 0);
    const rate = jointWinRate(b) - jointWinRate(a);
    if (rate) return rate;
    const availability = b.availabilityProbability - a.availabilityProbability;
    if (availability) return availability;
    const attackDelta = toNumber(b.finalStats.attack) - toNumber(a.finalStats.attack);
    if (attackDelta !== 0) return attackDelta;
    return toNumber(b.finalStats.maxHp) - toNumber(a.finalStats.maxHp);
  });

  return {
    targetId,
    trials,
    routes: compared,
  };
}

function applyRequestedBoosters({ requestedIds, sketches, state, ledger, tools }) {
  const fundamentals = state.fundamentals ?? {};
  const boostedSet = new Set(normalizeList(state.boostedSketchIds));
  const maxUses = 1 + toNumber(fundamentals.rewardBoosterUses);

  for (const id of new Set(normalizeList(requestedIds))) {
    if (!Object.hasOwn(sketches, id)) {
      tools.boostedSkipped.push({ id, reason: "unknown_sketch" });
      continue;
    }
    if (boostedSet.has(id)) {
      tools.boostedApplied.push(id);
      continue;
    }
    const retired = getSketchFightEligibility(sketches[id], state).reason === "retired_sketch";
    const restriction = retired ? "retired_sketch" : boosterRestriction(sketches[id], state);
    if (restriction) {
      tools.boostedSkipped.push({ id, reason: restriction });
      continue;
    }
    if (boostedSet.size >= maxUses) {
      tools.boostedSkipped.push({ id, reason: "no_booster_uses" });
      continue;
    }

    boostedSet.add(id);
    tools.boostedApplied.push(id);
    applyRetroactiveBooster({
      id,
      sketch: sketches[id],
      ...ledger,
      victoriesBefore: toNumber(ledger.victories[id]),
      fundamentals,
      state,
    });
  }

  return boostedSet;
}

function applyRetroactiveBooster({
  id,
  sketch,
  stats,
  projection,
  currencies,
  totalEarnedCurrencies,
  totalBattleEarnedCurrencies,
  victoriesBefore,
  fundamentals,
  state,
}) {
  if (!sketch || victoriesBefore <= 0 || toNumber(fundamentals.rewardBoosterRetroactive) <= 0) return;

  const boosterBonus = toNumber(fundamentals.rewardBoosterEffect, 50) / 100;
  const decay = toNumber(fundamentals.rewardDecay, 1);
  const multiplier = boosterBonus * cumulativeRewardMultiplier(0, victoriesBefore, decay);
  const steamRewards = steamSketchRewards({ state, id, sketch, victoriesBefore, retroactive: true });
  applyRewardsToStats({ stats, rewards: sketch.rewards, multiplier, steamRewards, projection });
  applyCurrencyRewards({
    currencies,
    totalEarnedCurrencies,
    totalBattleEarnedCurrencies,
    rewards: sketch.currencyRewards,
    multiplier,
    fundamentals,
    steamRewards,
  });
}

function applyRequestedErasers({ requestedIds, existingIds, sketches, state, fundamentals, tools }) {
  const erasedSet = new Set(existingIds);
  const maxUses = 1 + toNumber(fundamentals.preciseEraserUses);
  let uses = erasedSet.size;

  for (const id of requestedIds) {
    if (!Object.hasOwn(sketches, id)) {
      tools.erasedSkipped.push({ id, reason: "unknown_sketch" });
      continue;
    }
    if (erasedSet.has(id)) {
      tools.erasedApplied.push(id);
      continue;
    }
    const availability = getSketchFightEligibility(sketches[id], state);
    const eligibility = availability.reason === "retired_sketch" ? availability : getPreciseEraserEligibility(sketches[id], state);
    if (!eligibility.eligible) {
      tools.erasedSkipped.push({ id, reason: eligibility.reason });
      continue;
    }
    if (uses >= maxUses) {
      tools.erasedSkipped.push({ id, reason: "no_eraser_uses" });
      continue;
    }
    erasedSet.add(id);
    uses += 1;
    tools.erasedApplied.push(id);
  }

  return erasedSet;
}

function createSwapState({ existingIds, swapMap, appliedMap, fundamentals }) {
  return {
    swapMap: swapMap ?? {},
    appliedMap: { ...appliedMap },
    swappedSet: new Set(existingIds),
    maxUses: 1 + toNumber(fundamentals.swapperUses),
    uses: existingIds.length,
  };
}

function resolveSwap({ originalId, sketches, swapState, tools }) {
  const replacementId = Object.hasOwn(swapState.appliedMap, originalId) ? swapState.appliedMap[originalId]
    : Object.hasOwn(swapState.swapMap, originalId) ? swapState.swapMap[originalId] : null;
  if (!replacementId) return { id: originalId, swapped: null };
  if (swapState.swappedSet.has(originalId)) {
    return { id: replacementId, swapped: { from: originalId, to: replacementId, existing: true } };
  }
  if (swapState.uses >= swapState.maxUses) {
    tools.swappedSkipped.push({ from: originalId, to: replacementId, reason: "no_swapper_uses" });
    return { id: originalId, swapped: null };
  }
  if (!sketches[replacementId]) {
    tools.swappedSkipped.push({ from: originalId, to: replacementId, reason: "missing_replacement" });
    return { id: originalId, swapped: null };
  }

  swapState.swappedSet.add(originalId);
  swapState.appliedMap = { ...swapState.appliedMap, [originalId]: replacementId };
  swapState.uses += 1;
  const swapped = { from: originalId, to: replacementId };
  tools.swappedApplied.push(swapped);
  return { id: replacementId, swapped };
}

function applyMeditation({ stats, projection, sketch, meditation, fundamentals, state }) {
  if (!meditation?.sketchId || !sketch || (
    remainingSketchVictories(state, meditation.sketchId) <= 0 && toNumber(fundamentals.beyondMaxVictories) <= 0
  )) {
    return {
      applied: false,
      sketchId: meditation?.sketchId ?? null,
      appliedStats: [],
      multiplier: 1,
      cooldownSeconds: 0,
    };
  }

  const steam = isFullSteamSave(state);
  const requestedStats = normalizeList(meditation.stats);
  const eligibleStats = meditationEligibleStats(sketch, state);
  const selectedStats = requestedStats.length > 0
    ? requestedStats.filter((statName) => eligibleStats.includes(statName))
    : pickMeditationStats({
      eligibleStats,
      count: meditation.count ?? 1,
      seed: meditation.seed ?? meditation.sketchId,
    });
  const zone = meditation.zone ?? "normal";
  const multiplier = steam
    ? steamMeditationMultiplier({ ...state, fundamentals }, zone)
    : meditationMultiplier({ fundamentals, zone });

  if (selectedStats.length > 0 && projection) projection.clearMeditation();
  for (const statName of selectedStats) {
    if (projection) projection.addMeditation(statName, multiplier);
    else if (statName === "attackSpeed") stats[statName] = toNumber(stats[statName]) / multiplier;
    else stats[statName] = toNumber(stats[statName]) * multiplier;
  }

  return {
    applied: selectedStats.length > 0,
    sketchId: meditation.sketchId,
    zone,
    appliedStats: selectedStats,
    activeMeditationBuffs: selectedStats.map((stat) => ({ stat, multiplier })),
    multiplier: roundNumber(multiplier),
    cooldownSeconds: roundNumber(
      steam
        ? toNumber(fundamentals.meditationCooldownMax, 300)
        : toNumber(fundamentals.meditationCooldownMax, 300)
          * Math.max(0, 1 - toNumber(fundamentals.meditationCooldownReduction) / 100),
    ),
  };
}

function meditationEligibleStats(sketch, state = {}) {
  const keys = Object.keys(sketch.stats ?? {});
  if (isFullSteamSave(state)) return meditationStatPool(keys, state.fundamentals).sort();
  return keys
    .filter((statName) => !MEDITATION_EXCLUDED_STATS.has(statName))
    .sort();
}

function pickMeditationStats({ eligibleStats, count, seed }) {
  const rng = createRng(`meditation:${seed}`);
  const pool = [...eligibleStats];
  const picked = [];
  while (picked.length < count && pool.length > 0) {
    const index = Math.floor(rng() * pool.length);
    picked.push(pool.splice(index, 1)[0]);
  }
  return picked;
}

function meditationMultiplier({ fundamentals, zone }) {
  const base = 1 + toNumber(fundamentals.meditationRewardMax, 0.1);
  if (zone === "gold") return base + toNumber(fundamentals.meditationGoldZoneBonus) / 100;
  if (zone === "teal") return base + toNumber(fundamentals.meditationTealZoneBonus) / 100;
  return base;
}

function createSecretStashState({ state, buySecretStash }) {
  const skillLevels = numericObject(state.skillLevels ?? {});
  const quintessence = readAmount(state.quintessence);
  const cost = readAmount(SECRET_STASH_COST);
  const canAfford = quintessence == null ? null : quintessence.compare(cost) >= 0;
  let unlocked = toNumber(skillLevels[SECRET_STASH_ID]) > 0 || Boolean(state.secretStashUnlocked);
  let spentQuintessence = 0;
  if (!unlocked && buySecretStash && canAfford) {
    unlocked = true;
    spentQuintessence = SECRET_STASH_COST;
  }
  return {
    id: SECRET_STASH_ID,
    cost: SECRET_STASH_COST,
    quintessence: reportAmount(quintessence),
    canAfford,
    unlocked,
    spentQuintessence,
    remainingQuintessence: reportAmount(spentQuintessence > 0 ? quintessence.minus(cost) : quintessence),
  };
}

function buyAffordableUpgrades({ enabled, upgradeIds, stats, projection, currencies, shop, fundamentals, state, secretStash,
  purchaseLimit = Infinity }) {
  if (!enabled || upgradeIds.length === 0) return;

  for (const id of upgradeIds) {
    const upgrade = shopUpgradesForState(state, SHOP_UPGRADES)[id];
    if (!upgrade) {
      shop.skipped.push({ id, reason: "unknown_upgrade" });
      continue;
    }
    if (!areStatUpgradesAvailable(state)) {
      shop.skipped.push({ id, reason: "stat_upgrades_disabled" });
      continue;
    }
    const missingSkill = missingUpgradeSkill(state, upgrade, secretStash.unlocked);
    if (missingSkill) {
      shop.skipped.push({ id, reason: missingSkill === SECRET_STASH_ID ? "secret_stash_locked" : "required_skill_locked",
        ...(missingSkill !== SECRET_STASH_ID && { requiredSkillId: missingSkill }) });
      continue;
    }

    let level = Math.max(0, Math.floor(toNumber(shop.levels[id])));
    while (upgrade.maxLevel == null || level < upgrade.maxLevel) {
      if (shop.purchased.length >= purchaseLimit) return;
      const cost = upgradeCost({ upgrade, level, fundamentals, state });
      const current = Object.hasOwn(currencies, upgrade.currency) ? currencies[upgrade.currency] : 0;
      if (level >= Number.MAX_SAFE_INTEGER || !canAffordUpgrade(current, cost)) break;

      if (projection) projection.buyUpgrade(upgrade, level + 1);
      else applyUpgradeStat({ stats, upgrade, oldLevel: level, newLevel: level + 1 });
      spendUpgradeCurrency(state, currencies, upgrade.currency, cost);
      level += 1;
      shop.levels[id] = level;
      shop.purchased.push({ id, level, currency: upgrade.currency, cost: roundNumber(cost) });
    }
  }
}

function applyUpgradeStat({ stats, upgrade, oldLevel, newLevel }) {
  const oldMultiplier = 1 + upgrade.perLevel * oldLevel;
  const newMultiplier = 1 + upgrade.perLevel * newLevel;
  const current = toNumber(stats[upgrade.statName]);
  if (upgrade.statName === "attackSpeed") {
    stats[upgrade.statName] = current * (oldMultiplier / newMultiplier);
  } else {
    stats[upgrade.statName] = current * (newMultiplier / oldMultiplier);
  }
}

function addGeneratedCurrencies({
  seconds,
  state,
  currencies,
  totalEarnedCurrencies,
  generatedCurrencies,
}) {
  for (const [currency, rate] of Object.entries(generatorRates(state))) {
    const amount = scaleAmount(readAmount(rate), seconds);
    for (const bag of [generatedCurrencies, currencies, totalEarnedCurrencies]) {
      const previous = readAmount(Object.hasOwn(bag, currency) ? bag[currency] : 0);
      const total = addAmounts(previous, amount);
      if (!total) throw new RewardProjectionError("Generator income is outside the supported numeric range.");
      bag[currency] = reportAmount(total);
    }
  }
}

function buildTarget({ sketches, targetId, erasedSet, tools, steam }) {
  const sketch = sketches[targetId];
  if (!sketch) return null;
  const stats = {
    id: targetId,
    name: sketch.name ?? targetId,
    ...numericObject(sketch.stats),
    immunities: sketch.immunities,
    vulnerability: sketch.vulnerability,
  };
  const erased = erasedSet.has(targetId);
  if (erased && !tools.erasedApplied.includes(targetId)) tools.erasedApplied.push(targetId);
  if (!steam && erased) stats.maxHp = toNumber(stats.maxHp) / 2;
  const encounter = steam ? buildSteamEnemy(
    { ...stats, rarity: sketch.rarity, source: "catalog" },
    { ...steam, erasedSketchIds: [...erasedSet] },
  ) : stats;
  return {
    id: targetId,
    name: sketch.name ?? targetId,
    rarity: sketch.rarity ?? "unknown",
    stats: encounter,
  };
}

function createRewardMultiplier({ victoriesBefore, boosted, fundamentals, steamRewards }) {
  const decay = steamRewards?.decay ?? rewardDecayMultiplier({
    victoriesBefore,
    rewardDecay: toNumber(fundamentals.rewardDecay, 1),
  });
  const booster = steamRewards?.booster ?? (boosted ? 1 + toNumber(fundamentals.rewardBoosterEffect, 50) / 100 : 1);
  return {
    decay,
    booster,
    total: decay * booster,
  };
}

function rewardDecayMultiplier({ victoriesBefore, rewardDecay }) {
  return 1 / (1 + victoriesBefore * rewardDecay);
}

function cumulativeRewardMultiplier(start, count, rewardDecay) {
  let total = 0;
  for (let i = 0; i < count; i += 1) total += rewardDecayMultiplier({ victoriesBefore: start + i, rewardDecay });
  return total;
}

function applyRewardsToStats({ stats, rewards = [], multiplier, steamRewards, projection }) {
  const applied = [];
  for (const reward of rewards ?? []) {
    const statName = reward.statName;
    if (projection && (statName === "immunities" || statName === "vulnerability")) continue;
    const amount = steamRewards ? steamRewards.statGain(reward) : toNumber(reward.amount) * multiplier;
    const before = toNumber(stats[statName]);
    const effectiveGain = projection ? (amount === 0 ? 0 : projection.applyReward(statName, amount)) : amount;
    if (!projection) stats[statName] = applyStatReward(statName, before, amount);
    applied.push({ statName, amount: roundNumber(effectiveGain), finalValue: roundNumber(toNumber(stats[statName])) });
  }
  return applied;
}

function applyCurrencyRewards({
  currencies,
  totalEarnedCurrencies,
  totalBattleEarnedCurrencies,
  rewards = [],
  multiplier,
  fundamentals,
  steamRewards,
}) {
  const applied = [];
  for (const reward of rewards ?? []) {
    const rawAmount = steamRewards ? steamRewards.currencyGain(reward) : currencyRewardAmount({
      name: reward.name,
      amount: toNumber(reward.amount) * multiplier,
      fundamentals,
    });
    const amount = Number.isFinite(rawAmount)
      ? rawAmount
      : (steamRewards && typeof steamRewards.currencyGainAmount === "function"
        ? steamRewards.currencyGainAmount(reward)
        : currencyRewardBigAmount({
          name: reward.name,
          amount: toNumber(reward.amount) * multiplier,
          fundamentals,
        }));
    if (amount == null) throw new RewardProjectionError(`Projected ${reward.name} exceeds the numeric range.`);
    addCurrency({ bag: currencies, name: reward.name, amount });
    addCurrency({ bag: totalEarnedCurrencies, name: reward.name, amount });
    addCurrency({ bag: totalBattleEarnedCurrencies, name: reward.name, amount });
    const reported = amount instanceof Amount ? reportAmount(amount, roundNumber) : roundNumber(amount);
    applied.push({ name: reward.name, amount: reported, finalValue: roundNumber(currencies[reward.name]) });
  }
  return applied;
}

function powAmount(amount, power) {
  if (!amount || !amount.m) return Amount.from(0);
  if (power === 1) return amount;
  if (!Number.isFinite(power) || power < 0) return null;
  const log10 = (Math.log10(amount.m) + amount.e) * power;
  if (!Number.isFinite(log10)) return null;
  const exponent = Math.floor(log10);
  if (!Number.isSafeInteger(exponent)) return null;
  try {
    return new Amount(10 ** (log10 - exponent), exponent);
  } catch (error) {
    if (error instanceof InvalidProjection) return null;
    throw error;
  }
}

function currencyRewardBigAmount({ name, amount, fundamentals }) {
  const key = currencyFundamentalKey(name);
  if (!(amount > 0)) return Amount.from(0);
  let result = readAmount(amount);
  result = scaleAmount(result, Math.max(0, 1 + toNumber(fundamentals.rewardMultiplier) / 100));
  result = scaleAmount(result, Math.max(0, 1 + toNumber(fundamentals[`${key}RewardMultiplier`]) / 100));
  result = scaleAmount(result, Math.max(0, toNumber(fundamentals.featMedalMultiplier, 1)));
  result = scaleAmount(result, Math.max(0, toNumber(fundamentals[`${key}MedalMultiplier`], 1)));
  result = scaleAmount(result, Math.max(0, toNumber(fundamentals[`${key}RefinementMultiplier`], 1)));
  result = scaleAmount(result, Math.max(0, toNumber(fundamentals[`${key}ResonanceMultiplier`], 1)));
  result = scaleAmount(result, Math.max(0, toNumber(fundamentals[`${key}DegenMultiplier`], 1)));
  if (name === "Gold Leaf" || name === "Photon" && toNumber(fundamentals.underdogCommissionPhoton) > 0) {
    result = scaleAmount(result, Math.max(0, toNumber(fundamentals.underdogCommissionMultiplier, 1)));
  }
  const exponent = toNumber(fundamentals[`${key}RewardExponent`]);
  if (result && exponent > 0 && result.compare(Amount.from(1)) > 0) {
    result = powAmount(result, 1 + exponent);
  }
  return result;
}

export function currencyRewardAmount({ name, amount, fundamentals }) {
  const key = currencyFundamentalKey(name);
  let result = amount;
  result *= 1 + toNumber(fundamentals.rewardMultiplier) / 100;
  result *= 1 + toNumber(fundamentals[`${key}RewardMultiplier`]) / 100;
  result *= toNumber(fundamentals.featMedalMultiplier, 1);
  result *= toNumber(fundamentals[`${key}MedalMultiplier`], 1);
  result *= toNumber(fundamentals[`${key}RefinementMultiplier`], 1);
  result *= toNumber(fundamentals[`${key}ResonanceMultiplier`], 1);
  result *= toNumber(fundamentals[`${key}DegenMultiplier`], 1);
  if (name === "Gold Leaf" || name === "Photon" && toNumber(fundamentals.underdogCommissionPhoton) > 0) {
    result *= toNumber(fundamentals.underdogCommissionMultiplier, 1);
  }

  const exponent = toNumber(fundamentals[`${key}RewardExponent`]);
  if (exponent > 0 && result > 1) result **= 1 + exponent;
  return result;
}

function addCurrency({ bag, name, amount }) {
  const balance = Object.hasOwn(bag, name) ? bag[name] : 0;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) {
      throw new RewardProjectionError(`Projected ${name} exceeds the numeric range.`);
    }
    if (typeof balance === "number" && Number.isFinite(balance + amount)) {
      bag[name] = balance + amount;
      return;
    }
  }
  const previous = readAmount(balance);
  const negative = typeof amount === "number" && amount < 0;
  const change = amount instanceof Amount ? amount : readAmount(negative ? Math.abs(amount) : amount);
  if (previous == null || change == null) {
    throw new RewardProjectionError(`Projected ${name} exceeds the numeric range.`);
  }
  const total = negative ? subtractAmounts(previous, change) : addAmounts(previous, change);
  if (total == null) {
    throw new RewardProjectionError(`Projected ${name} exceeds the numeric range.`);
  }
  bag[name] = reportAmount(total);
}

// Every projected victory copies all balances, but changes only a few of them.
const MAX_CACHED_BALANCES = 4096;
const balances = new Map();

function reportBalance(value) {
  if (typeof value !== "number" && typeof value !== "string") return reportAmount(readAmount(value)) ?? toNumber(value, null);
  let balance = balances.get(value);
  if (balance === undefined) {
    balance = reportAmount(readAmount(value)) ?? toNumber(value, null);
    if (balances.size >= MAX_CACHED_BALANCES) balances.clear();
    balances.set(value, balance);
  }
  return balance;
}

function currencyBag(raw = {}) {
  return Object.fromEntries(Object.entries(raw ?? {}).map(([name, value]) => [name, reportBalance(value)]));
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

function roundObject(raw = {}) {
  const result = {};
  for (const [key, value] of Object.entries(raw)) result[key] = roundNumber(value);
  return result;
}

function roundNumber(value) {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return 0;
  // Values at this scale already have limited fractional precision. Multiplying
  // by a rounding factor can overflow even when the original balance is finite.
  if (Math.abs(value) >= 1e12) return value;
  return Math.round(value * 1e12) / 1e12;
}
