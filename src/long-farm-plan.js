import { chainedFightOdds } from "./fight-chain.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { buildSteamEnemy, enemyFromSketch, steamEncounterContext } from "./combat/steam-encounter.js";
import { createMonteCarloAccumulator, runMonteCarloWinRate } from "./combat.js";
import { currencyFundamentalKey, STEAM_GENERATORS } from "./currency-generators.js";
import { projectRouteEconomy, projectVictories } from "./route.js";
import { readAmount, reportAmount, scaleAmount, subtractAmounts } from "./quintessence-amount.js";
import { refillTimeSkipCharges, TIME_SKIP_DEFAULTS } from "./steam-quintessence.js";
import { hasSteamLossPenalty } from "./reward-amounts.js";
import { isFullSteamSave, normalizeStats, sketchIds, toNumber } from "./save.js";
import { STEAM_RUN_TOOLS, steamShopUpgrades } from "./steam-economy-data.js";
import { targetPurchaseOrders } from "./target-farm-shop.js";
import { GLOSSARY_GAINS, RewardProjectionError } from "./steam-stat-projection.js";
import { steamCapRemovesSketch } from "./steam-route-availability.js";
import { screenRareHelperOpenings } from "./rare-helper-farm.js";
import { addFarmGeneratorIncome, expectedSecondsPerWin, farmSeconds } from "./farm-timing.js";
import { DEEP_FARM_SEARCH_TRIALS, exploreLongFarmRoutes } from "./farm-route-check.js";
import {
  boosterRestriction, getPreciseEraserEligibility, getSketchFightEligibility, isSketchToolUnlocked, visibleFarmSketchIds,
} from "./tool-rules.js";
export { visibleFarmSketchIds };
import { creditsForVictory, remainingSketchVictories, victoryCreditRules } from "./victory-limit.js";

const HELPER_TRIALS = 16;
const MIN_HELPER_WIN_RATE = 0.25;
const PROBE_TRIALS = 8;
const MIN_TARGET_TRIALS = 96;
const MAX_TARGET_TRIALS = 512;
const MAX_COMBAT_TRIALS = 10000;
const MAX_STAGE_CREDITS = 250;
const MAX_PROJECTED_CREDITS = 16000;
const MAX_REWARD_APPLICATIONS = 32000;
const EXTENDED_TARGET_MAX_SECONDS = 1800;
const MIN_ADAPTIVE_HORIZON_SECONDS = 60;

export function planLongFarm(options) {
  return runLongFarm(options);
}

export function checkLongFarmRoute(options) {
  return runLongFarm(options, true);
}

function steamToolCost(tool, state = {}) {
  const discount = Math.max(0, Math.min(100, toNumber(state?.fundamentals?.[`${currencyFundamentalKey(tool.currency)}UpgradeCost`])));
  const effect = Math.max(0, toNumber(state?.multiverse?.resolvedEffects?.toolCostMultiplier));
  return scaleAmount(readAmount(tool.cost), (1 - discount / 100) / (1 + effect));
}

function hasActiveGenerator(state) {
  return STEAM_GENERATORS.some(([flag]) => state?.[flag] === true);
}

function mergeNamedEntries(existing = [], added = []) {
  if (!added.length) return existing;
  const seen = new Set(existing.map(item => item.id));
  const merged = [...existing];
  for (const item of added) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

function applyAutoErasers(state, sketches, board, retired) {
  if (!isSketchToolUnlocked(state, "eraser")) return { state, erased: [] };
  const existing = sketchIds(state.erasedSketchIds) ?? [];
  const erasedSet = new Set(existing);
  const maxErasers = 1 + toNumber(state.fundamentals?.preciseEraserUses);
  if (erasedSet.size >= maxErasers) return { state, erased: [] };
  const erased = [];
  for (const id of sketchIds(state.autoEraserSketches) ?? []) {
    if (erasedSet.size >= maxErasers) break;
    if (erasedSet.has(id) || !board.includes(id) || !Object.hasOwn(sketches, id)) continue;
    const sketch = sketches[id];
    if (sketchAvailabilityReason(sketch, state, retired)) continue;
    if (!getPreciseEraserEligibility(sketch, state).eligible) continue;
    erasedSet.add(id);
    erased.push({ id, name: sketch.name ?? id });
  }
  if (!erased.length) return { state, erased };
  return { state: { ...state, erasedSketchIds: [...erasedSet] }, erased };
}

function selectAutoBoosters(state, sketches, board, targetId, boosterId, retired) {
  if (!isSketchToolUnlocked(state, "booster")) return [];
  const savedBoosters = new Set(sketchIds(state.boostedSketchIds) ?? []);
  const manualReason = boosterId ? farmBoosterReason(state, sketches, targetId, boosterId, retired) : "none";
  const manualReserved = boosterId && !manualReason ? 1 : 0;
  const maxBoosters = 1 + toNumber(state.fundamentals?.rewardBoosterUses);
  const boosted = [];
  if (savedBoosters.size + manualReserved >= maxBoosters) return boosted;
  for (const id of sketchIds(state.autoBoosterSketches) ?? []) {
    if (savedBoosters.size + manualReserved + boosted.length >= maxBoosters) break;
    if (id === targetId || id === boosterId || savedBoosters.has(id) || boosted.some(item => item.id === id)) continue;
    if (!board.includes(id) || !Object.hasOwn(sketches, id)) continue;
    if (farmBoosterReason(state, sketches, targetId, id, retired)) continue;
    boosted.push({ id, name: sketches[id].name ?? id });
  }
  return boosted;
}

function unlockAffordableRunTools(rawState, baseStats, sketches, board, targetId, boosterId, retired, { applyBoosters = true, unlockTools = true } = {}) {
  let state = rawState;
  let stats = baseStats;
  const unlocked = [];
  if (unlockTools && isRecord(state.currencies)) {
    const freePurchases = toNumber(state.skillLevels?.["shop-free-purchases"]) >= 1;
    let currencies = null;
    for (const tool of STEAM_RUN_TOOLS) {
      if (state[tool.flag] !== false) continue;
      const cost = steamToolCost(tool, state);
      const balance = readAmount((currencies ?? state.currencies)[tool.currency] ?? 0);
      if (balance == null || cost == null || balance.compare(cost) < 0) continue;
      if (state === rawState) state = { ...rawState };
      if (!currencies) {
        currencies = { ...state.currencies };
        state.currencies = currencies;
      }
      state[tool.flag] = true;
      if (tool.activeFlag) state[tool.activeFlag] = true;
      if (!freePurchases) currencies[tool.currency] = reportAmount(subtractAmounts(balance, cost));
      if (tool.flag === "preBattleMeditationUnlocked" && !Array.isArray(state.activeMeditationBuffs)) {
        state.activeMeditationBuffs = [];
      }
      unlocked.push({ id: tool.id, flag: tool.flag, name: tool.name });
    }
  }
  const erasedStep = applyAutoErasers(state, sketches, board, retired);
  state = erasedStep.state;
  const erased = erasedStep.erased;
  const selectedBoosters = selectAutoBoosters(state, sketches, board, targetId, boosterId, retired);
  let boosted = selectedBoosters;
  if (applyBoosters && selectedBoosters.length && stats) {
    const projected = projectVictories({
      state, baseStats: stats, sketches, ids: [], boostedIds: selectedBoosters.map(item => item.id), requireAvailability: true,
    });
    requireFiniteEconomy(projected);
    state = projected.state;
    stats = projected.stats;
    const applied = new Set(projected.tools.boostedApplied);
    boosted = selectedBoosters.filter(item => applied.has(item.id));
  }
  return { state, stats, unlocked, erased, boosted };
}

// A farm with no target buys the run tools its currencies afford, then spends auto
// Precise Erasers and Reward Boosters on the listed sketches on its board.
export function prepareFarmTools(state, stats, sketches, board) {
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds));
  return unlockAffordableRunTools(state, stats, sketches, board, null, null, retired);
}

function potentiallyUnlockableTools(state, sketches, board, targetId, retired) {
  if (!isRecord(state.currencies)) return [];
  const earnable = new Set();
  for (const [flag, currency] of STEAM_GENERATORS) {
    if (state[flag] === true) earnable.add(currency);
  }
  for (const id of board) {
    if (id === targetId || !Object.hasOwn(sketches, id)) continue;
    const sketch = sketches[id];
    if (sketchAvailabilityReason(sketch, state, retired)) continue;
    for (const reward of sketch.currencyRewards ?? []) {
      if (reward?.name && toNumber(reward.amount) > 0) earnable.add(reward.name);
    }
  }
  const candidates = [];
  for (const tool of STEAM_RUN_TOOLS) {
    if (state[tool.flag] !== false) continue;
    const cost = steamToolCost(tool, state);
    const balance = readAmount(state.currencies[tool.currency] ?? 0);
    const affordableNow = balance != null && cost != null && balance.compare(cost) >= 0;
    if (affordableNow || earnable.has(tool.currency)) candidates.push(tool);
  }
  return candidates;
}

export function hasDeferredRunPotential(state, sketches, targetId, { maxSeconds = 300, waitSeconds = 3600, boosterId = null, plan = null } = {}) {
  const board = sketchIds(state?.availableSketches);
  if (!board || !Object.hasOwn(sketches ?? {}, targetId)) return false;
  const retired = new Set(sketchIds(state?.multiverse?.retiredSketchIds));
  const prepared = prepareRouteCheckState(state, sketches, board, targetId, boosterId, retired, Math.max(0, toNumber(waitSeconds, 3600)));
  if (prepared.assumedTools) return true;
  if (potentiallyUnlockableTools(prepared.state, sketches, board, targetId, retired).length) return true;
  if (prepared.timeSkipSeconds > 0 && hasActiveGenerator(prepared.state)) return true;
  const horizon = Math.max(1, Math.min(EXTENDED_TARGET_MAX_SECONDS, toNumber(maxSeconds, 300)));
  return horizon >= MIN_ADAPTIVE_HORIZON_SECONDS && horizon < EXTENDED_TARGET_MAX_SECONDS
    && ((plan?.forecast?.timeouts ?? 0) > 0 || (plan?.baseline?.timeouts ?? 0) > 0);
}

function prepareRouteCheckState(rawState, sketches, board, targetId, boosterId, retired, waitSeconds) {
  const base = { ...rawState, availableSketches: board, erasedSketchIds: [...(sketchIds(rawState.erasedSketchIds) ?? [])] };
  const initial = unlockAffordableRunTools(base, null, sketches, board, targetId, boosterId, retired, {
    applyBoosters: false, unlockTools: false,
  });
  const next = initial.state;
  const unlocked = initial.unlocked;
  const assumedErasers = initial.erased;
  const assumedBoosters = initial.boosted;

  // Match Steam: defaults replace missing settings, and charges keep refilling
  // while the route waits for its generators.
  const fundamentals = next.fundamentals ?? {};
  const skipRules = {
    rechargeSeconds: (Math.max(0, toNumber(fundamentals.timeSkipChargeHours)) || TIME_SKIP_DEFAULTS.chargeHours) * 3600,
    cap: Math.max(0, toNumber(fundamentals.maxTimeSkips)) || TIME_SKIP_DEFAULTS.cap,
  };
  const timeSkipCharges = toNumber(fundamentals.timeSkipsUnlocked) > 0
    ? Math.floor(refillTimeSkipCharges(Math.max(0, toNumber(next.timeSkipCharges)), waitSeconds, skipRules))
    : 0;
  const timeSkipDurationSeconds = (Math.max(0, toNumber(fundamentals.timeSkipDurationMinutes))
    || TIME_SKIP_DEFAULTS.durationMinutes) * 60;
  const timeSkipSeconds = timeSkipCharges > 0 && timeSkipDurationSeconds > 0
    ? timeSkipCharges * timeSkipDurationSeconds
    : 0;

  const assumedTools = unlocked.length || assumedBoosters.length || assumedErasers.length
    ? { unlocked, boosted: assumedBoosters, erased: assumedErasers }
    : null;

  return { state: next, assumedBoosters, assumedErasers, assumedTools, unlockedTools: unlocked, timeSkipCharges, timeSkipSeconds };
}

function runLongFarm({
  state = {}, sketches = {}, baseStats = state.playerStats, targetId, waitSeconds = 3600,
  targetWinRate = 0.5, maxSeconds = 300, seed = "current-board-long-farm", boosterId = null,
  assumptions = combatAssumptionsFromSave(state),
} = {}, routeCheck = false) {
  const stats = normalizeStats(baseStats);
  const goal = Math.max(0, Math.min(1, toNumber(targetWinRate, 0.5)));
  const wait = Math.max(0, toNumber(waitSeconds, 3600));
  // Where a defeat takes back about one win of rewards, a helper beaten less than half the time makes the build weaker.
  const minHelperRate = hasSteamLossPenalty(state) ? 0.5 : MIN_HELPER_WIN_RATE;
  const horizon = Math.max(1, Math.min(1800, toNumber(maxSeconds, 300)));
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds));
  const target = Object.hasOwn(sketches, targetId) && sketches[targetId];
  const board = sketchIds(state.availableSketches);
  const result = {
    status: "unavailable", targetId, requestedTargetWinRate: goal, minHelperWinRate: minHelperRate,
    waitSeconds: 0, stages: [], totalWins: 0, baseline: null, beforeWait: null, forecast: null,
    boosterId: null, boosterReason: null, generatedCurrencies: {}, purchases: [], upgradesPurchased: 0,
    combatTrials: 0, purchaseSteps: [], targetWinObserved: false, beatenThisRun: toNumber(state.sketchRunVictories?.[targetId]) > 0,
  };
  const unavailable = unavailableReason(state, stats, board) ?? sketchAvailabilityReason(target, state, retired);
  if (unavailable) return routeCheck
    ? { status: "incomplete", reason: unavailable, samples: [], targetWinObserved: false, combatTrials: 0 }
    : { ...result, reason: unavailable };
  const routePrep = routeCheck
    ? prepareRouteCheckState(state, sketches, board, targetId, boosterId, retired, wait)
    : { state: { ...state, availableSketches: board, erasedSketchIds: sketchIds(state.erasedSketchIds) ?? [] },
      assumedBoosters: [], assumedErasers: [], assumedTools: null, unlockedTools: [], timeSkipCharges: 0, timeSkipSeconds: 0 };
  state = routePrep.state;
  const trialsForPerfectSample = Math.ceil(1.96 ** 2 * goal / (1 - goal));
  const targetTrials = Math.min(MAX_TARGET_TRIALS, Math.max(MIN_TARGET_TRIALS, trialsForPerfectSample));

  // Every estimate represents a fresh challenge. The snapshot can contain Flow State
  // for a different encounter and temporary speed effects that will expire mid-farm.
  const creditRules = victoryCreditRules(state);
  const fightAssumptions = freshFarmAssumptions(state, assumptions);
  // Buying Victory Lap mid-route changes the credits every later win pays.
  const creditKey = rules => rules ? `${rules.baseCredits}:${rules.overkillMultiplier}` : "1";
  const assumptionsByCredits = new Map([[creditKey(creditRules), fightAssumptions]]);
  const assumptionsFor = nodeState => {
    const rules = victoryCreditRules(nodeState);
    const key = creditKey(rules);
    if (!assumptionsByCredits.has(key)) assumptionsByCredits.set(key, { ...fightAssumptions, victoryCredits: rules });
    return assumptionsByCredits.get(key);
  };
  const baseSteam = fightAssumptions.steam;
  const baseErased = new Set(baseSteam?.erasedSketchIds ?? []);
  const enemies = new Map();
  const enemyFor = (sketch, nodeState = state) => {
    const erased = Boolean(nodeState?.erasedSketchIds?.includes(sketch.id));
    const key = `${sketch.id}:${erased ? 1 : 0}`;
    if (!enemies.has(key)) {
      const steam = !baseSteam || erased === baseErased.has(sketch.id)
        ? baseSteam
        : {
          ...baseSteam,
          erasedSketchIds: erased
            ? [...baseErased, sketch.id]
            : [...baseErased].filter(id => id !== sketch.id),
        };
      enemies.set(key, buildSteamEnemy(enemyFromSketch(sketch), steam));
    }
    return enemies.get(key);
  };
  const helpers = board
    .filter((id) => id !== targetId && Object.hasOwn(sketches, id))
    .map((id) => sketches[id])
    .filter((sketch) => !sketchAvailabilityReason(sketch, state, retired))
    .map((sketch) => ({ sketch, score: difficulty(enemyFor(sketch)) }))
    .sort((a, b) => a.score - b.score || a.sketch.id.localeCompare(b.sketch.id, "en"))
    .map(({ sketch }) => sketch);
  // Without saved levels or balances, the existing effective stats can still
  // be forecast, but affordability and further shop gains are unknown.
  const buyUpgradeIds = isRecord(state.shopLevels) && isRecord(state.currencies) ? Object.keys(steamShopUpgrades(state)) : [];
  const generatorWait = hasActiveGenerator(state) ? wait : 0;
  const targetSamples = [new WeakMap(), new WeakMap()];
  // The deep check revisits the same helper and effective stats across projected routes.
  const helperSamples = routeCheck ? new Map() : null;
  const removesTargetAtCap = (snapshot, id) => steamCapRemovesSketch({
    state: snapshot, sketches, id, targetId, listIds: sketchIds,
  });
  // Defeats can also make a longer farm weaker than a shorter one.
  const canResetRewards = ["mv-hard-2", "mv-medium-4"].includes(state.multiverse?.currentUniverseId) || hasSteamLossPenalty(state);
  const farmedFights = new Map();
  let budgetHit = false;
  let openingSearchLimited = false;
  let rewardApplications = 0;
  let rewardRangeHit = false;

  function sample(player, sketch, trials, { final = false, nodeState = state } = {}) {
    const isTarget = sketch.id === targetId;
    const erased = Boolean(nodeState?.erasedSketchIds?.includes(sketch.id));
    const nodeAssumptions = assumptionsFor(nodeState);
    const helperKey = helperSamples && !isTarget
      ? JSON.stringify([sketch.id, erased, nodeAssumptions.victoryCredits ?? null, trials, player]) : null;
    if (helperKey && helperSamples.has(helperKey)) return helperSamples.get(helperKey);
    const targetCache = targetSamples[erased ? 1 : 0];
    const cached = isTarget ? targetCache.get(player) : undefined;
    const newTrials = Math.max(0, trials - (cached?.summary.trials ?? 0));
    const budget = routeCheck ? DEEP_FARM_SEARCH_TRIALS : MAX_COMBAT_TRIALS - (final ? 0 : 3 * targetTrials);
    if (result.combatTrials + newTrials > budget) {
      budgetHit = true;
      return null;
    }
    if (cached && newTrials === 0) return cached.summary;
    if (routeCheck) result.combatTrials += newTrials;
    const simulation = cached?.simulation ?? createMonteCarloAccumulator({
      player, enemy: enemyFor(sketch, nodeState), assumptions: nodeAssumptions, maxSeconds: horizon,
      seed: `${seed}:long-farm:${sketch.id}`,
    });
    simulation.advanceTo(trials);
    if (!routeCheck) result.combatTrials += newTrials;
    const { wins, timeouts = 0, winRate, winRateCi95, winCreditCounts, avgSeconds } = simulation.finish();
    const summary = { wins, trials, timeouts, winRate, winRateLower95: winRateCi95.lower };
    if (isTarget) {
      targetCache.set(player, { simulation, summary });
      if (wins > 0) result.targetWinObserved = true;
    }
    else {
      summary.avgSeconds = avgSeconds;
      summary.creditsPerWin = winCreditCounts ? Math.min(...Object.keys(winCreditCounts).map(Number)) : 1;
      const chained = chainedFightOdds({ state: nodeState, row: summary, remaining: remainingSketchVictories(nodeState, sketch.id),
        player, enemy: enemyFor(sketch, nodeState), maxSeconds: horizon, seed: `${seed}:long-farm:${sketch.id}`,
        assumptions: nodeAssumptions });
      if (chained) summary.chained = chained;
      if (helperKey) helperSamples.set(helperKey, summary);
    }
    return summary;
  }

  function applyRouteToolUnlocks(node) {
    if (!routeCheck) return node;
    const step = unlockAffordableRunTools(node.state, node.stats, sketches, board, targetId, boosterId, retired, {
      unlockTools: !node.skipToolPurchases,
    });
    if (!step.unlocked.length && !step.erased.length && !step.boosted.length) return node;
    return {
      ...node,
      state: step.state,
      stats: sameStats(step.stats, node.stats) ? node.stats : step.stats,
      unlockedTools: mergeNamedEntries(node.unlockedTools, step.unlocked),
      erasedTools: mergeNamedEntries(node.erasedTools, step.erased),
      boostedTools: mergeNamedEntries(node.boostedTools, step.boosted),
    };
  }

  function lockedToolCurrencies(snapshot) {
    return new Set(potentiallyUnlockableTools(snapshot, sketches, board, targetId, retired).map(tool => tool.currency));
  }

  let shoppingTrials = 0;
  function economyChoices(node, seconds = 0, afterStage = result.stages.length, { allowReservedSpend = false } = {}) {
    const pre = applyRouteToolUnlocks(node);
    const wallet = projectRouteEconomy({ state: pre.state, baseStats: pre.stats, waitSeconds: seconds });
    requireFiniteEconomy(wallet);
    const post = applyRouteToolUnlocks({ ...pre, ...wallet });
    const bases = [{ base: post, generated: wallet.generatedCurrencies }];
    const freePurchases = toNumber(node.state.skillLevels?.["shop-free-purchases"]) >= 1;
    const paidToolUnlocked = routeCheck && !node.skipToolPurchases
      && (post.unlockedTools?.length ?? 0) > (node.unlockedTools?.length ?? 0)
      && !freePurchases;
    if (paidToolUnlocked) {
      const plainWallet = projectRouteEconomy({ state: node.state, baseStats: node.stats, waitSeconds: seconds });
      requireFiniteEconomy(plainWallet);
      bases.push({ base: { ...node, ...plainWallet, skipToolPurchases: true }, generated: plainWallet.generatedCurrencies });
    }
    const shopCatalog = buyUpgradeIds.length ? steamShopUpgrades(state) : null;
    const candidates = [];
    for (const { base, generated } of bases) {
      const reserved = routeCheck && base.saveForTools && !base.skipToolPurchases && !allowReservedSpend && !freePurchases
        ? lockedToolCurrencies(base.state)
        : null;
      const filterOrder = (order) => (reserved?.size && shopCatalog
        ? order.filter(id => !reserved.has(shopCatalog[id]?.currency))
        : order);
      const seenOrders = new Set();
      for (const rawOrder of [buyUpgradeIds, ...(buyUpgradeIds.length ? targetPurchaseOrders(base.state, target.vulnerability?.[0]) : []), []]) {
        const order = filterOrder(rawOrder);
        const key = JSON.stringify(order);
        if (seenOrders.has(key)) continue;
        seenOrders.add(key);
        let projected = base;
        if (order.length) {
          try {
            const shopped = projectRouteEconomy({ state: base.state, baseStats: base.stats, buyUpgradeIds: order });
            requireFiniteEconomy(shopped);
            projected = { ...base, ...shopped };
          } catch (error) {
            if (!(error instanceof RewardProjectionError)) throw error;
            rewardRangeHit = true;
            continue;
          }
        }
        if (sameStats(projected.stats, node.stats)) projected.stats = node.stats;
        if (!candidates.some(other => sameStats(other.projected.stats, projected.stats)
            && Boolean(other.projected.skipToolPurchases) === Boolean(projected.skipToolPurchases))) {
          candidates.push({ projected, order, generated });
        }
      }
    }
    return candidates.map(({ projected, order, generated }) => {
      const purchases = order.flatMap(id => {
        const from = toNumber(node.state.shopLevels?.[id]);
        const to = toNumber(projected.state.shopLevels[id]);
        return to > from ? [{ id, from, to }] : [];
      });
      return { ...node, ...projected, generatedCurrencies: generated,
        purchaseSteps: purchases.length ? [...(node.purchaseSteps ?? []), { afterStage, waited: seconds, purchases }] : node.purchaseSteps };
    });
  }

  function economy(node, seconds = 0, afterStage = result.stages.length) {
    const candidates = economyChoices(node, seconds, afterStage);
    let choice = candidates[0];
    if (routeCheck) return choice;
    const cost = candidates.length * 32;
    if (candidates.length > 1 && shoppingTrials + cost <= 2048 && result.combatTrials + cost < MAX_COMBAT_TRIALS - 3 * targetTrials) {
      shoppingTrials += cost;
      let bestRate = -1;
      for (const option of candidates) {
        const rate = runMonteCarloWinRate({ player: option.stats, enemy: enemyFor(target), assumptions: fightAssumptions,
          trials: 32, maxSeconds: horizon, seed: seed + ":shop:" + targetId });
        result.combatTrials += 32;
        if (rate > 0) result.targetWinObserved = true;
        if (rate > bestRate) { bestRate = rate; choice = option; }
      }
    }
    return choice;
  }

  function credit(node, sketch, fights, row, available) {
    const { creditsPerWin } = row;
    if (!fights) return node;
    const remaining = remainingSketchVictories(node.state, sketch.id);
    const payout = Math.min(remaining, fights * creditsPerWin);
    if (fights > Math.ceil(remaining / creditsPerWin) || payout > available) return null;
    if (rewardApplications + payout > MAX_REWARD_APPLICATIONS) {
      budgetHit = true;
      return null;
    }
    rewardApplications += payout;
    const projected = projectVictories({
      state: node.state, baseStats: node.stats, sketches, ids: Array(fights).fill(sketch.id), requireAvailability: true,
      steamVictoriesPerFight: creditsPerWin, fights: { [sketch.id]: row },
    });
    requireFiniteEconomy(projected);
    if (projected.appliedIds.length !== fights || sketchAvailabilityReason(target, projected.state, retired)) return null;
    if (sameStats(projected.stats, node.stats)) projected.stats = node.stats;
    return projected;
  }

  function farmStage(node, sketch, fights, opening, stageBudget, { afterStage, previousHelperFights, minimumRate = minHelperRate }) {
    const from = toNumber(node.state.sketchVictories[sketch.id]);
    const creditsLeft = (projected) => stageBudget - (toNumber(projected.state.sketchVictories[sketch.id]) - from);
    const rules = victoryCreditRules(node.state);
    if (rules?.overkillMultiplier > 0 && removesTargetAtCap(node.state, sketch.id)) {
      const initialRemaining = remainingSketchVictories(state, sketch.id);
      const earliestCap = Math.ceil(initialRemaining / creditsForVictory(Infinity, rules));
      const latestCap = Math.ceil(initialRemaining / rules.baseCredits);
      // A payout outside the combat sample can hit the cap and cull the target sooner.
      if (earliestCap < latestCap && previousHelperFights + fights >= earliestCap) return null;
    }
    const middle = Math.floor(fights / 2);
    const midState = credit(node, sketch, middle, opening, stageBudget);
    if (!midState) return null;
    const stageTrials = routeCheck ? opening.trials : HELPER_TRIALS;
    const mid = midState.stats === node.stats ? opening : sample(midState.stats, sketch, stageTrials, { nodeState: midState.state });
    if (!meetsRate(mid, minimumRate)) return null;
    const endState = credit(midState, sketch, fights - middle - 1, mid, creditsLeft(midState));
    if (!endState) return null;
    const end = endState.stats === midState.stats ? mid : sample(endState.stats, sketch, stageTrials, { nodeState: endState.state });
    if (!meetsRate(end, minimumRate)) return null;
    const after = credit(endState, sketch, 1, end, creditsLeft(endState));
    if (!after) return null;
    const to = toNumber(after.state.sketchVictories[sketch.id]);
    // Each segment of the stage runs at the odds and fight length sampled at its start.
    const seconds = farmSeconds(opening, node.state, middle)
      + farmSeconds(mid, midState.state, fights - middle - 1) + farmSeconds(end, endState.state, 1);
    const income = addFarmGeneratorIncome({ state: after.state, stats: after.stats, seconds, ratesFrom: node.state });
    return {
      ...economy({
        ...after,
        state: income.state,
        purchaseSteps: node.purchaseSteps,
        unlockedTools: node.unlockedTools,
        erasedTools: node.erasedTools,
        boostedTools: node.boostedTools,
        skipToolPurchases: node.skipToolPurchases,
        saveForTools: node.saveForTools,
      }, 0, afterStage),
      fights,
      stage: { id: sketch.id, name: sketch.name ?? sketch.id, from, to, wins: to - from,
        winRate: Math.min(opening.winRate, mid.winRate, end.winRate),
        openingWinRate: opening.winRate, midWinRate: mid.winRate, endWinRate: end.winRate },
    };
  }

  function checkpoint(node, { force = false, confirm = force, minimumRate = goal, afterStage = result.stages.length } = {}) {
    if (!visibleFarmSketchIds(node.state, sketches).has(targetId)) return null;
    const outcomes = [{ node, waited: 0 }];
    for (const item of outcomes) {
      const probe = sample(item.node.stats, target, confirm ? targetTrials : PROBE_TRIALS, { final: force });
      if (confirm) item.forecast = probe;
      else if (probe?.wins > 0 && probe.winRate >= minimumRate - 0.25) {
        item.forecast = sample(item.node.stats, target, targetTrials, { final: force });
      }
      if (meetsGoal(item.forecast, goal)) return item;
      if (item.waited === 0 && generatorWait > 0) {
        try {
          const afterWait = economy(node, generatorWait, afterStage);
          if (afterWait.stats !== node.stats) outcomes.push({ node: afterWait, waited: generatorWait });
        } catch (error) {
          if (!(error instanceof RewardProjectionError)) throw error;
          result.waitReason = "generator_range";
          rewardRangeHit = true;
        }
      }
    }
    return outcomes.filter((item) => item.forecast)
      .reduce((best, item) => !best || item.forecast.winRate > best.forecast.winRate ? item : best, null);
  }

  function tryFarmStage(node, sketch, fights, opening, stageBudget, stagePosition) {
    try {
      return farmStage(node, sketch, fights, opening, stageBudget, stagePosition);
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      rewardRangeHit = true;
      return null;
    }
  }

  // Test a difficult first win only when the ordinary helper search stalls.
  // Record it as its own stage so later forecasts use the credited rewards and buffs.
  function rareFirstWin(node, rows, available) {
    const { variants, trialsUsed, limited } = screenRareHelperOpenings({ rows, state: node.state,
      sketches, baseStats: node.stats, targetId, maxSeconds: horizon, boardSeed: seed, assumptions: assumptionsFor(node.state),
      maxOpeningRate: minHelperRate, reportCoverage: true,
      maxTrials: Math.max(0, MAX_COMBAT_TRIALS - result.combatTrials - 3 * targetTrials - 256) });
    result.combatTrials += trialsUsed;
    openingSearchLimited ||= limited;
    let bestSetup;
    let first;
    for (const { row, stats, state: build, meditation } of variants) {
      const sketch = sketches[row.id];
      if (meditation && visibleFarmSketchIds(build, sketches).has(targetId)) {
        const forecast = sample(stats, target, targetTrials);
        if (forecast && (!bestSetup || forecast.winRate > bestSetup.forecast.winRate)) {
          bestSetup = { forecast, node: { ...node, state: build, stats }, meditation, waited: 0 };
          if (meetsGoal(forecast, goal)) break;
        }
      }
      const remaining = remainingSketchVictories(build, sketch.id);
      const buildRules = victoryCreditRules(build);
      if (buildRules?.overkillMultiplier > 0 && creditsForVictory(Infinity, buildRules) >= remaining
        && removesTargetAtCap(build, sketch.id)) continue;
      const payout = Math.min(...Object.keys(row.winCreditCounts ?? { 1: 1 }).map(Number));
      const paid = credit({ state: build, stats }, sketch, 1, { ...row, creditsPerWin: payout }, available);
      if (!paid) continue;
      const openingSeconds = expectedSecondsPerWin(row, build) + (meditation?.cooldownSeconds ?? 0);
      const income = addFarmGeneratorIncome({ state: paid.state, stats: paid.stats, ratesFrom: build,
        seconds: Number.isFinite(openingSeconds) ? openingSeconds : 0 });
      const after = economy({ ...paid, state: income.state, purchaseSteps: node.purchaseSteps }, 0, result.stages.length + 1);
      const from = toNumber(build.sketchVictories[sketch.id]);
      const to = toNumber(after.state.sketchVictories[sketch.id]);
      const done = Boolean(sketchAvailabilityReason(sketch, after.state, retired));
      const ready = checkpoint(after, { confirm: true, afterStage: result.stages.length + 1 });
      const followUp = done ? null : sample(after.stats, sketch, 128, { nodeState: after.state });
      const reachesGoal = meetsGoal(ready?.forecast, goal);
      if (!reachesGoal && !done && !meetsRate(followUp, minHelperRate)) continue;
      const opening = { winRate: row.winRate, trials: row.trials, afterFirstWinRate: followUp?.winRate ?? null,
        seconds: openingSeconds, meditation };
      const candidate = { after, followUp, ready, stage: { id: sketch.id, name: sketch.name ?? sketch.id, from, to, wins: to - from,
        winRate: row.winRate, openingWinRate: row.winRate, opening } };
      if (reachesGoal) return { bestSetup, first: candidate };
      first ??= candidate;
    }
    return { bestSetup, first };
  }

  function shortenLastStage(best, { beforeStage, sketch, opening, stageBudget, stagePosition, projected }) {
    const winsBeforeStage = best.totalWins - projected.stage.wins;
    function check(fights) {
      const shorter = tryFarmStage(beforeStage, sketch, fights, opening, stageBudget, stagePosition);
      if (!shorter || shorter.stage.wins > projected.stage.wins) return false;
      let candidate;
      try {
        candidate = checkpoint(shorter, { confirm: true, afterStage: stagePosition.afterStage });
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        rewardRangeHit = true;
        return false;
      }
      if (!meetsGoal(candidate?.forecast, goal)) return false;
      projected = shorter;
      best = { ...candidate, beforeWait: shorter, stageCount: stagePosition.afterStage,
        totalWins: winsBeforeStage + shorter.stage.wins };
      return true;
    }

    if (projected.fights > 1 && !budgetHit && !check(1)) {
      if (canResetRewards || hasDetrimentalRewards(sketch)) {
        // A shorter prefix can pass even when a longer one fails. Test in order
        // and keep the already confirmed endpoint if the budget runs out.
        for (let fights = 2; fights < projected.fights && !budgetHit; fights++) check(fights);
      } else {
        let low = 2;
        let high = projected.fights - 1;
        while (low <= high && !budgetHit) {
          const middle = Math.floor((low + high) / 2);
          if (check(middle)) high = middle - 1;
          else low = middle + 1;
        }
      }
    }
    result.stages[stagePosition.afterStage - 1] = projected.stage;
    return best;
  }

  function finish(best, status, reason) {
    const { node, forecast, waited, totalWins, stageCount, beforeWait } = best;
    const purchases = buyUpgradeIds.flatMap((id) => {
      const from = toNumber(state.shopLevels?.[id]);
      const to = toNumber(node.state.shopLevels?.[id]);
      return to > from ? [{ id, from, to }] : [];
    });
    const boosterUsed = result.boosterId && node.state.boostedSketchIds?.includes(result.boosterId);
    return { ...result, status, reason, forecast, totalWins, waitSeconds: waited, stages: result.stages.slice(0, stageCount),
      ...(best.meditation && { finalMeditation: best.meditation }),
      beforeWait: waited && visibleFarmSketchIds(beforeWait.state, sketches).has(targetId)
        ? sample(beforeWait.stats, target, targetTrials, { final: true })
        : forecast,
      boosterId: boosterUsed ? result.boosterId : null,
      generatedCurrencies: waited ? node.generatedCurrencies : {}, purchases, purchaseSteps: node.purchaseSteps ?? [],
      upgradesPurchased: purchases.reduce((sum, { from, to }) => sum + to - from, 0),
      combatTrials: result.combatTrials };
  }

  const start = {
    state,
    stats,
    unlockedTools: routePrep.unlockedTools,
    erasedTools: routePrep.assumedErasers,
    boostedTools: routePrep.assumedBoosters,
  };
  result.boosterReason = boosterId ? farmBoosterReason(state, sketches, targetId, boosterId, retired) : null;
  if (routeCheck) return exploreLongFarmRoutes({
    start, target, sketches, helpers, seed, horizon, waitSeconds: wait, hasActiveGenerator, enemyFor, fightAssumptions,
    canResetRewards, hasDetrimentalRewards, sketchAvailabilityReason, visibleFarmSketchIds, economyChoices, tryFarmStage,
    sample, requireFiniteEconomy, maxPayout: nodeState => creditsForVictory(Infinity, victoryCreditRules(nodeState)),
    maxCredits: MAX_PROJECTED_CREDITS,
    boosterId: result.boosterReason ? null : boosterId,
    autoBoosterIds: routePrep.assumedBoosters.map(item => item.id),
    assumedTools: routePrep.assumedTools,
    hasPotentialTools: potentiallyUnlockableTools(state, sketches, board, targetId, retired).length > 0,
    timeSkipCharges: routePrep.timeSkipCharges,
    timeSkipSeconds: routePrep.timeSkipSeconds,
    combatState: result,
    getLimits: () => ({ budgetHit, rewardRangeHit }),
  });
  const targetVisibleAtStart = visibleFarmSketchIds(state, sketches).has(targetId);
  result.baseline = targetVisibleAtStart ? sample(stats, target, targetTrials) : null;
  let best = { node: start, forecast: result.baseline, waited: 0, totalWins: 0, stageCount: 0 };
  if (meetsGoal(result.baseline, goal)) return finish(best, "ready");
  if (trialsForPerfectSample > targetTrials) return finish(best, "limited", "target_confidence_limit");

  let node = start;
  let totalWins = 0;
  let lastStage;
  try {
    if (boosterId && !result.boosterReason) {
      const boosted = projectVictories({ state, baseStats: stats, sketches, ids: [], boostedIds: [boosterId], requireAvailability: true });
      requireFiniteEconomy(boosted);
      result.boosterId = boosted.tools.boostedApplied.length ? boosterId : null;
      result.boosterReason = boosted.tools.boostedSkipped[0]?.reason ?? null;
      node = boosted;
    }
    node = economy(node);
    const initial = checkpoint(node, { force: true });
    best = betterCheckpoint(best, initial, node, 0, 0);
    if (meetsGoal(best.forecast, goal)) return finish(best, "found");

    // Start with easier encounters, then revisit any skipped helper after the
    // completed stages have changed stats, available currencies or the board.
    let progress, rareStage;
    let checkedRareOpenings = false;
    do {
      progress = false;
      const skipped = [];
      for (const sketch of helpers) {
        if (budgetHit) break;
        if (sketchAvailabilityReason(sketch, node.state, retired)
            || !visibleFarmSketchIds(node.state, sketches).has(sketch.id)) continue;
        const available = MAX_PROJECTED_CREDITS - totalWins;
        if (available === 0) {
          budgetHit = true;
          break;
        }
        const useFollowUp = rareStage?.after.stats === node.stats && rareStage.stage.id === sketch.id;
        const opening = useFollowUp ? rareStage.followUp : sample(node.stats, sketch, HELPER_TRIALS, { nodeState: node.state });
        if (!meetsRate(opening, minHelperRate)) {
          if (opening) skipped.push({ id: sketch.id, name: sketch.name, winRate: opening.winRate, avgSeconds: opening.avgSeconds });
          continue;
        }
        const stageBudget = Math.min(available, Math.max(MAX_STAGE_CREDITS, opening.creditsPerWin));
        const stageLimit = Math.min(Math.ceil(remainingSketchVictories(node.state, sketch.id) / opening.creditsPerWin),
          Math.max(1, Math.floor(stageBudget / opening.creditsPerWin)));
        const stagePosition = { afterStage: result.stages.length + 1, previousHelperFights: farmedFights.get(sketch.id) ?? 0 };
        let projected;
        for (let fights = stageLimit; fights >= 1 && !budgetHit; fights = Math.floor(fights / 2)) {
          projected = tryFarmStage(node, sketch, fights, opening, stageBudget, stagePosition);
          if (projected) break;
        }
        if (!projected) continue;
        lastStage = { beforeStage: node, sketch, opening, stageBudget, stagePosition, projected };
        farmedFights.set(sketch.id, stagePosition.previousHelperFights + projected.fights);
        node = projected;
        totalWins += projected.stage.wins;
        result.stages.push(projected.stage);
        progress = true;
        const current = checkpoint(node, { minimumRate: Math.min(goal, Math.max(0.25, best.forecast?.winRate ?? 0)) });
        best = betterCheckpoint(best, current, node, totalWins, result.stages.length);
        if (meetsGoal(best.forecast, goal)) return finish(shortenLastStage(best, lastStage), "found");
        if (canResetRewards || hasDetrimentalRewards(sketch)) {
          for (let fights = 1; fights < projected.fights && !budgetHit; fights++) {
            const prefix = tryFarmStage(lastStage.beforeStage, sketch, fights, opening, stageBudget, stagePosition);
            if (!prefix) continue;
            const earlier = checkpoint(prefix, { confirm: true, afterStage: stagePosition.afterStage });
            if (!meetsGoal(earlier?.forecast, goal)) continue;
            result.stages[stagePosition.afterStage - 1] = prefix.stage;
            return finish({ ...earlier, beforeWait: prefix, stageCount: stagePosition.afterStage,
              totalWins: totalWins - projected.stage.wins + prefix.stage.wins }, "found");
          }
        }
      }
      if (!progress && !budgetHit && !checkedRareOpenings && skipped.length && totalWins < MAX_PROJECTED_CREDITS) {
        checkedRareOpenings = true;
        const { bestSetup, first } = rareFirstWin(node, skipped, MAX_PROJECTED_CREDITS - totalWins);
        best = betterCheckpoint(best, bestSetup, node, totalWins, result.stages.length);
        if (meetsGoal(best.forecast, goal)) return finish(best, "found");
        rareStage = first;
        if (rareStage) {
          node = rareStage.after;
          lastStage = null;
          const { stage } = rareStage;
          farmedFights.set(stage.id, (farmedFights.get(stage.id) ?? 0) + 1);
          result.stages.push(stage);
          totalWins += stage.wins;
          const current = rareStage.ready ?? checkpoint(node, { force: true });
          best = betterCheckpoint(best, current, node, totalWins, result.stages.length);
          if (meetsGoal(best.forecast, goal)) return finish(best, "found");
          progress = true;
        }
      }
    } while (progress && !budgetHit);
    const final = checkpoint(node, { force: true });
    best = betterCheckpoint(best, final, node, totalWins, result.stages.length);
    if (meetsGoal(best.forecast, goal)) return finish(lastStage ? shortenLastStage(best, lastStage) : best, "found");
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    rewardRangeHit = true;
  }
  const targetVisibleAtEnd = visibleFarmSketchIds(node.state, sketches).has(targetId);
  const reason = budgetHit || openingSearchLimited ? "search_budget"
    : rewardRangeHit ? "reward_range"
    : !targetVisibleAtEnd && !best.forecast ? "target_outside_lookahead"
    : "no_reachable_checkpoint";
  if (reason === "no_reachable_checkpoint" && !result.targetWinObserved) {
    // Sample a side goal on the saved build, before any projected rewards or purchases.
    for (const sketch of visibleGlossaryCandidates(state, sketches, helpers)) {
      const fight = sample(stats, sketch, HELPER_TRIALS);
      if (!fight) break;
      if (fight.winRateLower95 >= 0.5) {
        result.glossaryOpportunity = { id: sketch.id, name: sketch.name ?? sketch.id, wins: fight.wins, trials: fight.trials };
        break;
      }
    }
  }
  return finish(best, "limited", reason);
}

function visibleGlossaryCandidates(state, sketches, helpers) {
  const lookahead = toNumber(state.fundamentals?.lookahead, NaN);
  if (!Array.isArray(state.glossaryUnlocks) || !Number.isSafeInteger(lookahead) || lookahead < 0) return [];
  const visible = visibleFarmSketchIds(state, sketches);
  const known = new Set(state.glossaryUnlocks);
  return helpers.filter(({ id, rarity }) => visible.has(id) && !known.has(id) && Object.hasOwn(GLOSSARY_GAINS, rarity)
    && !toNumber(state.sketchVictories[id]) && !toNumber(state.sketchRunVictories?.[id]));
}

export function freshFarmAssumptions(state, assumptions = combatAssumptionsFromSave(state)) {
  return {
    ...assumptions, flowStateActive: false, flowStateKnownTargetIds: [], battleSpeedup: undefined,
    ...(state.trainingState?.isActive === true && { combatSpeedMultiplier: toNumber(state.fundamentals?.timeAcceleration, 1) }),
    victoryCredits: victoryCreditRules(state), steam: steamEncounterContext(state),
  };
}

export function unavailableReason(state, stats, board) {
  if (!isFullSteamSave(state)) return "steam_only";
  if (!board) return "board_missing";
  if (!isRecord(state.sketchVictories)) return "victory_counts_missing";
  const cap = toNumber(state.fundamentals?.maxVictories, NaN);
  if (!Number.isSafeInteger(cap) || cap < 1) return "victory_cap_missing";
  if (!(stats.maxHp > 0 && stats.attack >= 0 && stats.attackSpeed > 0)) return "invalid_player_stats";
  if ((state.gameMode === "madman" || state.multiverse?.currentUniverseId === "mv-medium-2") && !isRecord(state.sketchRunVictories)) {
    return "run_victory_counts_missing";
  }
  return null;
}

export function sketchAvailabilityReason(sketch, state, retired = new Set(sketchIds(state.multiverse?.retiredSketchIds))) {
  if (!sketch?.id || !sketch.stats) return "target_unknown";
  if (retired.has(sketch.id)) return "target_retired";
  if (remainingSketchVictories(state, sketch.id) <= 0) return "target_maxed";
  const { eligible, reason } = getSketchFightEligibility(sketch, state);
  if (eligible) return null;
  return reason === "hidden_sketch" ? "target_hidden" : "target_off_board";
}

export function getLongFarmBoosterOptions(state, sketches, targetId) {
  if (!isSketchToolUnlocked(state, "booster") || !isRecord(state.sketchVictories)) return [];
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds));
  return (sketchIds(state.availableSketches) ?? [])
    .filter((id) => !farmBoosterReason(state, sketches, targetId, id, retired))
    .map((id) => ({ id, name: sketches[id].name ?? id }));
}

function farmBoosterReason(state, sketches, targetId, boosterId, retired) {
  if (typeof boosterId !== "string") return "target_unknown";
  if (boosterId === targetId) return "booster_target";
  const saved = new Set(sketchIds(state.boostedSketchIds));
  if (saved.has(boosterId)) return "boosted_already_saved";
  const sketch = Object.hasOwn(sketches, boosterId) && sketches[boosterId];
  const availability = sketchAvailabilityReason(sketch, state, retired);
  if (availability) return availability;
  const restriction = boosterRestriction(sketch, state);
  if (restriction) return restriction;
  if (saved.size >= 1 + toNumber(state.fundamentals?.rewardBoosterUses)) return "no_booster_uses";
  if (toNumber(state.fundamentals?.rewardBoosterRetroactive) > 0
      && toNumber(state.sketchVictories[boosterId]) > MAX_REWARD_APPLICATIONS) return "booster_projection_budget";
  return null;
}

function requireFiniteEconomy({ state }) {
  for (const values of [state.currencies, state.totalEarnedCurrencies, state.totalBattleEarnedCurrencies]) {
    if (Object.values(values).some((value) => value == null || readAmount(value) == null)) {
      throw new RewardProjectionError("Farm currencies exceed the supported numeric range.");
    }
  }
}

function betterCheckpoint(best, candidate, beforeWait, totalWins, stageCount) {
  return candidate && candidate.forecast.winRate > (best.forecast?.winRate ?? -1)
    ? { ...candidate, beforeWait, totalWins, stageCount }
    : best;
}

function sameStats(a, b) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

function hasDetrimentalRewards(sketch) {
  return (sketch.rewards ?? []).some(({ statName, amount }) =>
    statName === "attackSpeed" ? toNumber(amount) > 0 : toNumber(amount) < 0);
}

function meetsRate(summary, winRate) {
  return summary != null && summary.winRate >= winRate;
}

function meetsGoal(summary, winRate) {
  return summary != null && summary.winRateLower95 >= winRate;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function difficulty(enemy) {
  return 0.9 * Math.log10(Math.max(1, toNumber(enemy.maxHp))) + 0.25 * Math.log10(Math.max(1, toNumber(enemy.attack)));
}
