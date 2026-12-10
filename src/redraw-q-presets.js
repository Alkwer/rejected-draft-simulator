import { runMonteCarlo } from "./combat.js";
import { buildSteamEnemy, enemyFromSketch } from "./combat/steam-encounter.js";
import { addFarmGeneratorIncome, farmSeconds } from "./farm-timing.js";
import { freshFarmAssumptions, prepareFarmTools, visibleFarmSketchIds } from "./long-farm-plan.js";
import { createRedrawBoardSampler } from "./redraw-boards.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { analyzeTargetedRedrawLimits, formatMinimums } from "./redraw-planner.js";
import { createRng } from "./rng.js";
import { projectRouteEconomy, projectVictories } from "./route.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { STEAM_RUN_TOOLS, steamShopUpgrades } from "./steam-economy-data.js";
import { pinnacleMultiplier, RARITY_VICTORY_BOOSTS, rarityVictoryConceptMultiplier } from "./steam-quintessence.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

export const LOADOUT_FIELDS = Object.freeze(["guaranteedSketchSelections", "banishedSketchSelections",
  "autoBoosterSketches", "autoEraserSketches"]);
const FARM_RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];
const MIN_FARM_WIN_RATE = 0.5;
const MAX_FARM_PASSES = 14;
const MAX_SEARCH_OPUS = 3;
const MAX_BOARD_DRAWS = 200_000;

/** The loadout fields a preset file or a save defines. */
export function loadoutFromPreset(preset = {}) {
  return Object.fromEntries(LOADOUT_FIELDS.filter(field => preset[field] != null).map(field => [field, preset[field]]));
}

/** The save's loadout with a preset's fields replacing it. Missing fields keep the save's values. */
export function presetLoadout(state, preset = {}) {
  return { ...loadoutFromPreset(state), ...loadoutFromPreset(preset) };
}

function presetState(state, loadout, minimums) {
  return { ...state, ...loadout, targetedRedrawMins: minimums };
}

function minimumKey({ rough = 0, framed = 0, opus = 0, masterpiece = 0 }) {
  return `${rough}/${framed}/${opus}/${masterpiece}`;
}

// Targeted Redraw rejects minimums below the game's chance threshold or beyond the
// guarantee slots. Raising one minimum never raises that chance, so for each Framed and
// Opus minimum the highest allowed Rough minimum is the only candidate worth farming.
export function allowedMinimumFrontier({ sketches, state }) {
  const sampler = createRedrawBoardSampler(sketches, state, { minimums: {} });
  if (!sampler) return [];
  const max = sampler.maxByRarity;
  const allowed = (minimums) => analyzeTargetedRedrawLimits({ sketches, state, minimums }).enabled;
  const points = [];
  for (let opus = 0; opus <= Math.min(MAX_SEARCH_OPUS, max.opus); opus++) {
    for (let framed = 0; framed <= max.framed; framed++) {
      let low = -1;
      let high = max.rough;
      while (low < high) {
        const middle = Math.floor((low + high + 1) / 2);
        if (allowed({ rough: middle, framed, opus, masterpiece: 0 })) low = middle;
        else high = middle - 1;
      }
      if (low >= 0) points.push({ rough: low, framed, opus, masterpiece: 0 });
    }
  }
  return points.filter(point => !points.some(other => other !== point
    && other.rough >= point.rough && other.framed >= point.framed && other.opus >= point.opus));
}

function startingFarmState(start, saved, loadout, board) {
  // A redraw locks the run tools again; they unlock when the board's rewards pay for them.
  const lockedTools = Object.fromEntries(STEAM_RUN_TOOLS.filter(tool => saved[tool.flag] != null)
    .map(tool => [tool.flag, false]));
  return { ...start.state, ...lockedTools, ...loadout, availableSketches: board,
    erasedSketchIds: [], boostedSketchIds: [], timeSkipCharges: 0 };
}

function fightRow({ sketches, state, stats, id, trials, maxSeconds, seed }) {
  const assumptions = freshFarmAssumptions(state);
  const enemy = buildSteamEnemy(enemyFromSketch(sketches[id]), assumptions.steam);
  return runMonteCarlo({ player: stats, enemy, assumptions, maxSeconds, trials, seed });
}

/**
 * Farm one drawn board: each pass maxes every sketch won at least half the time, then buys
 * shop upgrades with the rewards and the generator income earned during those fights.
 * When a pass maxes nothing the farm waits once for generator income before giving up.
 */
export function farmFreshBoard({ sketches, start, saved, loadout = {}, board, trials = 24, maxSeconds = 300,
  waitSeconds = 3600, seed = "fresh-board" }) {
  let state = startingFarmState(start, saved, loadout, board);
  let stats = start.stats;
  const shopIds = Object.keys(steamShopUpgrades(state));
  const shop = (nextState, nextStats, wait = 0) => projectRouteEconomy({
    state: nextState, baseStats: nextStats, waitSeconds: wait, buyUpgradeIds: shopIds,
  });
  // Steam reveals sketches in catalog order, up to the lookahead past the last one beaten.
  const order = Object.keys(sketches).filter(id => board.includes(id));
  const maxed = [];
  let seconds = 0;
  let waited = false;
  for (let pass = 0; pass < MAX_FARM_PASSES; pass++) {
    try {
      ({ state, stats } = prepareFarmTools(state, stats, sketches, board));
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
    }
    let progress = false;
    for (const id of order) {
      const sketch = sketches[id];
      const wins = remainingSketchVictories(state, id);
      if (!(wins > 0) || !getSketchFightEligibility(sketch, state).eligible || !visibleFarmSketchIds(state, sketches).has(id)) continue;
      const row = fightRow({ sketches, state, stats, id, trials, maxSeconds, seed: `${seed}:${id}:${pass}` });
      if (row.winRate < MIN_FARM_WIN_RATE) continue;
      // Overkill can pay several victory credits per win; count fights at the smallest sampled payout.
      const payout = Math.max(1, Math.min(...Object.keys(row.winCreditCounts ?? { 1: 1 }).map(Number)));
      const fights = Math.ceil(wins / payout);
      let won;
      try {
        won = projectVictories({ state, baseStats: stats, sketches, ids: Array(fights).fill(id), requireAvailability: false,
          steamVictoriesPerFight: payout });
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        continue;
      }
      if (remainingSketchVictories(won.state, id) > 0) continue;
      const time = farmSeconds(row, state, fights);
      const income = addFarmGeneratorIncome({ state: won.state, stats: won.stats, seconds: time, ratesFrom: state });
      const bought = shop(income.state, won.stats);
      state = bought.state;
      stats = bought.stats;
      seconds += time;
      maxed.push(id);
      progress = true;
    }
    if (progress) continue;
    if (waited || !(waitSeconds > 0)) break;
    const bought = shop(state, stats, waitSeconds);
    state = bought.state;
    stats = bought.stats;
    seconds += waitSeconds;
    waited = true;
  }
  const maxedByRarity = Object.fromEntries(FARM_RARITIES.map(rarity => [rarity, 0]));
  const victoriesByRarity = Object.fromEntries(FARM_RARITIES.map(rarity => [rarity, 0]));
  for (const id of maxed) {
    const rarity = sketches[id].rarity;
    maxedByRarity[rarity] = (maxedByRarity[rarity] ?? 0) + 1;
    victoriesByRarity[rarity] = (victoriesByRarity[rarity] ?? 0) + toNumber(state.sketchVictories?.[id]);
  }
  return { size: board.length, maxed, maxedByRarity, victoriesByRarity, seconds, stats };
}

/**
 * Log10 of the Q production multipliers a farmed board leaves at the end of its farm:
 * Pinnacle for the maxed sketches and the rarity victory boosts. The victory boosts also
 * carry into later redraws; Pinnacle resets.
 */
export function farmQMultipliers(saved, farm) {
  const pinnacle = Math.log10(pinnacleMultiplier(saved.fundamentals, farm.maxed.length));
  let concepts = 0;
  for (const [currency, { rarity }] of Object.entries(RARITY_VICTORY_BOOSTS)) {
    const before = toNumber(saved.conceptVictoryBoostCounts?.[currency]);
    const after = before + (farm.victoriesByRarity[rarity] ?? 0);
    concepts += Math.log10(rarityVictoryConceptMultiplier(saved.fundamentals, currency, after)
      / rarityVictoryConceptMultiplier(saved.fundamentals, currency, before));
  }
  return { pinnacle, concepts, total: pinnacle + concepts };
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function standardError(values) {
  if (values.length < 2) return null;
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1) / values.length);
}

function drawBoards({ sampler, count, seed }) {
  const rng = createRng(`${seed}:boards`);
  const boards = [];
  let draws = 0;
  while (boards.length < count && draws < MAX_BOARD_DRAWS) {
    const board = sampler.sample(rng);
    draws++;
    if (!sampler.hasMinimums || sampler.meetsMinimums(board)) boards.push(board);
  }
  return { boards, draws };
}

/**
 * Compare Targeted Redraw minimums and loadout presets for the Most Q goal. Each allowed
 * setting farms the same number of boards drawn from the next redraw, with the same seeds
 * for every setting, and ranks by the Q multipliers the farms leave.
 */
export function planRedrawQPresets({
  sketches, state, baseStats, presets = [{ name: "save", loadout: {} }], candidates = null, boards = 12,
  trials = 24, maxSeconds = 300, waitSeconds = 3600, seed = "redraw-q-presets", onProgress = null,
}) {
  if (!isFullSteamSave(state)) return { status: "steam_only", rows: [] };
  const threshold = toNumber(state.fundamentals?.targetedRedrawMinChance, 0);
  const start = nextRedrawStart(state, baseStats);
  const rows = [];
  for (const preset of presets) {
    const loadout = presetLoadout(state, preset.loadout);
    const settings = candidates ?? allowedMinimumFrontier({ sketches, state: presetState(state, loadout, {}) })
      .map(minimums => ({ name: minimumKey(minimums), minimums }));
    for (const candidate of settings) {
      const minimums = { scrap: 0, rough: 0, framed: 0, opus: 0, masterpiece: 0, ...candidate.minimums };
      const configured = presetState(state, loadout, minimums);
      const limits = analyzeTargetedRedrawLimits({ sketches, state: configured, minimums });
      const row = { preset: preset.name, setting: candidate.name ?? formatMinimums(minimums), minimums: formatMinimums(minimums),
        minimumChance: limits.minimumChance, minimumChanceThreshold: threshold, allowed: limits.enabled,
        reasons: limits.infeasibleReasons.map(reason => reason.code) };
      rows.push(row);
      if (!limits.enabled) continue;
      const sampler = createRedrawBoardSampler(sketches, configured, { minimums });
      const drawn = drawBoards({ sampler, count: boards, seed });
      const farms = drawn.boards.map((board, index) => farmFreshBoard({ sketches, start, saved: state, loadout, board,
        trials, maxSeconds, waitSeconds, seed: `${seed}:${index}` }));
      onProgress?.(row);
      const q = farms.map(farm => farmQMultipliers(state, farm));
      Object.assign(row, {
        boards: farms.length,
        boardSize: mean(farms.map(farm => farm.size)),
        maxed: mean(farms.map(farm => farm.maxed.length)),
        maxedStandardError: standardError(farms.map(farm => farm.maxed.length)),
        maxedByRarity: Object.fromEntries(FARM_RARITIES.map(rarity => [rarity, mean(farms.map(farm => farm.maxedByRarity[rarity]))])),
        qLog10: mean(q.map(item => item.total)),
        pinnacleLog10: mean(q.map(item => item.pinnacle)),
        conceptLog10: mean(q.map(item => item.concepts)),
      });
    }
  }
  const ranked = rows.filter(row => row.boards > 0).sort((a, b) => b.qLog10 - a.qLog10);
  const best = ranked[0] ?? null;
  for (const row of ranked) row.qVersusBest = 10 ** (row.qLog10 - best.qLog10) - 1;
  return { status: best ? "ranked" : "no_allowed_setting", minimumChanceThreshold: threshold, boardsPerSetting: boards,
    basis: start.basis, best, rows: [...ranked, ...rows.filter(row => !(row.boards > 0))] };
}
