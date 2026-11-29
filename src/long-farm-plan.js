import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { buildSteamEnemy, enemyFromSketch, steamEncounterContext } from "./combat/steam-encounter.js";
import { createMonteCarloAccumulator } from "./combat.js";
import { STEAM_GENERATORS } from "./currency-generators.js";
import { projectRouteEconomy, projectVictories } from "./route.js";
import { isFullSteamSave, normalizeStats, toNumber } from "./save.js";
import { steamShopUpgrades } from "./steam-economy-data.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { boosterRestriction, getSketchFightEligibility } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

const HELPER_TRIALS = 16;
const MIN_HELPER_WIN_RATE = 0.25;
const PROBE_TRIALS = 8;
const MIN_TARGET_TRIALS = 96;
const MAX_TARGET_TRIALS = 512;
const MAX_COMBAT_TRIALS = 10000;
const MAX_STAGE_WINS = 250;
const MAX_PROJECTED_WINS = 16000;
const MAX_REWARD_APPLICATIONS = 32000;

export function planLongFarm({
  state = {}, sketches = {}, baseStats = state.playerStats, targetId, waitSeconds = 3600,
  targetWinRate = 0.5, maxSeconds = 300, seed = "current-board-long-farm", boosterId = null,
  assumptions = combatAssumptionsFromSave(state),
} = {}) {
  const stats = normalizeStats(baseStats);
  const goal = Math.max(0, Math.min(1, toNumber(targetWinRate, 0.5)));
  const wait = Math.max(0, toNumber(waitSeconds, 3600));
  const horizon = Math.max(1, Math.min(1800, toNumber(maxSeconds, 300)));
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds));
  const target = Object.hasOwn(sketches, targetId) && sketches[targetId];
  const board = sketchIds(state.availableSketches);
  const result = {
    status: "unavailable", targetId, requestedTargetWinRate: goal, minHelperWinRate: MIN_HELPER_WIN_RATE,
    waitSeconds: 0, stages: [], totalWins: 0, baseline: null, beforeWait: null, forecast: null,
    boosterId: null, boosterReason: null, generatedCurrencies: {}, purchases: [], upgradesPurchased: 0,
    combatTrials: 0,
  };
  const unavailable = unavailableReason(state, stats, board) ?? sketchAvailabilityReason(target, state, retired);
  if (unavailable) return { ...result, reason: unavailable };
  state = { ...state, availableSketches: board, erasedSketchIds: sketchIds(state.erasedSketchIds) ?? [] };
  const trialsForPerfectSample = Math.ceil(1.96 ** 2 * goal / (1 - goal));
  const targetTrials = Math.min(MAX_TARGET_TRIALS, Math.max(MIN_TARGET_TRIALS, trialsForPerfectSample));

  // Every estimate represents a fresh challenge. The snapshot can contain Flow State
  // for a different encounter and temporary speed effects that will expire mid-farm.
  const fightAssumptions = {
    ...assumptions, flowStateActive: false, flowStateKnownTargetIds: [], battleSpeedup: undefined,
    ...(state.trainingState?.isActive === true && { combatSpeedMultiplier: toNumber(state.fundamentals?.timeAcceleration, 1) }),
    steam: steamEncounterContext(state),
  };
  const enemies = new Map();
  const enemyFor = (sketch) => {
    if (!enemies.has(sketch.id)) enemies.set(sketch.id, buildSteamEnemy(enemyFromSketch(sketch), fightAssumptions.steam));
    return enemies.get(sketch.id);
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
  const generatorWait = STEAM_GENERATORS.some(([flag]) => state[flag] === true) ? wait : 0;
  const targetSamples = new WeakMap();
  let budgetHit = false;
  let rewardApplications = 0;
  let rewardRangeHit = false;

  function sample(player, sketch, trials, { final = false } = {}) {
    const isTarget = sketch.id === targetId;
    const cached = isTarget ? targetSamples.get(player) : undefined;
    const newTrials = Math.max(0, trials - (cached?.summary.trials ?? 0));
    const budget = MAX_COMBAT_TRIALS - (final ? 0 : 3 * targetTrials);
    if (result.combatTrials + newTrials > budget) {
      budgetHit = true;
      return null;
    }
    if (cached && newTrials === 0) return cached.summary;
    const simulation = cached?.simulation ?? createMonteCarloAccumulator({
      player, enemy: enemyFor(sketch), assumptions: fightAssumptions, maxSeconds: horizon,
      seed: `${seed}:long-farm:${sketch.id}`,
    });
    simulation.advanceTo(trials);
    result.combatTrials += newTrials;
    const { wins, winRate, winRateCi95 } = simulation.finish();
    const summary = { wins, trials, winRate, winRateLower95: winRateCi95.lower };
    if (isTarget) targetSamples.set(player, { simulation, summary });
    return summary;
  }

  function economy(node, seconds = 0) {
    const projected = projectRouteEconomy({ state: node.state, baseStats: node.stats, waitSeconds: seconds, buyUpgradeIds });
    requireFiniteEconomy(projected);
    if (sameStats(projected.stats, node.stats)) projected.stats = node.stats;
    return projected;
  }

  function credit(node, sketch, wins) {
    if (!wins) return node;
    if (rewardApplications + wins > MAX_REWARD_APPLICATIONS) {
      budgetHit = true;
      return null;
    }
    rewardApplications += wins;
    const projected = projectVictories({
      state: node.state, baseStats: node.stats, sketches, ids: Array(wins).fill(sketch.id), requireAvailability: true,
    });
    requireFiniteEconomy(projected);
    if (projected.appliedIds.length !== wins || sketchAvailabilityReason(target, projected.state, retired)) return null;
    if (sameStats(projected.stats, node.stats)) projected.stats = node.stats;
    return projected;
  }

  function farmStage(node, sketch, wins, opening) {
    const middle = Math.floor(wins / 2);
    const midState = credit(node, sketch, middle);
    if (!midState) return null;
    const mid = midState.stats === node.stats ? opening : sample(midState.stats, sketch, HELPER_TRIALS);
    if (!meetsRate(mid, MIN_HELPER_WIN_RATE)) return null;
    const endState = credit(midState, sketch, wins - middle - 1);
    if (!endState) return null;
    const end = endState.stats === midState.stats ? mid : sample(endState.stats, sketch, HELPER_TRIALS);
    if (!meetsRate(end, MIN_HELPER_WIN_RATE)) return null;
    const after = credit(endState, sketch, 1);
    if (!after) return null;
    const from = toNumber(node.state.sketchVictories[sketch.id]);
    return {
      ...economy(after),
      stage: { id: sketch.id, name: sketch.name ?? sketch.id, from, to: from + wins, wins,
        winRate: Math.min(opening.winRate, mid.winRate, end.winRate),
        openingWinRate: opening.winRate, midWinRate: mid.winRate, endWinRate: end.winRate },
    };
  }

  function checkpoint(node, { force = false, minimumRate = goal } = {}) {
    const outcomes = [{ node, waited: 0 }];
    for (const item of outcomes) {
      const probe = sample(item.node.stats, target, force ? targetTrials : PROBE_TRIALS, { final: force });
      if (probe && (force || probe.wins > 0 && probe.winRate >= minimumRate - 0.25)) {
        item.forecast = sample(item.node.stats, target, targetTrials, { final: force });
      }
      if (meetsGoal(item.forecast, goal)) return item;
      if (item.waited === 0 && generatorWait > 0) {
        const afterWait = economy(node, generatorWait);
        if (afterWait.stats !== node.stats) outcomes.push({ node: afterWait, waited: generatorWait });
      }
    }
    return outcomes.filter((item) => item.forecast)
      .reduce((best, item) => !best || item.forecast.winRate > best.forecast.winRate ? item : best, null);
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
      beforeWait: waited ? sample(beforeWait.stats, target, targetTrials, { final: true }) : forecast,
      boosterId: boosterUsed ? result.boosterId : null,
      generatedCurrencies: waited ? node.generatedCurrencies : {}, purchases,
      upgradesPurchased: purchases.reduce((sum, { from, to }) => sum + to - from, 0),
      combatTrials: result.combatTrials };
  }

  const start = { state, stats };
  result.boosterReason = boosterId ? farmBoosterReason(state, sketches, targetId, boosterId, retired) : null;
  result.baseline = sample(stats, target, targetTrials);
  let best = { node: start, forecast: result.baseline, waited: 0, totalWins: 0, stageCount: 0 };
  if (meetsGoal(result.baseline, goal)) return finish(best, "ready");
  if (trialsForPerfectSample > targetTrials) return finish(best, "limited", "target_confidence_limit");

  let node = start;
  let totalWins = 0;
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
    let progress;
    do {
      progress = false;
      for (const sketch of helpers) {
        if (budgetHit) break;
        if (sketchAvailabilityReason(sketch, node.state, retired)) continue;
        const available = MAX_PROJECTED_WINS - totalWins;
        if (available === 0) {
          budgetHit = true;
          break;
        }
        const opening = sample(node.stats, sketch, HELPER_TRIALS);
        if (!meetsRate(opening, MIN_HELPER_WIN_RATE)) continue;
        const stageLimit = Math.min(remainingSketchVictories(node.state, sketch.id), MAX_STAGE_WINS, available);
        let projected;
        for (let wins = stageLimit; wins >= 1 && !budgetHit; wins = Math.floor(wins / 2)) {
          try {
            projected = farmStage(node, sketch, wins, opening);
          } catch (error) {
            if (!(error instanceof RewardProjectionError)) throw error;
            rewardRangeHit = true;
          }
          if (projected) break;
        }
        if (!projected) continue;
        node = projected;
        totalWins += projected.stage.wins;
        result.stages.push(projected.stage);
        progress = true;
        const current = checkpoint(node, { minimumRate: Math.min(goal, Math.max(0.25, best.forecast.winRate)) });
        best = betterCheckpoint(best, current, node, totalWins, result.stages.length);
        if (meetsGoal(best.forecast, goal)) return finish(best, "found");
      }
    } while (progress && !budgetHit);
    const final = checkpoint(node, { force: true });
    best = betterCheckpoint(best, final, node, totalWins, result.stages.length);
    if (meetsGoal(best.forecast, goal)) return finish(best, "found");
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    rewardRangeHit = true;
  }
  return finish(best, "limited", budgetHit ? "search_budget" : rewardRangeHit ? "reward_range" : "no_reachable_checkpoint");
}

function unavailableReason(state, stats, board) {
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

function sketchAvailabilityReason(sketch, state, retired) {
  if (!sketch?.id || !sketch.stats) return "target_unknown";
  if (retired.has(sketch.id)) return "target_retired";
  if (remainingSketchVictories(state, sketch.id) <= 0) return "target_maxed";
  const { eligible, reason } = getSketchFightEligibility(sketch, state);
  if (eligible) return null;
  return reason === "hidden_sketch" ? "target_hidden" : "target_off_board";
}

export function getLongFarmBoosterOptions(state, sketches, targetId) {
  if (state.rewardBoosterUnlocked !== true || !isRecord(state.sketchVictories)) return [];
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
  if (state.rewardBoosterUnlocked !== true) return "booster_locked";
  const restriction = boosterRestriction(sketch, state);
  if (restriction) return restriction;
  if (saved.size >= 1 + toNumber(state.fundamentals?.rewardBoosterUses)) return "no_booster_uses";
  if (toNumber(state.fundamentals?.rewardBoosterRetroactive) > 0
      && toNumber(state.sketchVictories[boosterId]) > MAX_REWARD_APPLICATIONS) return "booster_projection_budget";
  return null;
}

function requireFiniteEconomy({ state }) {
  for (const values of [state.currencies, state.totalEarnedCurrencies, state.totalBattleEarnedCurrencies]) {
    if (Object.values(values).some((value) => !Number.isFinite(value))) throw new RewardProjectionError("Farm currencies exceed the numeric range.");
  }
}

function betterCheckpoint(best, candidate, beforeWait, totalWins, stageCount) {
  return candidate && candidate.forecast.winRate > best.forecast.winRate
    ? { ...candidate, beforeWait, totalWins, stageCount }
    : best;
}

function sameStats(a, b) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

function meetsRate(summary, winRate) {
  return summary != null && summary.winRate >= winRate;
}

function meetsGoal(summary, winRate) {
  return summary != null && summary.winRateLower95 >= winRate;
}

function sketchIds(value) {
  if (!value || typeof value !== "object") return null;
  const ids = value instanceof Set ? [...value] : Object.values(value);
  return ids.every((id) => typeof id === "string" && id.length > 0) ? [...new Set(ids)] : null;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function difficulty(enemy) {
  return 0.9 * Math.log10(Math.max(1, toNumber(enemy.maxHp))) + 0.25 * Math.log10(Math.max(1, toNumber(enemy.attack)));
}
