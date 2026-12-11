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
import { STEAM_GENERATORS, STEAM_RUN_TOOLS, steamShopUpgrades } from "./steam-economy-data.js";
import {
  Amount, comparePendingQuintessence, estimateSteamQuintessence, InvalidProjection,
  pinnacleMultiplier, RARITY_VICTORY_BOOSTS, rarityVictoryConceptMultiplier,
} from "./steam-quintessence.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

export const LOADOUT_FIELDS = Object.freeze(["guaranteedSketchSelections", "banishedSketchSelections",
  "autoBoosterSketches", "autoEraserSketches"]);
const FARM_RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];
const SYNTHESIS_CURRENCIES = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
const MIN_FARM_WIN_RATE = 0.5;
const MAX_FARM_PASSES = 14;
const MAX_BOARD_DRAWS = 200_000;
const MIN_ADAPTIVE_MAX_SECONDS = 60;
const EXTENDED_FARM_MAX_SECONDS = 1800;
const EXTENDED_FARM_TRIALS = 12;
const LONG_FIGHT_TIMEOUT_RATE = 0.35;
const FAST_PASS_SKETCH_SECONDS = 300;
const PRE_WAIT_SKETCH_SECONDS = 1800;
const SLOW_SKETCH_BUDGET_SECONDS = 3600;
const EXTENDED_SKETCH_BUDGET_SECONDS = 1800;
export const DEFAULT_Q_HORIZON_SECONDS = 86_400;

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
  for (let opus = 0; opus <= max.opus; opus++) {
    if (opus > 0 && !allowed({ rough: 0, framed: 0, opus, masterpiece: 0 })) break;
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

function boardCountsByRarity(board, sketches) {
  return FARM_RARITIES.reduce((counts, rarity) => {
    counts[rarity] = board.filter(id => sketches[id]?.rarity === rarity).length;
    return counts;
  }, {});
}

function startingFarmState(start, saved, loadout, board, sketches) {
  // A redraw locks the run tools again; they unlock when the board's rewards pay for them.
  const lockedTools = Object.fromEntries(STEAM_RUN_TOOLS.filter(tool => saved[tool.flag] != null)
    .map(tool => [tool.flag, false]));
  return { ...start.state, ...lockedTools, ...loadout, availableSketches: board,
    availableSketchCountsByRarity: boardCountsByRarity(board, sketches),
    erasedSketchIds: [], boostedSketchIds: [], timeSkipCharges: 0 };
}

function fightRow({ sketches, state, stats, id, trials, maxSeconds, seed }) {
  const assumptions = freshFarmAssumptions(state);
  const enemy = buildSteamEnemy(enemyFromSketch(sketches[id]), assumptions.steam);
  return runMonteCarlo({ player: stats, enemy, assumptions, maxSeconds, trials, seed });
}

function currencyDelta(before = {}, after = {}) {
  const gains = {};
  for (const [currency, value] of Object.entries(after)) {
    const afterAmount = Amount.from(value ?? 0);
    const beforeAmount = Amount.from(before?.[currency] ?? 0);
    const diff = afterAmount.minus(beforeAmount);
    if (diff.m > 0) gains[currency] = diff.toString();
  }
  return gains;
}

function generatorDelta(before, after) {
  const unlocked = {};
  for (const [flag] of STEAM_GENERATORS) {
    if (after?.[flag] === true && before?.[flag] !== true) unlocked[flag] = true;
  }
  return Object.keys(unlocked).length ? unlocked : null;
}

function amountLog10(value) {
  const amount = Amount.from(value);
  return amount.m > 0 ? Math.log10(amount.m) + amount.e : null;
}

function amountFromLog10(log10) {
  const exponent = Math.floor(log10);
  return new Amount(10 ** (log10 - exponent), exponent);
}

function meanAmount(values) {
  if (!values.length) return null;
  const total = values.reduce((sum, value) => sum.plus(Amount.from(value)), new Amount(0));
  return total.div(Amount.from(values.length)).toString();
}

function meanWinCredits(row) {
  const entries = Object.entries(row?.winCreditCounts ?? {});
  if (!entries.length) return 1;
  let totalCredits = 0;
  let totalWins = 0;
  for (const [credits, count] of entries) {
    const c = Number(credits);
    const n = Number(count);
    if (c > 0 && n > 0) {
      totalCredits += c * n;
      totalWins += n;
    }
  }
  return totalWins > 0 ? Math.max(1, Math.floor(totalCredits / totalWins)) : 1;
}

function slowsPlayerAttacks(sketch) {
  return (sketch?.rewards ?? []).some(reward => reward?.statName === "attackSpeed" && toNumber(reward.amount) > 0);
}

/**
 * Farm one drawn board: fast passes clear quick sketches first so upgrades and run tools
 * unlock before slower bosses are attempted; later passes handle slower sketches, timed-out
 * fights re-probed up to 1800s, and attack-slowing sketches last. When a pass makes no
 * progress the farm waits once for generator income before finishing.
 */
export function farmFreshBoard({ sketches, start, saved, loadout = {}, board, trials = 24, maxSeconds = 300,
  waitSeconds = 3600, seed = "fresh-board" }) {
  let state = startingFarmState(start, saved, loadout, board, sketches);
  let stats = start.stats;
  const shopIds = Object.keys(steamShopUpgrades(state));
  const shop = (nextState, nextStats, wait = 0) => projectRouteEconomy({
    state: nextState, baseStats: nextStats, waitSeconds: wait, buyUpgradeIds: shopIds,
  });
  // Steam reveals sketches in catalog order, up to the lookahead past the last one beaten.
  const order = Object.keys(sketches).filter(id => board.includes(id));
  const maxed = [];
  const partial = [];
  const cappedSlowIds = new Set();
  const phases = [];
  let seconds = 0;
  let waited = false;
  let allowSlow = false;
  let allowAttackSlowing = false;

  const unlockTools = () => {
    const prevState = state;
    try {
      ({ state, stats } = prepareFarmTools(state, stats, sketches, board));
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
    }
    const unlocked = generatorDelta(prevState, state);
    if (unlocked) phases.push({ seconds: 0, generatorUnlocks: unlocked });
  };

  for (let pass = 0; pass < MAX_FARM_PASSES; pass++) {
    unlockTools();
    let progress = false;
    for (const id of order) {
      if (cappedSlowIds.has(id)) continue;
      const sketch = sketches[id];
      if (!allowAttackSlowing && slowsPlayerAttacks(sketch)) continue;
      const wins = remainingSketchVictories(state, id);
      if (!(wins > 0) || !getSketchFightEligibility(sketch, state).eligible || !visibleFarmSketchIds(state, sketches).has(id)) continue;
      let row = fightRow({ sketches, state, stats, id, trials, maxSeconds, seed: `${seed}:${id}:${pass}` });
      let extended = false;
      if (allowSlow && (waited || !(waitSeconds > 0)) && row.winRate < MIN_FARM_WIN_RATE
          && (row.timeoutRate ?? 0) >= LONG_FIGHT_TIMEOUT_RATE
          && maxSeconds >= MIN_ADAPTIVE_MAX_SECONDS && maxSeconds < EXTENDED_FARM_MAX_SECONDS) {
        const probe = fightRow({ sketches, state, stats, id, trials: Math.min(trials, EXTENDED_FARM_TRIALS),
          maxSeconds: EXTENDED_FARM_MAX_SECONDS, seed: `${seed}:${id}:${pass}:extended` });
        if (probe.winRate >= MIN_FARM_WIN_RATE) {
          row = probe;
          extended = true;
        }
      }
      if (row.winRate < MIN_FARM_WIN_RATE) continue;
      const payout = meanWinCredits(row);
      let fights = Math.ceil(wins / payout);
      const fullTime = farmSeconds(row, state, fights);
      if (!allowSlow && fullTime > FAST_PASS_SKETCH_SECONDS) continue;
      if (allowSlow && !waited && waitSeconds > 0 && fullTime > PRE_WAIT_SKETCH_SECONDS) continue;
      let capped = false;
      const budget = extended ? EXTENDED_SKETCH_BUDGET_SECONDS : SLOW_SKETCH_BUDGET_SECONDS;
      if (fullTime > budget && maxSeconds >= MIN_ADAPTIVE_MAX_SECONDS) {
        const perWin = Math.max(1, farmSeconds(row, state, 1));
        fights = Math.max(1, Math.min(fights, Math.floor(budget / perWin)));
        capped = fights * payout < wins;
      }
      let won;
      try {
        won = projectVictories({ state, baseStats: stats, sketches, ids: Array(fights).fill(id), requireAvailability: false,
          steamVictoriesPerFight: payout });
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        continue;
      }
      const isMaxed = remainingSketchVictories(won.state, id) === 0;
      if (!capped && !isMaxed) continue;
      const credited = Math.max(0, toNumber(won.state.sketchVictories?.[id]) - toNumber(state.sketchVictories?.[id]));
      const currencyGains = currencyDelta(state.totalBattleEarnedCurrencies, won.state.totalBattleEarnedCurrencies);
      const time = farmSeconds(row, state, fights);
      const income = addFarmGeneratorIncome({ state: won.state, stats: won.stats, seconds: time, ratesFrom: state });
      const bought = shop(income.state, won.stats);
      state = bought.state;
      stats = bought.stats;
      seconds += time;
      phases.push({
        seconds: time,
        victoryRarity: sketch.rarity,
        victories: credited,
        maxedSketches: Number(isMaxed),
        ...(won.state.glossaryMultiplier != null && { glossaryMultiplier: won.state.glossaryMultiplier }),
        ...(won.state.availableSketchCountsByRarity && { availableSketchCountsByRarity: { ...won.state.availableSketchCountsByRarity } }),
        ...(Object.keys(currencyGains).length && { currencyGains }),
      });
      if (isMaxed) maxed.push(id);
      else {
        cappedSlowIds.add(id);
        partial.push(id);
      }
      progress = true;
    }
    if (progress) continue;
    if (!allowSlow) {
      allowSlow = true;
      continue;
    }
    if (!waited && waitSeconds > 0) {
      const bought = shop(state, stats, waitSeconds);
      state = bought.state;
      stats = bought.stats;
      seconds += waitSeconds;
      phases.push({ seconds: waitSeconds });
      unlockTools();
      waited = true;
      continue;
    }
    if (!allowAttackSlowing) {
      allowAttackSlowing = true;
      continue;
    }
    break;
  }
  unlockTools();
  const maxedByRarity = Object.fromEntries(FARM_RARITIES.map(rarity => [rarity, 0]));
  const victoriesByRarity = Object.fromEntries(FARM_RARITIES.map(rarity => [rarity, 0]));
  for (const id of maxed) {
    const rarity = sketches[id].rarity;
    maxedByRarity[rarity] = (maxedByRarity[rarity] ?? 0) + 1;
    victoriesByRarity[rarity] = (victoriesByRarity[rarity] ?? 0) + toNumber(state.sketchVictories?.[id]);
  }
  for (const id of partial) {
    const rarity = sketches[id].rarity;
    victoriesByRarity[rarity] = (victoriesByRarity[rarity] ?? 0) + toNumber(state.sketchVictories?.[id]);
  }
  return { size: board.length, board, maxed, partial, maxedByRarity, victoriesByRarity, seconds, stats, phases };
}

/**
 * Forecast pending Q for a freshly farmed board using Steam's continuous synthesis model,
 * including Concept milestones, generators, Temporal Skips and softcap penalties.
 * Returns null when the save lacks the synthesis state needed for a full forecast.
 */
export function estimateFarmQuintessence(saved, farm, {
  sketches = null, horizonSeconds = DEFAULT_Q_HORIZON_SECONDS, timeSkips = true,
} = {}) {
  const zeroCurrencies = Object.fromEntries(SYNTHESIS_CURRENCIES.map(currency => [currency, "0"]));
  const zeroMilestones = Object.fromEntries(SYNTHESIS_CURRENCIES.map(currency => [currency, 0]));
  const lockedGenerators = Object.fromEntries(STEAM_GENERATORS.map(([flag]) => [flag, false]));
  const galleryCounts = sketches && Array.isArray(farm.board)
    ? boardCountsByRarity(farm.board, sketches)
    : { ...saved.availableSketchCountsByRarity };
  let nextLifetimeQ = saved.totalQuintessenceGained;
  if (saved.totalQuintessenceGained != null || saved.pendingQuintessence != null) {
    try {
      nextLifetimeQ = Amount.from(saved.totalQuintessenceGained ?? 0)
        .plus(Amount.from(saved.pendingQuintessence ?? 0))
        .toString();
    } catch (error) {
      if (error instanceof InvalidProjection) return null;
      throw error;
    }
  }
  const freshState = {
    ...saved,
    ...lockedGenerators,
    redrawCount: toNumber(saved.redrawCount) + 1,
    activeTime: 0,
    offlineTime: 0,
    totalQuintessenceGained: nextLifetimeQ,
    pendingQuintessence: "0",
    redrawVictories: 0,
    maxedSketchesThisRedraw: 0,
    quintessencePinnacleMultiplier: 1,
    glossaryMultiplier: toNumber(saved.glossaryMultiplier, 1)
      * (saved.multiverse?.currentUniverseId === "mv-hard-5" ? 0.99 : 1),
    availableSketchCountsByRarity: galleryCounts,
    concepts: zeroCurrencies,
    conceptMilestones: zeroMilestones,
    totalEarnedCurrencies: zeroCurrencies,
    totalBattleEarnedCurrencies: zeroCurrencies,
    timeSkipCharges: saved.fundamentals?.timeSkipsUnlocked > 0 ? toNumber(saved.timeSkipCharges, 0) : 0,
  };
  const forecast = estimateSteamQuintessence(freshState, {
    phases: farm.phases ?? [],
    horizonSeconds,
    timeSkips,
    milestonePolicy: "affordable",
  });
  if (forecast.status === "unsupported") return null;
  const log10Q = amountLog10(forecast.projectedPendingQuintessence);
  const milestoneTotal = Object.values(forecast.projectedConceptMilestones ?? {})
    .reduce((sum, level) => sum + toNumber(level), 0);
  return { ...forecast, log10Q, milestoneTotal };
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
 * for every setting, and ranks by full synthesis Q when the save provides synthesis state
 * (falling back to Pinnacle and rarity victory multipliers otherwise).
 */
export function planRedrawQPresets({
  sketches, state, baseStats, presets = [{ name: "save", loadout: {} }], candidates = null, boards = 12,
  trials = 24, maxSeconds = 300, waitSeconds = 3600, qHorizonSeconds = DEFAULT_Q_HORIZON_SECONDS,
  seed = "redraw-q-presets", onProgress = null,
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
      const multipliers = farms.map(farm => farmQMultipliers(state, farm));
      const synthesis = farms.map(farm => estimateFarmQuintessence(state, farm, { sketches, horizonSeconds: qHorizonSeconds }));
      const useSynthesis = farms.length > 0 && synthesis.every(Boolean);
      const positiveLogs = useSynthesis ? synthesis.map(item => item.log10Q).filter(value => value != null) : [];
      const allPositive = useSynthesis && positiveLogs.length === synthesis.length;
      const qValues = useSynthesis ? (allPositive ? positiveLogs : []) : multipliers.map(item => item.total);
      const qLog10 = qValues.length ? mean(qValues) : null;
      Object.assign(row, {
        boards: farms.length,
        boardSize: mean(farms.map(farm => farm.size)),
        maxed: mean(farms.map(farm => farm.maxed.length)),
        maxedStandardError: standardError(farms.map(farm => farm.maxed.length)),
        maxedByRarity: Object.fromEntries(FARM_RARITIES.map(rarity => [rarity, mean(farms.map(farm => farm.maxedByRarity[rarity]))])),
        qBasis: useSynthesis ? "synthesis" : "multipliers",
        qLog10,
        qStandardError: standardError(qValues),
        pinnacleLog10: mean(multipliers.map(item => item.pinnacle)),
        conceptLog10: mean(multipliers.map(item => item.concepts)),
      });
      if (useSynthesis) {
        const softcaps = synthesis.filter(item => item.secondsToSoftcap != null);
        Object.assign(row, {
          geometricMeanQ: qLog10 == null ? "0" : amountFromLog10(qLog10).toString(),
          expectedQ: meanAmount(synthesis.map(item => item.projectedPendingQuintessence)),
          avgMilestones: mean(synthesis.map(item => item.milestoneTotal)),
          softcapRate: softcaps.length / synthesis.length,
          softcapSeconds: softcaps.length ? mean(softcaps.map(item => item.secondsToSoftcap)) : null,
        });
      }
    }
  }
  const ranked = rows.filter(row => row.boards > 0).sort((a, b) => {
    if (a.qLog10 != null && b.qLog10 != null) return b.qLog10 - a.qLog10;
    if (a.qLog10 != null || b.qLog10 != null) return a.qLog10 != null ? -1 : 1;
    if (a.expectedQ != null && b.expectedQ != null) {
      const order = comparePendingQuintessence(b.expectedQ, a.expectedQ);
      if (order) return order;
    }
    return b.maxed - a.maxed;
  });
  const best = ranked[0] ?? null;
  for (const row of ranked) {
    if (row === best) {
      row.qRatioToBest = 1;
      row.qVersusBest = 0;
    } else if (row.qLog10 != null && best.qLog10 != null) {
      row.qRatioToBest = 10 ** (row.qLog10 - best.qLog10);
      row.qVersusBest = row.qRatioToBest - 1;
    } else if (best.qLog10 != null) {
      row.qRatioToBest = 0;
      row.qVersusBest = -1;
    } else if (row.expectedQ != null && best.expectedQ != null && Amount.from(best.expectedQ).m > 0) {
      const ratio = Amount.from(row.expectedQ).div(Amount.from(best.expectedQ));
      row.qRatioToBest = ratio.m > 0 ? ratio.asNumber() : 0;
      row.qVersusBest = row.qRatioToBest - 1;
    } else {
      row.qRatioToBest = 1;
      row.qVersusBest = 0;
    }
  }
  const qBasis = ranked.length && ranked.every(row => row.qBasis === "synthesis") ? "synthesis" : "multipliers";
  return { status: best ? "ranked" : "no_allowed_setting", minimumChanceThreshold: threshold, boardsPerSetting: boards,
    basis: start.basis, qBasis, qHorizonSeconds, best, rows: [...ranked, ...rows.filter(row => !(row.boards > 0))] };
}
