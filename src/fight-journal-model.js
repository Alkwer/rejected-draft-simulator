// @ts-check
import { createContinuedFight } from "./combat.js";
import { confidenceInterval95 } from "./combat/math.js";
import { cleanSlateStatuses } from "./combat/statuses.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { cleanSlateRules } from "./fight-chain.js";
import { freshFarmAssumptions } from "./long-farm-plan.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { createRng } from "./rng.js";
import { normalizeStats, projectionStateFromSave, sketchIds } from "./save.js";

const TRIALS = 300;
const MIN_TRIALS = 60;
const MAX_SECONDS = 600;
/** Wall-clock limit for one fight's simulations, so a regeneration wall cannot hold the worker. */
const FIGHT_BUDGET_MS = 1500;
/** Above this share of unfinished simulations the forecast says too little about a finished fight. */
const MAX_TIMEOUT_RATE = 0.05;
/** The countdown follows game ticks, so it can lag the clock a little between two saves. */
const SPEEDUP_TOLERANCE_SECONDS = 1;
const FLOW_STATE_MS = 5000;
/** Auto Challenge starts the next fight on the frame after a win. */
const CONTINUES_WITHIN_MS = 1000;
/** Chance of a false alarm across all opponents compared together. */
const FALSE_ALARM = 0.01;
const MIN_FIGHTS = 5;
const CALIBRATION_BANDS = 10;
const AUTOMATIC_MODES = ["autoChallenge", "autoRetry"];

/** @typedef {{ hp: number, statuses: Record<string, number> } | null} Carried What a win leaves for the next fight. Null starts fresh. */
/** @typedef {{ encounterId: string, targetId: string | null, outcome: "win" | "loss", startedAt: number, endedAt: number }} FightResult */
/** @typedef {{ encounterId: string, outcome: "win" | "loss", endedAt: number, lastWinAt: number }} LastFight */
/** @typedef {"fresh" | "continued" | "unknown"} FightStart */
/** @typedef {FightResult & { start: FightStart, flow: boolean }} OrderedFight */
/** @typedef {{ at: number, targetId: string, outcome: "win" | "loss", seconds: number, low: number, high: number }} JudgedFight */

/** @param {string} id */
function encounterNumber(id) {
  const match = /-(\d+)$/.exec(id);
  return match ? Number(match[1]) : NaN;
}

/**
 * Put new results after the last known fight and work out how each one started. Steam carries health and
 * statuses over a win to the next automatic fight, whoever the opponent is. A loss leads to a fresh start.
 * A missing number means an unseen fight, such as one the player left, so the start is unknown.
 * @param {FightResult[]} results @param {LastFight | null} last
 * @returns {{ fights: OrderedFight[], last: LastFight | null }}
 */
export function orderFights(results, last) {
  /** @type {OrderedFight[]} */
  const fights = [];
  for (const result of results) {
    if (last && result.endedAt <= last.endedAt) continue;
    const follows = last !== null && encounterNumber(result.encounterId) === encounterNumber(last.encounterId) + 1;
    /** @type {FightStart} */
    let start = "unknown";
    if (follows && last?.outcome === "loss") start = "fresh";
    else if (follows && last && result.startedAt - last.endedAt <= CONTINUES_WITHIN_MS) start = "continued";
    fights.push({ ...result, start, flow: follows && last !== null && result.startedAt - last.lastWinAt < FLOW_STATE_MS });
    last = { encounterId: result.encounterId, outcome: result.outcome, endedAt: result.endedAt,
      lastWinAt: result.outcome === "win" ? result.endedAt : last?.lastWinAt ?? 0 };
  }
  return { fights, last };
}

/** @param {any} save */
const activeSpeedup = save => combatAssumptionsFromSave(save).battleSpeedup || null;

/** When the Battle Speedup of this save runs out, or 0 without one. @param {any} save */
export function battleSpeedupEnd(save) {
  const speedup = activeSpeedup(save);
  return speedup ? save.meta.savedAt + speedup.remainingSeconds * 1000 : 0;
}

/**
 * The Battle Speedup a fight between two saves started with, once per save's build. Null when it was switched on or
 * off around the fight, because the save does not say when.
 * @param {any} before @param {any} after @param {number} earlierEnd
 * @returns {(startedAt: number) => { battleSpeedup?: { multiplier: number, remainingSeconds: number } }[] | null}
 */
function battleSpeedupAt(before, after, earlierEnd) {
  const [end, endAfter] = [battleSpeedupEnd(before), battleSpeedupEnd(after)];
  const stored = (/** @type {any} */ save) => Number(save.state.battleSpeedupSeconds) || 0;
  const steady = stored(after) >= stored(before) && (endAfter
    ? end > 0 && Math.abs(endAfter - end) <= SPEEDUP_TOLERANCE_SECONDS * 1000
    : end <= after.meta.savedAt + SPEEDUP_TOLERANCE_SECONDS * 1000);
  return startedAt => {
    // A fight older than the first save can have seen a speedup start or run out that this pair does not show.
    if (!steady || startedAt < before.meta.savedAt && (end > 0 || startedAt < earlierEnd)) return null;
    const remainingSeconds = (end - startedAt) / 1000;
    if (remainingSeconds <= 0) return [{}, {}];
    return [before, after].map(save => ({ battleSpeedup: { multiplier: (activeSpeedup(save) ?? activeSpeedup(before))?.multiplier ?? 1, remainingSeconds } }));
  };
}

/**
 * Forecast each fight from the state it really started in. The health and statuses after a win are not in the save,
 * so the simulated wins of one fight supply the starting states of the next. Rewards change the build between two
 * saves, so every fight is forecast with the stats of both and the result is the range between them.
 * @param {{ before: any, after: any, sketches: Record<string, any>, fights: OrderedFight[], carried?: Carried[][] | null, speedupEnd?: number, trials?: number }} input
 *   speedupEnd: when the last Battle Speedup seen before `before` was due to run out
 * @returns {{ judged: JudgedFight[], carried: Carried[][] | null }}
 */
export function judgeFights({ before, after, sketches, fights, carried = null, speedupEnd = 0, trials = TRIALS }) {
  const setups = [before, after].map(save => {
    const state = projectionStateFromSave(save);
    return { player: normalizeStats(state.playerStats), assumptions: freshFarmAssumptions(state), cleanSlate: cleanSlateRules(state) };
  });
  // A manual fight starts fresh and without Flow State. Only an automatic mode carries a win over.
  const automatic = [before, after].every(({ state }) => AUTOMATIC_MODES.some(mode => state[`${mode}Active`] === true && state[`${mode}Unlocked`] === true));
  const speedupAt = battleSpeedupAt(before, after, speedupEnd);
  const known = new Set(sketchIds(before.state.glossaryUnlocks) ?? []);
  /** @type {JudgedFight[]} */
  const judged = [];
  for (const { encounterId, targetId, outcome, startedAt, endedAt, start, flow } of fights) {
    const sketch = targetId !== null && Object.hasOwn(sketches, targetId) ? sketches[targetId] : null;
    /** @type {Carried[][] | null} */
    const starts = start === "fresh" ? [[null], [null]] : start === "continued" && automatic ? carried : null;
    carried = null;
    const speedup = speedupAt(startedAt);
    if (sketch && targetId !== null && starts && speedup) {
      const runs = setups.map(({ player, assumptions, cleanSlate }, index) => {
        const fight = createContinuedFight({ player, enemy: enemyFromSketch(sketch, targetId), maxSeconds: MAX_SECONDS,
          assumptions: { ...assumptions, ...speedup[index], flowStateActive: flow && automatic, flowStateKnownTargetIds: known.has(targetId) ? [targetId] : [] } });
        return simulateFrom(fight, starts[index], { seed: `${encounterId}:${startedAt}:${index}`, trials, cleanSlate });
      });
      if (runs.every(run => run.timeouts <= MAX_TIMEOUT_RATE * run.trials)) {
        const finished = runs.map(run => ({ wins: run.wins, of: run.trials - run.timeouts }));
        judged.push({ at: endedAt, targetId, outcome, seconds: (endedAt - startedAt) / 1000,
          // A sample without a loss does not prove a certain win. The range keeps both readings.
          low: Math.min(...finished.map(({ wins, of }) => (wins ? (wins + 0.5) / (of + 1) : 0))),
          high: Math.max(...finished.map(({ wins, of }) => (wins === of ? 1 : (wins + 0.5) / (of + 1)))) });
      }
      // A win the model never saw leaves no state to continue from.
      if (outcome === "win" && runs.every(run => run.left.length)) carried = runs.map(run => run.left);
    }
    if (outcome === "win" && targetId !== null) known.add(targetId);
  }
  return { judged, carried };
}

/**
 * @param {ReturnType<typeof createContinuedFight>} fight @param {Carried[]} starts
 * @param {{ seed: string, trials: number, cleanSlate: any }} options
 */
function simulateFrom(fight, starts, { seed, trials, cleanSlate }) {
  const deadline = performance.now() + FIGHT_BUDGET_MS;
  /** @type {Carried[]} */
  const left = [];
  let wins = 0;
  let timeouts = 0;
  let done = 0;
  while (done < trials && (done < MIN_TRIALS || performance.now() < deadline)) {
    let start = starts[done % starts.length];
    if (start && cleanSlate) start = { hp: start.hp, statuses: cleanSlateStatuses(createRng(`${seed}:${done}:clean-slate`), start.statuses, cleanSlate) };
    const result = fight(`${seed}:${done}`, start);
    done += 1;
    if (result.winner === "timeout") timeouts += 1;
    else if (result.winner === "player") {
      wins += 1;
      left.push(result.playerHp > 0 ? { hp: result.playerHp, statuses: result.playerStatuses } : null);
    }
  }
  return { wins, timeouts, trials: done, left };
}

/** Win counts less likely than this are left out. Even 25,000 fights lose far less than the test for luck can notice. */
const NEGLIGIBLE = 1e-18;

/**
 * Chance of at most `count` successes among independent trials with the given chances.
 * Only win counts that can still matter are carried along, so a full journal takes milliseconds instead of seconds.
 * @param {number[]} chances @param {number} count
 */
export function chanceAtMost(chances, count) {
  if (count < 0) return 0;
  if (count >= chances.length) return 1;
  const totals = new Float64Array(count + 1);
  totals[0] = 1;
  let first = 0;
  let last = 0;
  for (const chance of chances) {
    last = Math.min(count, last + 1);
    for (let wins = last; wins > first; wins -= 1) totals[wins] = totals[wins] * (1 - chance) + totals[wins - 1] * chance;
    totals[first] *= 1 - chance;
    while (first <= last && totals[first] < NEGLIGIBLE) totals[first++] = 0;
    if (first > last) return 0;
    while (totals[last] < NEGLIGIBLE) totals[last--] = 0;
  }
  return Math.min(1, totals.reduce((sum, value) => sum + value, 0));
}

/** @param {JudgedFight[]} items @param {number} groups How many groups are compared together. */
function compareWins(items, groups) {
  const wins = items.filter(({ outcome }) => outcome === "win").length;
  const losses = items.length - wins;
  const expectedLow = items.reduce((sum, { low }) => sum + low, 0);
  const expectedHigh = items.reduce((sum, { high }) => sum + high, 0);
  const tail = wins < expectedLow ? chanceAtMost(items.map(({ low }) => low), wins)
    : wins > expectedHigh ? chanceAtMost(items.map(({ high }) => 1 - high), losses) : 1;
  const threshold = FALSE_ALARM / Math.max(1, groups) / 2;
  return { fights: items.length, wins, expectedLow, expectedHigh, differs: items.length >= MIN_FIGHTS && tail < threshold };
}

/**
 * Compare forecast and recorded win rates across all opponents, grouped by the forecast chance. A small error that
 * every opponent shares shows up here before any single opponent has enough fights.
 * @param {JudgedFight[]} fights
 */
export function summarizeCalibration(fights) {
  /** @type {JudgedFight[][]} */
  const bands = Array.from({ length: CALIBRATION_BANDS }, () => []);
  for (const fight of fights) bands[Math.min(CALIBRATION_BANDS - 1, Math.floor((fight.low + fight.high) / 2 * CALIBRATION_BANDS))].push(fight);
  const used = bands.filter(items => items.length).length;
  return bands.flatMap((items, index) => {
    if (!items.length) return [];
    const row = compareWins(items, used);
    const { lower, upper } = confidenceInterval95(row.wins / row.fights, row.fights);
    return [{ from: index / CALIBRATION_BANDS, to: (index + 1) / CALIBRATION_BANDS, ...row, lower, upper }];
  });
}

/**
 * Compare recorded and forecast wins per opponent. `differs` marks a gap that luck explains less than once in a
 * hundred complete comparisons, measured from the nearer end of the forecast range.
 * @param {JudgedFight[]} fights
 */
export function summarizeFights(fights) {
  /** @type {Map<string, JudgedFight[]>} */
  const groups = new Map();
  for (const fight of fights) {
    const group = groups.get(fight.targetId);
    if (group) group.push(fight); else groups.set(fight.targetId, [fight]);
  }
  const rows = [...groups].map(([targetId, items]) => {
    return { targetId, ...compareWins(items, groups.size),
      lastAt: items.reduce((latest, { at }) => Math.max(latest, at), 0) };
  }).sort((a, b) => Number(b.differs) - Number(a.differs) || b.fights - a.fights || a.targetId.localeCompare(b.targetId));
  const sum = (/** @type {"fights" | "wins" | "expectedLow" | "expectedHigh"} */ key) => rows.reduce((total, row) => total + row[key], 0);
  return { rows, total: { fights: sum("fights"), wins: sum("wins"), expectedLow: sum("expectedLow"), expectedHigh: sum("expectedHigh") } };
}
