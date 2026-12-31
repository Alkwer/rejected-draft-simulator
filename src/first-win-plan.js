import { createSeededFight } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { freshFarmAssumptions, sketchAvailabilityReason, unavailableReason, visibleFarmSketchIds } from "./long-farm-plan.js";
import { FLEE_LOSS_SHARE } from "./reward-amounts.js";
import { createRng } from "./rng.js";
import { projectFightLoss, projectRouteEconomy, projectVictories } from "./route.js";
import { sketchIds, toNumber } from "./save.js";
import { RewardProjectionError } from "./rewards.js";
import { targetPurchaseOrders } from "./target-farm-shop.js";
import { creditsForVictory, remainingSketchVictories } from "./victory-limit.js";

const INITIAL_FIGHTS = 128;
const MAX_FIGHTS_PER_BUILD = 2048;
const MIN_SAMPLED_WINS = 12;
const MAX_EXTRA_FIGHTS = 4096;
const MAX_EXTRA_FIGHT_SECONDS = 30_000;
const SESSIONS = 512;

// Preserve the relationship between the outcome, elapsed time and Overkill payout.
// Each session draws complete attempts from the same seeded pool for a given build.
function firstWins(pool, seconds, fundamentals, seed) {
  const hasWin = pool.some(fight => fight.winner === "player" && fight.seconds <= seconds);
  return Array.from({ length: SESSIONS }, (_, index) => {
    if (!hasWin) return null;
    const rng = createRng(seed + ":" + index);
    let elapsed = 0;
    let losses = 0;
    while (elapsed < seconds) {
      const attempt = pool[Math.floor(rng() * pool.length)];
      elapsed += Math.max(0.001, attempt.seconds);
      if (elapsed > seconds) break;
      if (attempt.winner === "player") return { elapsed, credits: attempt.credits, losses };
      losses += attempt.winner === "timeout" ? FLEE_LOSS_SHARE : 1;
      elapsed += Math.max(0, attempt.winner === "timeout" ? toNumber(fundamentals.fleePenalty, 5) : toNumber(fundamentals.deathRecovery, 10));
    }
    return null;
  });
}

function summarize(times) {
  const wins = times.filter(Number.isFinite).sort((a, b) => a - b);
  return { wins: wins.length, chance: wins.length / SESSIONS, medianSeconds: wins[SESSIONS / 2 - 1] ?? null };
}

function summarizeRoute(times, fightSamples) {
  return { ...summarize(times), fightSamples, uncertain: fightSamples.some(sample => sample.wins < MIN_SAMPLED_WINS) };
}

function better(a, b) {
  return a.wins > b.wins || (a.wins === b.wins && (a.medianSeconds ?? Infinity) < (b.medianSeconds ?? Infinity));
}

export function planFirstWin({ state, baseStats = state.playerStats, sketches, targetId, helperId, helperIds, sessionSeconds, maxSeconds, seed }) {
  const target = Object.hasOwn(sketches, targetId) && sketches[targetId];
  const reason = unavailableReason(state, baseStats, sketchIds(state.availableSketches)) ?? sketchAvailabilityReason(target, state);
  if (reason) return { status: "unavailable", reason };
  const visible = visibleFarmSketchIds(state, sketches);
  if (!visible.has(targetId)) return { status: "unavailable", reason: "target_outside_lookahead" };
  const assumptions = freshFarmAssumptions(state);
  const fightLimit = Math.min(maxSeconds, sessionSeconds);
  const cache = new Map();
  let extraFights = MAX_EXTRA_FIGHTS;
  let extraFightSeconds = MAX_EXTRA_FIGHT_SECONDS;

  function sample(stats, sketch) {
    const key = JSON.stringify([sketch.id, stats]);
    if (!cache.has(key)) {
      const fight = createSeededFight({ player: stats, enemy: enemyFromSketch(sketch), assumptions,
        seed: seed + ":attempt:" + sketch.id, maxSeconds: fightLimit });
      const pool = [];
      let wins = 0;
      function addFight() {
        const { seconds, winner, overkillRatio } = fight(pool.length);
        if (winner === "player") wins++;
        pool.push({ seconds, winner, credits: creditsForVictory(overkillRatio, assumptions.victoryCredits) });
        return seconds;
      }
      while (pool.length < INITIAL_FIGHTS) addFight();
      // Extend the same sample in batches. Also bound the added work across all
      // builds, since a long fight can cost far more than a quick loss.
      while (wins < MIN_SAMPLED_WINS && pool.length < MAX_FIGHTS_PER_BUILD && extraFights > 0 && extraFightSeconds >= fightLimit) {
        const batchEnd = Math.min(pool.length * 2, MAX_FIGHTS_PER_BUILD);
        while (pool.length < batchEnd && extraFights > 0 && extraFightSeconds >= fightLimit) {
          extraFightSeconds -= Math.max(1, addFight());
          extraFights--;
        }
      }
      cache.set(key, { wins, trials: pool.length,
        sessions: firstWins(pool, sessionSeconds, state.fundamentals, seed + ":session:" + sketch.id) });
    }
    return cache.get(key);
  }

  function targetResult(stats) {
    const { wins, trials, sessions } = sample(stats, target);
    return summarizeRoute(sessions.map(win => win?.elapsed), [{ kind: "target", wins, trials }]);
  }

  const direct = { id: "direct", ...targetResult(baseStats) };
  const rows = [direct];
  let shop = null;
  let shopUncertain = false;
  let shopReason = state.currencies && state.shopLevels ? "no_purchases" : "shop_data_missing";
  for (const order of targetPurchaseOrders(state, target.vulnerability?.[0])) {
    let projected;
    try {
      projected = projectRouteEconomy({ state, baseStats, buyUpgradeIds: order });
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      shopReason = "reward_range";
      continue;
    }
    const purchases = order.flatMap(id => {
      const from = toNumber(state.shopLevels[id]);
      const to = projected.state.shopLevels[id];
      return to > from ? [{ id, from, to }] : [];
    });
    if (!purchases.length) continue;
    const option = { id: "shop", purchases, ...targetResult(projected.stats) };
    shopUncertain ||= option.uncertain;
    if (!shop || better(option, shop)) shop = option;
  }
  rows.push(shop ?? { id: "shop", reason: shopReason });
  function farmRow(helperId) {
    if (!helperId) return { id: "farm", reason: "no_helper" };
    const helper = Object.hasOwn(sketches, helperId) && sketches[helperId];
    if (helperId === targetId || !visible.has(helperId) || sketchAvailabilityReason(helper, state)) return { id: "farm", reason: "helper_unavailable" };
    const variants = new Map();
    const { wins, trials, sessions: helperWins } = sample(baseStats, helper);
    const fightSamples = [{ kind: "helper", wins, trials }];
    const remaining = remainingSketchVictories(state, helperId);
    // Each payout is projected once, after the average number of defeats before a sampled win.
    const won = helperWins.filter(Boolean);
    const losses = won.reduce((sum, win) => sum + win.losses, 0) / Math.max(1, won.length);
    const payouts = new Set(helperWins.filter(Boolean).map(win => Math.min(remaining, win.credits)));
    // An extreme Overkill build may need a separate target sample and thousands
    // of individual reward applications for every distinct payout.
    if (payouts.size > 32 || [...payouts].reduce((total, count) => total + count, 0) > 32000) {
      return { id: "farm", reason: "payout_budget" };
    }
    let afterLosses;
    const beaten = () => {
      if (!afterLosses) {
        const { state: lost, stats } = projectFightLoss({ state, baseStats, sketches, id: helperId, count: losses });
        afterLosses = { state: lost, baseStats: stats };
      }
      return afterLosses;
    };
    try {
      const times = helperWins.map((win, index) => {
        if (!win) return null;
        const credits = Math.min(remaining, win.credits);
        if (!variants.has(credits)) {
          const projected = projectVictories({ ...beaten(), sketches, ids: [helperId], steamVictoriesPerFight: credits, requireAvailability: true });
          const usable = projected.lastReward?.status === "defeated" && !sketchAvailabilityReason(target, projected.state)
            && visibleFarmSketchIds(projected.state, sketches).has(targetId);
          variants.set(credits, usable ? sample(projected.stats, target) : null);
        }
        const targetWin = variants.get(credits)?.sessions[index];
        const elapsed = win.elapsed + (targetWin?.elapsed ?? Infinity);
        return elapsed <= sessionSeconds ? elapsed : null;
      });
      for (const [credits, variant] of variants) {
        if (variant) fightSamples.push({ kind: "target", credits, wins: variant.wins, trials: variant.trials });
      }
      return { id: "farm", ...summarizeRoute(times, fightSamples) };
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      return { id: "farm", reason: "reward_range" };
    }
  }
  // Share the direct fight, shopping comparisons and cached builds across all helpers.
  const helpers = helperIds ? [...new Set(helperIds)].slice(0, 3) : [];
  for (const id of helpers.length ? helpers : [helperId]) {
    const row = farmRow(id);
    rows.push({ ...row, ...(id && { helperId: id, helperName: Object.hasOwn(sketches, id) ? sketches[id].name ?? id : id }) });
  }
  const best = rows.reduce((best, row) => row.wins != null && better(row, best) ? row : best, direct);
  const recommendationUncertain = shopUncertain || rows.some(row => row.uncertain);
  return { status: "ok", rows, bestId: best.wins ? best.id : null,
    ...(best.wins && best.helperId ? { bestHelperId: best.helperId } : {}), recommendationUncertain, sessions: SESSIONS, sessionSeconds };
}
