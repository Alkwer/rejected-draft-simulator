// @ts-check
import { CAPPED_START_BUFFS, startBuffLimits } from "../web/start-buffs.js";
import { createContinuedFight, createSeededFight } from "./combat.js";
import { createRng } from "./rng.js";
import { buildSteamEnemy, enemyFromSketch } from "./combat/steam-encounter.js";
import { cleanSlateStatuses, HARMFUL_STATUSES, hasHarmfulStatusPressure, SELF_BUFF_TO_STAT } from "./combat/statuses.js";
import { cleanSlateRules } from "./fight-chain.js";
import { freshFarmAssumptions, unavailableReason, visibleFarmSketchIds } from "./long-farm-plan.js";
import { sketchIds, toNumber } from "./save.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { creditsForVictory, remainingSketchVictories, victoryCreditRules } from "./victory-limit.js";

const SCOUT_TRIALS = 12;
const TARGET_TRIALS = 64;
const CHAIN_TRIALS = 32;
const MAX_SIM_FIGHTS_PER_RAMP = 40;
const BUDGET_MS = 15_000;
const CORE_BUFFS = ["Haste", "Inspiration"];
const BUFF_NAMES = Object.keys(SELF_BUFF_TO_STAT);

/** @typedef {"clear_first" | "ramp" | "target" | "skip"} BuffstackRole */

/**
 * Maximum capped starting buffs this build can generate on its own.
 * @param {Record<string, any>} baseStats
 * @param {Record<string, number>} limits
 * @returns {Record<string, number>}
 */
export function buildMaxCappedBuffs(baseStats, limits) {
  /** @type {Record<string, number>} */
  const buffs = {};
  for (const name of CAPPED_START_BUFFS) {
    const statName = SELF_BUFF_TO_STAT[/** @type {keyof typeof SELF_BUFF_TO_STAT} */ (name)];
    if (toNumber(baseStats?.[statName]) > 0 && limits[name] > 0) buffs[name] = limits[name];
  }
  return buffs;
}

/**
 * Buffs this build can generate, and which of Haste / Inspiration are missing.
 * @param {Record<string, any>} baseStats
 */
export function playerBuffSources(baseStats) {
  const available = BUFF_NAMES.filter(name => toNumber(baseStats?.[SELF_BUFF_TO_STAT[/** @type {keyof typeof SELF_BUFF_TO_STAT} */ (name)]]) > 0);
  const missingCore = CORE_BUFFS.filter(name => !available.includes(name));
  return { available, missingCore };
}

/** @param {Record<string, number> | null | undefined} statuses */
function hasLeftHarmfulStatuses(statuses) {
  if (!statuses) return false;
  return Object.entries(statuses).some(([name, stacks]) => HARMFUL_STATUSES.has(name) && stacks > 0);
}

/** @param {Record<string, number> | null | undefined} statuses @param {string[]} cappedSources @param {Record<string, number>} limits */
function allCappedBuffsFull(statuses, cappedSources, limits) {
  if (!cappedSources.length || !statuses) return false;
  return cappedSources.every(name => toNumber(statuses[name]) >= (limits[name] ?? 0));
}

/**
 * Runs a fixed-count win-rate sample for a single opponent, optionally starting with buffs.
 * @param {{ player: any, enemy: any, assumptions: any, maxSeconds: number, seed: string, trials: number, startStatuses?: Record<string, number> | null }} options
 */
function sampleTargetOdds({ player, enemy, assumptions, maxSeconds, seed, trials, startStatuses = null }) {
  const fight = createSeededFight({ player, enemy, seed, maxSeconds, assumptions, startStatuses }, true);
  let wins = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    if (fight(trial) === "player") wins += 1;
  }
  return { winRate: wins / Math.max(1, trials), wins, trials };
}

/**
 * Evaluates a candidate board sketch as a safe ramp, a clear-first threat, or a sketch to skip.
 * @param {{ sketch: any, id: string, state: any, baseStats: any, assumptions: any, maxSeconds: number, seed: string }} options
 */
function scoutCandidate({ sketch, id, state, baseStats, assumptions, maxSeconds, seed }) {
  const enemy = buildSteamEnemy(enemyFromSketch(sketch, id), assumptions.steam);
  const fight = createContinuedFight({ player: baseStats, enemy, maxSeconds, assumptions });
  let wins = 0;
  let seconds = 0;
  let leftHarmful = 0;
  /** @type {Record<string, number>} */
  const buffTotals = Object.fromEntries(BUFF_NAMES.map(name => [name, 0]));
  for (let trial = 0; trial < SCOUT_TRIALS; trial += 1) {
    const result = fight(`${seed}:scout:${id}:${trial}`, null);
    seconds += result.seconds;
    if (result.winner === "player") {
      wins += 1;
      if (hasLeftHarmfulStatuses(result.playerStatuses)) leftHarmful += 1;
      for (const name of BUFF_NAMES) buffTotals[name] += toNumber(result.playerStatuses?.[name]);
    }
  }
  const winRate = wins / SCOUT_TRIALS;
  const inflictsDebuffs = hasHarmfulStatusPressure(enemy);
  const safe = wins === SCOUT_TRIALS && leftHarmful === 0 && !inflictsDebuffs;
  const avgBuffs = Object.fromEntries(BUFF_NAMES
    .map(name => /** @type {[string, number]} */ ([name, wins > 0 ? buffTotals[name] / wins : 0]))
    .filter(([, avg]) => avg > 0));
  const avgBuffTotal = Object.values(avgBuffs).reduce((sum, value) => sum + value, 0);
  const remaining = remainingSketchVictories(state, id);
  return {
    id,
    name: sketch.name ?? id,
    rarity: sketch.rarity ?? "unknown",
    remaining,
    winRate,
    avgSeconds: seconds / SCOUT_TRIALS,
    inflictsDebuffs,
    leftHarmful,
    safe,
    avgBuffs,
    avgBuffTotal,
  };
}

/**
 * Simulates chaining through the selected ramp sketches with Auto Challenge + Portfolio Review,
 * then immediately fighting the target with the carried health and buff stacks.
 * @param {{ ramps: any[], targetSketch: any, targetId: string, state: any, baseStats: any, sketches: Record<string, any>, maxSeconds: number, seed: string, victoryLapActive: boolean, limits: Record<string, number>, cappedSources: string[], trials: number, deadline: number, now: () => number }} options
 */
function simulateBuffChain({
  ramps, targetSketch, targetId, state, baseStats, sketches, maxSeconds, seed,
  victoryLapActive, limits, cappedSources, trials, deadline, now,
}) {
  const chainState = { ...state, victoryLapActive };
  const baseAssumptions = freshFarmAssumptions(chainState);
  const creditRules = victoryCreditRules(chainState);
  const cleanSlate = cleanSlateRules(chainState);
  const hasThorns = toNumber(baseStats?.thornsChance) > 0;
  const targetEnemy = buildSteamEnemy(enemyFromSketch(targetSketch, targetId), baseAssumptions.steam);

  const rampRunners = ramps.map(ramp => {
    const enemy = buildSteamEnemy(enemyFromSketch(sketches[ramp.id], ramp.id), baseAssumptions.steam);
    return {
      ramp,
      fresh: createContinuedFight({ player: baseStats, enemy, maxSeconds, assumptions: { ...baseAssumptions, flowStateActive: false } }),
      chained: createContinuedFight({ player: baseStats, enemy, maxSeconds, assumptions: { ...baseAssumptions, flowStateActive: true, flowStateKnownTargetIds: [ramp.id] } }),
    };
  });

  const targetFresh = createContinuedFight({ player: baseStats, enemy: targetEnemy, maxSeconds, assumptions: { ...baseAssumptions, flowStateActive: false } });
  const targetChained = createContinuedFight({ player: baseStats, enemy: targetEnemy, maxSeconds, assumptions: { ...baseAssumptions, flowStateActive: true, flowStateKnownTargetIds: [targetId] } });

  let completed = 0;
  let targetWins = 0;
  let totalRampSeconds = 0;
  let totalRampFights = 0;
  let brokeBeforeTarget = 0;
  /** @type {Record<string, number>} */
  const carriedTotals = Object.fromEntries(BUFF_NAMES.map(name => [name, 0]));

  for (let trial = 0; trial < trials; trial += 1) {
    if (trial > 0 && now() > deadline) break;
    /** @type {{ hp: number, statuses: Record<string, number> } | null} */
    let carried = null;
    let rampSeconds = 0;
    let rampFights = 0;
    let lostChain = false;

    for (const { ramp, fresh, chained } of rampRunners) {
      let remaining = ramp.remaining;
      let simulated = 0;
      let stepSeconds = 0;
      let stepCredits = 0;
      while (remaining > 0 && simulated < MAX_SIM_FIGHTS_PER_RAMP) {
        if (carried && cleanSlate) {
          carried = { hp: carried.hp, statuses: cleanSlateStatuses(createRng(`${seed}:${trial}:${ramp.id}:${simulated}:cs`), carried.statuses, cleanSlate) };
        }
        const fight = carried ? chained : fresh;
        const result = fight(`${seed}:${trial}:${ramp.id}:${simulated}`, carried);
        simulated += 1;
        rampFights += 1;
        rampSeconds += result.seconds;
        stepSeconds += result.seconds;
        if (result.winner !== "player" || !(result.playerHp > 0)) {
          carried = null;
          lostChain = true;
          break;
        }
        carried = { hp: result.playerHp, statuses: result.playerStatuses };
        const credits = creditsForVictory(result.overkillRatio, creditRules);
        remaining -= credits;
        stepCredits += credits;
        if (!hasThorns && remaining > 0 && allCappedBuffsFull(carried.statuses, cappedSources, limits) && carried.hp >= toNumber(baseStats.maxHp) * 0.99) {
          const avgCredits = stepCredits / simulated;
          const avgSec = stepSeconds / simulated;
          const estMoreFights = Math.ceil(remaining / Math.max(1, avgCredits));
          rampFights += estMoreFights;
          rampSeconds += estMoreFights * avgSec;
          remaining = 0;
          break;
        }
      }
      if (remaining > 0 && simulated >= MAX_SIM_FIGHTS_PER_RAMP && !lostChain) {
        const avgCredits = Math.max(1, stepCredits / simulated);
        const avgSec = stepSeconds / simulated;
        const estMoreFights = Math.ceil(remaining / avgCredits);
        rampFights += estMoreFights;
        rampSeconds += estMoreFights * avgSec;
      }
      if (lostChain) break;
    }

    if (lostChain) brokeBeforeTarget += 1;
    if (carried && cleanSlate) {
      carried = { hp: carried.hp, statuses: cleanSlateStatuses(createRng(`${seed}:${trial}:target:cs`), carried.statuses, cleanSlate) };
    }
    if (carried) {
      for (const name of BUFF_NAMES) carriedTotals[name] += toNumber(carried.statuses?.[name]);
    }
    const targetResult = (carried ? targetChained : targetFresh)(`${seed}:${trial}:target`, carried);
    if (targetResult.winner === "player") targetWins += 1;
    totalRampSeconds += rampSeconds;
    totalRampFights += rampFights;
    completed += 1;
  }

  const count = Math.max(1, completed);
  const carriedBuffs = Object.fromEntries(BUFF_NAMES
    .map(name => /** @type {[string, number]} */ ([name, Math.round(carriedTotals[name] / count)]))
    .filter(([, avg]) => avg > 0));

  return {
    trials: completed,
    winRate: targetWins / count,
    wins: targetWins,
    rampSeconds: totalRampSeconds / count,
    rampFights: Math.round(totalRampFights / count),
    brokeRate: brokeBeforeTarget / count,
    carriedBuffs,
    victoryLapActive,
  };
}

/**
 * Plans a buffstacking chain (Auto-Advance + Portfolio Review) to enter a target fight fully buffed.
 * @param {{ state: any, baseStats: any, sketches: Record<string, any>, targetId: string, maxSeconds?: number, seed?: string, budgetMs?: number, now?: () => number }} options
 */
export function planBuffstack({
  state, baseStats, sketches, targetId, maxSeconds = 300, seed = "buffstack",
  budgetMs = BUDGET_MS, now = () => performance.now(),
}) {
  const reason = unavailableReason(state, baseStats, sketchIds(state?.availableSketches));
  if (reason) return { status: "unavailable", reason };
  if (!state.portfolioPriorityUnlocked) return { status: "unavailable", reason: "priorities_locked" };
  const levels = Math.max(1, toNumber(state.fundamentals?.portfolioPriorityMax, 3));
  if (levels < 2) return { status: "unavailable", reason: "need_two_priorities" };

  const catalog = Object.keys(sketches);
  const visible = visibleFarmSketchIds(state, sketches);
  if (!targetId || !Object.hasOwn(sketches, targetId) || !visible.has(targetId)) {
    return { status: "unavailable", reason: "target_missing" };
  }
  if (!getSketchFightEligibility(sketches[targetId], state).eligible || remainingSketchVictories(state, targetId) <= 0) {
    return { status: "unavailable", reason: "target_finished" };
  }

  const deadline = now() + budgetMs;
  const assumptions = freshFarmAssumptions(state);
  const limits = startBuffLimits(assumptions.steam?.buffStackCapBonuses);
  const buffSources = playerBuffSources(baseStats);
  const maxBuffs = buildMaxCappedBuffs(baseStats, limits);
  const cappedSources = Object.keys(maxBuffs);
  const targetSketch = sketches[targetId];
  const targetEnemy = buildSteamEnemy(enemyFromSketch(targetSketch, targetId), assumptions.steam);

  const freshTarget = sampleTargetOdds({
    player: baseStats, enemy: targetEnemy, assumptions, maxSeconds, seed: `${seed}:fresh:${targetId}`, trials: TARGET_TRIALS,
  });
  const maxBuffedTarget = Object.keys(maxBuffs).length
    ? {
        ...sampleTargetOdds({
          player: baseStats, enemy: targetEnemy, assumptions, maxSeconds, seed: `${seed}:max:${targetId}`, trials: TARGET_TRIALS, startStatuses: maxBuffs,
        }),
        startBuffs: maxBuffs,
      }
    : null;

  const known = new Set(sketchIds(state.glossaryUnlocks) ?? []);
  const saved = Object.fromEntries(
    Object.entries(state.sketchPriorities ?? {}).filter(([id, value]) => Object.hasOwn(sketches, id) && Number.isFinite(value)),
  );
  const otherIds = catalog.filter(id => id !== targetId && visible.has(id)
    && getSketchFightEligibility(sketches[id], state).eligible && remainingSketchVictories(state, id) > 0);

  const scouted = [];
  for (const id of otherIds) {
    if (now() > deadline) break;
    scouted.push(scoutCandidate({ sketch: sketches[id], id, state, baseStats, assumptions, maxSeconds, seed }));
  }

  const ramps = scouted.filter(item => item.safe);
  const clearFirst = levels >= 3 ? scouted.filter(item => !item.safe && item.winRate >= 0.5) : [];
  const skipCandidates = scouted.filter(item => !item.safe && (levels < 3 || item.winRate < 0.5));

  const rampPriority = clearFirst.length ? 2 : 1;
  const targetPriority = Math.min(levels, rampPriority + 1);

  /** @type {Record<string, number>} */
  const preset = {};
  /** @type {{ id: string, name: string, role: BuffstackRole, priority: number | null, saved: number | null, settable: boolean, remaining: number, winRate: number, avgSeconds: number, inflictsDebuffs: boolean, avgBuffs?: Record<string, number> }[]} */
  const rows = [];

  const addRow = (/** @type {any} */ item, /** @type {BuffstackRole} */ role, /** @type {number} */ priority) => {
    const settable = known.has(item.id);
    if (settable) preset[item.id] = priority;
    rows.push({
      id: item.id,
      name: item.name,
      role,
      priority: settable ? priority : null,
      saved: Object.hasOwn(saved, item.id) ? saved[item.id] : null,
      settable,
      remaining: item.remaining,
      winRate: item.winRate,
      avgSeconds: item.avgSeconds,
      inflictsDebuffs: item.inflictsDebuffs,
      ...(item.avgBuffs && Object.keys(item.avgBuffs).length ? { avgBuffs: item.avgBuffs } : {}),
    });
  };

  for (const item of clearFirst) addRow(item, "clear_first", 1);
  for (const item of ramps) addRow(item, "ramp", rampPriority);
  addRow({
    id: targetId,
    name: targetSketch.name ?? targetId,
    remaining: remainingSketchVictories(state, targetId),
    winRate: freshTarget.winRate,
    avgSeconds: 0,
    inflictsDebuffs: hasHarmfulStatusPressure(targetEnemy),
  }, "target", targetPriority);
  for (const item of skipCandidates) addRow(item, "skip", 0);

  const recommended = ramps.length
    ? simulateBuffChain({
        ramps, targetSketch, targetId, state, baseStats, sketches, maxSeconds, seed: `${seed}:off`,
        victoryLapActive: false, limits, cappedSources, trials: CHAIN_TRIALS, deadline, now,
      })
    : null;

  const withVictoryLap = ramps.length && state.victoryLapActive === true
    ? simulateBuffChain({
        ramps, targetSketch, targetId, state, baseStats, sketches, maxSeconds, seed: `${seed}:on`,
        victoryLapActive: true, limits, cappedSources, trials: CHAIN_TRIALS, deadline, now,
      })
    : null;

  const warnings = [];
  if (buffSources.missingCore.length) {
    warnings.push(`Your build has no source of ${buffSources.missingCore.join(" or ")}. Guarantee a sketch that grants it first.`);
  }
  if (!ramps.length) {
    warnings.push("No safe buff-stacking sketches remain on this board (0% death risk and no debuffs).");
  }
  if (state.victoryLapActive === true) {
    warnings.push("Turn off Victory Lap while stacking buffs so safe sketches last long enough to cap your stacks.");
  }
  const cleanSlate = cleanSlateRules(state);
  if (cleanSlate && cleanSlate.chance > 0 && cleanSlate.buffLoss > 0) {
    warnings.push(`Clean Slate is on and removes ${Math.round(cleanSlate.buffLoss * 100)}% of buffs on proc. Turn it off while stacking buffs.`);
  }
  if (state.autoChallengeActive !== true) {
    warnings.push("Turn on Auto Challenge so your buffs carry from one fight to the next.");
  }
  if (state.autoAdvanceActive !== true) {
    warnings.push("Turn on Auto-Advance (Portfolio Review) so the game moves to the next safe sketch without losing buffs.");
  }
  if (state.randomizerActive === true) {
    warnings.push("Turn off Randomizer in the game. It overrides sketch priorities.");
  }
  const unskippable = skipCandidates.filter(item => !known.has(item.id));
  if (unskippable.length) {
    warnings.push(`Not in your glossary yet (cannot be set to Skip): ${unskippable.map(item => item.name).join(", ")}.`);
  }

  return {
    status: "ok",
    target: { id: targetId, name: targetSketch.name ?? targetId },
    levels,
    buffSources,
    freshTarget,
    ...(maxBuffedTarget && { maxBuffedTarget }),
    recommended,
    ...(withVictoryLap && { withVictoryLap }),
    rampCount: ramps.length,
    clearFirstCount: clearFirst.length,
    rows,
    preset,
    warnings,
    maxSeconds,
  };
}
