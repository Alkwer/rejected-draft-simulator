import { createRng } from "./rng.js";
import { creditsForVictory } from "./victory-limit.js";
import {
  addBreakdown,
  cloneBreakdowns,
  createDamageBreakdown,
  createHealingBreakdown,
  dominantDamageSource,
  inferDeathCause,
  deathCauseForSource,
} from "./combat/damage.js";
import {
  clamp,
  confidenceInterval95,
  percentile,
  randomBetween,
  rollMultistrikeHitCount,
  rollPercent,
  rollStacks,
} from "./combat/math.js";
import { combatantMaxHp, stat, statRaw } from "./combat/stats.js";
import { buildSteamEnemy, shouldTriggerSeppuku } from "./combat/steam-encounter.js";
import {
  STEAM_ON_HIT_STATUSES,
  applySteamBuff,
  applySteamOnHitStatusSkills,
  applySteamStatusTransitions,
  rollSteamBuffConversion,
  rollSteamStacks,
  shouldSkipForParalysis,
  spreadSteamDiseases,
} from "./combat/steam-statuses.js";
import {
  HARMFUL_STATUSES,
  SELF_BUFF_TO_STAT,
  STATUS_CAPS,
  STATUS_TO_STAT,
  addStatus,
  applyRemedy,
  cleanSlateStatuses,
  hasHarmfulStatusPressure,
  resolveHypnotize,
  shouldSkipTurn,
} from "./combat/statuses.js";
import { attackDelay, effectiveLeap } from "./combat/timing.js";
import {
  STATUS_APPLICATION_EFFECT,
  normalizeVulnerabilityEffects,
  vulnerabilityMultiplier,
} from "./combat/vulnerability.js";

const EXPORTED_SKETCH_CHANCE_SCALE = 100;
const REGEN_TICK_SECONDS = 1.001;
const STATUS_TICK_SECONDS = 1.002;
const COUNTER_DELAY_SECONDS = 0.2;
const TIME_EPSILON = 1e-9;
const SURREALISM_BYPASS_MULTIPLIER = 1.25;
// Steam checks Varnish after hits, status ticks and Freeze shatter, but not after these sources.
const STEAM_VARNISH_EXEMPT_TAGS = new Set(["parry", "thorns", "recoil", "Curse", "Balloon", "HotPotato"]);
// Real fights stay far below this. Extreme imported stats (a near-zero attack delay or a huge
// multistrike chance) could otherwise stall a worker indefinitely.
export const MAX_FIGHT_EVENTS = 2_000_000;
// Steam's game loop runs every 33 ms and resolves at most 250 combat events each time. Enemy Haste has no cap, so an
// enemy that outpaces this leaves the fight ever further behind real time. Such a fight counts as unfinished at the limit.
export const STEAM_MIN_EVENT_SECONDS = 0.033 / 250;
const COMBAT_SIDES = ["player", "enemy"];
const MAX_HP_SAMPLES = 400;
const LEGACY_ON_HIT_STATUSES = Object.keys(STATUS_TO_STAT).filter((status) => status !== "Wound" && status !== "Paralysis");
const ON_HIT_SELF_BUFFS = Object.entries(SELF_BUFF_TO_STAT).filter(([status]) => status !== "Inspiration");
const PERIODIC_DAMAGE_TICKS = [applyBurnTick, applyPlagueTick, applyPoisonTick, applyBlackFlameTick];
const STATUS_TICKS = [
  ...PERIODIC_DAMAGE_TICKS,
  applyEnergyWaveTick,
  applyInspirationTick,
  applyBalloonTick,
  applyIrradiateTick,
];

export const DEFAULT_COMBAT_ASSUMPTIONS = {
  exportedEnemyStatusChanceScale: 1 / EXPORTED_SKETCH_CHANCE_SCALE,
  exportedEnemyBuffChanceScale: 1 / EXPORTED_SKETCH_CHANCE_SCALE,
  dotScale: 1,
  combatSpeedMultiplier: 1,
  flowStateActive: false,
  flowStateLevel: 0,
  flowStateKnownTargetIds: [],
};

export function runMonteCarlo({ trials = 1000, ...options }) {
  const simulation = createMonteCarloAccumulator(options);
  simulation.advanceTo(trials);
  return simulation.finish();
}

export function runMonteCarloWinRate({ player, enemy, seed = "default", trials = 1000, maxSeconds = 300, assumptions = {} }) {
  if (!(0 < trials)) return 0;
  const fight = createWinTrial({ player, enemy, seed, maxSeconds, assumptions });
  let completed = 0;
  let wins = 0;
  while (completed < trials) {
    if (fight(completed)) wins += 1;
    completed += 1;
  }
  return wins / Math.max(1, completed);
}

export function createWinTrial(options) {
  const fight = createSeededFight(options, true);
  return (trial) => fight(trial) === "player";
}

/**
 * `startStatuses` are the stacks the player holds when every fight begins, for example { Haste: 1000 }.
 * @param {{ player: any, enemy: any, seed: any, maxSeconds: any, assumptions: any, startStatuses?: Record<string, number> | null }} options
 */
export function createSeededFight({ player, enemy, seed, maxSeconds, assumptions, startStatuses = null }, winRateOnly = false) {
  const prepared = prepareFight(player, enemy, assumptions);
  const start = startStatuses && { hp: prepared.playerHp, statuses: startStatuses };
  return (trial) => simulateFightTrial(prepared, createRng(`${seed}:${trial}`), maxSeconds, null, winRateOnly, start);
}

/**
 * Fights against one sketch as Steam's Auto Challenge runs them. After a win the next fight starts with the
 * health and statuses the player has left. Clean Slate, when on, first removes part of the statuses. Flow State
 * applies too, since the win adds the sketch to the glossary. After a loss or timeout the next fight starts fresh.
 * The first fight of every series is fresh and counts too, so short farms are not understated.
 */
export function runFightSeries({ trials = 1000, ...options }) {
  const nextFight = createFightSeries(options);
  const summary = { trials, wins: 0, losses: 0, timeouts: 0, winRate: 0, avgSeconds: 0 };
  let seconds = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    const result = nextFight();
    if (result.winner === "player") summary.wins += 1;
    else if (result.winner === "enemy") summary.losses += 1;
    else summary.timeouts += 1;
    seconds += result.seconds;
  }
  summary.winRate = summary.wins / Math.max(1, trials);
  summary.avgSeconds = seconds / Math.max(1, trials);
  return summary;
}

/** Each call plays the next fight of the series described at runFightSeries. */
export function createFightSeries({ player, enemy, seed = "default", maxSeconds = 300, assumptions = {}, seriesLength = 25, cleanSlate = null }) {
  const fresh = prepareFight(player, enemy, { ...assumptions, flowStateActive: false });
  const chained = prepareFight(player, enemy, { ...assumptions, flowStateActive: true, flowStateKnownTargetIds: [enemy.id] });
  let carried = null;
  let trial = 0;
  return () => {
    if (trial % seriesLength === 0) carried = null;
    else if (carried && cleanSlate) carried.statuses = cleanSlateStatuses(createRng(`${seed}:${trial}:clean-slate`), carried.statuses, cleanSlate);
    const result = simulateFightTrial(carried ? chained : fresh, createRng(`${seed}:${trial}`), maxSeconds, null, false, carried);
    carried = result.winner === "player" && result.playerHp > 0 ? { hp: result.playerHp, statuses: result.playerStatuses } : null;
    trial += 1;
    return result;
  };
}

/**
 * One fight that may continue from the previous one, for replaying a recorded sequence.
 * `carried` holds the health and statuses left from a win, or null for a fresh start.
 * @param {{ player: any, enemy: any, maxSeconds?: number, assumptions?: any }} options
 * @returns {(seed: string, carried?: { hp: number, statuses: Record<string, number> } | null) => any}
 */
export function createContinuedFight({ player, enemy, maxSeconds = 300, assumptions = {} }) {
  const prepared = prepareFight(player, enemy, assumptions);
  return (seed, carried = null) => simulateFightTrial(prepared, createRng(seed), maxSeconds, null, false, carried);
}

export function createMonteCarloAccumulator({
  player,
  enemy,
  seed = "default",
  maxSeconds = 300,
  assumptions = {},
  includeDurations = false,
  includeSamples = false,
}) {
  const summary = {
    trials: 0,
    wins: 0,
    losses: 0,
    timeouts: 0,
    reasons: {},
    deathCauses: {},
    timeoutDiagnoses: {},
    victoryCauses: {},
    defeatCauses: {},
  };
  const durations = [];
  let totalSeconds = 0;
  const outcomeSeconds = { player: [], enemy: [], timeout: [] };
  const enemyHpShares = [];
  const samples = [];
  const { battleSpeedup } = normalizeCombatAssumptions(assumptions);
  const victoryCreditRules = assumptions.steam && assumptions.victoryCredits;
  let winCreditCounts;
  const effectiveEnemy = buildSteamEnemy(enemy, assumptions.steam);

  function advanceTo(trials) {
    if (!(summary.trials < trials)) return winRateCi95();
    // Prepare each batch so a resumed accumulator still reads current player stats and assumptions.
    const fight = createSeededFight({ player, enemy: effectiveEnemy, seed, maxSeconds, assumptions });
    while (summary.trials < trials) {
      const result = fight(summary.trials);
      summary.trials += 1;
      if (result.winner === "player") summary.wins += 1;
      else if (result.winner === "enemy") summary.losses += 1;
      else summary.timeouts += 1;
      summary.reasons[result.reason] = (summary.reasons[result.reason] ?? 0) + 1;
      if (result.deathCause) {
        summary.deathCauses[result.deathCause] = (summary.deathCauses[result.deathCause] ?? 0) + 1;
      }
      if (result.timeoutDiagnosis) {
        summary.timeoutDiagnoses[result.timeoutDiagnosis] = (summary.timeoutDiagnoses[result.timeoutDiagnosis] ?? 0) + 1;
      }
      if (result.winner === "player") {
        const cause = result.victoryCause;
        summary.victoryCauses[cause] = (summary.victoryCauses[cause] ?? 0) + 1;
        if (victoryCreditRules) {
          const credits = creditsForVictory(result.overkillRatio, victoryCreditRules);
          winCreditCounts ??= {};
          winCreditCounts[credits] = (winCreditCounts[credits] ?? 0) + 1;
        }
      } else {
        const cause = classifyDefeatCause({ result, player, enemy: effectiveEnemy });
        summary.defeatCauses[cause] = (summary.defeatCauses[cause] ?? 0) + 1;
      }
      if (result.winner !== "player") enemyHpShares.push(result.enemyHpShare);
      if (includeSamples) samples.push({ trial: summary.trials - 1, winner: result.winner, seconds: result.seconds, enemyHpShare: result.enemyHpShare });
      totalSeconds += result.seconds;
      outcomeSeconds[result.winner].push(result.seconds);
      durations.push({ seconds: result.seconds, censored: result.winner === "timeout" });
    }
    return winRateCi95();
  }

  function winRateCi95() {
    return confidenceInterval95(summary.wins / Math.max(1, summary.trials), summary.trials);
  }

  function finish() {
    // A completion at the same recorded time precedes the lower bound of a censored trial.
    durations.sort((a, b) => a.seconds - b.seconds || Number(a.censored) - Number(b.censored));
    const p10 = percentile(durations, 0.1, null);
    const median = percentile(durations, 0.5, null);
    const p90 = percentile(durations, 0.9, null);
    const safeTrials = Math.max(1, summary.trials);
    enemyHpShares.sort((a, b) => a - b);
    return {
      ...summary,
      // With no histogram, each win counts for one victory.
      ...(winCreditCounts && { winCreditCounts: { ...winCreditCounts } }),
      winRate: summary.wins / safeTrials,
      timeoutRate: summary.timeouts / safeTrials,
      winRateCi95: winRateCi95(),
      avgSeconds: totalSeconds / safeTrials,
      avgCensored: summary.timeouts > 0,
      winSeconds: timeProfile(outcomeSeconds.player),
      lossSeconds: timeProfile(outcomeSeconds.enemy),
      ...(summary.timeouts && { timeoutSeconds: maxSeconds }),
      // The share of the enemy's health left in the fights that were not won.
      ...(enemyHpShares.length && { enemyHpLeft: { median: percentile(enemyHpShares, 0.5), closest: enemyHpShares[0] } }),
      // The sampled fight times include this speedup, so farm timing needs to know when it ends.
      ...(battleSpeedup && { battleSpeedup }),
      p10Seconds: p10?.seconds ?? 0,
      p10Censored: p10?.censored ?? false,
      medianSeconds: median?.seconds ?? 0,
      medianCensored: median?.censored ?? false,
      p90Seconds: p90?.seconds ?? 0,
      p90Censored: p90?.censored ?? false,
      ...(includeDurations && { durations }),
      ...(includeSamples && { sampleTrials: representativeTrials(samples) }),
    };
  }

  return { advanceTo, finish };
}

// Trials worth replaying: the fight of median length for each outcome, and the lost or unfinished one that came closest
// to a win. The most common outcome comes first.
function representativeTrials(samples) {
  const groups = { win: "player", loss: "enemy", timeout: "timeout" };
  const picks = Object.entries(groups).flatMap(([kind, winner]) => {
    const fights = samples.filter((sample) => sample.winner === winner);
    // Unfinished fights all last to the limit, so their opponent's health tells them apart.
    const order = kind === "timeout" ? "enemyHpShare" : "seconds";
    fights.sort((a, b) => a[order] - b[order] || a.trial - b.trial);
    return fights.length ? [{ kind, trial: fights[Math.floor((fights.length - 1) / 2)].trial, count: fights.length }] : [];
  }).sort((a, b) => b.count - a.count);
  const missed = samples.filter(({ winner }) => winner !== "player");
  const closest = missed.reduce((best, sample) => (!best || sample.enemyHpShare < best.enemyHpShare ? sample : best), null);
  if (closest && !picks.some(({ trial }) => trial === closest.trial)) picks.push({ kind: "closest", trial: closest.trial });
  return picks.map(({ kind, trial }) => ({ kind, trial }));
}

// Evenly spaced fight times, enough to redraw their distribution without keeping every fight.
function timeProfile(values, size = 32) {
  const sorted = values.sort((a, b) => a - b);
  const count = Math.min(size, sorted.length);
  return Array.from({ length: count }, (_, index) => sorted[Math.floor((index + 0.5) * sorted.length / count)]);
}

export function simulateFight({ rng = Math.random, player, enemy, maxSeconds = 300, assumptions = {}, trace = null }) {
  const traceRecorder = createTraceRecorder(trace);
  return simulateFightTrial(prepareFight(player, enemy, assumptions), rng, maxSeconds, traceRecorder, false);
}

function prepareFight(player, enemy, assumptions) {
  const normalizedAssumptions = normalizeCombatAssumptions(assumptions);
  const normalizedPlayer = normalizeCombatant(player, normalizedAssumptions);
  const effectiveEnemy = buildSteamEnemy(enemy, normalizedAssumptions.steam);
  const normalizedEnemy = normalizeCombatant(effectiveEnemy, normalizedAssumptions);
  const playerFirstAttackDelayMultiplier = flowStateFirstAttackDelayMultiplier(normalizedEnemy, normalizedAssumptions);
  const steam = Boolean(normalizedAssumptions.steam);
  const battleSpeedupEnd = normalizedAssumptions.battleSpeedup?.remainingSeconds ?? Infinity;
  const initialSpeed = combatSpeedAtTime(normalizedAssumptions, 0);
  const seppukuRules = normalizedAssumptions.steam?.seppukuRules ?? [];
  const seppukuTimes = seppukuRules.flatMap(({ conditions }) => (conditions ?? [])
    .filter(({ stat }) => stat === "timeInBattle")
    .map(({ threshold }) => Number(threshold)))
    .filter((time) => time > 0 && Number.isFinite(time))
    .sort((a, b) => a - b);
  // Every trial reads this setup and creates its own mutable combat state.
  return {
    player: normalizedPlayer,
    enemy: normalizedEnemy,
    assumptions: normalizedAssumptions,
    playerHp: stat(player, "maxHp", 1),
    enemyHp: steam ? toFiniteNumber(effectiveEnemy?.maxHp, 1) : stat(enemy, "maxHp", 1),
    playerFirstAttackDelayMultiplier,
    steam,
    initialSpeed,
    battleSpeedupEnd,
    seppukuRules,
    seppukuTimes,
    nextPlayerAttack: attackDelay(normalizedPlayer, {}, initialSpeed, playerFirstAttackDelayMultiplier),
    nextEnemyAttack: attackDelay(normalizedEnemy, {}, initialSpeed),
    regenTickDelay: REGEN_TICK_SECONDS / initialSpeed,
    statusTickDelay: STATUS_TICK_SECONDS / initialSpeed,
  };
}

function simulateFightTrial(prepared, rng, maxSeconds, traceRecorder, winRateOnly, carried = null) {
  const fightRng = createTraceRng(rng, traceRecorder);
  const {
    playerFirstAttackDelayMultiplier, steam, initialSpeed, battleSpeedupEnd, seppukuRules, seppukuTimes,
    regenTickDelay, statusTickDelay,
  } = prepared;
  let lastPlayerAttack = 0;
  let lastEnemyAttack = 0;
  let lastRegenTick = 0;
  let lastStatusTick = 0;
  let playerAttacked = false;
  let seppukuIndex = 0;
  const combat = {
    player: prepared.player,
    enemy: prepared.enemy,
    assumptions: prepared.assumptions,
    // Archived forecasts of models 30 to 33 set legacyHitRules to replay without the rules added in models 35 and 36.
    steamHitRules: steam && prepared.assumptions.steam.legacyHitRules !== true,
    trace: traceRecorder,
    winRateOnly,
    playerHp: carried ? Math.min(carried.hp, prepared.playerHp) : prepared.playerHp,
    enemyHp: prepared.enemyHp,
    playerStatuses: carried ? { ...carried.statuses } : {},
    enemyStatuses: {},
    damageBreakdown: winRateOnly ? null : {
      player: createDamageBreakdown(),
      enemy: createDamageBreakdown(),
    },
    healingBreakdown: winRateOnly ? null : {
      player: createHealingBreakdown(),
      enemy: createHealingBreakdown(),
    },
    enemyStatusDamage: winRateOnly ? null : {},
    enemyHealingPreventedByFreeze: 0,
    executeContributedDamage: false,
    mechanicEvents: traceRecorder ? [] : null,
    damageEvents: traceRecorder ? [] : null,
    pendingEffects: [],
    nextPlayerAttack: prepared.nextPlayerAttack,
    nextEnemyAttack: prepared.nextEnemyAttack,
    nextRegenTick: regenTickDelay,
    nextStatusTick: statusTickDelay,
    time: 0,
    reason: "timeout",
    eventCount: 0,
  };
  recordTrace(combat, "start");

  while (combat.time < maxSeconds) {
    countFightEvent(combat);
    if (combat.enemyHp <= 0) return finish("player", "enemy_hp_zero", combat);
    if (combat.playerHp <= 0) return finish("enemy", "player_hp_zero", combat);
    if (seppukuRules.length > 0 && shouldTriggerSeppuku(combat, seppukuRules)) {
      return finishSeppuku(combat);
    }
    const speedupActive = combat.time < battleSpeedupEnd;
    if (steam) {
      const speed = speedupActive ? initialSpeed : combat.assumptions.combatSpeedMultiplier;
      // Steam calculates each deadline from the last event and the current speed.
      combat.nextPlayerAttack = Math.max(combat.time, lastPlayerAttack + attackDelay(
        combat.player,
        combat.playerStatuses,
        speed,
        playerAttacked ? 1 : playerFirstAttackDelayMultiplier,
        true,
      ));
      combat.nextEnemyAttack = Math.max(combat.time, lastEnemyAttack + attackDelay(
        combat.enemy, combat.enemyStatuses, speed, 1, true,
      ));
      if (combat.enemyStatuses.Haste > 0 && attackDelay(combat.enemy, combat.enemyStatuses, speed, 1, true) < STEAM_MIN_EVENT_SECONDS) {
        combat.time = maxSeconds;
        return winRateOnly ? "timeout" : finish("timeout", "timeout_haste_runaway", combat, { timeoutDiagnosis: "haste_runaway" });
      }
      combat.nextRegenTick = Math.max(combat.time, lastRegenTick + REGEN_TICK_SECONDS / speed);
      combat.nextStatusTick = Math.max(combat.time, lastStatusTick + STATUS_TICK_SECONDS / speed);
    }
    const pendingEffectIndex = nextPendingEffectIndex(combat.pendingEffects);
    const nextPendingEffect = pendingEffectIndex < 0 ? Infinity : combat.pendingEffects[pendingEffectIndex].time;
    while (seppukuTimes[seppukuIndex] <= combat.time) seppukuIndex += 1;
    const nextSeppukuCheck = seppukuTimes[seppukuIndex] ?? Infinity;
    const nextSpeedChange = speedupActive ? battleSpeedupEnd : Infinity;
    const nextTime = Math.min(
      combat.nextPlayerAttack,
      combat.nextEnemyAttack,
      nextPendingEffect,
      combat.nextRegenTick,
      combat.nextStatusTick,
      nextSeppukuCheck,
      nextSpeedChange,
      maxSeconds,
    );
    combat.time = nextTime;

    if (combat.time >= maxSeconds) break;
    if (seppukuRules.length > 0 && shouldTriggerSeppuku(combat, seppukuRules)) return finishSeppuku(combat);
    if (combat.time === nextSpeedChange) continue;

    if (isDue(nextPendingEffect, combat.time)) {
      const beforeEffect = traceSnapshot(combat);
      const action = processPendingEffect(fightRng, combat, pendingEffectIndex);
      recordTraceDelta(combat, "pending_effect", beforeEffect, {
        attackerSide: action.attackerSide,
        defenderSide: action.defenderSide,
        action,
      });
    } else if (isDue(combat.nextPlayerAttack, combat.time) && combat.nextPlayerAttack <= combat.nextEnemyAttack + TIME_EPSILON) {
      const beforeAttack = traceSnapshot(combat);
      delete combat.playerStatuses.BananaSlip;
      const action = performAttack({ rng: fightRng, combat, attackerSide: "player", defenderSide: "enemy" });
      recordTraceDelta(combat, "attack", beforeAttack, { attackerSide: "player", defenderSide: "enemy", action });
      if (steam) {
        lastPlayerAttack = combat.time;
        playerAttacked = true;
      } else {
        combat.nextPlayerAttack += attackDelay(combat.player, combat.playerStatuses, combat.assumptions.combatSpeedMultiplier);
      }
    } else if (isDue(combat.nextEnemyAttack, combat.time)) {
      const beforeAttack = traceSnapshot(combat);
      delete combat.enemyStatuses.BananaSlip;
      const action = performAttack({ rng: fightRng, combat, attackerSide: "enemy", defenderSide: "player" });
      recordTraceDelta(combat, "attack", beforeAttack, { attackerSide: "enemy", defenderSide: "player", action });
      if (steam) lastEnemyAttack = combat.time;
      else combat.nextEnemyAttack += attackDelay(combat.enemy, combat.enemyStatuses, combat.assumptions.combatSpeedMultiplier);
    } else if (isDue(combat.nextRegenTick, combat.time)) {
      const beforeTick = traceSnapshot(combat);
      applyRegenerationTick(combat, fightRng);
      recordTraceDelta(combat, "tick", beforeTick, { tickType: "regen", deltaSeconds: 1 });
      if (steam) lastRegenTick = combat.time;
      else combat.nextRegenTick += regenTickDelay;
    } else if (isDue(combat.nextStatusTick, combat.time)) {
      const beforeTick = traceSnapshot(combat);
      applyStatusTick(combat, fightRng);
      recordTraceDelta(combat, "tick", beforeTick, { tickType: "status", deltaSeconds: 1 });
      if (steam) lastStatusTick = combat.time;
      else combat.nextStatusTick += statusTickDelay;
    } else if (nextSeppukuCheck !== combat.time) {
      break;
    }
  }

  if (combat.enemyHp <= 0) return finish("player", "enemy_hp_zero", combat);
  if (combat.playerHp <= 0) return finish("enemy", "player_hp_zero", combat);
  if (winRateOnly) return "timeout";
  const timeoutDiagnosis = diagnoseTimeout(combat);
  return finish("timeout", `timeout_${timeoutDiagnosis}`, combat, { timeoutDiagnosis });
}

function countFightEvent(combat) {
  if (++combat.eventCount > MAX_FIGHT_EVENTS) {
    throw new Error(`A fight exceeded ${MAX_FIGHT_EVENTS.toLocaleString("en-US")} combat events. Check the imported attack speed and multistrike stats.`);
  }
}

function isDue(scheduledTime, currentTime) {
  return scheduledTime <= currentTime + TIME_EPSILON;
}

function nextPendingEffectIndex(effects) {
  if (effects.length === 0) return -1;
  let index = 0;
  for (let i = 1; i < effects.length; i += 1) {
    if (effects[i].time < effects[index].time) index = i;
  }
  return index;
}

function processPendingEffect(rng, combat, index) {
  const [effect] = combat.pendingEffects.splice(index, 1);
  if (effect.type === "counter") return performCounterEffect({ rng, combat, effect });
  return { type: effect.type ?? "unknown", skipped: true, reason: "unknown_pending_effect" };
}

function normalizeCombatant(input = {}, assumptions) {
  const combatant = {
    id: input.id ?? input.sketchId ?? input.targetId ?? null,
    name: input.name ?? null,
    stats: { ...input },
    immunities: new Set(Array.isArray(input.immunities) ? input.immunities : []),
    vulnerability: Array.isArray(input.vulnerability) ? input.vulnerability : null,
    vulnerabilityEffects: normalizeVulnerabilityEffects(input.vulnerabilityEffects),
  };
  const statuses = assumptions.steam ? STEAM_ON_HIT_STATUSES : LEGACY_ON_HIT_STATUSES;
  combatant.onHitStatuses = statuses.map(status => ({
    status, chance: applicationChance(combatant, STATUS_TO_STAT[status], assumptions.exportedEnemyStatusChanceScale),
  })).filter(effect => effect.chance > 0);
  combatant.onHitBuffs = ON_HIT_SELF_BUFFS.map(([status, statName]) => ({
    status, chance: applicationChance(combatant, statName, assumptions.exportedEnemyBuffChanceScale),
  })).filter(effect => effect.chance > 0);
  return combatant;
}

function normalizeCombatAssumptions(input = {}) {
  const steam = input.steam ?? null;
  const speedupMultiplier = positiveFiniteNumber(input.battleSpeedup?.multiplier, 1);
  const remainingSeconds = positiveFiniteNumber(input.battleSpeedup?.remainingSeconds, 0);
  return {
    exportedEnemyStatusChanceScale: toFiniteNumber(
      input.exportedEnemyStatusChanceScale,
      steam ? 1 : DEFAULT_COMBAT_ASSUMPTIONS.exportedEnemyStatusChanceScale,
    ),
    exportedEnemyBuffChanceScale: toFiniteNumber(
      input.exportedEnemyBuffChanceScale,
      steam ? 1 : DEFAULT_COMBAT_ASSUMPTIONS.exportedEnemyBuffChanceScale,
    ),
    dotScale: toFiniteNumber(input.dotScale, DEFAULT_COMBAT_ASSUMPTIONS.dotScale),
    combatSpeedMultiplier: positiveFiniteNumber(
      input.combatSpeedMultiplier,
      DEFAULT_COMBAT_ASSUMPTIONS.combatSpeedMultiplier,
    ),
    battleSpeedup: steam && remainingSeconds > 0 ? { multiplier: speedupMultiplier, remainingSeconds } : null,
    flowStateActive: input.flowStateActive === true,
    flowStateLevel: Math.max(0, toFiniteNumber(input.flowStateLevel, DEFAULT_COMBAT_ASSUMPTIONS.flowStateLevel)),
    flowStateKnownTargetIds: normalizeStringSet(input.flowStateKnownTargetIds),
    inspirationCapBonus: Math.max(0, toFiniteNumber(input.inspirationCapBonus, 0)),
    steam,
  };
}

function finishSeppuku(combat) {
  const before = traceSnapshot(combat);
  if (combat.damageBreakdown) addBreakdown(combat.damageBreakdown.player, "self", combat.playerHp);
  combat.playerHp = 0;
  recordTraceDelta(combat, "seppuku", before);
  return finish("enemy", "seppuku", combat);
}

function combatSpeedAtTime({ combatSpeedMultiplier, battleSpeedup }, time) {
  return battleSpeedup && time < battleSpeedup.remainingSeconds
    ? positiveFiniteNumber(combatSpeedMultiplier * battleSpeedup.multiplier, combatSpeedMultiplier)
    : combatSpeedMultiplier;
}

function flowStateFirstAttackDelayMultiplier(enemy, assumptions) {
  if (assumptions?.flowStateActive !== true) return 1;
  const level = toFiniteNumber(assumptions.flowStateLevel, 0);
  if (level <= 0) return 1;
  const enemyId = enemy?.id;
  if (!enemyId || !assumptions.flowStateKnownTargetIds?.has(enemyId)) return 1;
  return clamp(1 - level * 0.01, 0.1, 1);
}

function normalizeStringSet(value) {
  if (value instanceof Set) return new Set([...value].map(normalizeString).filter(Boolean));
  if (Array.isArray(value)) return new Set(value.map(normalizeString).filter(Boolean));
  return new Set();
}

function normalizeString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function finish(winner, reason, combat, extra = {}) {
  if (combat.winRateOnly) return winner;
  const defeated = winner === "player" ? "enemy" : winner === "enemy" ? "player" : null;
  const lethalEvent = defeated ? combat[defeated + "LethalEvent"] ?? null : null;
  const deathCause = reason === "seppuku" ? "seppuku" : defeated ? deathCauseForSource(lethalEvent?.source) : null;
  const dominantDamageCause = defeated ? inferDeathCause(combat.damageBreakdown[defeated]) : null;
  const result = {
    winner,
    reason,
    seconds: combat.time,
    playerHp: Math.max(0, combat.playerHp),
    enemyHp: Math.max(0, combat.enemyHp),
    playerStatuses: { ...combat.playerStatuses },
    damageBreakdown: cloneBreakdowns(combat.damageBreakdown),
    healingBreakdown: cloneBreakdowns(combat.healingBreakdown),
    deathCause, lethalEvent, dominantDamageCause,
    ...extra,
  };
  const enemyMaxHp = Math.max(0, combatantMaxHp(combat.enemy)) || 1;
  if (winner === "player") {
    result.victoryCause = classifyVictoryCause(combat);
    result.overkillRatio = Math.max(0, -combat.enemyHp) / enemyMaxHp;
  } else result.enemyHpShare = Math.min(1, result.enemyHp / enemyMaxHp);
  if (combat.trace) {
    recordTrace(combat, "finish", { winner, reason, deathCause });
    result.trace = combat.trace.events;
    if (combat.trace.hp) result.hpTrace = combat.trace.hp;
  }
  return result;
}

function applyRegenerationTick(combat, rng) {
  applyRegenerationWithFreeze(combat, "player", stat(combat.player, "regen"), 1, rng);
  applyRegenerationWithFreeze(combat, "enemy", stat(combat.enemy, "regen"), 1, rng);
}

function applyStatusTick(combat, rng) {
  if (!combat.assumptions.steam
      && Object.keys(combat.playerStatuses).length === 0
      && Object.keys(combat.enemyStatuses).length === 0) return;

  if (combat.assumptions.steam && combat.playerHp > 0 && combat.enemyHp > 0) {
    const originalStatuses = COMBAT_SIDES.some((side) => stat(combat[side], "diseaseSpreadChance") > 0)
      ? { player: { ...combat.playerStatuses }, enemy: { ...combat.enemyStatuses } }
      : null;
    for (const side of COMBAT_SIDES) {
      applySteamStatusTransitions(combat[side], sideStatuses(combat, side), rng);
      if (!originalStatuses) continue;
      spreadSteamDiseases({
        combat,
        sourceSide: side,
        originalStatuses: originalStatuses[side],
        rng,
        blockLeap: ({ defenderSide, status, stacks }) => blockStatusWithLeap({ combat, rng, defenderSide, status, stacks }),
        onMechanic: (mechanic) => recordMechanic(combat, mechanic),
      });
    }
  }
  for (const tick of STATUS_TICKS) {
    for (const side of COMBAT_SIDES) tick(combat, side, rng);
  }
}

function applyRegenerationWithFreeze(combat, side, healing, deltaSeconds, rng) {
  const statuses = sideStatuses(combat, side);
  const freeze = statuses.Freeze ?? 0;

  if (healing > 0) {
    const healingWithoutFreeze = !combat.winRateOnly && side === "enemy" && freeze > 0
      ? clamp(combatantMaxHp(combat.enemy) - combat.enemyHp, 0, healing)
      : 0;
    if (freeze > 100) {
      combat.enemyHealingPreventedByFreeze += healingWithoutFreeze;
      const beforeHp = sideHp(combat, side);
      const convertedDamage = healing * (freeze / 100 - 1);
      const dealtDamage = applyDamageToSide(combat, side, convertedDamage, rng, "status", {
        tags: ["regen", "Freeze"],
      });
      if (dealtDamage > 0) {
        recordMechanic(combat, {
          type: "regen",
          side,
          deltaSeconds,
          requestedHealing: healing,
          freeze,
          convertedDamage,
          dealtDamage,
          beforeHp,
          afterHp: sideHp(combat, side),
        });
      }
      return;
    }
    const healingTrace = healSide(combat, side, healing * Math.max(0, 1 - freeze / 100), "regen");
    if (!combat.winRateOnly) {
      combat.enemyHealingPreventedByFreeze += Math.max(0, healingWithoutFreeze - healingTrace.appliedHealing);
    }
    if (healingTrace.appliedHealing > 0) {
      recordMechanic(combat, {
        type: "regen",
        side,
        deltaSeconds,
        requestedHealing: healing,
        freeze,
        ...healingTrace,
      });
    }
    return;
  }

  if (freeze > 0) {
    const beforeHp = sideHp(combat, side);
    const freezeDamage = freeze * deltaSeconds * combat.assumptions.dotScale;
    const dealtDamage = applyDamageToSide(combat, side, freezeDamage, rng, "status", {
      tags: ["periodic", "Freeze"],
    });
    if (dealtDamage > 0) {
      recordMechanic(combat, {
        type: "freeze_tick",
        side,
        deltaSeconds,
        freeze,
        damage: freezeDamage,
        dealtDamage,
        beforeHp,
        afterHp: sideHp(combat, side),
      });
    }
  }
}

function opposingSide(side) {
  return side === "player" ? "enemy" : "player";
}

function sideStatuses(combat, side) {
  return side === "player" ? combat.playerStatuses : combat.enemyStatuses;
}

function sideHp(combat, side) {
  return side === "player" ? combat.playerHp : combat.enemyHp;
}

function applyBurnTick(combat, side, rng) {
  const target = combat[side];
  const source = combat[opposingSide(side)];
  const statuses = sideStatuses(combat, side);
  const stacks = statuses.Burn ?? 0;
  if (stacks <= 0 || sideHp(combat, side) <= 0) return;
  const multiplier = combat.assumptions.steam && side === "player"
    ? 1 : vulnerabilityMultiplier(target, "burnChance", "burnDamage");
  const damage = (statuses.BurnDamage ?? stacks * stat(source, "burnDamage", 1))
    * multiplier;
  applyPeriodicDamage(combat, side, damage, "Burn", rng);
}

function applyPlagueTick(combat, side, rng) {
  const stacks = sideStatuses(combat, side).Plague ?? 0;
  if (stacks <= 0 || sideHp(combat, side) <= 0) return;
  applyPeriodicDamage(combat, side, stacks, "Plague", rng);
  growStatusOverTime(combat, side, "Plague", stacks * 10, rng);
}

function applyPoisonTick(combat, side, rng) {
  const stacks = sideStatuses(combat, side).Poison ?? 0;
  if (stacks <= 0 || sideHp(combat, side) <= 0) return;
  const target = combat[side];
  const multiplier = combat.assumptions.steam && side === "player"
    ? 1 : vulnerabilityMultiplier(target, "poisonChance", "poisonDamage");
  const damage = combatantMaxHp(target) * 0.001 * stacks * multiplier;
  applyPeriodicDamage(combat, side, damage, "Poison", rng);
}

function applyBlackFlameTick(combat, side, rng) {
  const stacks = sideStatuses(combat, side).BlackFlame ?? 0;
  const hp = sideHp(combat, side);
  if (stacks <= 0 || hp <= 0) return;
  const multiplier = combat.assumptions.steam && side === "player"
    ? 1 : vulnerabilityMultiplier(combat[side], "blackFlameChance", "blackFlameDamage");
  const damage = hp * 0.01 * stacks * multiplier;
  applyPeriodicDamage(combat, side, damage, "BlackFlame", rng);
}

function applyBalloonTick(combat, side) {
  const statuses = sideStatuses(combat, side);
  const before = statuses.Balloon ?? 0;
  const growth = Math.ceil(before * 0.25 * isolationMultiplier(combat[side]));
  if (growth <= 0) return;
  addStatus(statuses, "Balloon", growth);
  recordMechanic(combat, {
    type: "status_growth",
    side,
    status: "Balloon",
    deltaSeconds: 1,
    before,
    growth,
    after: statuses.Balloon ?? 0,
    chance: null,
  });
}

function applyIrradiateTick(combat, side, rng) {
  const stacks = sideStatuses(combat, side).Irradiate ?? 0;
  if (stacks <= 0 || sideHp(combat, side) <= 0) return;
  const target = combat[side];
  const damage = (!combat.assumptions.steam || side === "enemy") && target.vulnerability?.[0] === "irradiateChance"
    ? stacks * vulnerabilityMultiplier(target, "irradiateChance", "irradiateDamage")
    : Math.sqrt(stacks);
  applyPeriodicDamage(combat, side, damage, "Irradiate", rng);
  growStatusOverTime(combat, side, "Irradiate", stacks * 15, rng);
}

function applyPeriodicDamage(combat, side, damage, status, rng) {
  applyDamageToSide(combat, side, damage * combat.assumptions.dotScale, rng, "status", {
    tags: ["periodic", status],
  });
}

function growStatusOverTime(combat, side, status, chance, rng) {
  const statuses = sideStatuses(combat, side);
  const effectiveChance = chance * isolationMultiplier(combat[side]);
  const before = statuses[status] ?? 0;
  const stacks = rollStacks(rng, effectiveChance, `tick.${status}.growth`);
  if (stacks > 0) {
    addStatus(statuses, status, stacks);
    recordMechanic(combat, {
      type: "status_growth",
      side,
      status,
      deltaSeconds: 1,
      before,
      growth: stacks,
      after: statuses[status] ?? 0,
      chance: effectiveChance,
    });
  }
}

function isolationMultiplier(combatant) {
  return Math.max(0, 1 - stat(combatant, "isolation") / 100);
}

function applyEnergyWaveTick(combat, side, rng) {
  const defenderSide = opposingSide(side);
  const source = combat[side];
  const target = combat[defenderSide];
  const statuses = sideStatuses(combat, side);
  const stacks = statuses.EnergyWave ?? 0;
  const steam = Boolean(combat.assumptions.steam);
  if (stacks <= 0 || sideHp(combat, side) <= 0 || (!steam && sideHp(combat, defenderSide) <= 0)) return;

  const consumed = Math.min(stacks, Math.max(1, Math.floor(stacks * 0.1)));
  const inspiration = statuses.Inspiration ?? 0;
  const multiplier = steam && side === "enemy" ? 1 : vulnerabilityMultiplier(target, "energyWaveChance", "energyWaveDamage");
  const damage = stat(source, "attack") * consumed * (1 + inspiration / 100) * multiplier;
  const blockedByImmunity = target.immunities.has("energyWaveChance");
  const dealtDamage = blockedByImmunity ? 0 : applyDamageToSide(combat, defenderSide, damage, rng, "energyWave");
  statuses.EnergyWave -= consumed;
  if (statuses.EnergyWave <= 0) delete statuses.EnergyWave;
  recordMechanic(combat, {
    type: "energy_wave_tick",
    attackerSide: side,
    defenderSide,
    deltaSeconds: 1,
    stacksBefore: stacks,
    consumed,
    stacksAfter: statuses.EnergyWave ?? 0,
    inspiration,
    vulnerabilityMultiplier: multiplier,
    damage,
    dealtDamage,
    blockedByImmunity,
  });
}

function applyInspirationTick(combat, side, rng) {
  const combatant = combat[side];
  const steam = Boolean(combat.assumptions.steam);
  if (!steam && sideHp(combat, side) <= 0) return;

  const rawChance = applicationChance(
    combatant,
    "inspirationChance",
    combat.assumptions.exportedEnemyBuffChanceScale,
  );
  if (rawChance <= 0) return;

  const roll = steam ? rollSteamStacks : rollStacks;
  const stacks = roll(rng, rawChance, `tick.${side}.Inspiration.apply`);
  if (stacks <= 0) return;

  const buff = applyCombatBuff({
    combat,
    rng,
    status: "Inspiration",
    stacks,
    intendedSide: side,
    capBonus: combat.assumptions.inspirationCapBonus,
  });
  if (!buff) return;
  recordMechanic(combat, {
    type: "self_buff_tick",
    side: buff.side,
    status: "Inspiration",
    chance: rawChance,
    stacks,
    before: buff.before,
    after: buff.after,
  });
}

function performAttack({ rng, combat, attackerSide, defenderSide, counterEffect = null }) {
  const attacker = combat[attackerSide];
  const attackerStatuses = sideStatuses(combat, attackerSide);
  const steam = Boolean(combat.assumptions.steam);
  // Some conditions are read from the turn-start status object, even after Remedy.
  const initialStatuses = {
    Hinder: attackerStatuses.Hinder,
    BananaPeel: attackerStatuses.BananaPeel,
    Hypnotize: attackerStatuses.Hypnotize,
    HotPotato: attackerStatuses.HotPotato,
    Bleed: attackerStatuses.Bleed,
    Curse: attackerStatuses.Curse,
  };
  let targetSide = defenderSide;
  let target = combat[targetSide];
  let targetStatuses = sideStatuses(combat, targetSide);
  const initialDefenderHp = sideHp(combat, defenderSide);

  const remedyTrace = applyRemedy(rng, attacker, attackerStatuses);
  if (remedyTrace) {
    recordMechanic(combat, { ...remedyTrace, side: attackerSide });
    if (steam) {
      const removedStacks = Object.values(remedyTrace.removed).reduce((sum, removed) => sum + removed, 0);
      const stacks = rollSteamBuffConversion(rng, removedStacks, 0.02, "self.Remedy.inspiration");
      if (stacks > 0) applyCombatBuff({ combat, rng, status: "Inspiration", stacks, intendedSide: attackerSide });
    }
  }
  if (steam && shouldSkipForParalysis(rng, attackerStatuses)) {
    return { type: "skip_turn", reason: "paralysis", damage: 0 };
  }
  const skip = shouldSkipTurn(rng, attacker, attackerStatuses, steam, initialStatuses);
  if (skip.skipped) return { type: "skip_turn", damage: 0 };

  const hypnotize = resolveHypnotize(rng, attackerStatuses, steam ? attackerStatuses : initialStatuses);
  if (hypnotize.redirected) {
    targetSide = attackerSide;
    target = attacker;
    targetStatuses = attackerStatuses;
    recordMechanic(combat, {
      type: "hypnotize",
      attackerSide,
      originalDefenderSide: defenderSide,
      redirectedTargetSide: targetSide,
    });
  }

  const hitCount = rollMultistrikeHitCount(rng, stat(attacker, "multiStrikeChance"), `${attackerSide}.multiStrike`);
  let hotPotatoPassStacks = applyHotPotatoBeforeAttack({ rng, combat, attackerSide, initialStacks: initialStatuses.HotPotato ?? 0 });
  if (sideHp(combat, attackerSide) <= 0) {
    return { type: "self_status", damage: 0, hitCount };
  }

  const surrealChance = stat(attacker, "surrealism");
  let totalDamage = 0;
  let totalRequestedDamage = 0;
  let originalDefenderDamage = 0;
  let landedHits = 0;
  let dodgedHits = 0;
  let parriedHits = 0;
  let turnCounterChance = 0;
  for (let hit = 0; hit < hitCount; hit += 1) {
    countFightEvent(combat);
    const targetHp = sideHp(combat, targetSide);
    if (targetHp <= 0 || sideHp(combat, attackerSide) <= 0) break;
    const targetHpBeforeHit = targetHp;
    const isSurreal = (!steam || surrealChance > 0)
      && rollPercent(rng, surrealChance, `${attackerSide}.surrealism`) && !target.immunities.has("surrealism");

    const offenseTrace = combat.trace && {
      type: "offense",
      attackerSide,
      defenderSide: targetSide,
      isSelfAttack: targetSide === attackerSide,
      ...(counterEffect && { isCounter: true }),
    };
    const stages = combat.trace ? [] : null;
    const surrealBypass = combat.steamHitRules && isSurreal ? { count: 0 } : null;
    let damage = baseAttackDamage(rng, attacker, attackerStatuses, offenseTrace, counterEffect?.amount, stages);
    // Aggregate reports only need to know whether Execute contributed damage.
    const mitigationCapture = !combat.winRateOnly && attackerSide === "player" && targetSide === "enemy" ? {} : null;
    damage = applyOffensiveMultipliers(
      rng,
      damage,
      attacker,
      target,
      targetHp,
      combatantMaxHp(target),
      offenseTrace,
      steam ? sideHp(combat, attackerSide) : null,
      mitigationCapture,
      stages,
      isSurreal,
      surrealBypass,
      combat.steamHitRules,
    );
    recordMechanic(combat, offenseTrace);
    if (surrealBypass) {
      damage = applySurrealismBonus({ rng, combat, attackerSide, defenderSide: targetSide, damage, bypassed: surrealBypass.count, stages });
    }

    const evasion = resolveEvasion({ rng, combat, attackerSide, defenderSide: targetSide, damage, isSurreal, stages });
    if (evasion.type === "dodge") {
      dodgedHits += 1;
      if (combat.assumptions.steam?.legacyMissedSelfBuffs !== true) {
        applySelfBuffs({ rng, combat, attackerSide, attacker });
      }
      continue;
    }
    if (evasion.type === "parry") {
      parriedHits += 1;
      if (combat.assumptions.steam?.legacyMissedSelfBuffs !== true) {
        applySelfBuffs({ rng, combat, attackerSide, attacker });
      }
      continue;
    }
    damage = evasion.damage;

    if (mitigationCapture?.executeMultiplier) {
      mitigationCapture.damageWithoutExecute = damage / mitigationCapture.executeMultiplier;
    }
    damage = applyDefensiveMitigation(rng, damage, attacker, target, targetStatuses, isSurreal, {
      combat,
      attackerSide,
      defenderSide: targetSide,
      capture: mitigationCapture,
      stages,
    });
    const paralysisMultiplier = combat.assumptions.steam && targetStatuses.ParalysisExposed > 0 ? 2 : 1;
    const beforeParalysis = damage;
    damage = applyParalysisExposure(combat, targetSide, damage);
    if (paralysisMultiplier > 1) recordHitStage(stages, "paralysisExposure", beforeParalysis, damage);

    let electrocuteTrace = null;
    let electrocuteDamage = 0;
    const electrocute = targetStatuses.Electrocute ?? 0;
    if (electrocute > 0) {
      const beforeElectrocute = damage;
      const roll = rng("status.Electrocute.damage");
      const addedDamage = damage * (electrocute / 100) * roll;
      electrocuteDamage = addedDamage;
      electrocuteTrace = {
        type: "electrocute",
        attackerSide,
        defenderSide: targetSide,
        stacks: electrocute,
        roll,
        before: beforeElectrocute,
        addedDamage,
        after: beforeElectrocute + addedDamage,
      };
      recordMechanic(combat, electrocuteTrace);
    }

    const directModifierCapture = combat.trace ? {} : null;
    const brittleMultiplier = combat.steamHitRules ? paralysisMultiplier : 1;
    const frailtyMultiplier = combat.steamHitRules ? vulnerabilityMultiplier(target, "frailtyChance", "frailtyDamage") : 1;
    damage = applyDirectStatusDamageModifiers(damage, targetStatuses, {
      combat,
      attackerSide,
      defenderSide: targetSide,
      frailtyMultiplier,
      brittleMultiplier,
      capture: directModifierCapture,
      stages,
    });

    const requestedDamage = damage + electrocuteDamage;
    if (electrocuteDamage > 0) recordHitStage(stages, "electrocute", damage, requestedDamage);
    let hitDetail;
    if (combat.trace) {
      const tags = directDamageTags(offenseTrace, directModifierCapture.trace, electrocuteTrace);
      if (counterEffect) tags.push("counter");
      hitDetail = { attackerSide, defenderSide: targetSide, tags, stages };
    }
    const appliedDamage = applyDamageToSide(combat, targetSide, requestedDamage, rng, counterEffect ? "reflect" : "direct", hitDetail);
    if (mitigationCapture?.damageWithoutExecute != null && appliedDamage > 0) {
      const baseline = mitigationCapture.damageWithoutExecute * paralysisMultiplier;
      const baselineElectrocute = electrocuteTrace ? baseline * (electrocute / 100) * electrocuteTrace.roll : 0;
      const baselineDirect = applyDirectStatusDamageModifiers(baseline, targetStatuses, {
        frailtyMultiplier, brittleMultiplier,
      });
      const baselineDamage = Math.min(targetHpBeforeHit, baselineDirect + baselineElectrocute);
      if (appliedDamage - baselineDamage > Number.EPSILON * appliedDamage * 8) {
        combat.executeContributedDamage = true;
      }
    }
    totalDamage += appliedDamage;
    totalRequestedDamage += requestedDamage;
    if (targetSide === defenderSide) originalDefenderDamage += appliedDamage;

    const chance = rollCounterChance({ rng, combat, attackerSide, defenderSide: targetSide, isSurreal });
    if (chance > 0) turnCounterChance = chance;

    landedHits += 1;
    applyStatuses(rng, attacker, target, targetStatuses, combat.assumptions, {
      isSurreal,
      combat,
      defenderSide: targetSide,
    });
    if (hotPotatoPassStacks > 0 && (!steam || !hypnotize.redirected)) {
      const targetBefore = targetStatuses.HotPotato ?? 0;
      addStatus(targetStatuses, "HotPotato", hotPotatoPassStacks);
      recordMechanic(combat, {
        type: "hot_potato_pass",
        fromSide: attackerSide,
        toSide: targetSide,
        stacks: hotPotatoPassStacks,
        targetBefore,
        targetAfter: targetStatuses.HotPotato ?? 0,
      });
      hotPotatoPassStacks = 0;
    }
    applyBalloonPop({ rng, combat, attacker, defender: target, defenderSide: targetSide });
    growBrittleAfterHit({ combat, defenderSide: targetSide, defenderHpBeforeHit: targetHpBeforeHit });
    applyThorns({ rng, combat, attackerSide, defenderSide: targetSide });
    applySelfBuffs({ rng, combat, attackerSide, attacker });
  }

  if (landedHits > 0) {
    applyExacerbate(rng, attacker, target, targetStatuses, combat.assumptions, {
      combat,
      attackerSide,
      defenderSide: targetSide,
    });
  }
  if (landedHits > 0 || combat.assumptions.steam?.legacyMissedSelfBuffs !== true) {
    applyResonance(rng, attacker, attackerStatuses, {
      combat,
      side: attackerSide,
    });
  }
  if (landedHits > 0) {
    applyPurge(rng, attacker, target, targetStatuses, {
      combat,
      attackerSide,
      defenderSide: targetSide,
    });
  }

  if (steam) originalDefenderDamage = initialDefenderHp - sideHp(combat, defenderSide);
  const bleedStacks = initialStatuses.Bleed ?? 0;
  if (bleedStacks > 0 && originalDefenderDamage > 0 && (!steam || sideHp(combat, attackerSide) > 0)) {
    const multiplier = vulnerabilityMultiplier(attacker, "bleedChance", "bleedRecoil");
    applyDamageToSide(combat, attackerSide, originalDefenderDamage * bleedStacks * 0.01 * multiplier, rng, "status", {
      tags: ["recoil", "Bleed"],
    });
  }

  const curseStacks = initialStatuses.Curse ?? 0;
  if (curseStacks > 0 && (!steam || sideHp(combat, attackerSide) > 0)) {
    const reflectedDamage = stat(combat[defenderSide], "attack") * (curseStacks / 100);
    if (reflectedDamage > 0) {
      const appliedCurseDamage = applyDamageToSide(combat, attackerSide, reflectedDamage, rng, "status", {
        tags: ["Curse", "reflection"],
      });
      recordMechanic(combat, {
        type: "curse_reflection",
        side: attackerSide,
        defenderSide,
        stacks: curseStacks,
        defenderAttack: roundTraceNumber(stat(combat[defenderSide], "attack")),
        damage: roundTraceNumber(reflectedDamage),
        dealtDamage: roundTraceNumber(appliedCurseDamage),
      });
    }
  }

  const lifesteal = stat(attacker, "lifesteal");
  if (lifesteal > 0 && originalDefenderDamage > 0 && sideHp(combat, attackerSide) > 0
    && !target.immunities.has("lifesteal")) {
    const requestedHealing = originalDefenderDamage * (lifesteal / 100);
    const healingTrace = healSide(combat, attackerSide, requestedHealing, "lifesteal");
    recordMechanic(combat, {
      type: "lifesteal",
      side: attackerSide,
      outgoingDamage: originalDefenderDamage,
      percent: lifesteal,
      requestedHealing,
      ...healingTrace,
    });
  }

  if (turnCounterChance > 0 && !counterEffect) {
    scheduleCounter({ combat, attackerSide, defenderSide, chance: turnCounterChance });
  }

  return {
    type: landedHits > 0 ? totalDamage > 0 ? "hit" : "blocked_or_absorbed" : "missed",
    hitCount,
    landedHits,
    dodgedHits,
    parriedHits,
    totalDamage,
    targetSide,
    isHypnotized: hypnotize.redirected,
    ...(counterEffect && { totalRequestedDamage }),
  };
}

function recordHitStage(stages, modifier, before, after) {
  if (stages) stages.push({ modifier, before, after, delta: after - before });
}

function baseAttackDamage(rng, attacker, attackerStatuses, trace, baseDamage = null, stages) {
  let damage = baseDamage == null || !Number.isFinite(Number(baseDamage))
    ? stat(attacker, "attack")
    : Number(baseDamage);
  const baseAttack = damage;
  if (trace) trace.baseAttack = roundTraceNumber(baseAttack);

  const inspiration = attackerStatuses.Inspiration ?? 0;
  if (inspiration > 0) {
    const before = damage;
    damage *= 1 + inspiration / 100;
    recordHitStage(stages, "inspiration", before, damage);
    if (trace) {
      trace.inspiration = {
        stacks: roundTraceNumber(inspiration),
        before: roundTraceNumber(before),
        after: roundTraceNumber(damage),
      };
    }
  }

  const rollMin = stat(attacker, "minDamage", 75) / 100;
  const rollMax = stat(attacker, "maxDamage", 125) / 100;
  const beforeRoll = damage;
  const damageRoll = randomBetween(rng, rollMin, rollMax, "hit.damageRoll");
  damage *= damageRoll;
  recordHitStage(stages, "damageRoll", beforeRoll, damage);
  if (trace) {
    trace.damageRoll = {
      min: roundTraceNumber(rollMin),
      max: roundTraceNumber(rollMax),
      result: roundTraceNumber(damageRoll),
      before: roundTraceNumber(beforeRoll),
      after: roundTraceNumber(damage),
    };
  }
  return damage;
}

function applyOffensiveMultipliers(rng, damage, attacker, defender, defenderHp, defenderMaxHp, trace, steamAttackerHp, capture, stages, isSurreal = false, surrealBypass = null, halveGlancedCrits = false) {
  let result = damage;
  const hpRatio = defenderMaxHp <= 0 ? 1 : defenderHp / defenderMaxHp;
  const execute = stat(attacker, "execute");
  if (hpRatio <= 0.3 && execute > 100 && !defender.immunities.has("execute")) {
    const before = result;
    result *= execute / 100;
    recordHitStage(stages, "execute", before, result);
    if (capture) capture.executeMultiplier = execute / 100;
    if (trace) {
      trace.execute = {
        triggered: true,
        hpRatio: roundTraceNumber(hpRatio),
        threshold: 0.3,
        multiplier: roundTraceNumber(execute / 100),
        before: roundTraceNumber(before),
        after: roundTraceNumber(result),
      };
    }
  }

  if (steamAttackerHp != null) {
    const maxHp = combatantMaxHp(attacker);
    const attackerHpRatio = maxHp <= 0 ? 1 : steamAttackerHp / maxHp;
    const berserk = stat(attacker, "berserk");
    if (attackerHpRatio <= 0.25 && berserk > 100 && !defender.immunities.has("berserk")) {
      const before = result;
      const multiplier = berserk / 100;
      result *= multiplier;
      recordHitStage(stages, "berserk", before, result);
      if (trace) {
        trace.berserk = {
          triggered: true,
          hpRatio: roundTraceNumber(attackerHpRatio),
          threshold: 0.25,
          multiplier: roundTraceNumber(multiplier),
          before: roundTraceNumber(before),
          after: roundTraceNumber(result),
        };
      }
    }
  }

  const critChance = stat(attacker, "critChance");
  const critSuccess = rollPercent(rng, critChance, "hit.crit");
  if (trace) {
    trace.crit = {
      chance: roundTraceNumber(critChance),
      success: critSuccess,
    };
  }
  if (critSuccess) {
    const glancingChance = isSurreal && !surrealBypass ? 0 : stat(defender, "glancingBlow");
    const glancingRoll = rollPercent(rng, glancingChance, "hit.glancingBlow");
    const glancingSuccess = glancingRoll && !isSurreal;
    if (glancingRoll && surrealBypass) surrealBypass.count += 1;
    if (trace) {
      trace.glancing = {
        chance: roundTraceNumber(glancingChance),
        success: glancingSuccess,
        ...(glancingRoll && isSurreal && { bypassed: true }),
      };
    }
    if (glancingSuccess && halveGlancedCrits) {
      const before = result;
      result *= 0.5;
      recordHitStage(stages, "glancingBlow", before, result);
    }
    if (!glancingSuccess) {
      const beforeCrit = result;
      const critMultiplier = (stat(attacker, "critDmg", 150) * vulnerabilityMultiplier(defender, "critDmg", "critDamage")) / 100;
      result *= critMultiplier;
      recordHitStage(stages, "crit", beforeCrit, result);
      if (trace) {
        trace.crit = {
          chance: roundTraceNumber(critChance),
          success: true,
          multiplier: roundTraceNumber(critMultiplier),
          before: roundTraceNumber(beforeCrit),
          after: roundTraceNumber(result),
        };
      }
      const goldenLuckChance = stat(attacker, "goldenLuckChance");
      const goldenLuckSuccess = rollPercent(rng, goldenLuckChance, "hit.goldenLuck");
      if (trace) {
        trace.goldenLuck = {
          chance: roundTraceNumber(goldenLuckChance),
          success: goldenLuckSuccess,
        };
      }
      if (goldenLuckSuccess) {
        const beforeGoldenLuck = result;
        const goldenLuckMultiplier = stat(attacker, "goldenLuckDamage", 150) / 100;
        result *= goldenLuckMultiplier;
        recordHitStage(stages, "goldenLuck", beforeGoldenLuck, result);
        if (trace) {
          trace.goldenLuck = {
            chance: roundTraceNumber(goldenLuckChance),
            success: true,
            multiplier: roundTraceNumber(goldenLuckMultiplier),
            before: roundTraceNumber(beforeGoldenLuck),
            after: roundTraceNumber(result),
          };
        }
      }
    } else if (trace) {
      trace.crit.applied = false;
    }
  }

  if (trace) trace.finalDamage = roundTraceNumber(result);
  return result;
}

// Steam multiplies a Surrealism hit by 1.25 for every defense it bypasses.
function applySurrealismBonus({ rng, combat, attackerSide, defenderSide, damage, bypassed, stages }) {
  const defender = combat[defenderSide];
  let count = bypassed;
  if (rollPercent(rng, stat(defender, "dodge"), "surrealism.dodge")) count += 1;
  if (rollPercent(rng, stat(defender, "parry"), "surrealism.parry")) count += 1;
  if (rollPercent(rng, stat(defender, "blockChance"), "surrealism.block") && stat(defender, "blockAmount") > 0) count += 1;
  if (stat(defender, "armor") > 0) count += 1;
  if (stat(defender, "absorb") > 0) count += 1;
  if (stat(defender, "opacity") > 0) count += 1;
  if (sideStatuses(combat, defenderSide).Leap > 0) count += 1;
  if (rollPercent(rng, stat(defender, "counter"), "surrealism.counter")
    && !combat[attackerSide].immunities.has("counter")) count += 1;
  if (count === 0) return damage;
  const result = damage * SURREALISM_BYPASS_MULTIPLIER ** count;
  recordHitStage(stages, "surrealism", damage, result);
  recordMechanic(combat, {
    type: "surrealism_bonus",
    attackerSide,
    defenderSide,
    bypassedDefenses: count,
    before: roundTraceNumber(damage),
    after: roundTraceNumber(result),
  });
  return result;
}

// Up to four more Block rolls raise the blocked amount to 1.8, 2.4, 2.8 and 3 times Block Amount.
function steamBlockMultiplier(rng, blockChance) {
  let grade = 5;
  for (let step = 4; step > 0 && rollPercent(rng, blockChance, "mitigation.blockGrade"); step -= 1) grade += step;
  return grade / 5;
}

function applyDefensiveMitigation(rng, damage, attacker, defender, defenderStatuses, isSurreal, options = {}) {
  let result = damage;
  let damageWithoutExecute = options.capture?.damageWithoutExecute;
  const trace = options.combat.trace && {
    type: "mitigation",
    attackerSide: options.attackerSide,
    defenderSide: options.defenderSide,
    incomingDamage: roundTraceNumber(damage),
    isSurreal: Boolean(isSurreal),
  };
  let changed = false;

  if (!isSurreal) {
    const blockChance = stat(defender, "blockChance");
    const blockSuccess = rollPercent(rng, blockChance, "mitigation.block");
    if (blockSuccess || blockChance > 0) {
      const before = result;
      const blockMultiplier = blockSuccess && options.combat.steamHitRules ? steamBlockMultiplier(rng, blockChance) : 1;
      const blockAmount = blockSuccess ? stat(defender, "blockAmount") * blockMultiplier : 0;
      if (blockSuccess) {
        result = Math.max(0, result - blockAmount);
        recordHitStage(options.stages, "block", before, result);
        if (damageWithoutExecute != null) damageWithoutExecute = Math.max(0, damageWithoutExecute - blockAmount);
      }
      if (trace) trace.block = {
        chance: roundTraceNumber(blockChance),
        success: blockSuccess,
        amount: roundTraceNumber(blockAmount),
        ...(blockMultiplier > 1 && { multiplier: roundTraceNumber(blockMultiplier) }),
        before: roundTraceNumber(before),
        after: roundTraceNumber(result),
      };
      changed = true;
    }
  }

  if (!isSurreal) {
    const effectiveArmorPen = defender.immunities.has("armorPen") ? 0 : stat(attacker, "armorPen");
    const effectiveArmor = Math.max(0, stat(defender, "armor") - effectiveArmorPen);
    const beforeArmor = result;
    result = Math.max(0, result - effectiveArmor);
    if (effectiveArmor > 0) recordHitStage(options.stages, "armor", beforeArmor, result);
    if (damageWithoutExecute != null) damageWithoutExecute = Math.max(0, damageWithoutExecute - effectiveArmor);
    if (trace && effectiveArmor > 0) {
      trace.armor = {
        amount: roundTraceNumber(effectiveArmor),
        before: roundTraceNumber(beforeArmor),
        after: roundTraceNumber(result),
      };
      changed = true;
    }

    const absorbPercent = clamp(stat(defender, "absorb"), 0, 100);
    const absorb = absorbPercent / 100;
    const beforeAbsorb = result;
    result *= 1 - absorb;
    if (absorbPercent > 0) recordHitStage(options.stages, "absorb", beforeAbsorb, result);
    if (damageWithoutExecute != null) damageWithoutExecute *= 1 - absorb;
    if (trace && absorbPercent > 0) {
      trace.absorb = {
        percent: roundTraceNumber(absorbPercent),
        before: roundTraceNumber(beforeAbsorb),
        after: roundTraceNumber(result),
      };
      changed = true;
    }
  }

  result = Math.max(0, result);
  if (damageWithoutExecute != null) options.capture.damageWithoutExecute = Math.max(0, damageWithoutExecute);
  if (trace && changed) {
    trace.finalDamage = roundTraceNumber(result);
    recordMechanic(options.combat, trace);
  }
  return result;
}

function applyDirectStatusDamageModifiers(damage, defenderStatuses, options = {}) {
  let result = damage;
  const trace = options.capture && {
    type: "direct_status_modifiers",
    attackerSide: options.attackerSide,
    defenderSide: options.defenderSide,
    incomingDamage: roundTraceNumber(damage),
  };
  let changed = false;

  const frailty = defenderStatuses.Frailty ?? 0;
  if (frailty > 0) {
    const before = result;
    result *= 1 + frailty / 100 * (options.frailtyMultiplier ?? 1);
    recordHitStage(options.stages, "frailty", before, result);
    if (trace) trace.frailty = {
      stacks: roundTraceNumber(frailty),
      before: roundTraceNumber(before),
      after: roundTraceNumber(result),
    };
    changed = true;
  }

  const brittle = defenderStatuses.Brittle ?? 0;
  if (brittle > 0) {
    const before = result;
    result += brittle * (options.brittleMultiplier ?? 1);
    recordHitStage(options.stages, "brittle", before, result);
    if (trace) trace.brittle = {
      stacks: roundTraceNumber(brittle),
      before: roundTraceNumber(before),
      after: roundTraceNumber(result),
    };
    changed = true;
  }

  result = Math.max(0, result);
  if (trace && changed) {
    trace.finalDamage = roundTraceNumber(result);
    options.capture.trace = trace;
    recordMechanic(options.combat, trace);
  }
  return result;
}

function applyParalysisExposure(combat, side, damage) {
  const statuses = sideStatuses(combat, side);
  if (!combat.assumptions.steam || !(statuses.ParalysisExposed > 0)) return damage;
  delete statuses.ParalysisExposed;
  recordMechanic(combat, { type: "paralysis_exposure", side, before: damage, after: damage * 2 });
  return damage * 2;
}

function resolveEvasion({ rng, combat, attackerSide, defenderSide, damage, isSurreal, stages }) {
  if (isSurreal) return { type: "hit", damage };

  const attacker = combat[attackerSide];
  const defender = combat[defenderSide];
  const steam = Boolean(combat.assumptions.steam);

  const dodgeChance = stat(defender, "dodge");
  const dodgeSuccess = rollPercent(rng, dodgeChance, "evasion.dodge");
  if (dodgeSuccess) {
    const accuracyChance = stat(attacker, "accuracy");
    const accuracySuccess = rollPercent(rng, accuracyChance, "evasion.dodgeAccuracy");
    if (!accuracySuccess || steam) {
      recordMechanic(combat, {
        type: "evasion",
        mode: "dodge",
        attackerSide,
        defenderSide,
        incomingDamage: roundTraceNumber(damage),
        dodgeChance: roundTraceNumber(dodgeChance),
        dodgeSuccess,
        accuracyChance: roundTraceNumber(accuracyChance),
        accuracySuccess,
        outcome: accuracySuccess ? "bypassed" : "dodge",
        ...(accuracySuccess && { outgoingDamage: roundTraceNumber(damage * 1.5) }),
      });
    }
    if (!accuracySuccess) return { type: "dodge" };
    if (steam) {
      recordHitStage(stages, "accuracyAgainstDodge", damage, damage * 1.5);
      damage *= 1.5;
    }
  }

  const parryChance = stat(defender, "parry");
  const parrySuccess = rollPercent(rng, parryChance, "evasion.parry");
  if (parrySuccess) {
    const accuracyChance = stat(attacker, "accuracy");
    const accuracySuccess = rollPercent(rng, accuracyChance, "evasion.parryAccuracy");
    if (accuracySuccess && !steam) return { type: "hit", damage };
    const multiplier = vulnerabilityMultiplier(attacker, "parryDmg", "parryDamage");
    const parryDamage = accuracySuccess || attacker.immunities.has("parryDmg")
      ? 0
      : damage * (stat(defender, "parryDmg") / 100) * multiplier;
    const appliedParryDamage = applyDamageToSide(combat, attackerSide, parryDamage, rng, "parry", {
      tags: ["parry"],
    });
    recordMechanic(combat, {
      type: "evasion",
      mode: "parry",
      attackerSide,
      defenderSide,
      incomingDamage: roundTraceNumber(damage),
      parryChance: roundTraceNumber(parryChance),
      parrySuccess,
      accuracyChance: roundTraceNumber(accuracyChance),
      accuracySuccess,
      parryDamage: roundTraceNumber(appliedParryDamage),
      outcome: accuracySuccess ? "bypassed" : "parry",
      ...(accuracySuccess && { outgoingDamage: roundTraceNumber(damage * 1.5) }),
    });
    if (!accuracySuccess) return { type: "parry" };
    const bypassDamage = damage * 1.5;
    recordHitStage(stages, "accuracyAgainstParry", damage, bypassDamage);
    return { type: "hit", damage: bypassDamage };
  }

  return { type: "hit", damage };
}

function rollCounterChance({ rng, combat, attackerSide, defenderSide, isSurreal }) {
  const chance = isSurreal ? 0 : stat(combat[defenderSide], "counter");
  if (combat.assumptions.steam && chance <= 0) return 0;
  return rollPercent(rng, chance, "reactive.counter") && !combat[attackerSide].immunities.has("counter") ? chance : 0;
}

function scheduleCounter({ combat, attackerSide, defenderSide, chance }) {
  const delaySeconds = COUNTER_DELAY_SECONDS / combatSpeedAtTime(combat.assumptions, combat.time);
  const scheduledTime = combat.time + delaySeconds;
  const amount = stat(combat[defenderSide], "attack");
  combat.pendingEffects.push({
    type: "counter",
    time: scheduledTime,
    counterSide: defenderSide,
    targetSide: attackerSide,
    amount,
    chance,
  });
  recordMechanic(combat, {
    type: "counter_scheduled",
    defenderSide,
    attackerSide,
    chance,
    success: true,
    delaySeconds,
    scheduledTime: roundTraceNumber(scheduledTime),
    damage: roundTraceNumber(amount),
    dealtDamage: 0,
  });
}

function applyThorns({ rng, combat, attackerSide, defenderSide }) {
  const attacker = combat[attackerSide];
  const thornsStacks = sideStatuses(combat, defenderSide).Thorns ?? 0;
  if (thornsStacks <= 0 || attacker.immunities.has("thornsChance")) return;
  const multiplier = vulnerabilityMultiplier(attacker, "thornsChance", "thornsDamage");
  const damage = thornsStacks * multiplier;
  const dealtDamage = applyDamageToSide(combat, attackerSide, damage, rng, "reflect", {
    tags: ["thorns"],
  });
  recordMechanic(combat, {
    type: "thorns",
    defenderSide,
    attackerSide,
    stacks: thornsStacks,
    vulnerabilityMultiplier: multiplier,
    damage,
    dealtDamage,
  });
  if ((!combat.assumptions.steam || thornsStacks > 1)
      && rollPercent(rng, Math.log10(thornsStacks), "reactive.thorns.debuffs")) {
    for (const status of ["Bleed", "Hinder", "Frailty", "Slow"]) {
      if (!attacker.immunities.has(STATUS_TO_STAT[status]) && !attacker.immunities.has(status)) {
        addStatus(sideStatuses(combat, attackerSide), status, 1);
      }
    }
  }
}

function performCounterEffect({ rng, combat, effect }) {
  const attackerSide = effect.counterSide;
  const defenderSide = effect.targetSide;
  const attacker = combat[attackerSide];
  const defender = combat[defenderSide];

  if (!attacker || !defender || sideHp(combat, attackerSide) <= 0 || sideHp(combat, defenderSide) <= 0) {
    recordMechanic(combat, {
      type: "counter",
      defenderSide: attackerSide,
      attackerSide: defenderSide,
      scheduledTime: roundTraceNumber(effect.time),
      skipped: true,
      reason: "dead_side",
      damage: 0,
      dealtDamage: 0,
    });
    return { type: "counter", attackerSide, defenderSide, skipped: true, reason: "dead_side", damage: 0 };
  }

  const { type, totalDamage = 0, totalRequestedDamage = 0, ...turn } = performAttack({
    rng, combat, attackerSide, defenderSide, counterEffect: effect,
  });
  let outcome = type;
  if (type === "missed") {
    if (turn.dodgedHits > 0 && turn.parriedHits === 0) outcome = "dodge";
    if (turn.parriedHits > 0 && turn.dodgedHits === 0) outcome = "parry";
  }
  const skipped = type === "skip_turn";
  recordMechanic(combat, {
    type: "counter",
    defenderSide: attackerSide,
    attackerSide: defenderSide,
    chance: effect.chance,
    success: true,
    scheduledTime: roundTraceNumber(effect.time),
    outcome,
    skipped,
    damage: roundTraceNumber(totalRequestedDamage),
    dealtDamage: roundTraceNumber(totalDamage),
  });
  return { ...turn, type: "counter", attackerSide, defenderSide, damage: totalDamage, outcome, skipped };
}

function applyHotPotatoBeforeAttack({ rng, combat, attackerSide, initialStacks: stacks }) {
  const attacker = combat[attackerSide];
  const attackerStatuses = sideStatuses(combat, attackerSide);
  if (stacks <= 0) return 0;

  const roll = rng("hotPotato.branch");
  if (roll < 0.5) {
    attackerStatuses.HotPotato = stacks + 1;
    recordHotPotatoBranch(combat, attackerSide, "add_1", stacks, attackerStatuses.HotPotato, { roll });
    return 0;
  }
  if (roll < 0.6) {
    attackerStatuses.HotPotato = stacks + 5;
    recordHotPotatoBranch(combat, attackerSide, "add_5", stacks, attackerStatuses.HotPotato, { roll });
    return 0;
  }
  if (roll < 0.65) {
    attackerStatuses.HotPotato = stacks + 10;
    recordHotPotatoBranch(combat, attackerSide, "add_10", stacks, attackerStatuses.HotPotato, { roll });
    return 0;
  }
  if (roll < 0.75) {
    attackerStatuses.HotPotato = stacks * 2;
    recordHotPotatoBranch(combat, attackerSide, "x2", stacks, attackerStatuses.HotPotato, { roll });
    return 0;
  }
  if (roll < 0.78) {
    attackerStatuses.HotPotato = stacks * 3;
    recordHotPotatoBranch(combat, attackerSide, "x3", stacks, attackerStatuses.HotPotato, { roll });
    return 0;
  }
  if (roll < 0.8) {
    attackerStatuses.HotPotato = stacks * 4;
    recordHotPotatoBranch(combat, attackerSide, "x4", stacks, attackerStatuses.HotPotato, { roll });
    return 0;
  }
  if (roll < 0.95) {
    delete attackerStatuses.HotPotato;
    const multiplier = vulnerabilityMultiplier(attacker, "hotPotatoChance", "hotPotatoDamage");
    const damage = applyDamageToSide(combat, attackerSide, stacks * multiplier, rng, "status", {
      tags: ["HotPotato"],
    });
    recordHotPotatoBranch(combat, attackerSide, "explode", stacks, 0, { roll, damage });
    return 0;
  }

  delete attackerStatuses.HotPotato;
  recordHotPotatoBranch(combat, attackerSide, "pass", stacks, 0, { roll, passStacks: stacks });
  return stacks;
}

function recordHotPotatoBranch(combat, side, branch, stacksBefore, stacksAfter, detail = {}) {
  recordMechanic(combat, {
    type: "hot_potato_branch",
    side,
    branch,
    stacksBefore,
    stacksAfter,
    ...roundMechanicNumbers(detail),
  });
}

function applyStatuses(rng, attacker, defender, defenderStatuses, assumptions = DEFAULT_COMBAT_ASSUMPTIONS, options = {}) {
  const opacityMultiplier = assumptions.steam && options.isSurreal
    ? 1
    : 1 - clamp(stat(defender, "opacity"), 0, 100) / 100;
  const applyStatus = (status, rawChance) => {
    const statName = STATUS_TO_STAT[status];
    if (rawChance <= 0 || defender.immunities.has(statName)) return;
    const vulnerability = vulnerabilityMultiplier(defender, statName, STATUS_APPLICATION_EFFECT);
    const effectiveChance = rawChance * vulnerability * opacityMultiplier;
    let stacks = rollStacks(rng, effectiveChance, `status.${status}.apply`);
    if (!options.isSurreal && stacks > 0 && defenderStatuses.Leap > 0) {
      stacks = blockStatusWithLeap({ combat: options.combat, rng, defenderSide: options.defenderSide, status, stacks });
    }
    if (stacks > 0) {
      addStatus(defenderStatuses, status, stacks);
      if (status === "Burn" && !assumptions.steam) {
        defenderStatuses.BurnDamage = (defenderStatuses.BurnDamage ?? 0) + stacks * stat(attacker, "burnDamage", 1);
      }
    }
  };
  if (assumptions.steam && opacityMultiplier <= 0) return;
  for (const { status, chance } of attacker.onHitStatuses) applyStatus(status, chance);
  if (assumptions.steam) {
    applySteamOnHitStatusSkills({
      rng,
      attacker,
      defender,
      statuses: defenderStatuses,
      applyStatus,
      onMechanic: (mechanic) => recordMechanic(options.combat, { side: options.defenderSide, ...mechanic }),
    });
    applyStatus("HotPotato", applicationChance(attacker, STATUS_TO_STAT.HotPotato, assumptions.exportedEnemyStatusChanceScale));
  }
}

function blockStatusWithLeap({ combat, rng, defenderSide, status, stacks }) {
  const statuses = sideStatuses(combat, defenderSide);
  const leapBefore = statuses.Leap ?? 0;
  const blocked = Math.min(stacks, leapBefore);
  if (blocked <= 0) return stacks;
  statuses.Leap -= blocked;
  if (statuses.Leap <= 0) delete statuses.Leap;
  recordMechanic(combat, {
    type: "leap_block",
    side: defenderSide,
    status,
    attemptedStacks: stacks,
    blockedStacks: blocked,
    appliedStacks: stacks - blocked,
    leapBefore,
    leapAfter: statuses.Leap ?? 0,
  });
  if (combat.assumptions.steam) {
    const haste = rollSteamBuffConversion(rng, blocked, 0.1, "self.Leap.haste");
    if (haste > 0) applyCombatBuff({ combat, rng, status: "Haste", stacks: haste, intendedSide: defenderSide });
  }
  return stacks - blocked;
}

function applyExacerbate(rng, attacker, defender, defenderStatuses, assumptions = DEFAULT_COMBAT_ASSUMPTIONS, options = {}) {
  const exacerbate = applicationChance(attacker, "exacerbateChance", assumptions.exportedEnemyStatusChanceScale);
  const stacks = rollStacks(rng, exacerbate, "status.Exacerbate.apply");
  if (stacks <= 0 || defender.immunities.has("exacerbateChance")) return;
  const active = Object.keys(defenderStatuses).filter((status) => HARMFUL_STATUSES.has(status) && defenderStatuses[status] >= 1);
  if (active.length === 0) return;
  const picked = active[Math.floor(rng("status.Exacerbate.pick") * active.length)];
  const before = defenderStatuses[picked] ?? 0;
  addStatus(defenderStatuses, picked, stacks);
  if (picked === "Burn" && !assumptions.steam && defenderStatuses.Burn > before) {
    defenderStatuses.BurnDamage = (defenderStatuses.BurnDamage ?? 0) + (defenderStatuses.Burn - before) * stat(attacker, "burnDamage", 1);
  }
  recordMechanic(options.combat, {
    type: "exacerbate",
    attackerSide: options.attackerSide,
    defenderSide: options.defenderSide,
    chance: exacerbate,
    stacks,
    active,
    status: picked,
    before,
    after: defenderStatuses[picked] ?? 0,
  });
}

function applyResonance(rng, attacker, attackerStatuses, options = {}) {
  const stacks = rollStacks(rng, stat(attacker, "resonanceChance"), "self.Resonance.apply");
  if (stacks <= 0) return;
  const active = Object.keys(attackerStatuses).filter((status) => SELF_BUFF_TO_STAT[status] && attackerStatuses[status] >= 1);
  if (active.length === 0) return;
  const picked = active[Math.floor(rng("self.Resonance.pick") * active.length)];
  const before = attackerStatuses[picked] ?? 0;
  applyCombatBuff({ combat: options.combat, rng, status: picked, stacks, intendedSide: options.side, allowIntercept: false });
  recordMechanic(options.combat, {
    type: "resonance",
    side: options.side,
    stacks,
    active,
    status: picked,
    before,
    after: attackerStatuses[picked] ?? 0,
  });
}

function applyPurge(rng, attacker, defender, defenderStatuses, options = {}) {
  const stacks = rollStacks(rng, stat(attacker, "purgeChance"), "status.Purge.apply");
  if (stacks <= 0 || defender.immunities.has("purgeChance")) return;
  const removed = [];
  for (let index = 0; index < stacks; index += 1) {
    const active = Object.keys(defenderStatuses)
      .filter((status) => SELF_BUFF_TO_STAT[status] && defenderStatuses[status] >= 1)
      .map((status) => ({ status, stacks: defenderStatuses[status] }));
    const total = active.reduce((sum, item) => sum + item.stacks, 0);
    if (total <= 0) break;
    let roll = rng("status.Purge.pick") * total;
    let picked = active[0].status;
    for (const item of active) {
      roll -= item.stacks;
      if (roll < 0) {
        picked = item.status;
        break;
      }
    }
    const before = defenderStatuses[picked] ?? 0;
    defenderStatuses[picked] -= 1;
    if (defenderStatuses[picked] <= 0) delete defenderStatuses[picked];
    removed.push({
      status: picked,
      before,
      after: defenderStatuses[picked] ?? 0,
    });
  }
  const converted = options.combat.steamHitRules
    ? convertPurgedBuffs(rng, removed.length, defender, defenderStatuses)
    : [];
  if (removed.length > 0) {
    recordMechanic(options.combat, {
      type: "purge",
      attackerSide: options.attackerSide,
      defenderSide: options.defenderSide,
      stacks,
      removed,
      ...(converted.length > 0 && { converted }),
    });
  }
}

// On Steam each purged stack has a 1% chance to become Plague, Curse or Brittle, with equal odds.
function convertPurgedBuffs(rng, removedStacks, defender, defenderStatuses) {
  const total = rollSteamBuffConversion(rng, removedStacks, 0.01, "status.Purge.convert");
  if (total === 0) return [];
  const plague = rollSteamBuffConversion(rng, total, 1 / 3, "status.Purge.plague");
  const curse = rollSteamBuffConversion(rng, total - plague, 0.5, "status.Purge.curse");
  const converted = [];
  for (const [status, stacks] of [["Plague", plague], ["Curse", curse], ["Brittle", total - plague - curse]]) {
    if (stacks <= 0 || defender.immunities.has(STATUS_TO_STAT[status])) continue;
    const before = defenderStatuses[status] ?? 0;
    addStatus(defenderStatuses, status, stacks);
    converted.push({ status, before, after: defenderStatuses[status] });
  }
  return converted;
}

function applySelfBuffs({ rng, combat, attackerSide, attacker }) {
  for (const { status, chance } of attacker.onHitBuffs) {
    const stacks = rollStacks(rng, chance, `self.${status}.apply`);
    if (stacks > 0) applyCombatBuff({ combat, rng, status, stacks, intendedSide: attackerSide });
  }
}

function applyCombatBuff({ combat, rng, status, stacks, intendedSide, allowIntercept = true, capBonus = 0 }) {
  if (combat.assumptions.steam) {
    const result = applySteamBuff({ combat, rng, status, stacks, intendedSide, allowIntercept });
    if (result?.intercepted) {
      recordMechanic(combat, { type: "intercept", intendedSide, status, stacks, ...result });
    }
    return result;
  }
  const statuses = sideStatuses(combat, intendedSide);
  const before = statuses[status] ?? 0;
  const cap = intendedSide === "player" ? (STATUS_CAPS[status] ?? Infinity) + capBonus : Infinity;
  const after = Math.min(before + stacks, cap);
  statuses[status] = after;
  return { side: intendedSide, before, after };
}

function applyBalloonPop({ rng, combat, defender, defenderSide }) {
  const defenderStatuses = sideStatuses(combat, defenderSide);
  const stacks = defenderStatuses.Balloon ?? 0;
  if (stacks <= 0) return 0;

  const roll = rng("status.Balloon.pop");
  if (roll >= 0.25) {
    recordMechanic(combat, {
      type: "balloon_pop",
      side: defenderSide,
      stacks,
      roll: roundTraceNumber(roll),
      threshold: 0.25,
      popped: false,
      damage: 0,
    });
    return 0;
  }

  delete defenderStatuses.Balloon;
  const damage = stacks * vulnerabilityMultiplier(defender, "balloonChance", "balloonPop");
  const appliedDamage = applyDamageToSide(combat, defenderSide, damage, rng, "status", {
    tags: ["Balloon", "pop"],
  });
  const before = defenderStatuses.Hypnotize ?? 0;
  if (combat.assumptions.steam && combat.assumptions.steam.legacyBalloon !== true &&
      before < STATUS_CAPS.Hypnotize && !defender.immunities.has("hypnotizeChance") && rng("status.Balloon.hypnotize") < 0.25) {
    const maximum = Math.min(100, Math.floor(Math.cbrt(stacks)));
    const added = Math.floor(rng("status.Balloon.hypnotizeStacks") * (maximum + 1));
    if (added > 0) {
      addStatus(defenderStatuses, "Hypnotize", added);
      recordMechanic(combat, { type: "balloon_hypnotize", side: defenderSide, before, after: defenderStatuses.Hypnotize });
    }
  }
  recordMechanic(combat, {
    type: "balloon_pop",
    side: defenderSide,
    stacks,
    roll: roundTraceNumber(roll),
    threshold: 0.25,
    popped: true,
    damage: roundTraceNumber(appliedDamage),
  });
  return appliedDamage;
}

function growBrittleAfterHit({ combat, defenderSide, defenderHpBeforeHit }) {
  const defenderStatuses = sideStatuses(combat, defenderSide);
  const brittle = defenderStatuses.Brittle ?? 0;
  if (brittle <= 0) return;
  const damageTaken = Math.max(0, defenderHpBeforeHit - sideHp(combat, defenderSide));
  if (damageTaken <= 0) return;
  const growth = Math.min(brittle, Math.floor(damageTaken * 0.01));
  if (growth > 0) {
    addStatus(defenderStatuses, "Brittle", growth);
    recordMechanic(combat, {
      type: "brittle_growth",
      side: defenderSide,
      damageTaken,
      before: brittle,
      growth,
      after: defenderStatuses.Brittle ?? 0,
    });
  }
}

function applicationChance(combatant, statName, exportedScale) {
  const raw = stat(combatant, statName);
  if (!isExportedSketchEnemy(combatant) || raw <= EXPORTED_SKETCH_CHANCE_SCALE) return raw;
  return raw * exportedScale;
}

function isExportedSketchEnemy(combatant) {
  return combatant?.id != null && combatant.id !== "player";
}

function applyDamageToSide(combat, side, damage, rng, source = "direct", detail = {}) {
  if (!Number.isFinite(damage)) {
    throw new RangeError(`Cannot simulate ${source} damage to ${side}: damage exceeds the numeric range.`);
  }
  if (damage <= 0) return 0;

  const hpKey = side === "player" ? "playerHp" : "enemyHp";
  const statuses = sideStatuses(combat, side);
  const combatant = combat[side];
  const before = combat[hpKey];
  const clampParry = source === "parry" && combat.assumptions.steam
    && (side === "player" || !combat.assumptions.steam.parryEnemyOverkill);
  combat[hpKey] = clampParry ? Math.max(0, before - damage) : before - damage;

  const varnishExempt = combat.steamHitRules && detail.tags?.some((tag) => STEAM_VARNISH_EXEMPT_TAGS.has(tag));
  if (combat[hpKey] <= 0 && !varnishExempt) {
    const triggersBefore = statuses.VarnishTriggers ?? 0;
    const chance = stat(combatant, "varnish") - triggersBefore;
    const success = rollPercent(rng, chance, "defense.varnish");
    if (success) {
      statuses.VarnishTriggers = triggersBefore + 1;
      const restorePercent = Math.max(0, 50 - triggersBefore) * (combat.assumptions.steam && combatant.stats.isPreciseErased ? 0.5 : 1);
      const afterDamageHp = combat[hpKey];
      combat[hpKey] = combatantMaxHp(combatant) * (restorePercent / 100);
      recordMechanic(combat, {
        type: "varnish",
        side,
        source,
        incomingDamage: damage,
        beforeHp: before,
        afterDamageHp,
        chance,
        success,
        triggersBefore,
        triggersAfter: statuses.VarnishTriggers,
        restorePercent,
        afterHp: combat[hpKey],
      });
    }
  }

  const applied = Math.max(0, before - Math.max(0, combat[hpKey]));
  if (combat.winRateOnly) return applied;
  if (before > 0 && combat[hpKey] <= 0) combat[side + "LethalEvent"] = { source, tags: detail.tags ?? [], seconds: combat.time };
  addBreakdown(combat.damageBreakdown[side], source, applied);
  if (side === "enemy" && source === "status" && applied > 0) {
    const status = detail.tags?.find((tag) => HARMFUL_STATUSES.has(tag)) ?? "other";
    const breakdown = combat.enemyStatusDamage;
    breakdown[status] = (breakdown[status] ?? 0) + applied;
  }
  if (combat.trace) {
    recordDamageEvent(combat, {
      side,
      source,
      beforeHp: before,
      afterHp: combat[hpKey],
      rawAfterHp: before - damage,
      requestedDamage: damage,
      appliedDamage: applied,
      overkillDamage: Math.max(0, damage - before),
      ...detail,
    });
  }
  return applied;
}

function recordDamageEvent(combat, { stages, ...event }) {
  const tags = normalizeDamageTags(event.source, event.tags, event.overkillDamage);
  const entry = roundMechanicNumbers({ ...event, tags });
  if (stages) {
    const overkill = event.overkillDamage > 0;
    const survival = event.afterHp > Math.max(0, event.rawAfterHp);
    entry.attribution = {
      stages,
      appliedDamageAttribution: overkill || survival ? "unresolved" : "same-as-requested",
      ...(overkill || survival ? { limitations: [overkill && "overkill", survival && "survival"].filter(Boolean) } : {}),
    };
  }
  combat.damageEvents.push(entry);
}

function normalizeDamageTags(source, tags = [], overkillDamage = 0) {
  const defaults = {
    direct: ["direct"],
    status: ["status"],
    reflect: ["reflected"],
    parry: ["reflected", "parry"],
    self: ["self"],
    energyWave: ["energyWave"],
  };
  const result = [];
  for (const tag of [...(defaults[source] ?? [source]), ...tags]) {
    if (tag && !result.includes(tag)) result.push(tag);
  }
  if (overkillDamage > 0 && !result.includes("overkill")) result.push("overkill");
  return result;
}

function directDamageTags(offenseTrace, directModifierTrace, electrocuteTrace) {
  const tags = ["direct"];
  if (offenseTrace.execute?.triggered) tags.push("execute");
  if (offenseTrace.berserk?.triggered) tags.push("berserk");
  if (offenseTrace.crit?.success && offenseTrace.crit.applied !== false) tags.push("crit");
  if (offenseTrace.goldenLuck?.success) tags.push("goldenLuck");
  if (directModifierTrace?.frailty) tags.push("frailty");
  if (directModifierTrace?.brittle) tags.push("brittle");
  if (electrocuteTrace) tags.push("electrocute");
  return tags;
}

function healSide(combat, side, healing, source = "other") {
  const hpKey = side === "player" ? "playerHp" : "enemyHp";
  const before = combat[hpKey];
  if (!Number.isFinite(healing) || healing <= 0) {
    return {
      appliedHealing: 0,
      beforeHp: before,
      afterHp: before,
    };
  }
  combat[hpKey] = Math.min(combatantMaxHp(combat[side]), combat[hpKey] + healing);
  const applied = Math.max(0, combat[hpKey] - before);
  if (combat.healingBreakdown) addBreakdown(combat.healingBreakdown[side], source, applied);
  return {
    appliedHealing: applied,
    beforeHp: before,
    afterHp: combat[hpKey],
  };
}

function classifyVictoryCause(combat) {
  const dominant = dominantDamageSource(combat.damageBreakdown.enemy);
  if (dominant === "status") {
    const status = dominantDamageSource(combat.enemyStatusDamage);
    return { Bleed: "bleed", Burn: "burn", Freeze: "freeze_chain" }[status] ?? "status_damage";
  }
  if (dominant === "reflect" || dominant === "parry") return "thorns_counter";
  if (dominant === "energyWave") return "energy_wave";
  if (combat.executeContributedDamage) return "execute";
  if (combat.enemyHealingPreventedByFreeze > 0) return "freeze_chain";
  return "raw_damage";
}

function classifyDefeatCause({ result, player, enemy }) {
  if (result.reason === "seppuku") return "seppuku";
  if (result.winner === "timeout") {
    if (result.timeoutDiagnosis === "regen_wall") return "regen_wall";
    if (result.timeoutDiagnosis === "armor_wall") return "armor_wall";
    if (result.timeoutDiagnosis === "absorb_wall") return "absorb_wall";
    if (result.timeoutDiagnosis === "opacity_remedy_wall") return "status_wall";
    if (result.timeoutDiagnosis === "leap_status_wall") return "dodge_accuracy_wall";
    if (statRaw(enemy, "dodge") > 0 && statRaw(player, "accuracy") < statRaw(enemy, "dodge")) return "dodge_accuracy_wall";
    return "stall";
  }

  const dominant = dominantDamageSource(result.damageBreakdown?.player);
  if (dominant === "status") return "status_damage";
  if (dominant === "reflect" || dominant === "parry") return "reflect_damage";
  if (dominant === "self") return "self_damage";
  return "raw_attack";
}

function diagnoseTimeout(combat) {
  if (isRegenWall(combat)) return "regen_wall";
  if (isArmorWall(combat)) return "armor_wall";
  if (isAbsorbWall(combat)) return "absorb_wall";
  if (isOpacityRemedyWall(combat)) return "opacity_remedy_wall";
  if (isStatusLeapWall(combat)) return "leap_status_wall";
  return "max_seconds";
}

function isRegenWall(combat) {
  const enemyHealing = combat.healingBreakdown.enemy.regen;
  const enemyDamage = combat.damageBreakdown.enemy.total;
  return enemyHealing > 0 && enemyDamage > 0 && enemyHealing >= enemyDamage * 0.7 && combat.enemyHp > combatantMaxHp(combat.enemy) * 0.5;
}

function isArmorWall(combat) {
  const playerAttack = stat(combat.player, "attack");
  if (playerAttack <= 0) return false;
  const effectiveArmorPen = combat.enemy.immunities.has("armorPen") ? 0 : stat(combat.player, "armorPen");
  const armorGap = stat(combat.enemy, "armor") - effectiveArmorPen;
  return armorGap >= playerAttack && combat.damageBreakdown.enemy.total <= playerAttack;
}

function isAbsorbWall(combat) {
  return stat(combat.enemy, "absorb") >= 90 && combat.damageBreakdown.enemy.total > 0 && combat.enemyHp > combatantMaxHp(combat.enemy) * 0.5;
}

function isOpacityRemedyWall(combat) {
  return hasHarmfulStatusPressure(combat.player)
    && (stat(combat.enemy, "opacity") >= 80 || stat(combat.enemy, "remedy") >= 100)
    && combat.damageBreakdown.enemy.status <= combat.damageBreakdown.enemy.direct;
}

function isStatusLeapWall(combat) {
  return hasHarmfulStatusPressure(combat.player)
    && effectiveLeap(combat.enemy, combat.enemyStatuses) >= 80
    && combat.damageBreakdown.enemy.status <= combat.damageBreakdown.enemy.direct;
}

function createTraceRecorder(trace) {
  if (!trace) return null;
  return {
    events: [],
    rngCalls: [],
    includeRng: Boolean(trace.includeRng ?? trace.rng),
    maxSeconds: Math.max(0, Number(trace.seconds ?? trace.maxSeconds ?? 60) || 60),
    maxEvents: Math.max(1, Math.floor(Number(trace.maxEvents ?? 240) || 240)),
    maxRngEvents: Math.max(1, Math.floor(Number(trace.maxRngEvents ?? 1000) || 1000)),
    hp: trace.includeHp ? [] : null,
    hpStride: 1,
    hpSeen: 0,
  };
}

function createTraceRng(rng, trace) {
  if (!trace?.includeRng) return rng;
  function tracedRng(label = "rng") {
    const value = rng(label);
    if (trace.rngCalls.length < trace.maxRngEvents) {
      trace.rngCalls.push({
        index: trace.rngCalls.length + 1,
        label: String(label),
        value: Math.round(value * 1e9) / 1e9,
      });
    }
    return value;
  }
  tracedRng.annotateLast = function annotateLast(label, metadata = {}) {
    const last = trace.rngCalls[trace.rngCalls.length - 1];
    if (!last || last.label !== String(label)) return;
    Object.assign(last, metadata);
  };
  return tracedRng;
}

function traceSnapshot(combat) {
  if (!combat.trace) return null;
  return {
    time: combat.time,
    rngIndex: combat.trace?.rngCalls.length ?? 0,
    mechanicIndex: combat.mechanicEvents.length,
    damageEventIndex: combat.damageEvents.length,
    playerHp: combat.playerHp,
    enemyHp: combat.enemyHp,
    playerStatuses: { ...combat.playerStatuses },
    enemyStatuses: { ...combat.enemyStatuses },
    damageBreakdown: cloneBreakdowns(combat.damageBreakdown),
    healingBreakdown: {
      player: { ...combat.healingBreakdown.player },
      enemy: { ...combat.healingBreakdown.enemy },
    },
  };
}

function recordTraceDelta(combat, event, before, detail = {}) {
  if (!combat.trace) return;
  const damage = diffSideBreakdowns(before.damageBreakdown, combat.damageBreakdown);
  const healing = diffSideBreakdowns(before.healingBreakdown, combat.healingBreakdown);
  const hpDelta = {
    player: Math.max(0, combat.playerHp) - Math.max(0, before.playerHp),
    enemy: Math.max(0, combat.enemyHp) - Math.max(0, before.enemyHp),
  };
  const statusDelta = {
    player: diffStatuses(before.playerStatuses, combat.playerStatuses),
    enemy: diffStatuses(before.enemyStatuses, combat.enemyStatuses),
  };
  const rngEvents = combat.trace?.includeRng
    ? combat.trace.rngCalls.slice(before.rngIndex)
    : [];
  const mechanics = combat.mechanicEvents.slice(before.mechanicIndex);
  const damageEvents = combat.damageEvents.slice(before.damageEventIndex);
  const statusesChanged =
    JSON.stringify(before.playerStatuses) !== JSON.stringify(combat.playerStatuses)
    || JSON.stringify(before.enemyStatuses) !== JSON.stringify(combat.enemyStatuses);
  if (
    event === "tick"
    && damage.player.total <= 0
    && damage.enemy.total <= 0
    && healing.player.total <= 0
    && healing.enemy.total <= 0
    && !statusesChanged
  ) {
    return;
  }
  recordTrace(combat, event, { ...detail, damage, healing, hpDelta, statusDelta, rng: rngEvents, mechanics, damageEvents });
}

/** Health after each event. A long fight keeps every second, fourth, eighth… sample so the line stays small. */
function recordHp({ trace, time, playerHp, enemyHp }) {
  if (time > trace.maxSeconds || trace.hpSeen++ % trace.hpStride) return;
  trace.hp.push([Math.round(time * 1000) / 1000, Math.max(0, playerHp), Math.max(0, enemyHp)]);
  if (trace.hp.length < MAX_HP_SAMPLES) return;
  trace.hp = trace.hp.filter((_, index) => index % 2 === 0);
  trace.hpStride *= 2;
}

function recordTrace(combat, event, detail = {}) {
  if (combat.trace?.hp) recordHp(combat);
  if (!combat.trace || combat.time > combat.trace.maxSeconds || combat.trace.events.length >= combat.trace.maxEvents) return;
  combat.trace.events.push({
    index: combat.trace.events.length + 1,
    time: Math.round(combat.time * 1000) / 1000,
    event,
    playerHp: Math.max(0, combat.playerHp),
    enemyHp: Math.max(0, combat.enemyHp),
    statuses: {
      player: compactStatuses(combat.playerStatuses),
      enemy: compactStatuses(combat.enemyStatuses),
    },
    damage: detail.damage ?? emptySideBreakdowns(),
    healing: detail.healing ?? emptySideBreakdowns(),
    hpDelta: detail.hpDelta ?? { player: 0, enemy: 0 },
    statusDelta: detail.statusDelta ?? { player: {}, enemy: {} },
    rng: detail.rng ?? [],
    mechanics: detail.mechanics ?? [],
    damageEvents: detail.damageEvents ?? [],
    action: detail.action ?? null,
    ...(detail.tickType && { tickType: detail.tickType, deltaSeconds: detail.deltaSeconds }),
    attackerSide: detail.attackerSide ?? null,
    defenderSide: detail.defenderSide ?? null,
    winner: detail.winner ?? null,
    reason: detail.reason ?? null,
    deathCause: detail.deathCause ?? null,
  });
}

function recordMechanic(combat, mechanic) {
  if (!combat?.trace || !mechanic) return;
  combat.mechanicEvents.push(roundMechanicNumbers(mechanic));
}

function roundMechanicNumbers(value) {
  if (Array.isArray(value)) return value.map(roundMechanicNumbers);
  if (!value || typeof value !== "object") {
    return typeof value === "number" ? roundTraceNumber(value) : value;
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) result[key] = roundMechanicNumbers(item);
  return result;
}

function roundTraceNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || Math.abs(number) >= 1e12) return number;
  return Math.round(number * 1e9) / 1e9;
}

function diffSideBreakdowns(before, after) {
  return {
    player: diffBreakdown(before.player, after.player),
    enemy: diffBreakdown(before.enemy, after.enemy),
  };
}

function diffStatuses(before = {}, after = {}) {
  const result = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const beforeValue = Number(before[key] ?? 0);
    const afterValue = Number(after[key] ?? 0);
    if (beforeValue === afterValue) continue;
    result[key] = {
      before: beforeValue,
      after: afterValue,
      delta: afterValue - beforeValue,
    };
  }
  return result;
}

function diffBreakdown(before = {}, after = {}) {
  const result = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after), "total"]);
  for (const key of keys) {
    result[key] = Math.max(0, (after[key] ?? 0) - (before[key] ?? 0));
  }
  return result;
}

function emptySideBreakdowns() {
  return {
    player: createDamageBreakdown(),
    enemy: createDamageBreakdown(),
  };
}

function compactStatuses(statuses = {}) {
  return Object.fromEntries(Object.entries(statuses).filter(([, value]) => Number(value) > 0));
}

function toFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function positiveFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}
