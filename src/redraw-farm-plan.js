import { confidenceInterval95 } from "./combat/math.js";
import { goldMeditationMultiplier, hasPermanentMeditation, meditationStatPool } from "./steam-meditation.js";
import { createRedrawBoardSampler } from "./redraw-boards.js";
import { findRedrawFarmRoutes } from "./redraw-farm-routes.js";
import { createRng } from "./rng.js";
import { isFullSteamSave, normalizeStats, toNumber } from "./save.js";
import {
  STEAM_PLAYER_BASE_STATS, STEAM_PLAYER_STAT_GROUPS, steamCarriedCurrencies, steamKeptGeneratorFlags,
} from "./steam-economy-data.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { projectPostRedrawSkillPurchases } from "./steam-skill-tree.js";
import { steamStartingPlayerStats } from "./steam-stat-projection.js";
import { invalidCombatStats } from "../web/save-format.js";

const DISCOVERY_DRAWS = 2000;
const RARE_TARGET_DRAW_LIMIT = 40000;
const ODDS_DRAWS = 4000;

function startingMeditation(state, stats) {
  if (!hasPermanentMeditation(state)) return [];
  const multiplier = goldMeditationMultiplier(state);
  return meditationStatPool(stats, state.fundamentals).map(stat => ({ stat, multiplier }));
}

export function nextRedrawStart(saved, fallbackStats, {
  alreadyRedrawn = false, buySkills = false, skillStrategy = "cheapest",
  budgetQuintessence = null, extraPendingQuintessence = null, sketches = null,
} = {}) {
  const purchased = buySkills && skillStrategy !== "none"
    ? projectPostRedrawSkillPurchases(saved, {
      sketches, alreadyRedrawn, strategy: skillStrategy, budgetQuintessence, extraPendingQuintessence,
    })
    : null;
  const source = purchased ? purchased.state : saved;
  // Whitelist persistent inputs. A scenario's projected removals, shop gains,
  // current eraser/booster targets, and exhausted victory caps end at prestige.
  // With alreadyRedrawn the save was written just after a redraw: its redraw
  // count and glossary multiplier already describe the new run.
  const state = {
    saveProfile: source.saveProfile, gameMode: source.gameMode, fundamentals: source.fundamentals,
    lastOpenedGameVersion: source.lastOpenedGameVersion,
    multiverse: source.multiverse, glossaryUnlocks: source.glossaryUnlocks, seppukuConfig: source.seppukuConfig,
    skillLevels: source.skillLevels, conceptVictoryBoostCounts: source.conceptVictoryBoostCounts,
    currentUniverseConceptVictoryBoostCounts: source.currentUniverseConceptVictoryBoostCounts,
    currentUniverseBoostedCurrencyWins: source.currentUniverseBoostedCurrencyWins,
    redrawCount: toNumber(source.redrawCount) + (alreadyRedrawn ? 0 : 1), streamlinedSearchRetries: source.streamlinedSearchRetries,
    sketchVictories: {}, sketchRunVictories: {}, activeMeditationBuffs: [],
    currencies: steamCarriedCurrencies(source), shopLevels: {},
    ...Object.fromEntries([...steamKeptGeneratorFlags(source)].map(flag => [flag, true])),
    ...(source[STEAM_SHOP_CATALOG] && { [STEAM_SHOP_CATALOG]: source[STEAM_SHOP_CATALOG] }),
    ...(source[STEAM_SKILL_CATALOG] && { [STEAM_SKILL_CATALOG]: source[STEAM_SKILL_CATALOG] }),
    // The drawn board's guaranteed and bonus sketches still apply to it, e.g. for Creative Pivot.
    ...(alreadyRedrawn && source.guaranteedSketchIds != null && { guaranteedSketchIds: source.guaranteedSketchIds }),
    ...(alreadyRedrawn && source.bonusSketchIds != null && { bonusSketchIds: source.bonusSketchIds }),
  };
  if (!isFullSteamSave(source)) {
    const stats = invalidCombatStats(source.playerStats).length ? fallbackStats : source.playerStats;
    return { state, stats: normalizeStats(stats), basis: "exported_stats" };
  }
  const keys = new Set([...Object.keys(STEAM_PLAYER_BASE_STATS), ...Object.values(STEAM_PLAYER_STAT_GROUPS).flat(),
    ...Object.keys(source.battleStats ?? {})]);
  keys.delete("immunities");
  keys.delete("vulnerability");
  state.battleStats = Object.fromEntries([...keys].map((key) => [key, 0]));
  if (state.multiverse?.firstClearPerkIds?.includes("starting-speed")) state.battleStats.attackSpeed = -200;
  state.activeMeditationBuffs = startingMeditation(state, [...keys]);
  state.glossaryMultiplier = toNumber(source.glossaryMultiplier, 1)
    * (!alreadyRedrawn && state.multiverse?.currentUniverseId === "mv-hard-5" ? 0.99 : 1);
  state.playerStats = steamStartingPlayerStats(state);
  return {
    state,
    stats: state.playerStats,
    basis: "steam_redraw",
    ...(purchased?.summary?.applied && { skillPurchases: purchased.summary }),
  };
}

function odds(hits, draws) {
  if (!draws) return null;
  const rate = hits / draws;
  return { hits, draws, rate, ci95: confidenceInterval95(rate, draws) };
}

export function planRedrawFarm({ sketches, state, baseStats, targetId, targetWinRate = 0.5, trials, maxSeconds,
  seed = "redraw-farm", buySkills = true, skillStrategy = "cheapest" }) {
  const summary = { targetId, targetName: sketches[targetId]?.name ?? targetId, goal: targetWinRate, plans: [] };
  const universe = state.multiverse?.currentUniverseId;
  if (universe === "mv-medium-5" && toNumber(state.redrawCount) - toNumber(state.streamlinedSearchRetries) >= 20) {
    return { ...summary, status: "redraw_limit" };
  }
  const purchased = projectPostRedrawSkillPurchases(state, {
    sketches, strategy: buySkills ? skillStrategy : "none",
  });
  const effectiveState = purchased.state;
  const sampler = createRedrawBoardSampler(sketches, effectiveState);
  if (!sampler) return { ...summary, status: "missing_draw_settings" };
  if (!sampler.canAppear(targetId)) return { ...summary, status: "outside_draw_pool" };
  const start = nextRedrawStart(effectiveState, baseStats);
  const discover = createRng(seed + ":board-search");
  const boards = [];
  for (let n = 0; n < DISCOVERY_DRAWS || (boards.length < 16 && n < RARE_TARGET_DRAW_LIMIT); n++) {
    const board = sampler.sample(discover);
    if (board.includes(targetId)) boards.push(board);
  }
  const search = findRedrawFarmRoutes({ sketches, state: start.state, baseStats: start.stats, targetId,
    targetWinRate, trials, maxSeconds, seed: seed + ":combat", boards });

  // Independent draws also measure the union without double-counting boards
  // that satisfy several alternative routes. All odds include the target.
  const verify = createRng(seed + ":board-odds");
  const hits = search.plans.map(() => 0);
  const minimumHits = search.plans.map(() => 0);
  let accepted = 0, anyHits = 0, targetHits = 0, unconditionalHits = 0;
  for (let draw = 0; draw < ODDS_DRAWS; draw++) {
    const board = sampler.sample(verify);
    const meets = sampler.hasMinimums && sampler.meetsMinimums(board);
    if (meets) accepted++;
    if (!board.includes(targetId)) continue;
    targetHits++;
    let matched = false;
    let unconditional = false;
    for (const [i, plan] of search.plans.entries()) {
      if (!plan.requiredIds.every((id) => board.includes(id))) continue;
      hits[i]++;
      if (meets) minimumHits[i]++;
      matched = true;
      unconditional ||= !plan.payoutRequirements?.length;
    }
    if (matched) anyHits++;
    if (unconditional) unconditionalHits++;
  }
  const plans = search.plans.map((plan, i) => {
    const stages = [];
    for (const id of plan.routeIds) {
      if (stages.at(-1)?.id === id) stages.at(-1).wins++;
      else stages.push({ id, name: sketches[id].name ?? id, wins: 1 });
    }
    return { required: plan.requiredIds.map((id) => ({ id, name: sketches[id].name ?? id, alwaysDrawn: sampler.alwaysDrawn(id) })), stages,
      wins: plan.routeIds.length, victoryCredits: plan.victoryCredits,
      ...(plan.purchases.length && { purchases: plan.purchases }),
      ...(plan.payoutRequirements?.length && { payoutRequirements: plan.payoutRequirements, payoutChance: plan.payoutChance }),
      targetWinRate: plan.targetWinRate, targetLower95: plan.targetWinRateLower95,
      minHelperWinRate: plan.minHelperWinRate, boardOdds: odds(hits[i], ODDS_DRAWS),
      minimumOdds: odds(minimumHits[i], accepted) };
  }).sort((a, b) => b.boardOdds.hits - a.boardOdds.hits || a.wins - b.wins || b.targetWinRate - a.targetWinRate);
  return { ...summary, plans, status: search.status, basis: start.basis, limited: search.truncated,
    searchLimits: search.searchLimits,
    skippedCulling: search.skippedCulling, skippedProjection: search.skippedRewardProjection,
    routesChecked: search.exploredRoutes, targetTrials: search.targetTrials, hasMinimums: sampler.hasMinimums,
    accepted, targetOdds: odds(targetHits, ODDS_DRAWS), anyPlanOdds: plans.length ? odds(anyHits, ODDS_DRAWS) : null,
    ...(purchased.summary.applied && { skillPurchases: purchased.summary }),
    ...(plans.some(plan => plan.payoutRequirements?.length) && { unconditionalPlanOdds: odds(unconditionalHits, ODDS_DRAWS) }) };
}
