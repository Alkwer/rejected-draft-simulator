// @ts-check
import { artistFromState, currentArtistOdds, planArtist, universeProgress } from "./artist-plan.js";
import { expectedSecondsPerWin } from "./farm-timing.js";
import { nextRedrawStart } from "./redraw-farm-plan.js";
import { farmFreshBoard, presetFightPriorities, presetLoadout } from "./redraw-q-presets.js";
import { rolledBoard } from "./run-journal.js";
import { normalizeStats, toNumber } from "./save.js";

/** A lost fight costs only its time and the wait after it, so a small chance is worth trying once a win takes this long. */
const MAX_SECONDS_PER_WIN = 600;
const ODDS_TRIALS = 200;
const PLAN_TRIALS = 100;
/** Run lengths ahead of the save to look at. A longer run adds little and rarely fits in one sitting. */
const OUTLOOK_SECONDS = [1800, 3600, 7200, 14400];

/** @typedef {{ seconds: number, winRate: number, worthwhile: boolean }} OutlookPoint `seconds` counts from the save. */

/** A ready fight counts at any length. @param {any} odds @param {any} state */
const isWorthwhile = (odds, state) => odds.ready || expectedSecondsPerWin(odds, state) <= MAX_SECONDS_PER_WIN;

/**
 * Odds against the Artist when this run goes on, from playing the same board anew for that long.
 * @param {{ state: any, sketches: Record<string, any>, seed: string }} options @returns {OutlookPoint[]}
 */
function runOutlook({ state, sketches, seed }) {
  const start = nextRedrawStart(state, normalizeStats(state.playerStats), { alreadyRedrawn: true });
  const board = rolledBoard(state).filter(id => Object.hasOwn(sketches, id));
  const elapsed = toNumber(state.activeTime) + toNumber(state.offlineTime);
  /** @type {any} */
  const priorities = state.portfolioPriorityUnlocked ? presetFightPriorities(state.sketchPriorities, sketches) : null;
  /** @type {OutlookPoint[]} */
  const points = [];
  for (const seconds of OUTLOOK_SECONDS) {
    const length = elapsed + seconds;
    const farm = farmFreshBoard({ sketches, start, saved: state, loadout: presetLoadout(state), board, priorities,
      trials: 8, maxSeconds: 60, waitSeconds: length, deadlineSeconds: length, seed: `${seed}:artist-outlook` });
    const odds = currentArtistOdds({ state, baseStats: farm.stats, minTrials: ODDS_TRIALS });
    if (!odds) break;
    points.push({ seconds, winRate: odds.winRate, worthwhile: isWorthwhile(odds, state) });
    if (points.at(-1)?.worthwhile && odds.winRate >= 0.5) break;
  }
  return points;
}

/**
 * What to do when the player wants to beat this universe's Artist, or null for a save without one.
 * `fight`: a win is likely within minutes of trying. `farm`: this run gets there, with the opponent that helps the most
 * for its time when one stands out. `build`: this run does not get there, so Q for permanent upgrades comes first.
 * @param {{ state: any, baseStats: Record<string, any>, sketches: Record<string, any>, seed: string }} options
 */
export function planArtistGoal({ state, baseStats, sketches, seed }) {
  if (!artistFromState(state)) return null;
  const progress = universeProgress(state, sketches);
  if (progress?.beaten) return { status: /** @type {const} */ ("beaten") };
  if (!progress?.unlocked) return { status: /** @type {const} */ ("locked"), unlock: /** @type {any} */ (progress?.unlock) };
  const odds = /** @type {NonNullable<ReturnType<typeof currentArtistOdds>>} */ (currentArtistOdds({ state, baseStats, minTrials: ODDS_TRIALS }));
  if (isWorthwhile(odds, state)) return { status: /** @type {const} */ ("fight"), odds, secondsPerWin: expectedSecondsPerWin(odds, state) };
  const outlook = runOutlook({ state, sketches, seed });
  if (!outlook.some(point => point.worthwhile)) return { status: /** @type {const} */ ("build"), odds, outlook };
  const { gains } = /** @type {any} */ (planArtist({ state, baseStats, sketches, trials: PLAN_TRIALS }));
  const farms = (gains?.options ?? []).filter((/** @type {any} */ option) => option.kind === "farm" && Number(option.seconds) > 0);
  const speed = (/** @type {any} */ option) => Math.log(gains.from / option.needed) / option.seconds;
  const best = farms.length ? farms.reduce((/** @type {any} */ a, /** @type {any} */ b) => (speed(b) > speed(a) ? b : a)) : null;
  return { status: /** @type {const} */ ("farm"), odds, outlook, farm: best && { id: best.id, name: best.name, from: gains.from, needed: best.needed, seconds: best.seconds } };
}
