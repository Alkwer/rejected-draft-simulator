import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { runMonteCarlo } from "./combat.js";
import { normalizeList } from "./redraw-chances.js";
import { projectRouteEconomy, projectVictories, SHOP_UPGRADES } from "./route.js";
import { readAmount } from "./quintessence-amount.js";
import { isFullSteamSave, toNumber } from "./save.js";
import { canAffordUpgrade, shopUpgradesForState, upgradeCost } from "./shop-upgrades.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { targetPurchaseOrders } from "./target-farm-shop.js";
import { getSketchFightEligibility, visibleFarmSketchIds } from "./tool-rules.js";
import { creditsForVictory, remainingSketchVictories } from "./victory-limit.js";
import { victoryPayouts } from "./victory-payout.js";

const MIN_HELPER_WIN_RATE = 0.5;
const SCREEN_TRIALS = 6;
const HELPER_CHECK_TRIALS = 16;
const MAX_COMBAT_TRIALS = 8000;
const MAX_STARTING_HELPERS = 16;
const MAX_UNLOCKABLE_HELPERS = 12;
const MAX_PLANS = 6;
const MAX_ROUNDS = 6;
const MAX_WINS = 256;
const BEAM_WIDTH = 6;
const MAX_CHECKOUTS_PER_ROUTE = 2;
const MAX_LEVELS_PER_CHECKOUT = 32;
const MAX_SHOP_PROJECTIONS = 256;
const REPEAT_MILESTONES = new Set([2, 4, 8, 16, 32, 64, 128, MAX_WINS]);
const RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];

// State and baseStats describe the start of the next redraw, before any fights.
// Each board is one complete sampled draw under a setting the player can use.
export function findRedrawFarmRoutes({
  sketches = {}, state = {}, baseStats = {}, targetId, targetWinRate = 0.5,
  trials = 128, maxSeconds = 300, seed = "redraw-farm",
  assumptions = combatAssumptionsFromSave(state), boards = [],
} = {}) {
  const goal = Math.max(0, Math.min(1, toNumber(targetWinRate, 0.5)));
  const trialsForPerfectSample = goal < 1 ? Math.ceil(3.8416 * goal / (1 - goal)) : Infinity;
  // Leave at least half the search budget for screening routes and verifying helpers.
  const confirmationLimit = trialsForPerfectSample > 512 ? MAX_COMBAT_TRIALS / 2 : 512;
  const targetTrials = Math.min(confirmationLimit, Math.max(64, Math.floor(toNumber(trials, 128)), trialsForPerfectSample));
  const target = sketches[targetId];
  const boardSamples = boards.filter((board) => board.includes(targetId));
  const result = {
    status: "not_found", plans: [], targetId, requestedTargetWinRate: goal, targetTrials,
    minRequiredHelperWinRate: MIN_HELPER_WIN_RATE, targetBoardHits: boardSamples.length,
    candidateCount: 0, exploredRoutes: 0, combatTrials: 0, skippedCulling: false,
    skippedRewardProjection: false, truncated: false,
    searchLimits: { combatTrials: MAX_COMBAT_TRIALS, beamWidth: BEAM_WIDTH, rounds: MAX_ROUNDS, wins: MAX_WINS,
      startingHelpers: MAX_STARTING_HELPERS, unlockableHelpers: MAX_UNLOCKABLE_HELPERS, plans: MAX_PLANS,
      shopProjections: MAX_SHOP_PROJECTIONS, checkoutsPerRoute: MAX_CHECKOUTS_PER_ROUTE,
      levelsPerCheckout: MAX_LEVELS_PER_CHECKOUT },
  };
  const retired = new Set(normalizeList(state.multiverse?.retiredSketchIds));
  if (!target?.stats || remainingSketchVictories(state, targetId) <= 0 || retired.has(targetId)) {
    result.status = "target_unavailable";
    return result;
  }
  if (!boardSamples.length) {
    result.status = "target_not_sampled";
    return result;
  }
  const initialState = { ...state, availableSketches: boardSamples[0], currencies: state.currencies ?? {},
    shopLevels: state.shopLevels ?? {} };
  if (!getSketchFightEligibility(target, initialState).eligible) {
    result.status = "target_unavailable";
    return result;
  }
  if (trialsForPerfectSample > targetTrials) {
    result.status = "insufficient_confirmation_trials";
    return result;
  }

  const steam = isFullSteamSave(state);
  const universe = state.multiverse?.currentUniverseId;
  const enemies = new Map([[targetId, enemyFromSketch(target)]]);
  const forecasts = new WeakMap();
  const plans = new Map();
  const considered = new Map();
  const transitions = new Map();
  const root = { state: initialState, stats: baseStats, steps: [], purchases: [], helperIds: [], boards: boardSamples, score: 0, key: "" };
  const orders = targetPurchaseOrders(initialState);
  const catalog = shopUpgradesForState(initialState, SHOP_UPGRADES);
  const shopCurrencies = new Set(orders.flat().map(id => catalog[id].currency));
  let shopProjections = 0;
  const freshGlossary = steam && universe !== "mv-easy-2" && Array.isArray(state.glossaryUnlocks)
    ? new Set(state.glossaryUnlocks) : null;
  const canResetStats = steam && ["mv-hard-2", "mv-medium-4"].includes(universe);

  function forecast(stats, id, count, phase) {
    let cached = forecasts.get(stats);
    if (!cached) {
      cached = new Map();
      forecasts.set(stats, cached);
    }
    const key = `${id}:${phase}`;
    if (cached.has(key)) return cached.get(key);
    if (result.combatTrials + count > MAX_COMBAT_TRIALS) {
      result.truncated = true;
      return null;
    }
    const outcome = runMonteCarlo({
      player: stats, enemy: enemies.get(id), assumptions, maxSeconds, trials: count,
      seed: `${seed}:${id}:${phase}`,
    });
    result.combatTrials += count;
    cached.set(key, outcome);
    return outcome;
  }

  function addPlan(node) {
    const visibleBoards = node.boards.filter(board => visibleFarmSketchIds({ ...node.state, availableSketches: board }, sketches).has(targetId));
    if (!visibleBoards.length) return false;
    const candidate = forecast(node.stats, targetId, SCREEN_TRIALS, "screen");
    if (!candidate || candidate.winRateCi95.upper < goal) return false;
    const roster = [...node.helperIds].sort();
    const offered = plans.get(JSON.stringify([roster, conditionalPayouts(node.steps), node.purchases]));
    if (offered && offered.routeIds.length <= node.steps.length) return true;
    let confirmation = forecast(node.stats, targetId, targetTrials, "confirm");
    if (!confirmation || !meetsGoal(confirmation, goal)) return false;

    // Milestones keep long farms affordable to search. Check earlier wins in
    // the last stretch so the advice can stop between two powers of two.
    let wins = node.steps.length;
    let low = node.purchases.length ? wins : node.steps.findLastIndex(({ id }) => id !== node.steps.at(-1).id) + 2;
    while (low < wins && MAX_COMBAT_TRIALS - result.combatTrials >= targetTrials + wins * HELPER_CHECK_TRIALS) {
      const mid = Math.floor((low + wins) / 2);
      const earlier = forecast(node.steps[mid].before, targetId, targetTrials, "confirm");
      if (!earlier) break;
      if (meetsGoal(earlier, goal)) {
        confirmation = earlier;
        wins = mid;
      } else low = mid + 1;
    }
    const steps = node.steps.slice(0, wins);
    const payoutRequirements = conditionalPayouts(steps);
    const key = JSON.stringify([roster, payoutRequirements, node.purchases]);
    const existing = plans.get(key);
    if (existing && existing.routeIds.length <= wins) return true;
    let minHelperWinRate = null;
    for (const { before, id } of steps) {
      const helper = forecast(before, id, HELPER_CHECK_TRIALS, "confirm");
      if (!helper || !meetsGoal(helper, MIN_HELPER_WIN_RATE)) return false;
      minHelperWinRate = Math.min(minHelperWinRate ?? 1, helper.winRate);
    }
    plans.set(key, {
      requiredIds: [targetId, ...node.helperIds],
      routeIds: steps.map(({ id }) => id),
      targetWinRate: confirmation.winRate,
      targetWinRateLower95: confirmation.winRateCi95.lower,
      minHelperWinRate,
      sampledBoardHits: visibleBoards.length,
      victoryCredits: steps.reduce((sum, step) => sum + step.credits, 0),
      purchases: node.purchases,
      ...(payoutRequirements.length && { payoutRequirements,
        payoutChance: payoutRequirements.reduce((chance, requirement) => chance * requirement.probability, 1) }),
    });
    return true;
  }

  if (addPlan(root)) {
    result.status = "found";
    result.plans = [...plans.values()];
    return result;
  }
  const byHelper = new Map();
  for (const board of boardSamples) {
    for (const id of new Set(board)) {
      const sketch = sketches[id];
      if (id === targetId || !sketch?.stats || retired.has(id) || remainingSketchVictories(state, id) <= 0) continue;
      if (!byHelper.has(id)) byHelper.set(id, new Set());
      byHelper.get(id).add(board);
    }
  }
  const candidates = [...byHelper].flatMap(([id, samples]) => {
    const sketch = sketches[id];
    const rewards = sketch.rewards ?? [];
    const newGlossaryEntry = freshGlossary && !freshGlossary.has(id);
    const affectsStats = rewards.some(({ amount }) => toNumber(amount) !== 0) || newGlossaryEntry || canResetStats;
    const canFundPurchase = (sketch.currencyRewards ?? []).some(({ name, amount }) =>
      shopCurrencies.has(name) && readAmount(amount)?.m > 0);
    if (!affectsStats && !canFundPurchase) return [];
    const score = rewards.reduce((sum, { statName, amount }) =>
      sum + statImprovement(statName, toNumber(amount), baseStats), newGlossaryEntry ? 0.2 : 0);
    return [{ id, score, samples, canFundPurchase }];
  }).sort((a, b) => b.score - a.score || b.samples.size - a.samples.size || a.id.localeCompare(b.id));
  result.candidateCount = candidates.length;
  for (const { id } of candidates) enemies.set(id, enemyFromSketch(sketches[id]));
  const startingHelpers = [];
  const unlockableHelpers = [];
  for (const candidate of candidates) {
    const probe = forecast(baseStats, candidate.id, 2, "probe");
    if (probe?.wins && startingHelpers.length < MAX_STARTING_HELPERS) startingHelpers.push(candidate);
    else if (unlockableHelpers.length < MAX_UNLOCKABLE_HELPERS) unlockableHelpers.push(candidate);
    if (startingHelpers.length >= MAX_STARTING_HELPERS && unlockableHelpers.length >= MAX_UNLOCKABLE_HELPERS) break;
  }
  const helpers = [...startingHelpers, ...unlockableHelpers];
  if (helpers.length < candidates.length) result.truncated = true;

  function advance(node, helper) {
    const key = `${node.key}${JSON.stringify(helper.id)}`;
    if (!transitions.has(key)) transitions.set(key, projectSteps(node, helper, key));
    return transitions.get(key);
  }

  function projectSteps(node, helper, key) {
    const { id, samples, canFundPurchase } = helper;
    const repeated = node.helperIds.includes(id);
    const matchingBoards = repeated ? node.boards : node.boards.filter((board) => samples.has(board));
    const availableBoards = matchingBoards.filter((board) => visibleFarmSketchIds({ ...node.state, availableSketches: board }, sketches).has(id));
    if (!availableBoards.length) return [];
    const currentState = { ...node.state, availableSketches: availableBoards[0] };
    if (!getSketchFightEligibility(sketches[id], currentState).eligible) return [];
    // Medium 2 can remove an unbeaten draft of equal or lower rarity on
    // the first win. Only certify orders safe for every future removal seed.
    if (steam && universe === "mv-medium-2" && !repeated) {
      const rank = RARITIES.indexOf(sketches[id].rarity);
      if (rank >= RARITIES.indexOf(target.rarity) || node.helperIds.some((prior) => RARITIES.indexOf(sketches[prior].rarity) >= rank)) {
        result.skippedCulling = true;
        return [];
      }
    }
    const variable = steam && assumptions.victoryCredits?.overkillMultiplier > 0;
    const battle = forecast(node.stats, id, variable ? HELPER_CHECK_TRIALS : SCREEN_TRIALS, variable ? "confirm" : "screen");
    if (!battle || battle.winRate < MIN_HELPER_WIN_RATE) return [];
    const remaining = remainingSketchVictories(currentState, id);
    const children = [];
    for (const { credits, probability } of victoryPayouts(currentState, id, battle.winCreditCounts)) {
      if (steam && state.gameMode === "madman" && credits === remaining) {
        result.skippedCulling = true;
        continue;
      }
      try {
        const projected = projectVictories({
          state: currentState, baseStats: node.stats, sketches, ids: [id], requireAvailability: true,
          steamVictoriesPerFight: credits, fights: { [id]: battle },
        });
        if (!projected.appliedIds.length || !getSketchFightEligibility(target, projected.state).eligible) continue;
        const walletImproved = canFundPurchase && [...shopCurrencies].some(currency => {
          const current = readAmount(projected.state.currencies[currency] ?? 0);
          const previous = readAmount(node.state.currencies[currency] ?? 0);
          return current && previous && current.compare(previous) > 0;
        });
        if (!walletImproved && !statsChanged(projected.stats, node.stats)) continue;
        const child = {
          state: projected.state, stats: projected.stats, boards: availableBoards,
          purchases: node.purchases,
          helperIds: repeated ? node.helperIds : [...node.helperIds, id],
          steps: [...node.steps, { id, before: node.stats, credits, probability,
            canCull: variable && state.gameMode === "madman" && creditsForVictory(Infinity, assumptions.victoryCredits) >= remaining }],
          score: 0,
          key: `${key}:${credits}`,
        };
        children.push(child);
        if (walletImproved) children.push(...purchaseBranches(child));
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        result.skippedRewardProjection = true;
      }
    }
    return children;
  }

  function purchaseBranches(node) {
    const affordable = new Set(orders.flat().filter(id => {
      const upgrade = catalog[id];
      const price = upgradeCost({ upgrade, state: node.state, level: toNumber(node.state.shopLevels[id]),
        fundamentals: node.state.fundamentals });
      return toNumber(node.state.shopLevels[id]) < (upgrade.maxLevel ?? Number.MAX_SAFE_INTEGER)
        && canAffordUpgrade(node.state.currencies[upgrade.currency], price);
    }));
    if (!affordable.size) return [];
    if (node.purchases.length >= MAX_CHECKOUTS_PER_ROUTE) {
      result.truncated = true;
      return [];
    }
    const purchased = new Map();
    const distinctOrders = new Map(orders.map(order => order.filter(id => affordable.has(id)))
      .filter(order => order.length).map(order => [JSON.stringify(order), order]));
    for (const order of distinctOrders.values()) {
      if (shopProjections >= MAX_SHOP_PROJECTIONS) {
        result.truncated = true;
        break;
      }
      shopProjections++;
      let projection;
      try {
        projection = projectRouteEconomy({ state: node.state, baseStats: node.stats, buyUpgradeIds: order,
          purchaseLimit: MAX_LEVELS_PER_CHECKOUT });
      } catch (error) {
        if (!(error instanceof RewardProjectionError)) throw error;
        result.skippedRewardProjection = true;
        continue;
      }
      if (projection.purchases.length === MAX_LEVELS_PER_CHECKOUT) result.truncated = true;
      if (!projection.purchases.length || !statsChanged(projection.stats, node.stats)) continue;
      const signature = JSON.stringify(projection.state.shopLevels);
      if (purchased.has(signature)) continue;
      purchased.set(signature, {
        ...node, state: projection.state, stats: projection.stats, key: `${node.key}:shop:${signature}`,
        purchases: [...node.purchases, { afterFight: node.steps.length, upgrades: projection.purchases }],
      });
    }
    return [...purchased.values()];
  }

  function explore(node, next) {
    if (considered.has(node.key)) return considered.get(node.key);
    const targetScreen = forecast(node.stats, targetId, SCREEN_TRIALS, "screen");
    if (!targetScreen) return false;
    result.exploredRoutes += 1;
    if (targetScreen.winRate >= Math.max(1 / SCREEN_TRIALS, goal - 1 / SCREEN_TRIALS) && addPlan(node)) {
      considered.set(node.key, true);
      return true;
    }
    node.score = targetScreen.winRate + 0.06 * Math.asinh(Object.entries(node.stats).reduce(
      (total, [name, value]) => total + statImprovement(name, toNumber(value) - toNumber(baseStats[name]), baseStats), 0,
    )) + 0.04 * node.boards.length / boardSamples.length - 0.002 * node.steps.length;
    next.push(node);
    considered.set(node.key, false);
    return false;
  }

  // A currency kept through the redraw can pay for upgrades before the first fight.
  const opening = [];
  for (const child of purchaseBranches(root)) explore(child, opening);
  let frontier = [root, ...opening];
  for (let round = 0; round < MAX_ROUNDS && frontier.length && plans.size < MAX_PLANS; round += 1) {
    const next = [];
    for (const node of frontier) {
      if (node.steps.length >= MAX_WINS) continue;
      const branches = [];
      for (const helper of helpers) {
        for (const child of advance(node, helper)) {
          if (!explore(child, next)) branches.push({ child, helper });
          if (plans.size >= MAX_PLANS) break;
        }
        if (plans.size >= MAX_PLANS || result.combatTrials + targetTrials > MAX_COMBAT_TRIALS) break;
      }
      // Explore long stretches of the most promising repeated wins, while the
      // ordinary breadth search can interleave several different helpers.
      branches.sort((a, b) => b.child.score - a.child.score);
      for (const branch of branches.slice(0, round === 0 ? 3 : 1)) {
        let child = branch.child;
        // Keep budget for multi-sketch branches before committing to a long farm.
        const repeatLimit = round === 0 && branches.length > 1 ? 16 : MAX_WINS;
        for (let repeat = 2; repeat <= repeatLimit && child.steps.length < MAX_WINS && plans.size < MAX_PLANS; repeat += 1) {
          const children = advance(child, branch.helper);
          // Repeated deterministic wins can jump to milestones. Keep distinct
          // payouts and checkout decisions in the regular search frontier.
          if (children.length > 1) {
            for (const alternate of children) {
              explore(alternate, next);
              if (plans.size >= MAX_PLANS) break;
            }
            break;
          }
          [child] = children;
          if (!child) break;
          if ((REPEAT_MILESTONES.has(repeat) || child.steps.length === MAX_WINS
                || remainingSketchVictories(child.state, branch.helper.id) <= 0) && explore(child, next)) break;
        }
      }
      if (plans.size >= MAX_PLANS || result.combatTrials + targetTrials > MAX_COMBAT_TRIALS) break;
    }
    next.sort((a, b) => b.score - a.score || a.steps.length - b.steps.length);
    if (next.length > BEAM_WIDTH || round === MAX_ROUNDS - 1 && next.length) result.truncated = true;
    frontier = next.slice(0, BEAM_WIDTH);
    if (result.combatTrials + targetTrials > MAX_COMBAT_TRIALS) {
      result.truncated = true;
      break;
    }
  }
  result.plans = [...plans.values()].sort((a, b) => b.sampledBoardHits - a.sampledBoardHits
    || (b.payoutChance ?? 1) - (a.payoutChance ?? 1)
    || a.routeIds.length - b.routeIds.length || b.targetWinRate - a.targetWinRate);
  if (plans.size >= MAX_PLANS) result.truncated = true;
  if (result.plans.length) result.status = "found";
  else if (result.skippedCulling) result.status = "unsupported_culling";
  return result;
}

function meetsGoal(result, goal) {
  return goal < 1 && result.winRate > 0 && result.winRateCi95.lower >= goal;
}

function conditionalPayouts(steps) {
  return steps.flatMap(({ id, credits, probability, canCull }, index) =>
    probability < 1 || canCull ? [{ id, fight: index + 1, credits, probability, ...(canCull && { canCull }) }] : []);
}

function statImprovement(name, change, baseStats) {
  const direction = name === "attackSpeed" ? -1 : 1;
  const baseline = Math.max(1, Math.abs(toNumber(baseStats[name])));
  const scale = ["attack", "maxHp", "attackSpeed"].includes(name) ? baseline / 3 : Math.max(10, baseline);
  return Math.max(-2, Math.min(2, direction * change / scale));
}

function statsChanged(projected, previous) {
  return Object.keys(projected).some(stat => !Object.is(projected[stat], previous[stat]));
}
