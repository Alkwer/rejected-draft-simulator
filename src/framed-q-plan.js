import { simulateFight } from "./combat.js";
import { steamAutoRepeatTarget } from "./combat-assumptions.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { createRng } from "./rng.js";
import { projectVictories } from "./route.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { estimateSteamQuintessence } from "./steam-quintessence.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

// Re-sample after a few fights so earlier stat rewards can unlock harder targets.
const FIGHTS_PER_SAMPLE = 8;
const MAX_PROJECTED_FIGHTS = 4096;

function sampleFight({ sketch, state, stats, assumptions, trials, maxSeconds, seed }) {
  const enemy = enemyFromSketch(sketch);
  const remaining = remainingSketchVictories(state, sketch.id);
  const lap = state.victoryLapActive ? 1 + toNumber(state.fundamentals?.extraVictoriesPerWin) : 0;
  const overkill = toNumber(state.fundamentals?.overkillMultiplier);
  let wins = 0;
  let credits = 0;
  let seconds = 0;
  for (let trial = 0; trial < trials; trial++) {
    const fight = simulateFight({ player: stats, enemy, assumptions, maxSeconds, rng: createRng(`${seed}:${trial}`) });
    seconds += Math.max(0.033, fight.seconds);
    if (fight.winner === "player") {
      wins++;
      credits += Math.min(remaining, 1 + lap + Math.min(1000, Math.floor(fight.overkillRatio * overkill) || 0));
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
      throw new RewardProjectionError("Framed currency rewards exceed the supported numeric range.");
    }
    currencyGains[name] = (currencyGains[name] ?? 0) + amount;
    resources[name] = (resources[name] ?? 0) + amount;
  }
  const phase = { seconds, currencyGains, victoryRarity: "framed", victories: count,
    maxedSketches: Number(remainingSketchVictories(result.state, id) === 0),
    glossaryMultiplier: result.state.glossaryMultiplier, availableSketchCountsByRarity: result.state.availableSketchCountsByRarity };
  return { stats: result.stats, state: result.state, phase };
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
        const speedupRemaining = Math.max(0, (assumptions.battleSpeedup?.remainingSeconds ?? 0) - elapsed);
        const fightAssumptions = { ...assumptions, battleSpeedup: speedupRemaining
          ? { ...assumptions.battleSpeedup, remainingSeconds: speedupRemaining } : undefined };
        if (elapsed > 0) {
          fightAssumptions.flowStateActive = steamAutoRepeatTarget(state, lastWonId, lastWonId) === step.id &&
            state.glossaryUnlocks?.includes(step.id) === true;
          fightAssumptions.flowStateKnownTargetIds = fightAssumptions.flowStateActive ? [step.id] : [];
        }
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
