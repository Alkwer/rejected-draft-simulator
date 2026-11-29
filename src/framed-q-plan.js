import { simulateFight } from "./combat.js";
import { combatAssumptionsFromSave, steamAutoRepeatTarget } from "./combat-assumptions.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { createRng } from "./rng.js";
import { projectVictories } from "./route.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { comparePendingQuintessence, estimateSteamQuintessence } from "./steam-quintessence.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { creditsForVictory, remainingSketchVictories, victoryCreditRules } from "./victory-limit.js";

// Re-sample after a few fights so earlier stat rewards can unlock harder targets.
const FIGHTS_PER_SAMPLE = 8;
const MAX_PROJECTED_FIGHTS = 4096;
const MAX_BOARD_COMBAT_TRIALS = 24_000;
const Q_RELATIVE_TOLERANCE = 1e-11;

function sampleFight({ sketch, state, stats, assumptions, trials, maxSeconds, seed }) {
  const enemy = enemyFromSketch(sketch);
  const remaining = remainingSketchVictories(state, sketch.id);
  const creditRules = victoryCreditRules(state);
  let wins = 0;
  let credits = 0;
  let seconds = 0;
  for (let trial = 0; trial < trials; trial++) {
    const fight = simulateFight({ player: stats, enemy, assumptions, maxSeconds, rng: createRng(`${seed}:${trial}`) });
    seconds += Math.max(0.033, fight.seconds);
    if (fight.winner === "player") {
      wins++;
      credits += Math.min(remaining, creditsForVictory(fight.overkillRatio, creditRules));
    } else {
      const recovery = fight.winner === "timeout" ? toNumber(state.fundamentals?.fleePenalty, 5)
        : toNumber(state.fundamentals?.deathRecovery, 10);
      seconds += fight.seconds < (assumptions.battleSpeedup?.remainingSeconds ?? 0) ? recovery / 2 : recovery;
    }
  }
  return wins ? { secondsPerWin: seconds / wins, creditsPerWin: credits / wins } : null;
}

function creditFight({ state, baseStats, sketches, id, count, seconds, resources }) {
  const result = projectVictories({ state, baseStats, sketches, ids: [id], requireAvailability: true, steamVictoriesPerFight: count });
  const currencyGains = {};
  for (const { name, amount } of result.lastReward.currencyRewards) {
    if (!Number.isFinite(amount) || !Number.isFinite((resources[name] ?? 0) + amount)) {
      throw new RewardProjectionError("Battle currency rewards exceed the supported numeric range.");
    }
    currencyGains[name] = (currencyGains[name] ?? 0) + amount;
    resources[name] = (resources[name] ?? 0) + amount;
  }
  const phase = { seconds, currencyGains, victoryRarity: result.lastReward.rarity, victories: count,
    maxedSketches: Number(remainingSketchVictories(result.state, id) === 0),
    glossaryMultiplier: result.state.glossaryMultiplier, availableSketchCountsByRarity: result.state.availableSketchCountsByRarity };
  return { stats: result.stats, state: result.state, phase };
}

function assumptionsAt({ state, assumptions, elapsed, targetId, lastWonId }) {
  const speedupRemaining = Math.max(0, (assumptions.battleSpeedup?.remainingSeconds ?? 0) - elapsed);
  const fightAssumptions = { ...assumptions, battleSpeedup: speedupRemaining
    ? { ...assumptions.battleSpeedup, remainingSeconds: speedupRemaining } : undefined };
  if (elapsed > 0) {
    fightAssumptions.flowStateActive = steamAutoRepeatTarget(state, lastWonId, lastWonId) === targetId &&
      state.glossaryUnlocks?.includes(targetId) === true;
    fightAssumptions.flowStateKnownTargetIds = fightAssumptions.flowStateActive ? [targetId] : [];
  }
  return fightAssumptions;
}

function instantClear({ state, baseStats, sketches, route, horizonSeconds }) {
  let projected = state;
  const phases = [];
  const resources = {};
  for (const { id, goal } of route) {
    if (!getSketchFightEligibility(sketches[id], projected).eligible || !Number.isSafeInteger(goal) || goal > 10000) return null;
    const result = creditFight({ state: projected, baseStats, sketches, id, count: goal, seconds: 0, resources });
    phases.push(result.phase);
    projected = result.state;
    baseStats = result.stats;
  }
  return estimateSteamQuintessence(state, { phases, horizonSeconds });
}

function planFights({ state, sketches, baseStats, rows, assumptions, horizonSeconds, trials, maxSeconds, seed }) {
  const targets = rows.filter(row => row.rarity === "framed")
    .sort((a, b) => b.winRate - a.winRate || (a.p90Seconds ?? Infinity) - (b.p90Seconds ?? Infinity));
  const route = targets.map(({ id, name }) => ({ id, name, goal: remainingSketchVictories(state, id), victories: 0, fights: 0 }));
  const phases = [];
  const resources = {};
  let stats = baseStats;
  let elapsed = 0;
  let lastWonId = null;
  let progress;
  do {
    progress = false;
    for (const step of route) {
      const sketch = sketches[step.id];
      if (step.victories === step.goal) continue;
      if (!getSketchFightEligibility(sketch, state).eligible) {
        step.reason = "removed";
        continue;
      }
      let projectedCredits = 0;
      while (step.victories < step.goal && elapsed < horizonSeconds && phases.length < MAX_PROJECTED_FIGHTS) {
        const fightAssumptions = assumptionsAt({ state, assumptions, elapsed, targetId: step.id, lastWonId });
        const speedupRemaining = fightAssumptions.battleSpeedup?.remainingSeconds;
        const sample = sampleFight({ sketch, state, stats, assumptions: fightAssumptions, trials, maxSeconds,
          seed: `${seed}:framed:${step.id}:${phases.length}` });
        if (!sample) {
          step.reason = "no_sampled_win";
          break;
        }
        if (elapsed + sample.secondsPerWin > horizonSeconds) {
          step.reason = "outside_window";
          break;
        }
        for (let fight = 0; fight < FIGHTS_PER_SAMPLE && step.victories < step.goal &&
          elapsed + sample.secondsPerWin <= horizonSeconds && phases.length < MAX_PROJECTED_FIGHTS; fight++) {
          projectedCredits += sample.creditsPerWin;
          const count = Math.min(step.goal - step.victories, Math.floor(projectedCredits));
          projectedCredits -= count;
          const result = creditFight({ state, baseStats: stats, sketches, id: step.id, count, seconds: sample.secondsPerWin, resources });
          state = result.state;
          stats = result.stats;
          step.victories += count;
          step.fights++;
          delete step.reason;
          phases.push(result.phase);
          elapsed += sample.secondsPerWin;
          progress = true;
          const switchedTarget = lastWonId !== step.id;
          lastWonId = step.id;
          if (switchedTarget) break;
          if (speedupRemaining && fightAssumptions.battleSpeedup.remainingSeconds <= (fight + 1) * sample.secondsPerWin) break;
        }
      }
    }
  } while (progress && route.some(step => step.reason === "no_sampled_win") &&
    elapsed < horizonSeconds && phases.length < MAX_PROJECTED_FIGHTS);
  return { phases, resources, route, elapsed, limited: phases.length === MAX_PROJECTED_FIGHTS && route.some(step => step.victories < step.goal) };
}

export function compareFramedQ({ state, sketches, baseStats, rows, assumptions, farmSeconds, trials, maxSeconds, seed }) {
  if (!isFullSteamSave(state)) return { status: "steam_only" };
  const horizonSeconds = Number(farmSeconds);
  if (!Number.isFinite(horizonSeconds) || horizonSeconds <= 0) return { status: "invalid_window" };
  const direct = estimateSteamQuintessence(state, { horizonSeconds });
  if (direct.threshold == null) return { status: "unavailable", reason: direct.reason, direct };
  let prep;
  try {
    prep = planFights({ state, sketches, baseStats, rows, assumptions, horizonSeconds, maxSeconds,
      trials: Math.max(1, Math.min(24, trials)), seed });
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return { status: "unavailable", reason: "reward_range", direct };
  }
  const { phases, resources, route, elapsed, limited } = prep;
  const framed = phases.length ? estimateSteamQuintessence(state, { phases, horizonSeconds }) : direct;
  const complete = route.every(step => step.victories === step.goal);
  let allFramedNow = null;
  if (route.length && !complete) {
    try {
      allFramedNow = instantClear({ state, baseStats, sketches, route, horizonSeconds });
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
    }
  }
  let decision;
  if (!route.length) decision = "no_framed";
  else if (limited || framed.threshold == null) decision = "incomplete";
  else if (direct.secondsToSoftcap == null && framed.secondsToSoftcap == null) decision = "outside_window";
  else if (direct.secondsToSoftcap == null) decision = "farm_framed";
  else if (framed.secondsToSoftcap == null) decision = "start_now";
  else if (Math.abs(direct.secondsToSoftcap - framed.secondsToSoftcap) < 1) decision = "same_time";
  else decision = framed.secondsToSoftcap < direct.secondsToSoftcap ? "farm_framed" : "start_now";
  return { status: "ok", horizonSeconds, direct, framed, allFramedNow, decision, complete, limited,
    preparationSeconds: elapsed, resources, route };
}

function sketchIds(value) {
  const list = value instanceof Set ? [...value] : typeof value === "string" ? value.split(",").map(id => id.trim())
    : value && typeof value === "object" ? Object.values(value) : [];
  return list.filter(id => typeof id === "string" && id.length > 0);
}

function boardCandidates(state, sketches, rows) {
  const rowById = new Map(rows.map(row => [row.id, row]));
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds));
  const ids = state.availableSketches == null ? [...rowById.keys()] : sketchIds(state.availableSketches);
  return [...new Set(ids)].flatMap(id => {
    const sketch = Object.hasOwn(sketches, id) ? sketches[id] : null;
    const row = rowById.get(id);
    if (retired.has(id) || row?.hidden || row?.defeatedThisRun ||
        !getSketchFightEligibility({ id }, state).eligible) return [];
    return [{ id, name: sketch?.name ?? row?.name ?? id, rarity: sketch?.rarity ?? row?.rarity, sketch }];
  });
}

function projectBoardCandidate({ candidate, state, sketches, baseStats, assumptions, horizonSeconds, trials, maxSeconds, seed,
  trialBudget, baseline }) {
  const { id, name, rarity, sketch } = candidate;
  const row = { id, name, rarity, status: "ok", pendingQ: null, wins: 0, credits: 0, fightSeconds: 0, resources: {} };
  if (!sketch?.stats || !rarity) return { ...row, status: "unavailable", reason: "missing_sketch_data" };

  const phases = [];
  let projected = state;
  let stats = baseStats;
  let creditsCarry = 0;
  try {
    while (remainingSketchVictories(projected, id) > 0 && getSketchFightEligibility(sketch, projected).eligible) {
      if (row.fightSeconds >= horizonSeconds) break;
      if (horizonSeconds - row.fightSeconds < 0.033) {
        if (!row.wins) row.status = "outside_window";
        break;
      }
      if (row.wins >= MAX_PROJECTED_FIGHTS || trials < 1 || trialBudget < trials) {
        row.status = "capped";
        row.reason = row.wins >= MAX_PROJECTED_FIGHTS ? "fight_budget" : "trial_budget";
        break;
      }
      const fightAssumptions = assumptionsAt({ state: projected, assumptions, elapsed: row.fightSeconds,
        targetId: id, lastWonId: row.wins ? id : null });
      trialBudget -= trials;
      const sample = sampleFight({ sketch, state: projected, stats, assumptions: fightAssumptions, trials, maxSeconds,
        seed: `${seed}:board-q:${id}:${row.wins}` });
      if (!sample) {
        row.status = "no_sampled_win";
        row.reason = "no_sampled_win";
        break;
      }

      const before = row.fightSeconds;
      for (let index = 0; index < FIGHTS_PER_SAMPLE && row.wins < MAX_PROJECTED_FIGHTS; index++) {
        const remaining = remainingSketchVictories(projected, id);
        if (remaining <= 0 || !getSketchFightEligibility(sketch, projected).eligible ||
            row.fightSeconds + sample.secondsPerWin > horizonSeconds) break;
        creditsCarry += sample.creditsPerWin;
        const count = Math.min(remaining, Math.floor(creditsCarry));
        creditsCarry -= count;
        const result = creditFight({ state: projected, baseStats: stats, sketches, id, count,
          seconds: sample.secondsPerWin, resources: row.resources });
        projected = result.state;
        stats = result.stats;
        row.wins++;
        row.credits += count;
        row.fightSeconds += sample.secondsPerWin;
        phases.push(result.phase);
        const nextAssumptions = assumptionsAt({ state: projected, assumptions, elapsed: row.fightSeconds,
          targetId: id, lastWonId: id });
        if (fightAssumptions.flowStateActive !== nextAssumptions.flowStateActive ||
            fightAssumptions.flowStateKnownTargetIds?.includes(id) !== nextAssumptions.flowStateKnownTargetIds?.includes(id) ||
            fightAssumptions.battleSpeedup?.remainingSeconds !== nextAssumptions.battleSpeedup?.remainingSeconds) break;
      }
      if (before === row.fightSeconds) {
        if (!row.wins) row.status = "outside_window";
        break;
      }
    }
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return { ...row, status: "unavailable", reason: "reward_range" };
  }
  const projection = phases.length ? estimateSteamQuintessence(state, { phases, horizonSeconds }) : baseline;
  if (projection.projectedPendingQuintessence == null) {
    return { ...row, status: "unavailable", reason: projection.reason };
  }
  return { ...row, pendingQ: projection.projectedPendingQuintessence, secondsToSoftcap: projection.secondsToSoftcap };
}

export function compareBoardQ({ state, sketches = {}, baseStats = state?.playerStats, rows = [],
  assumptions = combatAssumptionsFromSave(state), farmSeconds, trials = 12, maxSeconds = 300, seed = "board-q" }) {
  const horizonSeconds = Number(farmSeconds);
  const result = { status: "unavailable", horizonSeconds: Number.isFinite(horizonSeconds) ? horizonSeconds : null,
    baseline: null, bestId: null, complete: false, rows: [] };
  if (!isFullSteamSave(state)) return { ...result, reason: "steam_only" };
  if (!Number.isFinite(horizonSeconds) || horizonSeconds <= 0) return { ...result, reason: "invalid_window" };

  const baseline = estimateSteamQuintessence(state, { horizonSeconds });
  if (baseline.projectedPendingQuintessence == null) return { ...result, reason: baseline.reason };
  result.baseline = baseline.projectedPendingQuintessence;
  result.baselineSecondsToSoftcap = baseline.secondsToSoftcap;
  if (state.availableSketches == null && !rows.length) return { ...result, reason: "missing_board" };
  const candidates = boardCandidates(state, sketches, rows);
  if (candidates.length && (!baseStats || !Number.isFinite(toNumber(baseStats.maxHp, NaN)))) {
    return { ...result, reason: "missing_player_stats" };
  }

  // Reserve the same allowance for every eligible target so an early long
  // streak cannot take the samples needed to evaluate the rest of the board.
  const simulatedCount = candidates.filter(({ sketch, rarity }) => sketch?.stats && rarity).length;
  const trialBudget = Math.floor(MAX_BOARD_COMBAT_TRIALS / Math.max(1, simulatedCount));
  const sampleTrials = Math.min(trialBudget, Math.max(1, Math.min(24, Math.floor(toNumber(trials, 12)))));
  result.rows = candidates.map(candidate => projectBoardCandidate({ candidate, state, sketches, baseStats, assumptions,
    horizonSeconds, trials: sampleTrials, maxSeconds, seed, trialBudget, baseline }));
  // A partial plan can still recommend the explicitly modeled prefix followed
  // by synthesis. It says nothing about how much a longer streak could yield.
  const ranked = result.rows.filter(row => row.wins > 0 && row.pendingQ != null)
    .sort((a, b) => comparePendingQuintessence(b.pendingQ, a.pendingQ) || a.id.localeCompare(b.id));
  const maximum = ranked[0]?.pendingQ ?? result.baseline;
  const improvesBaseline = comparePendingQuintessence(maximum, result.baseline, Q_RELATIVE_TOLERANCE) > 0;
  const ties = improvesBaseline ? ranked.filter(row =>
    comparePendingQuintessence(maximum, row.pendingQ, Q_RELATIVE_TOLERANCE) === 0) : [];
  result.bestId = ties.reduce((best, row) => best == null || row.id.localeCompare(best) < 0 ? row.id : best, null);
  result.complete = result.rows.every(row => row.status === "ok" || row.status === "outside_window");
  result.status = "ok";
  return result;
}
