import { createSeededFight } from "./combat.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { freshFarmAssumptions, sketchAvailabilityReason, unavailableReason } from "./long-farm-plan.js";
import { createRng } from "./rng.js";
import { projectRouteEconomy, projectVictories } from "./route.js";
import { sketchIds, toNumber } from "./save.js";
import { RewardProjectionError } from "./rewards.js";
import { targetPurchaseOrders } from "./target-farm-shop.js";
import { creditsForVictory, remainingSketchVictories } from "./victory-limit.js";

const FIGHTS = 128;
const SESSIONS = 512;

// Preserve the relationship between the outcome, elapsed time and Overkill payout.
// Each session draws complete attempts from the same seeded pool for a given build.
function firstWins(pool, seconds, fundamentals, seed) {
  const hasWin = pool.some(fight => fight.winner === "player" && fight.seconds <= seconds);
  return Array.from({ length: SESSIONS }, (_, index) => {
    if (!hasWin) return null;
    const rng = createRng(seed + ":" + index);
    let elapsed = 0;
    while (elapsed < seconds) {
      const attempt = pool[Math.floor(rng() * pool.length)];
      elapsed += Math.max(0.001, attempt.seconds);
      if (elapsed > seconds) break;
      if (attempt.winner === "player") return { elapsed, credits: attempt.credits };
      elapsed += Math.max(0, attempt.winner === "timeout" ? toNumber(fundamentals.fleePenalty, 5) : toNumber(fundamentals.deathRecovery, 10));
    }
    return null;
  });
}

function summarize(times) {
  const wins = times.filter(Number.isFinite).sort((a, b) => a - b);
  return { wins: wins.length, chance: wins.length / SESSIONS, medianSeconds: wins[SESSIONS / 2 - 1] ?? null };
}

function better(a, b) {
  return a.wins > b.wins || (a.wins === b.wins && (a.medianSeconds ?? Infinity) < (b.medianSeconds ?? Infinity));
}

export function planFirstWin({ state, baseStats = state.playerStats, sketches, targetId, helperId, sessionSeconds, maxSeconds, seed }) {
  const target = Object.hasOwn(sketches, targetId) && sketches[targetId];
  const reason = unavailableReason(state, baseStats, sketchIds(state.availableSketches)) ?? sketchAvailabilityReason(target, state);
  if (reason) return { status: "unavailable", reason };
  const assumptions = freshFarmAssumptions(state);
  const cache = new Map();
  function sample(stats, sketch) {
    const key = JSON.stringify([sketch.id, stats]);
    if (!cache.has(key)) {
      const fight = createSeededFight({ player: stats, enemy: enemyFromSketch(sketch), assumptions,
        seed: seed + ":attempt:" + sketch.id, maxSeconds: Math.min(maxSeconds, sessionSeconds) });
      const pool = Array.from({ length: FIGHTS }, (_, index) => {
        const { seconds, winner, overkillRatio } = fight(index);
        return { seconds, winner, credits: creditsForVictory(overkillRatio, assumptions.victoryCredits) };
      });
      cache.set(key, firstWins(pool, sessionSeconds, state.fundamentals, seed + ":session:" + sketch.id));
    }
    return cache.get(key);
  }
  const direct = { id: "direct", ...summarize(sample(baseStats, target).map(win => win?.elapsed)) };
  const rows = [direct];
  let shop = null;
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
    const option = { id: "shop", purchases, ...summarize(sample(projected.stats, target).map(win => win?.elapsed)) };
    if (!shop || better(option, shop)) shop = option;
  }
  rows.push(shop ?? { id: "shop", reason: shopReason });
  function farmRow() {
    if (!helperId) return { id: "farm", reason: "no_helper" };
    const helper = Object.hasOwn(sketches, helperId) && sketches[helperId];
    if (helperId === targetId || sketchAvailabilityReason(helper, state)) return { id: "farm", reason: "helper_unavailable" };
    const variants = new Map();
    const helperWins = sample(baseStats, helper);
    const remaining = remainingSketchVictories(state, helperId);
    const payouts = new Set(helperWins.filter(Boolean).map(win => Math.min(remaining, win.credits)));
    // An extreme Overkill build may need a separate target sample and thousands
    // of individual reward applications for every distinct payout.
    if (payouts.size > 32 || [...payouts].reduce((total, count) => total + count, 0) > 32000) {
      return { id: "farm", reason: "payout_budget" };
    }
    try {
      const times = helperWins.map((win, index) => {
        if (!win) return null;
        const credits = Math.min(remaining, win.credits);
        if (!variants.has(credits)) {
          const projected = projectVictories({ state, baseStats, sketches, ids: [helperId], steamVictoriesPerFight: credits, requireAvailability: true });
          const usable = projected.lastReward?.status === "defeated" && !sketchAvailabilityReason(target, projected.state);
          variants.set(credits, usable ? sample(projected.stats, target) : null);
        }
        const targetWin = variants.get(credits)?.[index];
        const elapsed = win.elapsed + (targetWin?.elapsed ?? Infinity);
        return elapsed <= sessionSeconds ? elapsed : null;
      });
      return { id: "farm", helperId, helperName: helper.name ?? helperId, ...summarize(times) };
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      return { id: "farm", reason: "reward_range" };
    }
  }
  rows.push(farmRow());
  const best = rows.reduce((best, row) => row.wins != null && better(row, best) ? row : best, direct);
  return { status: "ok", rows, bestId: best.wins ? best.id : null, fights: FIGHTS, sessions: SESSIONS, sessionSeconds };
}
