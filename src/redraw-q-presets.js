import { chainedFightOdds } from "./fight-chain.js";
import { runMonteCarlo } from "./combat.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { projectAutoSwaps } from "./creative-pivot-plan.js";
import { buildSteamEnemy, enemyFromSketch } from "./combat/steam-encounter.js";
import { addFarmGeneratorIncome, farmSeconds } from "./farm-timing.js";
import { fightPriority } from "./fight-priority.js";
import { freshFarmAssumptions, prepareFarmTools, visibleFarmSketchIds } from "./long-farm-plan.js";
import { guaranteedGoldMeditations, projectGoldMeditation } from "./meditation-plan.js";
import { pairedInterval } from "./paired-comparison.js";
import { createRedrawBoardSampler } from "./redraw-boards.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { analyzeTargetedRedrawLimits, formatMinimums } from "./redraw-planner.js";
import { createRng } from "./rng.js";
import { projectRouteEconomy, projectVictories } from "./route.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { STEAM_GENERATORS, STEAM_RUN_TOOLS, steamFreeToolFlags, steamKeptGeneratorFlags, steamShopUpgrades } from "./steam-economy-data.js";
import {
  Amount, comparePendingQuintessence, conceptMilestonesAfterRedraw, estimateSteamQuintessence, InvalidProjection,
  pinnacleMultiplier, RARITY_VICTORY_BOOSTS, rarityVictoryConceptMultiplier,
} from "./steam-quintessence.js";
import { projectPostRedrawSkillPurchases, redrawCollectedQuintessence } from "./steam-skill-tree.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { maxSketchVictories, remainingSketchVictories } from "./victory-limit.js";

export const LOADOUT_FIELDS = Object.freeze([
  "guaranteedSketchSelections",
  "banishedSketchSelections",
  "autoBoosterSketches",
  "autoEraserSketches",
  "autoSwapperSketches",
]);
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

/** Extract sketch fight priorities (0 = skip, >0 = lower number first, matching Steam's Portfolio Priority). */
export function presetFightPriorities(preset = {}, sketches = {}) {
  if (!preset || typeof preset !== "object" || Array.isArray(preset)) return null;
  const priorities = {};
  let count = 0;
  for (const [key, value] of Object.entries(preset)) {
    if (LOADOUT_FIELDS.includes(key)) continue;
    if (!Object.hasOwn(sketches, key)) continue;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      priorities[key] = value;
      count++;
    }
  }
  return count > 0 ? priorities : null;
}

/** The numbers a run fights with after loading a preset: as in Steam, the saved ones stay where the preset has none. */
export function mergedFightPriorities(state, preset, sketches) {
  const saved = state.portfolioPriorityUnlocked ? presetFightPriorities(state.sketchPriorities, sketches) : null;
  const own = presetFightPriorities(preset, sketches);
  return saved || own ? { ...saved, ...own } : null;
}

/** Validate a parsed preset JSON file and report unknown sketch IDs or malformed fields. */
export function validatePresetLoadout(raw, sketches = null, label = "preset") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid preset ${label}: expected a JSON object.`);
  }
  const warnings = [];
  const checkIds = (ids, field) => {
    if (!Array.isArray(ids)) {
      warnings.push(`${label}: ${field} should be an array of sketch IDs.`);
      return;
    }
    if (!sketches) return;
    for (const id of ids) {
      if (typeof id !== "string" || !Object.hasOwn(sketches, id)) {
        warnings.push(`${label}: unknown sketch ID "${id}" in ${field}.`);
      }
    }
  };
  for (const mapField of ["guaranteedSketchSelections", "banishedSketchSelections"]) {
    if (raw[mapField] == null) continue;
    if (typeof raw[mapField] !== "object" || Array.isArray(raw[mapField])) {
      warnings.push(`${label}: ${mapField} should be an object keyed by rarity.`);
      continue;
    }
    for (const [rarity, ids] of Object.entries(raw[mapField])) {
      if (!FARM_RARITIES.includes(rarity)) warnings.push(`${label}: unknown rarity "${rarity}" in ${mapField}.`);
      checkIds(ids, `${mapField}.${rarity}`);
    }
  }
  for (const listField of ["autoBoosterSketches", "autoEraserSketches", "autoSwapperSketches"]) {
    if (raw[listField] != null) checkIds(raw[listField], listField);
  }
  if (sketches) {
    let unknownPriorityCount = 0;
    for (const [key, value] of Object.entries(raw)) {
      if (LOADOUT_FIELDS.includes(key)) continue;
      if (typeof value === "number" && !Object.hasOwn(sketches, key)) unknownPriorityCount++;
    }
    if (unknownPriorityCount > 0) {
      warnings.push(`${label}: ${unknownPriorityCount} priority key(s) do not match the active catalog.`);
    }
  }
  return { ok: true, warnings };
}

function presetState(state, loadout, minimums) {
  return { ...state, ...loadout, targetedRedrawMins: minimums };
}

function minimumKey({ rough = 0, framed = 0, opus = 0, masterpiece = 0 }) {
  return `${rough}/${framed}/${opus}/${masterpiece}`;
}

// Targeted Redraw rejects minimums below the game's chance threshold or beyond the
// guarantee slots. Raising one minimum never raises that chance, so for each Framed,
// Opus and Masterpiece minimum the highest allowed Rough minimum is the only candidate worth farming.
export function allowedMinimumFrontier({ sketches, state }) {
  const sampler = createRedrawBoardSampler(sketches, state, { minimums: {} });
  if (!sampler) return [];
  const max = sampler.maxByRarity;
  const allowed = (minimums) => analyzeTargetedRedrawLimits({ sketches, state, minimums }).enabled;
  const points = [];
  for (let masterpiece = 0; masterpiece <= (max.masterpiece ?? 0); masterpiece++) {
    if (masterpiece > 0 && !allowed({ rough: 0, framed: 0, opus: 0, masterpiece })) break;
    for (let opus = 0; opus <= max.opus; opus++) {
      if (opus > 0 && !allowed({ rough: 0, framed: 0, opus, masterpiece })) break;
      for (let framed = 0; framed <= max.framed; framed++) {
        if (framed > 0 && !allowed({ rough: 0, framed, opus, masterpiece })) break;
        const minRough = framed === 0 && opus === 0 && masterpiece === 0 ? 1 : 0;
        let low = minRough - 1;
        let high = max.rough;
        while (low < high) {
          const middle = Math.floor((low + high + 1) / 2);
          if (allowed({ rough: middle, framed, opus, masterpiece })) low = middle;
          else high = middle - 1;
        }
        if (low >= minRough) points.push({ rough: low, framed, opus, masterpiece });
      }
    }
  }
  return points.filter(point => !points.some(other => other !== point
    && other.rough >= point.rough
    && other.framed >= point.framed
    && other.opus >= point.opus
    && other.masterpiece >= point.masterpiece));
}

// Adaptive Audit Threshold stages. Boards without an enabled Opus go straight to Max Victories.
function auditStages(audit, max, hasOpus) {
  const opening = toNumber(audit?.opening, NaN);
  const opus = toNumber(audit?.opus, NaN);
  if (!hasOpus || !(opus > 0) || !(opening > opus) || !(opening < max)) return [{ cap: max }];
  return [{ cap: opening, rarity: "other" }, { cap: opus, rarity: "opus" }, { cap: max }];
}

function boardCountsByRarity(board, sketches) {
  return FARM_RARITIES.reduce((counts, rarity) => {
    counts[rarity] = board.filter(id => sketches[id]?.rarity === rarity).length;
    return counts;
  }, {});
}

function startingFarmState(start, saved, loadout, board, sketches) {
  // A redraw locks the run tools again, except the first `freeTools` in the game's catalog order,
  // which start unlocked, and the generators a multiverse perk keeps. The rest unlock when the board's rewards pay for them.
  // Temporal Skip charges are spent in the synthesis Q phase so they are not double-counted.
  const free = new Set([...steamFreeToolFlags(saved.fundamentals), ...steamKeptGeneratorFlags(saved)]);
  const lockedTools = Object.fromEntries(STEAM_RUN_TOOLS.filter(tool => saved[tool.flag] != null || free.has(tool.flag))
    .flatMap(tool => {
      const unlocked = free.has(tool.flag);
      return [[tool.flag, unlocked], ...(tool.activeFlag ? [[tool.activeFlag, unlocked && saved[tool.activeFlag] === true]] : [])];
    }));
  return {
    ...start.state,
    ...lockedTools,
    // Auto Challenge is the first tool in the shop and costs a few Graphite, so a saved switch works from the start.
    autoChallengeUnlocked: saved.autoChallengeUnlocked === true,
    autoChallengeActive: saved.autoChallengeActive === true,
    ...(free.has("cleanSlateUnlocked") && {
      cleanSlateUnlocked: true,
      cleanSlateActive: saved.cleanSlateActive === true,
    }),
    ...loadout,
    availableSketches: board,
    availableSketchCountsByRarity: boardCountsByRarity(board, sketches),
    erasedSketchIds: [],
    boostedSketchIds: [],
    swappedSketchIds: [],
    timeSkipCharges: 0,
  };
}

function fightRow({ sketches, state, stats, id, trials, maxSeconds, seed, assumptions = freshFarmAssumptions(state) }) {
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

export function amountLog10(value) {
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

// `drawn` is the state saved just after the redraw that drew this board. Its pre-selected pivots
// decide the game's swaps, and the farm state keeps what is left of them for later swaps.
// Without it, or once a list runs out, each swap draws at random.
function applyAutoSwappers({ state, board, sketches, loadout, seed, drawn = null }) {
  const rng = createRng(`${seed}:auto-swapper`);
  const result = projectAutoSwaps({
    state: drawn ? { ...state, redrawBanishedSketchIds: drawn.redrawBanishedSketchIds } : state,
    board, sketches,
    configured: loadout.autoSwapperSketches ?? state.autoSwapperSketches,
    preselected: drawn ? state.preSelectedPivotSketches ?? drawn.preSelectedPivotSketches ?? null : null,
    pick: pool => pool[Math.floor(rng() * pool.length)],
    revealed: next => visibleFarmSketchIds({ ...state, availableSketches: next }, sketches),
  });
  if (!result.pivoted.length) return { state, board, pivoted: [] };
  // Each swap moves one slot between rarities. Sketches already maxed stay out of the counts.
  const counts = { ...(state.availableSketchCountsByRarity ?? boardCountsByRarity(board, sketches)) };
  for (const { from, to } of result.pivoted) {
    if (!to) continue;
    counts[sketches[from].rarity] = Math.max(0, toNumber(counts[sketches[from].rarity]) - 1);
    counts[sketches[to].rarity] = toNumber(counts[sketches[to].rarity]) + 1;
  }
  return {
    board: result.board,
    pivoted: result.pivoted,
    state: {
      ...state,
      availableSketches: result.board,
      availableSketchCountsByRarity: counts,
      swappedSketchIds: result.swappedSketchIds,
      ...(drawn && result.preselected && { preSelectedPivotSketches: result.preselected }),
    },
  };
}

function tryGuaranteedMeditation({ state, stats, sketches, order, cappedSlowIds, priorities, trials, maxSeconds, seed }) {
  if (state.preBattleMeditationUnlocked !== true) return null;
  const candidates = guaranteedGoldMeditations(state, sketches);
  if (!candidates.length) return null;
  const visible = visibleFarmSketchIds(state, sketches);
  const unbeaten = order.filter(id =>
    !cappedSlowIds.has(id)
    && fightPriority(priorities, id) > 0
    && visible.has(id)
    && remainingSketchVictories(state, id) > 0
    && getSketchFightEligibility(sketches[id], state).eligible);
  if (!unbeaten.length) return null;
  const probeTargetId = unbeaten[0];
  let best = null;
  for (const meditation of candidates) {
    if (!meditation.stats.some(stat => toNumber(stats[stat]) > 0)) continue;
    const projected = projectGoldMeditation({ state, baseStats: stats, meditation });
    const probe = fightRow({
      sketches, state: projected.state, stats: projected.stats, id: probeTargetId,
      trials: Math.min(trials, 12), maxSeconds, seed: `${seed}:med:${meditation.id}`,
    });
    if (probe.winRate >= MIN_FARM_WIN_RATE && (!best || probe.winRate > best.winRate)) {
      best = { meditation, projected, winRate: probe.winRate };
    }
  }
  return best;
}

/**
 * Farm one drawn board: fast passes clear quick sketches first so upgrades and run tools
 * unlock before slower bosses are attempted; later passes handle slower sketches, timed-out
 * fights re-probed up to 1800s, and attack-slowing sketches last. When a pass makes no
 * progress the farm checks guaranteed Gold Meditation (when unlocked) and waits once for
 * generator income before finishing.
 *
 * With `audit` ({ opening, opus }) the farm follows the Adaptive Audit Threshold: every other
 * sketch first reaches `opening`, then each Opus reaches `opus`, then all reach Max Victories.
 * Opus rewards, which decay with victories, then arrive before the rest of the board is maxed.
 * The Opus round includes Opuses that slow attacks; other attack-slowing sketches still wait.
 *
 * Pass `drawn`, the state saved just after the redraw that drew `board`, to make Auto Swapper
 * take the pivots the game pre-selected for it. Otherwise each swap draws at random.
 *
 * With `resume` the farm continues the run in `saved` with its tools, wallet, victories and the
 * Battle Speedup it has left.
 */
export function farmFreshBoard({ sketches, start, saved, loadout = {}, board, priorities = null, trials = 24, maxSeconds = 300,
  waitSeconds = 3600, seed = "fresh-board", includePivot = true, includeMeditation = true, audit = null, drawn = null,
  deadlineSeconds = Infinity, resume = false }) {
  let state = resume ? { ...saved, availableSketches: board } : startingFarmState(start, saved, loadout, board, sketches);
  let stats = start.stats;
  let activeBoard = board;
  let pivoted = [];
  let order = [];
  // Steam reveals sketches in catalog order, up to the lookahead past the last one beaten.
  const reorder = () => {
    const catalogOrder = Object.keys(sketches).filter(id => activeBoard.includes(id));
    order = priorities
      ? [...catalogOrder].sort((a, b) => fightPriority(priorities, a) - fightPriority(priorities, b)
        || catalogOrder.indexOf(a) - catalogOrder.indexOf(b))
      : catalogOrder;
  };
  // Auto Swapper acts on revealed, unbeaten sketches once Sketch Swapper is unlocked: at the start,
  // or right after the farm buys it. Swaps beyond the lookahead wait until it reaches them.
  const swap = () => {
    if (!includePivot) return;
    const swapResult = applyAutoSwappers({ state, board: activeBoard, sketches, loadout, seed, drawn });
    if (!swapResult.pivoted.length) return;
    state = swapResult.state;
    activeBoard = swapResult.board;
    pivoted = [...pivoted, ...swapResult.pivoted];
    reorder();
  };
  reorder();
  swap();
  const shopIds = Object.keys(steamShopUpgrades(state));
  const shop = (nextState, nextStats, wait = 0) => projectRouteEconomy({
    state: nextState, baseStats: nextStats, waitSeconds: wait, buyUpgradeIds: shopIds,
  });
  const maxed = [];
  const partial = [];
  const fought = new Map();
  const cappedSlowIds = new Set();
  const isEnabled = id => fightPriority(priorities, id) > 0;
  const stages = auditStages(audit, maxSketchVictories(state), order.some(id => isEnabled(id) && sketches[id]?.rarity === "opus"));
  let stage = 0;
  const phases = [];
  let seconds = 0;
  let waited = false;
  let meditated = null;
  let allowSlow = false;
  let allowAttackSlowing = false;
  const savedSpeedup = resume ? combatAssumptionsFromSave(saved).battleSpeedup : undefined;
  const currentAssumptions = () => {
    const remainingSeconds = (savedSpeedup?.remainingSeconds ?? 0) - seconds;
    return { ...freshFarmAssumptions(state), ...(remainingSeconds > 0 && { battleSpeedup: { ...savedSpeedup, remainingSeconds } }) };
  };

  const unlockTools = () => {
    const prevState = state;
    try {
      ({ state, stats } = prepareFarmTools(state, stats, sketches, activeBoard));
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
    }
    const unlocked = generatorDelta(prevState, state);
    if (unlocked) phases.push({ seconds: 0, generatorUnlocks: unlocked });
    swap();
  };

  // A currency kept through the redraw is spent before the first fight.
  if (!resume && Object.values(state.currencies ?? {}).some(balance => amountLog10(balance) != null)) {
    unlockTools();
    try {
      ({ state, stats } = shop(state, stats));
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
    }
  }

  for (let pass = 0; pass < MAX_FARM_PASSES * stages.length; pass++) {
    unlockTools();
    let progress = false;
    for (const id of order) {
      if (cappedSlowIds.has(id) || !activeBoard.includes(id)) continue;
      if (!isEnabled(id)) continue;
      const sketch = sketches[id];
      const { cap, rarity } = stages[stage];
      if (rarity && (sketch.rarity === "opus") !== (rarity === "opus")) continue;
      // The Opus round raises every Opus to its threshold, including ones that slow attacks.
      if (!allowAttackSlowing && rarity !== "opus" && slowsPlayerAttacks(sketch)) continue;
      const wins = remainingSketchVictories(state, id) - Math.max(0, maxSketchVictories(state) - cap);
      if (!(wins > 0) || !getSketchFightEligibility(sketch, state).eligible || !visibleFarmSketchIds(state, sketches).has(id)) continue;
      const assumptions = currentAssumptions();
      let row = fightRow({ sketches, state, stats, id, trials, maxSeconds, assumptions, seed: `${seed}:${id}:${pass}` });
      let extended = false;
      if (allowSlow && (waited || !(waitSeconds > 0)) && row.winRate < MIN_FARM_WIN_RATE
          && (row.timeoutRate ?? 0) >= LONG_FIGHT_TIMEOUT_RATE
          && maxSeconds >= MIN_ADAPTIVE_MAX_SECONDS && maxSeconds < EXTENDED_FARM_MAX_SECONDS) {
        const probe = fightRow({ sketches, state, stats, id, trials: Math.min(trials, EXTENDED_FARM_TRIALS),
          maxSeconds: EXTENDED_FARM_MAX_SECONDS, assumptions, seed: `${seed}:${id}:${pass}:extended` });
        if (probe.winRate >= MIN_FARM_WIN_RATE) {
          row = probe;
          extended = true;
        }
      }
      if (row.winRate < MIN_FARM_WIN_RATE) continue;
      const chained = chainedFightOdds({ state, row, remaining: wins, player: stats, assumptions,
        enemy: buildSteamEnemy(enemyFromSketch(sketch), assumptions.steam),
        maxSeconds: extended ? EXTENDED_FARM_MAX_SECONDS : maxSeconds, seed: `${seed}:${id}:${pass}` });
      if (chained) row = { ...row, chained };
      const payout = meanWinCredits(row);
      let fights = Math.ceil(wins / payout);
      const fullTime = farmSeconds(row, state, fights);
      if (!allowSlow && fullTime > FAST_PASS_SKETCH_SECONDS) continue;
      if (allowSlow && !waited && waitSeconds > 0 && fullTime > PRE_WAIT_SKETCH_SECONDS) continue;
      const budget = extended ? EXTENDED_SKETCH_BUDGET_SECONDS : SLOW_SKETCH_BUDGET_SECONDS;
      if (fullTime > budget && maxSeconds >= MIN_ADAPTIVE_MAX_SECONDS) {
        const perWin = Math.max(1, farmSeconds(row, state, 1));
        fights = Math.max(1, Math.min(fights, Math.floor(budget / perWin)));
      }
      // Only the wins that fit before the run ends count.
      if (seconds + farmSeconds(row, state, fights) > deadlineSeconds) {
        fights = Math.min(fights, Math.floor((deadlineSeconds - seconds) / farmSeconds(row, state, 1)));
        // Fights take longer once Battle Speedup runs out.
        while (fights > 0 && seconds + farmSeconds(row, state, fights) > deadlineSeconds) fights--;
        if (!(fights > 0)) continue;
      }
      let won;
      try {
        won = projectVictories({ state, baseStats: stats, sketches, ids: Array(fights).fill(id), requireAvailability: false,
          steamVictoriesPerFight: payout, fights: { [id]: row } });
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        continue;
      }
      const isMaxed = remainingSketchVictories(won.state, id) === 0;
      const credited = Math.max(0, toNumber(won.state.sketchVictories?.[id]) - toNumber(state.sketchVictories?.[id]));
      if (!(credited > 0) && !isMaxed) continue;
      const currencyGains = currencyDelta(state.totalBattleEarnedCurrencies, won.state.totalBattleEarnedCurrencies);
      const actualFights = credited > 0 ? Math.min(fights, Math.ceil(credited / Math.max(1, payout))) : fights;
      const time = farmSeconds(row, state, actualFights);
      const income = addFarmGeneratorIncome({ state: won.state, stats: won.stats, seconds: time, ratesFrom: state });
      let nextState = income.state;
      let nextStats = won.stats;
      try {
        const bought = shop(income.state, won.stats);
        nextState = bought.state;
        nextStats = bought.stats;
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
      }
      state = nextState;
      stats = nextStats;
      seconds += time;
      const earlier = fought.get(id);
      fought.set(id, { id, wins: (earlier?.wins ?? 0) + actualFights, credits: (earlier?.credits ?? 0) + credited });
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
      else if (toNumber(won.state.sketchVictories?.[id]) < cap) {
        cappedSlowIds.add(id);
        partial.push(id);
      }
      progress = true;
      // Tool Auto-Buy spends the new rewards at once, and Auto Swapper acts before the next fight.
      unlockTools();
    }
    if (progress) continue;
    if (!allowSlow) {
      allowSlow = true;
      continue;
    }
    if (stage < stages.length - 1) {
      stage++;
      allowSlow = false;
      continue;
    }
    if (includeMeditation && !meditated) {
      const med = tryGuaranteedMeditation({ state, stats, sketches, order, cappedSlowIds, priorities, trials, maxSeconds, seed });
      if (med) {
        state = med.projected.state;
        stats = med.projected.stats;
        meditated = { id: med.meditation.id, stats: med.meditation.stats };
        continue;
      }
    }
    const wait = Math.min(waitSeconds, deadlineSeconds - seconds);
    if (!waited && wait > 0) {
      try {
        const bought = shop(state, stats, wait);
        state = bought.state;
        stats = bought.stats;
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
      }
      seconds += wait;
      phases.push({ seconds: wait });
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
  // A sketch an earlier audit stage left below Max Victories and the last stage never resumed.
  for (const id of order) {
    if (toNumber(state.sketchVictories?.[id]) > 0 && !maxed.includes(id) && !partial.includes(id)) partial.push(id);
  }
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
  return {
    size: activeBoard.length, board: activeBoard, maxed, partial, maxedByRarity, victoriesByRarity,
    seconds, stats, phases, fought: [...fought.values()],
    ...(pivoted.length && { pivoted }),
    ...(meditated && { meditation: meditated }),
  };
}

/**
 * Forecast pending Q for a freshly farmed board using Steam's continuous synthesis model,
 * including Concept milestones, generators, Temporal Skips and softcap penalties.
 * Returns null when the save lacks the synthesis state needed for a full forecast.
 */
export function estimateFarmQuintessence(saved, farm, {
  sketches = null, horizonSeconds = DEFAULT_Q_HORIZON_SECONDS, timeSkips = true,
  carryTimeSkipCharges = true, alreadyRedrawn = false,
} = {}) {
  const zeroCurrencies = Object.fromEntries(SYNTHESIS_CURRENCIES.map(currency => [currency, "0"]));
  // Generators start locked except those the redraw unlocks for free or keeps; the farm's phases unlock the rest.
  const freeTools = new Set([...steamFreeToolFlags(saved.fundamentals), ...steamKeptGeneratorFlags(saved)]);
  const lockedGenerators = Object.fromEntries(STEAM_GENERATORS.map(([flag]) => [flag, freeTools.has(flag)]));
  const galleryCounts = sketches && Array.isArray(farm.board)
    ? boardCountsByRarity(farm.board, sketches)
    : { ...saved.availableSketchCountsByRarity };
  // A save written just after a redraw already counts the last run's Q as lifetime Q, as does a state
  // whose skill purchases spent that payout.
  let nextLifetimeQ = saved.totalQuintessenceGained;
  let keptMilestones;
  try {
    keptMilestones = conceptMilestonesAfterRedraw(saved);
    if (!alreadyRedrawn && !saved.redrawPayoutCollected && (saved.totalQuintessenceGained != null || saved.pendingQuintessence != null)) {
      // Reject malformed amounts, which the payout below would read as zero.
      Amount.from(saved.totalQuintessenceGained ?? 0);
      Amount.from(saved.pendingQuintessence ?? 0);
      nextLifetimeQ = redrawCollectedQuintessence(saved).nextLifetimeQuintessence.toString();
    }
  } catch (error) {
    if (error instanceof InvalidProjection) return null;
    throw error;
  }
  const startingCharges = carryTimeSkipCharges && saved.fundamentals?.timeSkipsUnlocked > 0
    ? toNumber(saved.timeSkipCharges, 0)
    : 0;
  const freshState = {
    ...saved,
    ...lockedGenerators,
    redrawCount: toNumber(saved.redrawCount) + (alreadyRedrawn ? 0 : 1),
    activeTime: 0,
    offlineTime: 0,
    totalQuintessenceGained: nextLifetimeQ,
    pendingQuintessence: "0",
    redrawVictories: 0,
    maxedSketchesThisRedraw: 0,
    quintessencePinnacleMultiplier: 1,
    glossaryMultiplier: toNumber(saved.glossaryMultiplier, 1)
      * (!alreadyRedrawn && saved.multiverse?.currentUniverseId === "mv-hard-5" ? 0.99 : 1),
    availableSketchCountsByRarity: galleryCounts,
    concepts: Object.fromEntries(Object.entries(keptMilestones).map(([currency, level]) => [currency, level > 0 ? "1" : "0"])),
    conceptMilestones: keptMilestones,
    totalEarnedCurrencies: zeroCurrencies,
    totalBattleEarnedCurrencies: zeroCurrencies,
    timeSkipCharges: startingCharges,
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

/** Evaluate a single (preset, candidate minimums) task deterministically. */
export function evaluatePresetSetting({
  sketches, state, start, preset, candidate, boards = 12, trials = 24, maxSeconds = 300,
  waitSeconds = 3600, qHorizonSeconds = DEFAULT_Q_HORIZON_SECONDS, seed = "redraw-q-presets",
  includePivot = true, includeMeditation = true,
}) {
  const threshold = toNumber(state.fundamentals?.targetedRedrawMinChance, 0);
  const loadout = presetLoadout(state, preset.loadout);
  const priorities = mergedFightPriorities(state, preset.loadout, sketches);
  const minimums = { scrap: 0, rough: 0, framed: 0, opus: 0, masterpiece: 0, ...candidate.minimums };
  const configured = presetState(state, loadout, minimums);
  const limits = analyzeTargetedRedrawLimits({ sketches, state: configured, minimums });
  const row = {
    preset: preset.name,
    setting: candidate.name ?? formatMinimums(minimums),
    minimums: formatMinimums(minimums),
    minimumChance: limits.minimumChance,
    minimumChanceThreshold: threshold,
    allowed: limits.enabled,
    reasons: limits.infeasibleReasons.map(reason => reason.code),
  };
  if (!limits.enabled) return row;

  const sampler = createRedrawBoardSampler(sketches, configured, { minimums });
  const drawn = drawBoards({ sampler, count: boards, seed });
  const farms = drawn.boards.map((board, index) => farmFreshBoard({
    sketches, start, saved: state, loadout, board, priorities,
    trials, maxSeconds, waitSeconds, seed: `${seed}:${index}`,
    includePivot, includeMeditation,
  }));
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
    // One log10 Q per board, in draw order, so settings can be compared board by board.
    qLog10Boards: useSynthesis ? synthesis.map(item => item.log10Q ?? null) : qValues,
    pinnacleLog10: mean(multipliers.map(item => item.pinnacle)),
    conceptLog10: mean(multipliers.map(item => item.concepts)),
  });
  if (useSynthesis) {
    const softcaps = synthesis.filter(item => item.secondsToSoftcap != null);
    const positiveQLog10 = positiveLogs.length ? mean(positiveLogs) : null;
    Object.assign(row, {
      geometricMeanQ: qLog10 == null ? "0" : amountFromLog10(qLog10).toString(),
      expectedQ: meanAmount(synthesis.map(item => item.projectedPendingQuintessence)),
      positiveBoards: positiveLogs.length,
      positiveRate: synthesis.length ? positiveLogs.length / synthesis.length : 0,
      ...(positiveLogs.length > 0 && !allPositive && { positiveGeometricMeanQ: amountFromLog10(positiveQLog10).toString() }),
      avgMilestones: mean(synthesis.map(item => item.milestoneTotal)),
      softcapRate: softcaps.length / synthesis.length,
      softcapSeconds: softcaps.length ? mean(softcaps.map(item => item.secondsToSoftcap)) : null,
    });
  }
  return row;
}

/** Build the ordered task list of (preset, candidate) pairs for serial or parallel execution. */
export function buildPresetTasks({ sketches, state, presets = [{ name: "save", loadout: {} }], candidates = null }) {
  const tasks = [];
  for (const preset of presets) {
    const loadout = presetLoadout(state, preset.loadout);
    const settings = candidates ?? allowedMinimumFrontier({ sketches, state: presetState(state, loadout, {}) })
      .map(minimums => ({ name: minimumKey(minimums), minimums }));
    for (const candidate of settings) tasks.push({ preset, candidate });
  }
  return tasks;
}

/**
 * Mark which settings the sampled boards cannot tell apart from the best one. The interval
 * covers the ratio of geometric mean Q. The leader is picked from the same boards, so the
 * correction covers every pair of settings, not only the pairs with the leader.
 */
function compareWithLeader(ranked, best, logRanking) {
  if (!best) return { status: "none", tied: 0 };
  const rivals = ranked.filter(row => row !== best);
  if (!rivals.length) return { status: "only", tied: 0 };
  const comparisons = ranked.length * (ranked.length - 1) / 2;
  let tied = 0;
  let unresolved = !logRanking;
  for (const row of rivals) {
    const interval = logRanking ? pairedInterval(row.qLog10Boards, best.qLog10Boards, { comparisons }) : null;
    if (!interval) {
      // A setting whose boards all end without Q loses to a leader that always produces some.
      if (logRanking && row.qLog10 == null && best.qLog10 != null && best.boards > 1) row.tiedWithBest = false;
      else unresolved = true;
      continue;
    }
    row.qRatioInterval = { lower: 10 ** interval.lower, upper: 10 ** interval.upper };
    row.tiedWithBest = interval.upper >= 0;
    if (row.tiedWithBest) tied++;
  }
  return { status: unresolved ? "unresolved" : tied ? "tied" : "clear", tied };
}

/** Rank evaluated rows using one transitive metric across the entire comparison. */
export function finalizeRedrawQPresets({ rows, threshold, boards, basis, qHorizonSeconds, skillPurchases = null }) {
  const evaluated = rows.filter(row => row.boards > 0);
  const useExpectedQ = evaluated.some(row => row.qBasis === "synthesis" && row.qLog10 == null
    && row.expectedQ != null && Amount.from(row.expectedQ).m > 0);
  const compareRows = (a, b) => {
    if (useExpectedQ) {
      const order = comparePendingQuintessence(b.expectedQ ?? "0", a.expectedQ ?? "0");
      if (order) return order;
      if (a.qLog10 != null && b.qLog10 != null && a.qLog10 !== b.qLog10) return b.qLog10 - a.qLog10;
      if (a.qLog10 != null || b.qLog10 != null) return a.qLog10 != null ? -1 : 1;
      return b.maxed - a.maxed;
    }
    if (a.qLog10 != null && b.qLog10 != null) return b.qLog10 - a.qLog10;
    if (a.qLog10 != null || b.qLog10 != null) return a.qLog10 != null ? -1 : 1;
    if (a.expectedQ != null && b.expectedQ != null) {
      const order = comparePendingQuintessence(b.expectedQ, a.expectedQ);
      if (order) return order;
    }
    return b.maxed - a.maxed;
  };
  const ranked = [...evaluated].sort(compareRows);
  const best = ranked[0] ?? null;
  for (const row of ranked) {
    if (row === best) {
      row.qRatioToBest = 1;
      row.qVersusBest = 0;
    } else if (useExpectedQ) {
      const bestAmount = Amount.from(best.expectedQ ?? "0");
      const rowAmount = Amount.from(row.expectedQ ?? "0");
      if (!(bestAmount.m > 0)) {
        row.qRatioToBest = 1;
        row.qVersusBest = 0;
      } else if (!(rowAmount.m > 0)) {
        row.qRatioToBest = 0;
        row.qVersusBest = -1;
      } else {
        const ratio = rowAmount.div(bestAmount);
        row.qRatioToBest = ratio.m > 0 ? ratio.asNumber() : 0;
        row.qVersusBest = row.qRatioToBest - 1;
      }
    } else if (row.qLog10 != null && best.qLog10 != null) {
      row.qRatioToBest = 10 ** (row.qLog10 - best.qLog10);
      row.qVersusBest = row.qRatioToBest - 1;
    } else if (best.qLog10 != null) {
      row.qRatioToBest = 0;
      row.qVersusBest = -1;
    } else if (row.expectedQ != null && best.expectedQ != null && Amount.from(best.expectedQ).m > 0) {
      const rowAmount = Amount.from(row.expectedQ);
      const ratio = rowAmount.div(Amount.from(best.expectedQ));
      row.qRatioToBest = ratio.m > 0 ? ratio.asNumber() : 0;
      row.qVersusBest = row.qRatioToBest - 1;
    } else {
      row.qRatioToBest = 1;
      row.qVersusBest = 0;
    }
  }
  const qBasis = ranked.length && ranked.every(row => row.qBasis === "synthesis") ? "synthesis" : "multipliers";
  return {
    status: best ? "ranked" : "no_allowed_setting",
    leader: compareWithLeader(ranked, best, !useExpectedQ),
    minimumChanceThreshold: threshold,
    boardsPerSetting: boards,
    basis,
    qBasis,
    rankingMetric: useExpectedQ ? "expectedQ" : (qBasis === "synthesis" ? "geometricMeanQ" : "multipliers"),
    qHorizonSeconds,
    ...(skillPurchases?.applied && { skillPurchases }),
    best,
    rows: [...ranked, ...rows.filter(row => !(row.boards > 0))],
  };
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
  seed = "redraw-q-presets", onProgress = null, includePivot = true, includeMeditation = true,
  buySkills = true, skillStrategy = "cheapest",
}) {
  if (!isFullSteamSave(state)) return { status: "steam_only", rows: [] };
  const purchased = projectPostRedrawSkillPurchases(state, {
    sketches, strategy: buySkills ? skillStrategy : "none",
  });
  const effectiveState = purchased.state;
  const threshold = toNumber(effectiveState.fundamentals?.targetedRedrawMinChance, 0);
  const start = nextRedrawStart(effectiveState, baseStats);
  const tasks = buildPresetTasks({ sketches, state: effectiveState, presets, candidates });
  const rows = [];
  for (const { preset, candidate } of tasks) {
    const row = evaluatePresetSetting({
      sketches, state: effectiveState, start, preset, candidate, boards, trials, maxSeconds, waitSeconds, qHorizonSeconds,
      seed, includePivot, includeMeditation,
    });
    rows.push(row);
    if (row.allowed) onProgress?.(row);
  }
  return finalizeRedrawQPresets({
    rows, threshold, boards, basis: start.basis, qHorizonSeconds, skillPurchases: purchased.summary,
  });
}
