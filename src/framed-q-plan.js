import { createSeededFight } from "./combat.js";
import { combatAssumptionsFromSave, steamAutoRepeatTarget } from "./combat-assumptions.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { confidenceInterval95 } from "./combat/math.js";
import { readAmount } from "./quintessence-amount.js";
import { createRng } from "./rng.js";
import { FLEE_LOSS_SHARE, hasSteamLossPenalty } from "./reward-amounts.js";
import { projectFightLoss, projectVictories } from "./route.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { averageSteamQuintessence, comparePendingQuintessence, estimateSteamQuintessence } from "./steam-quintessence.js";
import { canHoldTimeSkips, improvesRedrawRate } from "./redraw-timing.js";
import { farmFreshBoard, presetFightPriorities } from "./redraw-q-presets.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { getSketchFightEligibility, unrevealedSketchIds, visibleFarmSketchIds } from "./tool-rules.js";
import { creditsForVictory, remainingSketchVictories, victoryCreditRules } from "./victory-limit.js";

// Re-sample after a few fights so earlier stat rewards can unlock harder targets.
const FIGHTS_PER_SAMPLE = 8;
const MAX_PROJECTED_FIGHTS = 4096;
const MAX_COMBAT_TRIALS_PER_COMPARISON = 24_000;
const MAX_COMBAT_TRIALS_FOR_SWITCHES = 12_000;
const MAX_COMBAT_TRIALS_FOR_PIVOTS = 12_000;
const MAX_SWITCH_ROUTES = 32;
const MIN_RARE_COMBAT_TRIALS = 384;
const MAX_RARE_COMBAT_TRIALS = 2048;
const PATHS_PER_TRIAL = 8;
const Q_RELATIVE_TOLERANCE = 1e-11;
// Fights that add a smaller share of the pending Q are not worth recommending.
const MIN_FARM_GAIN = 0.01;
// The whole-board route covers what single opponents and pairs cannot.
const MIN_CLEAR_OPPONENTS = 3;
const CLEAR_TRIALS = 8;
const CLEAR_MAX_SECONDS = 60;
const CLEAR_CHECKPOINTS = [60, 180, 300, 600, 900, 1800, 2700];
// Paths spend Temporal Skip charges as they become whole unless the options hold them.
const projectQ = (state, options) => estimateSteamQuintessence(state, { timeSkips: true, ...options });

function sampleFight({ sketch, state, stats, assumptions, trials, maxSeconds, seed }) {
  const enemy = enemyFromSketch(sketch);
  const nextFight = createSeededFight({ player: stats, enemy, assumptions, maxSeconds, seed });
  const creditRules = victoryCreditRules(state);
  const outcomes = [];
  for (let trial = 0; trial < trials; trial++) {
    const fight = nextFight(trial);
    let seconds = Math.max(0.033, fight.seconds);
    const credits = fight.winner === "player" ? creditsForVictory(fight.overkillRatio, creditRules) : 0;
    let loss = 0;
    if (!credits) {
      if (hasSteamLossPenalty(state)) loss = fight.winner === "timeout" ? FLEE_LOSS_SHARE : 1;
      const recovery = fight.winner === "timeout" ? toNumber(state.fundamentals?.fleePenalty, 5)
        : toNumber(state.fundamentals?.deathRecovery, 10);
      seconds += fight.seconds < (assumptions.battleSpeedup?.remainingSeconds ?? 0) ? recovery / 2 : recovery;
    }
    outcomes.push({ seconds, credits, loss });
  }
  return outcomes;
}

function countWins(outcomes) {
  return outcomes.filter(outcome => outcome.credits > 0).length;
}

function rareSampleSize({ outcomes, timeLeft, trialBudget }) {
  const shortestRetry = outcomes.reduce((seconds, outcome) =>
    outcome.credits ? seconds : Math.min(outcome.seconds, seconds), Infinity);
  const retries = 1 + Math.floor(timeLeft / shortestRetry);
  return Math.min(trialBudget, MAX_RARE_COMBAT_TRIALS, Math.max(MIN_RARE_COMBAT_TRIALS, 24 * retries));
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

function assumptionsAt({ state, assumptions, elapsed, targetId, lastWonId, lastWonAt }) {
  const speedupRemaining = Math.max(0, (assumptions.battleSpeedup?.remainingSeconds ?? 0) - elapsed);
  const fightAssumptions = { ...assumptions, battleSpeedup: speedupRemaining
    ? { ...assumptions.battleSpeedup, remainingSeconds: speedupRemaining } : undefined };
  if (elapsed > 0) {
    fightAssumptions.flowStateActive = elapsed - lastWonAt < 5 &&
      steamAutoRepeatTarget(state, lastWonId, lastWonId) === targetId &&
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
  return projectQ(state, { phases, horizonSeconds });
}

function sampleOrder(size, seed, attempt) {
  const order = Array.from({ length: size }, (_, index) => index);
  if (attempt === 0) return order;
  const rng = createRng(`${seed}:attempt:${attempt}`);
  for (let index = size - 1; index > 0; index--) {
    const other = Math.floor(rng() * (index + 1));
    [order[index], order[other]] = [order[other], order[index]];
  }
  return order;
}

function nextRouteStep(path, sketches, horizonSeconds) {
  while (horizonSeconds - path.elapsed >= 0.033) {
    if (path.stepIndex === path.route.length) {
      if (path.lastPassWins == null || path.phases.length === path.lastPassWins ||
          !path.route.some(step => step.reason === "no_sampled_win")) break;
      path.stepIndex = 0;
      path.lastPassWins = path.phases.length;
    }
    const step = path.route[path.stepIndex];
    if (step.victories < step.goal) {
      if (getSketchFightEligibility(sketches[step.id], path.state).eligible) return step;
      step.reason = "removed";
    }
    path.stepIndex++;
    path.batch = null;
  }
  return null;
}

function splitFightOutcomes(path, outcomes, order, remaining, horizonSeconds) {
  const groups = new Map();
  for (const lane of path.lanes) {
    const { seconds, credits, loss } = outcomes[order[lane % order.length]];
    const count = Math.min(remaining, credits);
    const outsideWindow = seconds > horizonSeconds - path.elapsed;
    const key = outsideWindow ? "late" : `${seconds}:${count}:${loss}`;
    if (!groups.has(key)) groups.set(key, { lanes: [], seconds, count, loss, outsideWindow });
    groups.get(key).lanes.push(lane);
  }
  return [...groups.values()].map(outcome => ({ outcome, path: groups.size === 1 ? path : copyPath(path, outcome.lanes) }));
}

function copyPath(path, lanes = path.lanes) {
  return { ...path, lanes, phases: [...path.phases], resources: { ...path.resources },
    route: path.route.map(step => ({ ...step })) };
}

// A sample bank gives one path per trial. Paths with the same history share
// combat samples and reward projection until their sampled outcomes diverge.
function planFightPaths({ state, sketches, baseStats, route, assumptions, horizonSeconds, trials, maxSeconds, seed,
  trialBudget, retryTargets, starts, onFirstWin }) {
  const paths = [];
  // Ordinary banks keep their historical trial assignments. Extra copies of
  // each lane let rare banks estimate retries more finely and keep prefixes
  // compatible with switched routes, even if they first find a rare bank there.
  const laneCount = Math.max(1, trials) * PATHS_PER_TRIAL;
  let rareTrialBudget = Math.floor(trialBudget / 2);
  const queue = starts ?? [{ state, stats: baseStats, route, phases: [], resources: {}, elapsed: 0, preparationSeconds: 0,
    lastWonId: null, lastWonAt: -Infinity, stepIndex: 0, lastPassWins: retryTargets ? 0 : null, attempts: 0, batch: null,
    lanes: Array.from({ length: laneCount }, (_, index) => index) }];
  const banks = new Map();
  const orders = new Map();
  const rareOrders = new Map();
  let projectedFights = 0;
  while (queue.length) {
    const path = queue.shift();
    const step = nextRouteStep(path, sketches, horizonSeconds);
    if (!step || projectedFights >= MAX_PROJECTED_FIGHTS) {
      if (step) path.limit = "fight_budget";
      paths.push(path);
      continue;
    }
    const { id } = step;
    const fightAssumptions = assumptionsAt({ state: path.state, assumptions, elapsed: path.elapsed,
      targetId: id, lastWonId: path.lastWonId, lastWonAt: path.lastWonAt });
    const context = JSON.stringify([id, fightAssumptions.flowStateActive, fightAssumptions.flowStateKnownTargetIds?.includes(id),
      fightAssumptions.battleSpeedup?.remainingSeconds]);
    if (path.batch?.context !== context || path.attempts >= path.batch.until) {
      const sampleSeed = `${seed}:${id}:${path.phases.length}`;
      const key = JSON.stringify([sampleSeed, context, path.stats]);
      if (!banks.has(key)) {
        if (trials < 1 || trialBudget < trials) {
          paths.push({ ...path, limit: "trial_budget" });
          continue;
        }
        trialBudget -= trials;
        const options = { sketch: sketches[id], state: path.state, stats: path.stats, assumptions: fightAssumptions, maxSeconds };
        let outcomes = sampleFight({ ...options, trials, seed: sampleSeed });
        let wins = countWins(outcomes);
        const rare = wins < trials && wins <= Math.floor(trials / 8);
        let sample;
        if (rare) {
          const extra = rareSampleSize({ outcomes, timeLeft: horizonSeconds - path.elapsed,
            trialBudget: Math.min(trialBudget, rareTrialBudget) });
          if (extra >= trials) {
            trialBudget -= extra;
            rareTrialBudget -= extra;
            // Use a separate bank after a low-win pilot. The follow-up estimate
            // is not conditioned on the pilot's unusually small win count.
            outcomes = sampleFight({ ...options, trials: extra, seed: `${sampleSeed}:rare` });
            wins = countWins(outcomes);
          }
          sample = { id, name: step.name, wins, trials: outcomes.length,
            ...(extra >= trials && { interval: confidenceInterval95(wins / extra, extra) }) };
        }
        banks.set(key, { outcomes, wins, rare, sample });
      }
      const bank = banks.get(key);
      if (bank.sample && (!path.combatSample || bank.sample.wins < path.combatSample.wins)) path.combatSample = bank.sample;
      if (!bank.wins) {
        step.reason = "no_sampled_win";
        path.stepIndex++;
        path.batch = null;
        queue.push(path);
        continue;
      }
      path.batch = { ...bank, context, until: path.attempts + FIGHTS_PER_SAMPLE };
    }
    const { rare, outcomes } = path.batch;
    let order;
    if (rare) {
      path.refined = true;
      const orderKey = `${path.attempts}:${outcomes.length}`;
      if (!rareOrders.has(orderKey)) {
        // Draw with replacement on every attempt. Permuting the same few wins
        // across lanes can make a rare victory appear inevitable over retries.
        const rng = createRng(`${seed}:rare-attempt:${path.attempts}`);
        rareOrders.set(orderKey, Array.from({ length: laneCount }, () => Math.floor(rng() * outcomes.length)));
      }
      order = rareOrders.get(orderKey);
    } else {
      if (!orders.has(path.attempts)) orders.set(path.attempts, sampleOrder(trials, seed, path.attempts));
      order = orders.get(path.attempts);
    }
    const branches = splitFightOutcomes(path, outcomes, order, step.goal - step.victories, horizonSeconds);
    for (const { outcome, path: branch } of branches) {
      const branchStep = branch.route[branch.stepIndex];
      if (outcome.outsideWindow) {
        branchStep.reason = "outside_window";
        paths.push(branch);
        continue;
      }
      if (projectedFights >= MAX_PROJECTED_FIGHTS) {
        paths.push({ ...branch, limit: "fight_budget" });
        continue;
      }
      projectedFights++;
      branch.attempts++;
      branch.elapsed += outcome.seconds;
      if (outcome.count) {
        const result = creditFight({ state: branch.state, baseStats: branch.stats, sketches, id, count: outcome.count,
          seconds: branch.elapsed - branch.preparationSeconds, resources: branch.resources });
        branch.state = result.state;
        branch.stats = result.stats;
        branch.preparationSeconds = branch.elapsed;
        branchStep.victories += outcome.count;
        branchStep.fights++;
        delete branchStep.reason;
        branch.phases.push(result.phase);
        if (rare || branch.lastWonId !== id) branch.batch = null;
        branch.lastWonId = id;
        branch.lastWonAt = branch.elapsed;
        if (branch.phases.length === 1) onFirstWin?.(branch);
      } else if (outcome.loss) {
        const result = projectFightLoss({ state: branch.state, baseStats: branch.stats, sketches, id, count: outcome.loss });
        // Fights sampled with the stronger build no longer apply.
        if (Object.keys(result.stats).some(stat => result.stats[stat] !== branch.stats[stat])) branch.batch = null;
        branch.state = result.state;
        branch.stats = result.stats;
      }
      queue.push(branch);
    }
  }
  return paths;
}

// Routes that share a prefix repeat its projection. Each phase is created once
// for one fight history, so the last phase identifies all phases before it.
// Use one projector per state, horizon and use of the ready Temporal Skips.
function createPathProjector(state, horizonSeconds, timeSkips = true) {
  const projections = new WeakMap();
  let idle = null;
  return phases => {
    if (!phases.length) return idle ??= projectQ(state, { horizonSeconds, timeSkips });
    const last = phases.at(-1);
    if (!projections.has(last)) projections.set(last, projectQ(state, { phases, horizonSeconds, timeSkips }));
    return projections.get(last);
  };
}

// Forecast fight histories, or synthesis alone without phases, at several horizons.
function createHorizonProjector(state) {
  const horizons = new Map();
  return (horizonSeconds, phases, timeSkips = true) => {
    const key = `${horizonSeconds}:${timeSkips}`;
    if (!horizons.has(key)) horizons.set(key, createPathProjector(state, horizonSeconds, timeSkips));
    return horizons.get(key)(phases);
  };
}

// Synthesis alone, with ready Temporal Skips used now or at the end, whichever pays more.
function projectBaseline(state, horizonSeconds) {
  const now = projectQ(state, { horizonSeconds });
  if (now.projectedPendingQuintessence == null || !canHoldTimeSkips(state)) return now;
  const held = projectQ(state, { horizonSeconds, timeSkips: "hold" });
  return comparePendingQuintessence(held.projectedPendingQuintessence, now.projectedPendingQuintessence, Q_RELATIVE_TOLERANCE) > 0 ? held : now;
}

function summarizeFightPaths({ paths, state, baseline, horizonSeconds, goal, projectPath = createPathProjector(state, horizonSeconds) }) {
  const total = paths.reduce((sum, path) => sum + path.lanes.length, 0);
  const average = metric => {
    const first = metric(paths[0]);
    return paths.every(path => metric(path) === first) ? first
      : paths.reduce((sum, path) => sum + metric(path) * (path.lanes.length / total), 0);
  };
  const resources = Object.fromEntries([...new Set(paths.flatMap(path => Object.keys(path.resources)))].map(name =>
    [name, average(path => path.resources[name] ?? 0)]));
  const projections = paths.map(path => ({ weight: path.lanes.length,
    result: path.phases.length ? projectPath(path.phases) : baseline }));
  const forecast = averageSteamQuintessence(projections);
  let goalChance = null;
  if (goal != null && !paths.some(path => path.limit) &&
      projections.every(({ result }) => result.projectedPendingQuintessence != null)) {
    goalChance = projections.reduce((weight, entry) =>
      weight + entry.weight * Number(reachesGoal(entry.result.projectedPendingQuintessence, goal)), 0) / total;
  }
  const sampledPaths = paths.length === 1 ? undefined : paths.some(path => path.refined) ? total : total / PATHS_PER_TRIAL;
  const combatSample = paths.reduce((weakest, path) => path.combatSample && (!weakest || path.combatSample.wins < weakest.wins)
    ? path.combatSample : weakest, undefined);
  return { average, resources, forecast, sampledPaths, combatSample, goalChance };
}

function reachesGoal(projected, goal) {
  return comparePendingQuintessence(projected, goal) >= 0;
}

export function compareFramedQ({ state, sketches, baseStats, rows, assumptions, farmSeconds, trials, maxSeconds, seed }) {
  if (!isFullSteamSave(state)) return { status: "steam_only" };
  const horizonSeconds = Number(farmSeconds);
  if (!Number.isFinite(horizonSeconds) || horizonSeconds < 0) return { status: "invalid_window" };
  const direct = projectQ(state, { horizonSeconds });
  if (direct.threshold == null) return { status: "unavailable", reason: direct.reason, direct };
  const initialRoute = rows.filter(row => row.rarity === "framed")
    .sort((a, b) => b.winRate - a.winRate || (a.p90Seconds ?? Infinity) - (b.p90Seconds ?? Infinity))
    .map(({ id, name }) => ({ id, name, goal: remainingSketchVictories(state, id), victories: 0, fights: 0 }));
  let paths;
  try {
    paths = planFightPaths({ state, sketches, baseStats, route: initialRoute.map(step => ({ ...step })), assumptions,
      horizonSeconds, maxSeconds, trials: Math.max(1, Math.min(24, Math.floor(toNumber(trials, 12)))),
      seed: `${seed}:board-q`, trialBudget: MAX_COMBAT_TRIALS_PER_COMPARISON, retryTargets: true });
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return { status: "unavailable", reason: "reward_range", direct };
  }
  const { average, resources, forecast: framed, sampledPaths, combatSample } = summarizeFightPaths({ paths, state, baseline: direct, horizonSeconds });
  const route = initialRoute.map((step, index) => {
    const reason = paths[0].route[index].reason;
    return { ...step, victories: average(path => path.route[index].victories), fights: average(path => path.route[index].fights),
      ...(reason && paths.every(path => path.route[index].reason === reason) && { reason }) };
  });
  const limited = paths.some(path => path.limit);
  const complete = paths.every(path => path.route.every(step => step.victories === step.goal));
  let allFramedNow = null;
  if (horizonSeconds > 0 && route.length && !complete) {
    try {
      allFramedNow = instantClear({ state, baseStats, sketches, route, horizonSeconds });
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
    }
  }
  const directProbability = Number(direct.secondsToSoftcap != null);
  const framedProbability = framed.softcapProbability ?? Number(framed.secondsToSoftcap != null);
  let decision;
  if (!route.length) decision = "no_framed";
  else if (limited || framed.threshold == null) decision = "incomplete";
  else if (!directProbability && !framedProbability) decision = "outside_window";
  else if (framedProbability > directProbability) decision = "farm_framed";
  else if (directProbability > framedProbability) decision = "start_now";
  else if (Math.abs(direct.secondsToSoftcap - framed.secondsToSoftcap) < 1) decision = "same_time";
  else decision = framed.secondsToSoftcap < direct.secondsToSoftcap ? "farm_framed" : "start_now";
  return { status: "ok", horizonSeconds, direct, framed, allFramedNow, decision, complete, limited,
    preparationSeconds: average(path => path.preparationSeconds), resources, route, ...(sampledPaths && { sampledPaths }), ...(combatSample && { combatSample }) };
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

function boardStep({ id, name, rarity }, state) {
  return { id, name, rarity, goal: remainingSketchVictories(state, id), victories: 0, fights: 0 };
}

function boardRow(id, name, rarity) {
  return { id, name, rarity, status: "ok", pendingQ: null, goalChance: null, wins: 0, credits: 0, fightSeconds: 0, resources: {} };
}

function projectBoardCandidate({ candidate, state, sketches, baseStats, assumptions, horizonSeconds, trials, maxSeconds, seed,
  trialBudget, baseline, goal, prefixes, projectPath, projectHeldPath, redrawTiming, projectPhases }) {
  const { id, name, rarity, sketch } = candidate;
  const row = boardRow(id, name, rarity);
  if (!sketch?.stats || !rarity) return { ...row, status: "unavailable", reason: "missing_sketch_data" };
  const route = [boardStep(candidate, state)];
  const firstWins = [];
  let paths;
  try {
    paths = planFightPaths({ state, sketches, baseStats, route, assumptions, horizonSeconds, trials, maxSeconds,
      seed, trialBudget, onFirstWin: prefixes && (path => firstWins.push(copyPath(path))) });
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return { ...row, status: "unavailable", reason: "reward_range" };
  }
  if (firstWins.length) {
    const cap = paths.filter(path => path.route[0].victories === path.route[0].goal);
    prefixes.set(id, { paths, firstWins, cap });
  }
  return summarizeBoardRoute({ row, paths, state, baseline, horizonSeconds, goal, stepIndex: 0, projectPath, projectHeldPath, redrawTiming, projectPhases });
}

function forecastNotes(projection) {
  return { manualMilestones: projection.manualMilestones ?? [], nextMilestone: projection.nextMilestone ?? null,
    timeSkipsUsed: projection.timeSkipsUsed ?? 0, timeSkipSeconds: projection.timeSkipSeconds ?? 0,
    ...(projection.timeSkipsHeld && projection.timeSkipsUsed > 0 && { timeSkipsHeld: true }) };
}

// The player decides when to use ready Temporal Skips before the fights, so one order applies to every
// path, including those without a win.
function summarizeBestSkipOrder({ projectHeldPath, ...options }) {
  if (!projectHeldPath || !options.paths.some(path => path.phases.length)) return summarizeFightPaths(options);
  const [now, held] = [options.projectPath, projectHeldPath].map(projectPath =>
    summarizeFightPaths({ ...options, projectPath, baseline: projectPath([]) }));
  if (now.forecast.projectedPendingQuintessence == null) return now;
  if (held.forecast.projectedPendingQuintessence == null) return now;
  const gain = (held.goalChance ?? 0) - (now.goalChance ?? 0)
    || comparePendingQuintessence(held.forecast.projectedPendingQuintessence, now.forecast.projectedPendingQuintessence, Q_RELATIVE_TOLERANCE);
  return gain > 0 ? held : now;
}

function summarizeBoardRoute({ row, paths, state, baseline, horizonSeconds, goal, stepIndex, projectPath, projectHeldPath, redrawTiming, projectPhases }) {
  const { average, resources, forecast: projection, sampledPaths, combatSample, goalChance } =
    summarizeBestSkipOrder({ paths, state, baseline, horizonSeconds, goal, projectPath, projectHeldPath });
  if (projection.projectedPendingQuintessence == null) {
    return { ...row, status: "unavailable", reason: projection.reason };
  }
  const steps = paths[0].route.map(({ id, name, rarity, goal }, index) => ({
    id, name, rarity, goal,
    wins: average(path => path.route[index].fights),
    credits: average(path => path.route[index].victories),
  }));
  const wins = steps.reduce((sum, step) => sum + step.wins, 0);
  const limit = paths.find(path => path.limit)?.limit;
  if (limit) Object.assign(row, { status: "capped", reason: limit });
  else if (paths.some(path => path.route.some(step => step.reason === "no_sampled_win"))) {
    Object.assign(row, { status: "no_sampled_win", reason: "no_sampled_win" });
  } else if (!steps[stepIndex].wins) row.status = "outside_window";
  const fightSeconds = average(path => path.preparationSeconds);
  // Only a route whose final target can be beaten is eligible for the recommendation.
  const rate = redrawTiming && steps[stepIndex].wins > 0 ? improvesRedrawRate(state, redrawTiming, {
    horizonSeconds,
    pendingQuintessence: projection.projectedPendingQuintessence,
    baselinePendingQuintessence: baseline.projectedPendingQuintessence,
    fightSeconds,
    pathPhases: paths.map(({ lanes, preparationSeconds, phases }) => ({ weight: lanes.length, preparationSeconds, phases })),
    projectPhases,
  }) : null;
  const { softcapProbability } = projection;
  return { ...row, pendingQ: projection.projectedPendingQuintessence, goalChance, secondsToSoftcap: projection.secondsToSoftcap,
    wins, credits: steps.reduce((sum, step) => sum + step.credits, 0),
    fightSeconds, resources, ...(stepIndex > 0 && { steps }),
    ...(sampledPaths && { sampledPaths }), ...(combatSample && { combatSample }),
    ...(softcapProbability != null && { softcapProbability }),
    ...(rate && { _redrawRate: rate }),
    ...forecastNotes(projection) };
}

function canSwitch(path, next, horizonSeconds, sketches) {
  return horizonSeconds - path.elapsed >= 0.033
    && getSketchFightEligibility(next.sketch, path.state).eligible
    && (path.state.availableSketches == null || visibleFarmSketchIds(path.state, sketches).has(next.id));
}

// What the ranking needs to know about a starter, without its fight paths.
function describeStarter({ id, prefix, candidates, sketches, horizonSeconds, trials }) {
  const timeAfterFirstWin = prefix.firstWins.reduce((sum, path) => sum +
    (path.lanes.length / (trials * PATHS_PER_TRIAL)) * (horizonSeconds - path.elapsed), 0);
  // Check both timings where they differ.
  const timings = [["first_win", prefix.firstWins]];
  if (prefix.cap.length && prefix.firstWins.some(path => path.route[0].victories < path.route[0].goal)) {
    timings.push(["victory_cap", prefix.cap]);
  }
  return { id, timeAfterFirstWin, timings: timings.map(([switchAfter, checkpoints]) => ({ switchAfter,
    nextIds: candidates.filter(next => next.id !== id && checkpoints.some(path => canSwitch(path, next, horizonSeconds, sketches)))
      .map(next => next.id) })) };
}

function switchOptions({ starters: found, rows, trials, goal, unrevealedIds = [] }) {
  const suggestions = [];
  const ranked = rows.filter(row => row.pendingQ != null).sort(goal ? compareGoalRows : compareBoardRows);
  const rankedIds = new Set(ranked.map(row => row.id));
  // Prioritize starters that earn an early reward, including those that give
  // little Q on their own. A fight may become winnable after those rewards.
  const starters = found.filter(({ id }) => rankedIds.has(id))
    .sort((a, b) => b.timeAfterFirstWin - a.timeAfterFirstWin || a.id.localeCompare(b.id));
  // Evaluate unrevealed targets revealed by a starter first, since they have no standalone row.
  const revealTargets = unrevealedIds
    .filter(id => starters.some(({ timings }) => timings.some(({ nextIds }) => nextIds.includes(id))))
    .map(id => ({ id }));
  const nextTargets = [...revealTargets, ...ranked];

  const limit = Math.min(MAX_SWITCH_ROUTES, Math.floor(MAX_COMBAT_TRIALS_FOR_SWITCHES / Math.max(1, trials)));
  // Walk diagonals of (next, starter) so a large board samples several top
  // targets and starters instead of spending the whole budget on ranked[0].
  const maxSum = nextTargets.length + starters.length - 2;
  for (let sum = 0; sum <= maxSum; sum++) {
    const firstNext = Math.max(0, sum - (starters.length - 1));
    const lastNext = Math.min(nextTargets.length - 1, sum);
    for (let nextIndex = firstNext; nextIndex <= lastNext; nextIndex++) {
      const { id: nextId } = nextTargets[nextIndex];
      const { id: starterId, timings } = starters[sum - nextIndex];
      for (const { switchAfter, nextIds } of timings) {
        if (!nextIds.includes(nextId)) continue;
        if (suggestions.length === limit) return { suggestions, exhaustive: false };
        suggestions.push({ starterId, nextId, switchAfter });
      }
    }
  }
  return { suggestions, exhaustive: true };
}

function projectBoardSwitch({ starter, next, prefix, switchAfter, state, sketches, assumptions, horizonSeconds, trials, maxSeconds, seed,
  trialBudget, baseline, goal, projectPath, projectHeldPath, redrawTiming, projectPhases }) {
  const checkpoints = switchAfter === "victory_cap" ? prefix.cap : prefix.firstWins;
  const row = { ...boardRow(JSON.stringify([switchAfter, starter.id, next.id]), `${starter.name} → ${next.name}`), switchAfter,
    steps: [starter, next].map(({ id, name, rarity }) => ({ id, name, rarity, wins: 0, credits: 0 })) };
  if (!next?.sketch?.stats || !next.rarity) return { ...row, status: "unavailable", reason: "missing_sketch_data" };
  const secondStep = boardStep(next, state);
  const checkedLanes = new Set(checkpoints.flatMap(path => path.lanes));
  const starts = [];
  const paths = [];
  for (const checkpoint of checkpoints) {
    const path = copyPath(checkpoint);
    path.route.push({ ...secondStep });
    path.stepIndex = 1;
    path.batch = null;
    if (canSwitch(checkpoint, next, horizonSeconds, sketches)) starts.push(path);
    else paths.push(path);
  }
  // Trials missing the switch keep the rewards of their final first-stage
  // prefix. They still count in the average, including all missed deadlines.
  for (const end of prefix.paths) {
    const lanes = end.lanes.filter(lane => !checkedLanes.has(lane));
    if (lanes.length) paths.push({ ...end, lanes, route: [...end.route, { ...secondStep }] });
  }
  try {
    paths.push(...planFightPaths({ sketches, assumptions, horizonSeconds, trials, maxSeconds, seed, trialBudget, starts }));
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return { ...row, status: "unavailable", reason: "reward_range" };
  }
  return summarizeBoardRoute({ row, paths, state, baseline, horizonSeconds, goal, stepIndex: 1, projectPath, projectHeldPath, redrawTiming, projectPhases });
}

// Fight every opponent worth farming in the game's order, as new ones are revealed, and buy shop
// upgrades from the rewards. One mean-outcome path stands in for the sampled ones of shorter routes.
function projectBoardClear({ state, sketches, baseStats, horizonSeconds, maxSeconds, seed, baseline, goal,
  redrawTiming, projectPath, projectHeldPath, projectPhases }) {
  // One mean outcome cannot tell how often a goal is reached.
  if (goal != null || !Array.isArray(state.availableSketches)) return null;
  const board = state.availableSketches.filter(id => sketches[id]?.stats);
  if (board.length < MIN_CLEAR_OPPONENTS) return null;
  let farm;
  try {
    farm = farmFreshBoard({ sketches, start: { stats: baseStats }, saved: state, board, resume: true,
      priorities: state.portfolioPriorityUnlocked ? presetFightPriorities(state.sketchPriorities, sketches) : null,
      trials: CLEAR_TRIALS, maxSeconds: Math.min(CLEAR_MAX_SECONDS, maxSeconds), waitSeconds: 0, deadlineSeconds: horizonSeconds,
      includePivot: false, includeMeditation: false, seed: `${seed}:clear` });
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return null;
  }
  if (farm.fought.length < MIN_CLEAR_OPPONENTS) return null;
  const path = { lanes: [0], phases: farm.phases, resources: {} };
  const { forecast } = summarizeBestSkipOrder({ paths: [path], state, baseline, horizonSeconds, projectPath, projectHeldPath });
  const pendingQ = forecast.projectedPendingQuintessence;
  if (pendingQ == null) return null;
  const rate = redrawTiming && improvesRedrawRate(state, redrawTiming, {
    horizonSeconds, pendingQuintessence: pendingQ, baselinePendingQuintessence: baseline.projectedPendingQuintessence,
    fightSeconds: farm.seconds, checkpoints: CLEAR_CHECKPOINTS, projectPhases,
    pathPhases: [{ weight: 1, preparationSeconds: farm.seconds, phases: farm.phases }],
  });
  const steps = farm.fought.map(({ id, wins, credits }) => ({ id, name: sketches[id].name ?? id, rarity: sketches[id].rarity, wins, credits }));
  const sum = key => steps.reduce((total, step) => total + step[key], 0);
  return { ...boardRow("clear_board", "Clear the board", null), clear: true, steps,
    pendingQ, secondsToSoftcap: forecast.secondsToSoftcap, wins: sum("wins"), credits: sum("credits"), fightSeconds: farm.seconds,
    ...(rate && { _redrawRate: rate }), ...forecastNotes(forecast) };
}

function compareBoardRows(a, b) {
  return comparePendingQuintessence(b.pendingQ, a.pendingQ) || a.id.localeCompare(b.id);
}

function compareGoalRows(a, b) {
  return (b.goalChance ?? -1) - (a.goalChance ?? -1) || compareBoardRows(a, b);
}

function preferBoardRow(a, b) {
  const complexity = row => (row.clear ? 2 : row.switchAfter ? 1 : 0);
  return complexity(a) - complexity(b) || a.id.localeCompare(b.id);
}

function replacePivotSlot(state, sketches, fromId, toId) {
  const from = sketches[fromId];
  const to = sketches[toId];
  const board = sketchIds(state.availableSketches);
  if (!from || !to?.stats || !board.includes(fromId) || board.includes(toId)) return null;
  const counts = state.availableSketchCountsByRarity;
  const changedRarity = from.rarity !== to.rarity && counts;
  return {
    ...state,
    availableSketches: board.map(id => id === fromId ? toId : id),
    ...(changedRarity && {
      availableSketchCountsByRarity: {
        ...counts,
        [from.rarity]: Math.max(0, toNumber(counts[from.rarity]) - 1),
        [to.rarity]: toNumber(counts[to.rarity]) + 1,
      },
    }),
  };
}

function forecastablePivotRow(row, goal) {
  return row?.pendingQ != null && ["ok", "outside_window", "no_sampled_win"].includes(row.status)
    && (!goal || row.goalChance != null);
}

// Compare farming either occupant of a known slot through the same redraw deadline.
// The keep forecast is already computed by Most Q. Each new forecast gets its own
// share of the combat budget, independent of how difficult the other slots are.
export function createPivotQOutlook({ state, sketches, baseStats, qPlan,
  assumptions = combatAssumptionsFromSave(state), maxSeconds = 300, seed = "board-q" }) {
  const horizonSeconds = qPlan.horizonSeconds;
  const goal = qPlan.goalAmount == null ? null : readAmount(qPlan.goalAmount);
  const rows = new Map(qPlan.rows.map(row => [row.id, row]));
  const compare = (a, b) => (goal ? a.goalChance - b.goalChance : 0)
    || comparePendingQuintessence(a.pendingQ, b.pendingQ, Q_RELATIVE_TOLERANCE);
  const best = (fight, idle) => compare(fight, idle) > 0 ? fight : idle;
  const idle = (pendingQ, goalChance) => ({ pendingQ, goalChance, credits: 0, fightSeconds: 0 });

  return {
    compare,
    evaluate(fromId, toId, slots) {
      const current = rows.get(fromId);
      if (!forecastablePivotRow(current, goal)) return null;
      const pivotState = replacePivotSlot(state, sketches, fromId, toId);
      if (!pivotState || !getSketchFightEligibility(sketches[toId], pivotState).eligible
          || !visibleFarmSketchIds(pivotState, sketches).has(toId)) return null;
      const baseline = projectBaseline(pivotState, horizonSeconds);
      if (baseline.projectedPendingQuintessence == null) return null;
      const trialBudget = Math.floor(MAX_COMBAT_TRIALS_FOR_PIVOTS / slots);
      const sampleTrials = Math.min(12, Math.floor(trialBudget / 2));
      if (sampleTrials < 1) return null;
      const sketch = sketches[toId];
      const replacement = projectBoardCandidate({
        candidate: { id: toId, name: sketch.name ?? toId, rarity: sketch.rarity, sketch },
        state: pivotState, sketches, baseStats, assumptions, horizonSeconds,
        trials: sampleTrials, maxSeconds, seed: `${seed}:board-q`, trialBudget, baseline, goal,
        projectPath: createPathProjector(pivotState, horizonSeconds),
        projectHeldPath: canHoldTimeSkips(pivotState) ? createPathProjector(pivotState, horizonSeconds, "hold") : null,
      });
      if (!forecastablePivotRow(replacement, goal)) return null;
      const keep = best(current, idle(qPlan.baseline, qPlan.baselineGoalChance));
      const pivot = best(replacement, idle(baseline.projectedPendingQuintessence,
        goal ? Number(reachesGoal(baseline.projectedPendingQuintessence, goal)) : null));
      return {
        horizonSeconds,
        improves: compare(pivot, keep) > 0,
        goalAmount: qPlan.goalAmount,
        keep: { pendingQ: keep.pendingQ, goalChance: keep.goalChance, credits: keep.credits },
        pivot: { pendingQ: pivot.pendingQ, goalChance: pivot.goalChance, credits: pivot.credits },
      };
    },
  };
}

// Prepare a comparison whose opponents and routes can be projected in any order
// and on any thread. Without candidates, the result is already final.
export function createBoardQRun({ state, sketches = {}, baseStats = state?.playerStats, rows = [],
  assumptions = combatAssumptionsFromSave(state), farmSeconds, trials = 12, maxSeconds = 300, seed = "board-q",
  pendingQGoal = null, redrawTiming = null }) {
  const horizonSeconds = Number(farmSeconds);
  const hasGoal = pendingQGoal != null;
  const parsedGoal = hasGoal ? readAmount(pendingQGoal) : null;
  const goal = parsedGoal?.m ? parsedGoal : null;
  const result = { status: "unavailable", horizonSeconds: Number.isFinite(horizonSeconds) ? horizonSeconds : null,
    baseline: null, bestId: null, complete: false, rows: [], routes: [], routesComplete: false,
    goalAmount: goal?.toString() ?? null, baselineGoalChance: null, goalDecisionAvailable: hasGoal ? false : null };
  if (!isFullSteamSave(state)) return { result: { ...result, reason: "steam_only" } };
  if (!Number.isFinite(horizonSeconds) || horizonSeconds <= 0) return { result: { ...result, reason: "invalid_window" } };
  if (hasGoal && goal == null) return { result: { ...result, reason: "invalid_pending_q_goal" } };

  const baseline = projectBaseline(state, horizonSeconds);
  if (baseline.projectedPendingQuintessence == null) return { result: { ...result, reason: baseline.reason } };
  result.baseline = baseline.projectedPendingQuintessence;
  if (goal != null) result.baselineGoalChance = Number(reachesGoal(result.baseline, goal));
  result.baselineSecondsToSoftcap = baseline.secondsToSoftcap;
  result.baselineNotes = forecastNotes(baseline);
  if (state.availableSketches == null && !rows.length) return { result: { ...result, reason: "missing_board" } };
  const unrevealed = unrevealedSketchIds(state, sketches);
  const allCandidates = boardCandidates(state, sketches, rows);
  const candidates = allCandidates.filter(({ id }) => !unrevealed.has(id));
  const unrevealedCandidates = allCandidates.filter(({ id }) => unrevealed.has(id));
  const candidateById = new Map(allCandidates.map(candidate => [candidate.id, candidate]));
  if (candidates.length && (!baseStats || !Number.isFinite(toNumber(baseStats.maxHp, NaN)))) {
    return { result: { ...result, reason: "missing_player_stats" } };
  }

  // Reserve the same allowance for every eligible target so an early long
  // streak cannot take the samples needed to evaluate the rest of the board.
  const simulatedCount = candidates.filter(({ sketch, rarity }) => sketch?.stats && rarity).length;
  const trialBudget = Math.floor(MAX_COMBAT_TRIALS_PER_COMPARISON / Math.max(1, simulatedCount));
  const sampleTrials = Math.min(trialBudget, Math.max(1, Math.min(24, Math.floor(toNumber(trials, 12)))));
  const prefixes = simulatedCount > 0 && allCandidates.length > 1 ? new Map() : null;
  const activeRedrawTiming = !hasGoal && redrawTiming?.status === "now" ? redrawTiming : null;
  const projectionOptions = { state, sketches, assumptions, horizonSeconds, trials: sampleTrials, maxSeconds,
    seed: `${seed}:board-q`, baseline, goal, projectPath: createPathProjector(state, horizonSeconds),
    projectHeldPath: canHoldTimeSkips(state) ? createPathProjector(state, horizonSeconds, "hold") : null,
    redrawTiming: activeRedrawTiming, projectPhases: createHorizonProjector(state) };
  function project(index) {
    const candidate = candidates[index];
    const row = projectBoardCandidate({ ...projectionOptions, candidate, baseStats, trialBudget, prefixes });
    const prefix = prefixes?.get(candidate.id);
    return { row, starter: prefix ? describeStarter({ id: candidate.id, prefix, candidates: allCandidates, sketches, horizonSeconds, trials: sampleTrials }) : null };
  }
  function route({ starterId, nextId, switchAfter }, switchBudget) {
    // Another thread may have projected this starter.
    if (!prefixes.has(starterId)) project(candidates.findIndex(({ id }) => id === starterId));
    const [starter, next] = [starterId, nextId].map(id => candidateById.get(id));
    return projectBoardSwitch({ ...projectionOptions, starter, next, prefix: prefixes.get(starterId), switchAfter, trialBudget: switchBudget });
  }
  const clear = () => projectBoardClear({ ...projectionOptions, baseStats });
  const visibleNow = visibleFarmSketchIds(state, sketches).size;
  const canRevealMore = projectedRows => projectedRows.some(row => row.wins > 0
    && visibleFarmSketchIds({ ...state, sketchVictories: { ...state.sketchVictories, [row.id]: 1 } }, sketches).size > visibleNow);
  return { result, candidates, unrevealedCandidates, canRevealMore, goal, trials: sampleTrials, redrawTiming: activeRedrawTiming, project, route, clear };
}

const serialLanes = run => ({
  projectAll: () => run.candidates.map((_, index) => run.project(index)),
  projectRoutes: (suggestions, trialBudget) => suggestions.map(suggestion => run.route(suggestion, trialBudget)),
  close() {},
});

export function compareBoardQ(options, openLanes = serialLanes) {
  const run = createBoardQRun(options);
  if (!run.candidates) return run.result;
  const { result, goal, trials, unrevealedCandidates, canRevealMore } = run;
  const hasGoal = goal != null;
  const lanes = openLanes(run, options);
  try {
    const projections = lanes.projectAll();
    result.rows = projections.map(({ row }) => row);
    const { suggestions, exhaustive } = switchOptions({
      starters: projections.flatMap(({ starter }) => starter ?? []),
      rows: result.rows,
      trials,
      goal,
      unrevealedIds: unrevealedCandidates.map(({ id }) => id),
    });
    const switchBudget = Math.floor(MAX_COMBAT_TRIALS_FOR_SWITCHES / Math.max(1, suggestions.length));
    result.routes = lanes.projectRoutes(suggestions, switchBudget);
    result.routesComplete = exhaustive && result.routes.every(row => row.status === "ok" || row.status === "outside_window");
  } finally {
    lanes.close();
  }
  const clear = run.clear();
  if (clear) result.routes.push(clear);
  const compared = [...result.rows, ...result.routes];
  result.complete = result.routesComplete && result.rows.every(row => row.status === "ok" || row.status === "outside_window");
  if (unrevealedCandidates.length) {
    result.unrevealedCount = unrevealedCandidates.length;
    const evaluatedNextIds = new Set(result.routes
      .filter(row => row.status === "ok" || row.status === "outside_window" || row.status === "no_sampled_win")
      .map(row => row.steps?.[1]?.id)
      .filter(Boolean));
    // Opponents the route saw but did not fight still have no Q estimate.
    for (const { id } of clear?.steps ?? []) evaluatedNextIds.add(id);
    const unevaluatedUnrevealed = unrevealedCandidates.filter(({ id }) => !evaluatedNextIds.has(id));
    if (unevaluatedUnrevealed.length && canRevealMore(result.rows)) {
      result.unevaluatedUnrevealedCount = unevaluatedUnrevealed.length;
      result.complete = false;
    }
  }
  if (hasGoal) result.goalDecisionAvailable = result.complete && compared.every(row => row.goalChance != null);

  // A partial mean-Q plan can recommend the explicitly modeled prefix followed by synthesis.
  const ranked = compared.filter(row => hasGoal ? row.goalChance != null
    : (row.clear ? row.wins : row.steps?.[1].wins ?? row.wins) > 0 && row.pendingQ != null)
    .sort(hasGoal ? compareGoalRows : compareBoardRows);
  const leading = ranked[0];
  const maximum = leading?.pendingQ ?? result.baseline;
  const chanceGain = hasGoal && leading ? leading.goalChance - result.baselineGoalChance : 0;
  const improvesBaseline = (!hasGoal || result.goalDecisionAvailable)
    && (chanceGain > 0 || chanceGain === 0 && comparePendingQuintessence(maximum, result.baseline, Q_RELATIVE_TOLERANCE) > 0);
  const ties = improvesBaseline ? ranked.filter(row =>
    (!hasGoal || leading.goalChance === row.goalChance) &&
    comparePendingQuintessence(maximum, row.pendingQ, Q_RELATIVE_TOLERANCE) === 0) : [];
  let best = ties.sort(preferBoardRow)[0];
  if (best && !hasGoal && comparePendingQuintessence(best.pendingQ, result.baseline, MIN_FARM_GAIN) === 0) {
    best = undefined;
    result.negligibleGain = true;
  }
  if (run.redrawTiming) {
    const [rateWinner] = ranked.filter(row => row._redrawRate && !row._redrawRate.unsupported)
      .sort((a, b) => {
        const diff = (b._redrawRate.logRate ?? -Infinity) - (a._redrawRate.logRate ?? -Infinity);
        return Math.abs(diff) > 1e-12 ? diff : preferBoardRow(a, b);
      });
    if (rateWinner) {
      best = rateWinner;
      result.improvesRedrawRate = true;
      delete result.negligibleGain;
      const { horizonSeconds, pendingQuintessence, baselinePendingQuintessence, forecast } = rateWinner._redrawRate;
      if (horizonSeconds !== result.horizonSeconds) {
        result.recommended = { horizonSeconds, pendingQ: pendingQuintessence, baseline: baselinePendingQuintessence,
          notes: forecastNotes(forecast) };
      }
    } else {
      if (ranked.some(row => row._redrawRate?.unsupported)) result.complete = false;
      result.improvesRedrawRate = Boolean(best?._redrawRate?.unsupported);
    }
  }
  for (const row of compared) delete row._redrawRate;
  result.bestId = best?.id ?? null;
  const decisionSample = best?.combatSample ?? [...result.rows, ...result.routes]
    .filter(row => row.combatSample && row.pendingQ != null).sort(compareBoardRows)[0]?.combatSample;
  if (decisionSample) result.combatSample = decisionSample;
  result.status = "ok";
  return result;
}
