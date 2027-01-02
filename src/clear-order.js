// @ts-check
import { runMonteCarlo } from "./combat.js";
import { buildSteamEnemy, enemyFromSketch } from "./combat/steam-encounter.js";
import { addFarmGeneratorIncome, farmSeconds } from "./farm-timing.js";
import { chainedFightOdds } from "./fight-chain.js";
import { freshFarmAssumptions, prepareFarmTools, unavailableReason, visibleFarmSketchIds } from "./long-farm-plan.js";
import { RewardProjectionError } from "./rewards.js";
import { projectRouteEconomy, projectVictories } from "./route.js";
import { sketchIds, toNumber } from "./save.js";
import { steamShopUpgrades } from "./steam-economy-data.js";
import { getSketchFightEligibility } from "./tool-rules.js";
import { maxSketchVictories, remainingSketchVictories } from "./victory-limit.js";

/** The game's number for a sketch without one. It sorts after every number a player can set. */
const UNNUMBERED = 9;
/** Auto Retry keeps fighting the same sketch, so an opponent below this win chance holds up the whole run. */
export const MIN_WIN_RATE = 0.1;
const TRIALS = 32;
const SEARCH_TRIALS = 16;
const BUDGET_MS = 20_000;
/** A shorter clear time has to beat the noise of the sampled fights to be worth new numbers. */
const MIN_GAIN = 0.02;

/** @typedef {Record<string, number>} Priorities */
/** @typedef {{ id: string, seconds: number, maxed: boolean }} Step */
/** @typedef {{ steps: Step[], maxed: number, credits: number, seconds: number, stuckAt: string | null }} Replay */

/** @param {any} state */
const auditLimit = state => (state.reviewAuditUnlocked && state.autoAdvanceUnlocked ? toNumber(state.reviewAuditLimit) : 0);

/**
 * The sketch Steam's Auto-Advance fights next: those below the Review Audit limit first, then the lowest number,
 * then catalog order. 0 skips a sketch.
 * @param {string[]} ids candidates in catalog order @param {Priorities} priorities @param {any} state
 */
export function nextByPriority(ids, priorities, state) {
  const limit = auditLimit(state);
  const key = (/** @type {string} */ id) => [toNumber(state.sketchVictories?.[id]) < limit ? 0 : 1, priorities[id] ?? UNNUMBERED];
  /** @type {string | null} */
  let best = null;
  for (const id of ids) {
    if (priorities[id] === 0) continue;
    if (best === null) best = id;
    else {
      const [a, b] = [key(id), key(best)];
      if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) best = id;
    }
  }
  return best;
}

/** @param {Replay} a @param {Replay} b negative when `a` is the better run */
export function compareRuns(a, b) {
  return b.maxed - a.maxed || b.credits - a.credits || a.seconds - b.seconds;
}

/**
 * Cuts an order into at most `levels` consecutive groups. Steam fights a group in catalog order, so each cut avoids
 * the pairs that would swap. A pair costs the time of the slower sketch that would jump ahead.
 * @param {{ id: string, seconds: number }[]} order @param {string[]} catalog @param {number} levels @returns {Priorities}
 */
export function groupOrder(order, catalog, levels) {
  const count = order.length;
  const rank = new Map(catalog.map((id, index) => [id, index]));
  const place = order.map(({ id }) => rank.get(id) ?? catalog.length);
  // cost[end] for a group starting at `start`, extended one sketch at a time.
  const swapCost = order.map((_, start) => {
    const costs = [];
    let total = 0;
    for (let end = start; end < count; end++) {
      for (let earlier = start; earlier < end; earlier++) if (place[end] < place[earlier]) total += 1 + order[end].seconds;
      costs[end] = total;
    }
    return costs;
  });
  /** best[start] = cheapest grouping of the sketches from `start` on, using the groups left. */
  let best = Array.from({ length: count + 1 }, (_, start) => ({ cost: start === count ? 0 : Infinity, cuts: /** @type {number[]} */ ([]) }));
  for (let used = 0; used < levels; used++) {
    best = best.map((current, start) => {
      let choice = current;
      for (let end = start; end < count; end++) {
        const rest = best[end + 1];
        const cost = swapCost[start][end] + rest.cost;
        if (cost < choice.cost) choice = { cost, cuts: [end + 1, ...rest.cuts] };
      }
      return choice;
    });
  }
  /** @type {Priorities} */
  const priorities = {};
  let start = 0;
  for (const [index, end] of best[0].cuts.entries()) {
    for (; start < end; start++) priorities[order[start].id] = index + 1;
  }
  return priorities;
}

/**
 * The fight priorities that max this board soonest. Every candidate is replayed with Steam's own picking rules, so
 * rewards, purchases, unlocked tools and generator income from earlier fights count for the later ones.
 * @param {{ state: any, baseStats: any, sketches: Record<string, any>, maxSeconds?: number, seed?: string, budgetMs?: number, now?: () => number }} options
 */
export function planClearOrder({ state, baseStats, sketches, maxSeconds = 300, seed = "clear-order", budgetMs = BUDGET_MS, now = () => performance.now() }) {
  const reason = unavailableReason(state, baseStats, sketchIds(state.availableSketches));
  if (reason) return { status: "unavailable", reason };
  if (!state.portfolioPriorityUnlocked) return { status: "unavailable", reason: "priorities_locked" };
  const levels = Math.max(1, toNumber(state.fundamentals?.portfolioPriorityMax, 3));
  const catalog = Object.keys(sketches);
  const board = new Set(sketchIds(state.availableSketches));
  const known = new Set(sketchIds(state.glossaryUnlocks) ?? []);
  const unfinished = catalog.filter(id => board.has(id) && getSketchFightEligibility(sketches[id], state).eligible);
  if (!unfinished.length) return { status: "unavailable", reason: "board_finished" };
  /** @type {Priorities} */
  const saved = Object.fromEntries(Object.entries(state.sketchPriorities ?? {}).filter(([id, value]) => Object.hasOwn(sketches, id) && Number.isFinite(value)));
  const settable = new Set(unfinished.filter(id => known.has(id)));
  const shopIds = Object.keys(steamShopUpgrades(state));
  const deadline = now() + budgetMs;

  const candidates = (/** @type {any} */ current) => {
    const visible = visibleFarmSketchIds(current, sketches);
    return catalog.filter(id => visible.has(id) && getSketchFightEligibility(sketches[id], current).eligible);
  };

  /** Auto-Advance leaves a sketch once it reaches the audit limit, or else its victory limit. */
  const victoriesToNext = (/** @type {any} */ current, /** @type {string} */ id) => {
    const limit = Math.min(auditLimit(current), maxSketchVictories(current));
    const done = toNumber(current.sketchVictories?.[id]);
    return done < limit ? limit - done : remainingSketchVictories(current, id);
  };

  /** Buys every shop upgrade and tool the wallet covers. @param {any} current @param {any} stats @returns {{ state: any, stats: any }} */
  function spend(current, stats) {
    try {
      const bought = projectRouteEconomy({ state: current, baseStats: stats, waitSeconds: 0, buyUpgradeIds: /** @type {any} */ (shopIds) });
      return prepareFarmTools(bought.state, bought.stats, sketches, sketchIds(bought.state.availableSketches));
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      return { state: current, stats };
    }
  }

  /** Odds and victories per win with the build of this moment. */
  function measure(/** @type {any} */ current, /** @type {any} */ stats, /** @type {string} */ id, /** @type {number} */ needed, /** @type {number} */ trials, /** @type {string} */ runSeed) {
    const assumptions = freshFarmAssumptions(current);
    const enemy = buildSteamEnemy(enemyFromSketch(sketches[id]), assumptions.steam);
    const fightSeed = `${runSeed}:${id}`;
    /** @type {any} */
    let row = runMonteCarlo({ player: stats, enemy, assumptions, maxSeconds, trials, seed: fightSeed });
    const wins = Object.entries(row.winCreditCounts ?? {});
    const payout = wins.length ? Math.max(1, Math.floor(wins.reduce((sum, [credits, count]) => sum + Number(credits) * count, 0) / row.wins)) : 1;
    const chained = chainedFightOdds({ state: current, row, remaining: needed, player: stats, enemy, assumptions, maxSeconds, seed: fightSeed });
    if (chained) row = { ...row, chained };
    return { row, payout };
  }

  /**
   * Fights one sketch until Auto-Advance moves on. Rewards and purchases strengthen the later fights, so the odds are
   * sampled again after 1, 2, 4… fights. Gives up once it takes longer than `limit`.
   * @param {any} from @param {any} baseline @param {string} id @param {number} trials @param {string} runSeed @param {number} [limit]
   */
  function fightOut(from, baseline, id, trials, runSeed, limit = Infinity) {
    const victories = (/** @type {any} */ current) => toNumber(current.sketchVictories?.[id]);
    const goal = victories(from) + victoriesToNext(from, id);
    let current = from;
    let stats = baseline;
    let seconds = 0;
    const result = (/** @type {boolean} */ done) => ({ state: current, stats, seconds, gained: victories(current) - victories(from), done });
    for (let batch = 1; victories(current) < goal; batch *= 2) {
      const needed = goal - victories(current);
      const { row, payout } = measure(current, stats, id, needed, trials, runSeed);
      if (row.winRate < MIN_WIN_RATE) return result(false);
      const fights = Math.min(batch, Math.ceil(needed / payout));
      const spent = farmSeconds(row, current, fights);
      const before = victories(current);
      try {
        const won = projectVictories(/** @type {any} */ ({ state: current, baseStats: stats, sketches, ids: Array(fights).fill(id), requireAvailability: false,
          steamVictoriesPerFight: payout, fights: { [id]: row } }));
        const income = addFarmGeneratorIncome({ state: won.state, stats: won.stats, seconds: spent, ratesFrom: current });
        ({ state: current, stats } = spend(income.state, won.stats));
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        return result(false);
      }
      seconds += spent;
      if (!(victories(current) > before) || seconds > limit) return result(false);
    }
    return result(true);
  }

  // The plan assumes every affordable upgrade is bought, so that includes the money in the save.
  const start = spend(state, baseStats);

  /** @param {Priorities} priorities @param {number} trials @param {string} runSeed @returns {Replay} */
  function replay(priorities, trials, runSeed) {
    let { state: current, stats } = start;
    const numbers = { ...priorities };
    /** @type {Replay} */
    const run = { steps: [], maxed: 0, credits: 0, seconds: 0, stuckAt: null };
    for (;;) {
      const id = nextByPriority(candidates(current), numbers, current);
      if (!id) return run;
      const fight = fightOut(current, stats, id, trials, runSeed);
      if (fight.gained > 0) {
        const maxed = remainingSketchVictories(fight.state, id) === 0;
        run.steps.push({ id, seconds: fight.seconds, maxed });
        run.maxed += Number(maxed);
        run.credits += fight.gained;
        run.seconds += fight.seconds;
      }
      if (!fight.done) return { ...run, stuckAt: id };
      // The first win against a new sketch gives it the highest number the player has.
      if (!known.has(id)) numbers[id] ??= levels;
      ({ state: current, stats } = fight);
    }
  }

  /** Always takes the sketch that is finished soonest with the stats of that moment. `complete` is false when time ran out. */
  function quickestFirst() {
    let { state: current, stats } = start;
    /** @type {Map<string, { id: string, seconds: number }>} */
    const order = new Map();
    for (;;) {
      /** @type {{ id: string, fight: ReturnType<typeof fightOut> } | null} */
      let best = null;
      for (const id of candidates(current)) {
        if (now() > deadline) return { order: [...order.values()], complete: false };
        const quickest = /** @type {{ id: string, fight: ReturnType<typeof fightOut> } | null} */ (best);
        const fight = fightOut(current, stats, id, SEARCH_TRIALS, seed, quickest?.fight.seconds);
        if (fight.done && (!quickest || fight.seconds < quickest.fight.seconds)) best = { id, fight };
      }
      if (!best) return { order: [...order.values()], complete: true };
      const earlier = order.get(best.id)?.seconds ?? 0;
      // With Review Audit a sketch comes up twice. Its first place decides its number.
      order.set(best.id, { id: best.id, seconds: earlier + best.fight.seconds });
      ({ state: current, stats } = best.fight);
    }
  }

  /** Moves a sketch that blocks the run behind more of the board, and skips it when nothing is left ahead of it. */
  function unblock(/** @type {Priorities} */ priorities) {
    let numbers = priorities;
    let run = replay(numbers, SEARCH_TRIALS, seed);
    while (run.stuckAt && settable.has(run.stuckAt) && now() < deadline) {
      const number = numbers[run.stuckAt] ?? UNNUMBERED;
      numbers = { ...numbers, [run.stuckAt]: number < levels ? number + 1 : 0 };
      run = replay(numbers, SEARCH_TRIALS, seed);
    }
    return { numbers, run };
  }

  const search = quickestFirst();
  const order = search.order.filter(({ id }) => settable.has(id));
  const placed = new Set(order.map(({ id }) => id));
  const numbered = { ...saved, ...groupOrder(order, catalog, levels) };
  // Sketches nothing on this board makes beatable would hold up the run. Those the search had no time for go last,
  // unless the player already skips them.
  for (const id of settable) if (!placed.has(id)) numbered[id] = search.complete || saved[id] === 0 ? 0 : levels;
  let best = unblock(numbered);
  const own = { numbers: saved, run: replay(saved, SEARCH_TRIALS, seed) };
  if (compareRuns(own.run, best.run) < 0) best = own;
  // Rewards can make a slow sketch worth an early place, so try every sketch at its neighbouring numbers.
  for (let improved = true; improved && now() < deadline;) {
    improved = false;
    for (const id of settable) {
      for (const step of [-1, 1]) {
        if (now() > deadline) break;
        const number = best.numbers[id] ?? UNNUMBERED;
        const moved = number === 0 ? (step < 0 ? levels : 0) : Math.min(levels, number + step);
        if (moved < 1 || moved === number) continue;
        const numbers = { ...best.numbers, [id]: moved };
        const run = replay(numbers, SEARCH_TRIALS, seed);
        if (compareRuns(run, best.run) < 0) {
          best = { numbers, run };
          improved = true;
        }
      }
    }
  }
  // New seeds for the comparison: the search picked its numbers because they did well on the old ones.
  const current = replay(saved, TRIALS, `${seed}:check`);
  const suggested = best.numbers === saved ? current : replay(best.numbers, TRIALS, `${seed}:check`);
  const sameReach = suggested.maxed === current.maxed && suggested.credits === current.credits;
  const better = compareRuns(suggested, current) < 0 && (!sameReach || suggested.seconds < current.seconds * (1 - MIN_GAIN));
  const name = (/** @type {string} */ id) => sketches[id].name ?? id;
  const summary = (/** @type {Replay} */ run) => ({ maxed: run.maxed, credits: run.credits, seconds: run.seconds,
    ...(run.stuckAt && { stuckAt: { id: run.stuckAt, name: name(run.stuckAt) } }) });
  /** @type {Map<string, number>} */
  const spent = new Map();
  for (const { id, seconds } of suggested.steps) spent.set(id, (spent.get(id) ?? 0) + seconds);
  const row = (/** @type {string} */ id) => ({ id, name: name(id), priority: best.numbers[id] ?? null, saved: saved[id] ?? null, settable: settable.has(id), seconds: spent.get(id) ?? null });
  return {
    status: "ok", better, levels, unfinished: unfinished.length, trials: TRIALS, maxSeconds,
    current: summary(current), suggested: summary(suggested),
    rows: [...new Set([...spent.keys(), ...unfinished])].map(row),
    preset: Object.fromEntries([...settable].filter(id => best.numbers[id] != null).map(id => [id, best.numbers[id]])),
    autoAdvance: Boolean(state.autoAdvanceUnlocked && state.autoAdvanceActive),
    randomizer: Boolean(state.randomizerUnlocked && state.randomizerActive),
  };
}
