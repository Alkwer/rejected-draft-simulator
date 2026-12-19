import { createSeededFight, createWinTrial } from "./combat.js";
import { confidenceInterval95 } from "./combat/math.js";
import { guaranteedGoldMeditations, projectGoldMeditation } from "./meditation-plan.js";
import { projectVictories } from "./route.js";
import { toNumber } from "./save.js";
import { RewardProjectionError } from "./steam-stat-projection.js";
import { remainingSketchVictories } from "./victory-limit.js";

const HELPER_TRIALS = 32;
const MIN_HELPER_WIN_RATE = 0.25;
const OPENING_TRIALS = 512;
const PROBE_TRIALS = 16;
export const DEEP_FARM_SEARCH_TRIALS = 24000;
const MAX_STAGE_FIGHTS = 250;
const MAX_RESERVES = 3;
const MAX_MEDITATIONS = 24;
const MAX_SETUPS_PER_CHECKPOINT = 96;
const MAX_FINALISTS = 4;
const FINALIST_TRIALS = 128;
const FARM_TRIALS = 2048;
const SETUP_TRIALS = 4096;
const EXTENDED_HORIZON = 1800;
const MIN_ADAPTIVE_HORIZON = 60;

export function exploreLongFarmRoutes({
  start, target, sketches, helpers, seed, horizon, waitSeconds = 0, generatorWait = waitSeconds,
  hasActiveGenerator = () => generatorWait > 0, enemyFor, fightAssumptions,
  canResetRewards, hasDetrimentalRewards, sketchAvailabilityReason, visibleFarmSketchIds, economyChoices, tryFarmStage,
  sample, requireFiniteEconomy, maxPayout, maxCredits, boosterId, autoBoosterIds = [], assumedTools = null,
  hasPotentialTools = false, timeSkipCharges = 0, timeSkipSeconds = 0, combatState, getLimits,
}) {
  const samples = [];
  const riskyIds = new Set(helpers.filter(hasDetrimentalRewards).map(({ id }) => id));
  const screening = new Map();
  const visibility = new WeakMap();
  const reserves = [];
  const finalists = [];
  const seenUnlocked = new Map((assumedTools?.unlocked ?? []).map(item => [item.id, item]));
  const seenErased = new Map((assumedTools?.erased ?? []).map(item => [item.id, item]));
  const seenBoosted = new Map((assumedTools?.boosted ?? []).map(item => [item.id, item]));
  let outsideRange = false;
  let combatDataMissing = false;
  let searchLimited = false;
  const nodeGeneratorWait = (node) => (hasActiveGenerator(node.state) ? generatorWait : 0);
  const nodeTimeSkipSeconds = (node) => (hasActiveGenerator(node.state) ? timeSkipSeconds : 0);
  const result = () => {
    const { budgetHit, rewardRangeHit } = getLimits();
    const reason = budgetHit || searchLimited ? "search_budget"
      : outsideRange || rewardRangeHit ? "reward_range"
      : combatDataMissing ? "combat_data_missing" : !samples.length ? "target_outside_lookahead"
      : !start.state.currencies || !start.state.shopLevels ? "shop_data_missing" : null;
    const summaryTools = seenUnlocked.size || seenBoosted.size || seenErased.size
      ? { unlocked: [...seenUnlocked.values()], boosted: [...seenBoosted.values()], erased: [...seenErased.values()] }
      : null;
    return { status: reason ? "incomplete" : "checked", ...(reason && { reason }), samples,
      ...(summaryTools && { assumedTools: summaryTools }),
      targetWinObserved: combatState.targetWinObserved, combatTrials: combatState.combatTrials };
  };

  function safely(project) {
    try {
      return project();
    } catch (error) {
      if (error.message.includes("Steam combat requires a positive effective attackSpeed.")) {
        combatDataMissing = true;
        return null;
      }
      if (!(error instanceof RewardProjectionError) && !(error instanceof RangeError &&
        error.message.includes("damage exceeds the numeric range"))) throw error;
      outsideRange = true;
      return null;
    }
  }

  function visibleIds(state) {
    if (!visibility.has(state)) visibility.set(state, visibleFarmSketchIds(state, sketches));
    return visibility.get(state);
  }

  function targetAvailable(node) {
    return !sketchAvailabilityReason(target, node.state) && visibleIds(node.state).has(target.id);
  }

  const canExtendHorizon = (limit) => horizon >= MIN_ADAPTIVE_HORIZON && limit < EXTENDED_HORIZON;

  function fightTarget(node, trials, phase, { rankDamage = false, maxSeconds = horizon } = {}) {
    return safely(() => {
      const enemy = enemyFor(target, node.state);
      const options = { player: node.stats, enemy, assumptions: fightAssumptions,
        maxSeconds, seed: `${seed}:route-check:${target.id}:${phase}` };
      let wins = 0;
      let timeouts = 0;
      let enemyHp = 0;
      if (rankDamage) {
        const fight = createSeededFight(options);
        for (let i = 0; i < trials; i++) {
          combatState.combatTrials++;
          const outcome = fight(i);
          if (outcome.winner === "player") {
            wins++;
            combatState.targetWinObserved = true;
          } else if (outcome.winner === "timeout") {
            timeouts++;
          }
          // Use damage dealt to rank zero-win screens without treating it as a probability.
          enemyHp += Math.min(1, outcome.enemyHp / Math.max(1, enemy.maxHp)) / trials;
        }
      } else {
        const winsTrial = createWinTrial(options);
        for (let i = 0; i < trials; i++) {
          combatState.combatTrials++;
          if (winsTrial(i)) {
            wins++;
            combatState.targetWinObserved = true;
          }
        }
      }
      const winRate = wins / trials;
      return { wins, trials, timeouts, winRate, winRateLower95: confidenceInterval95(winRate, trials).lower, enemyHp, maxSeconds };
    });
  }

  function targetStateKey(node) {
    const erased = Boolean(node.state?.erasedSketchIds?.includes(target.id));
    return `${erased ? "1" : "0"}:${statsKey(node.stats)}`;
  }

  function probe(node) {
    if (!targetAvailable(node)) return null;
    const key = targetStateKey(node);
    if (!screening.has(key)) {
      if (combatState.combatTrials + PROBE_TRIALS > DEEP_FARM_SEARCH_TRIALS) {
        searchLimited = true;
        return null;
      }
      let screen = fightTarget(node, PROBE_TRIALS, "screen", { rankDamage: true, maxSeconds: horizon });
      if (screen && screen.timeouts > 0 && canExtendHorizon(horizon)) {
        if (combatState.combatTrials + PROBE_TRIALS > DEEP_FARM_SEARCH_TRIALS) {
          searchLimited = true;
        } else {
          const extended = fightTarget(node, PROBE_TRIALS, "screen-extended", { rankDamage: true, maxSeconds: EXTENDED_HORIZON });
          if (extended && (extended.winRate > screen.winRate
              || (extended.winRate === screen.winRate && (extended.enemyHp < screen.enemyHp || extended.timeouts < screen.timeouts)))) {
            screen = extended;
          }
        }
      }
      screening.set(key, screen);
    }
    return screening.get(key);
  }

  function candidate(node) {
    const screen = probe(node);
    return screen && { node, screen };
  }

  function compareCandidates(a, b) {
    const combat = a.screen.winRate - b.screen.winRate || b.screen.enemyHp - a.screen.enemyHp;
    if (combat) return combat;
    // An observed win at identical odds needs fewer farmed credits. With no
    // observed wins, challenge the build with the most projected farm rewards.
    const risk = !a.screen.wins && Number(Boolean(b.node.riskyRewards)) - Number(Boolean(a.node.riskyRewards));
    const credits = a.node.totalWins - b.node.totalWins;
    return risk || (a.screen.wins ? -credits : credits) || compareSetups(a.node, b.node);
  }

  function strongest(current, next) {
    return next && (!current || compareCandidates(next, current) > 0) ? next : current;
  }

  function examine(node) {
    const option = candidate(node);
    if (option) {
      const key = targetStateKey(node);
      const matched = finalists.findIndex(item => item.key === key);
      const entry = { ...option, key };
      if (matched < 0) finalists.push(entry);
      else finalists[matched] = strongest(finalists[matched], entry);
      finalists.sort((a, b) => compareCandidates(b, a));
      if (finalists.length > MAX_FINALISTS) finalists.pop();
    }
    return option;
  }

  function addStage(node, projected) {
    const { stage, fights } = projected;
    return { ...projected, stages: [...node.stages, stage], totalWins: node.totalWins + stage.wins,
      ...(node.meditation && !projected.meditation && { meditation: node.meditation }),
      ...(node.waitSeconds && !projected.waitSeconds && { waitSeconds: node.waitSeconds }),
      ...(node.timeSkipsUsed && !projected.timeSkipsUsed && { timeSkipsUsed: node.timeSkipsUsed, timeSkipSeconds: node.timeSkipSeconds }),
      riskyRewards: node.riskyRewards || riskyIds.has(stage.id),
      helperFights: new Map(node.helperFights).set(stage.id, fights + (node.helperFights.get(stage.id) ?? 0)) };
  }

  function rememberReserve(node, sketch, farm, cap, previousHelperFights) {
    const meditation = guaranteedGoldMeditations(node.state, sketches).find(item => item.id === sketch.id);
    if (!meditation) return;
    const remaining = remainingSketchVictories(start.state, sketch.id);
    const safeFights = Math.min(cap - 1, Math.floor((remaining - 1) / maxPayout(node.state)) - previousHelperFights);
    if (safeFights < 0) return;
    const kept = safeFights ? farm(safeFights) : node;
    if (!kept || !visibleIds(kept.state).has(meditation.id)) return;
    const buffed = safely(() => projectGoldMeditation({ state: kept.state, baseStats: kept.stats, meditation }));
    if (!buffed || statsKey(buffed.stats) === statsKey(kept.stats)) return;
    const projected = { ...kept, ...buffed, meditation };
    const option = examine(projected);
    reserves.push({ id: sketch.id, node: kept, meditation, winRate: option?.screen.winRate ?? 0,
      enemyHp: option?.screen.enemyHp ?? 1, value: meditationValue(kept, meditation) });
    reserves.sort((a, b) => b.winRate - a.winRate || a.enemyHp - b.enemyHp || b.value - a.value);
    if (reserves.length > MAX_RESERVES) reserves.pop();
  }

  function walk(from, { allowRisky = false, riskyFirst = false, reserve = null, collectReserves = false } = {}) {
    let node = from;
    let progressed;
    const order = riskyFirst ? [...helpers].sort((a, b) => Number(riskyIds.has(b.id)) - Number(riskyIds.has(a.id))) : helpers;
    do {
      progressed = false;
      for (const sketch of order) {
        if (getLimits().budgetHit || searchLimited) return node;
        const { id } = sketch;
        const risky = riskyIds.has(id);
        if (id === reserve || risky && !allowRisky || sketchAvailabilityReason(sketch, node.state)
            || !visibleIds(node.state).has(id)) continue;
        const stageBudget = maxCredits - node.totalWins;
        if (stageBudget <= 0) {
          searchLimited = true;
          return node;
        }
        const opening = safely(() => sample(node.stats, sketch, HELPER_TRIALS, { nodeState: node.state }));
        if (!(opening?.winRate >= MIN_HELPER_WIN_RATE)) continue;
        const remaining = remainingSketchVictories(node.state, id);
        const end = Math.min(MAX_STAGE_FIGHTS, Math.ceil(remaining / opening.creditsPerWin),
          Math.max(1, Math.floor(stageBudget / opening.creditsPerWin)));
        const previousHelperFights = node.helperFights.get(id) ?? 0;
        const farm = fights => {
          const projected = safely(() => tryFarmStage(node, sketch, fights, opening, stageBudget,
            { afterStage: node.stages.length + 1, previousHelperFights }));
          return projected && addStage(node, projected);
        };
        let complete;
        for (let fights = end; fights > 0 && !complete; fights = Math.floor(fights / 2)) complete = farm(fights);
        if (!complete || complete.stage.to <= complete.stage.from) continue;
        examine(complete);
        const { fights } = complete;
        // A prefix can win even when later rewards make that build weaker.
        for (const prefix of new Set([1, Math.floor(fights / 2), ...(risky || canResetRewards ? [fights - 1] : [])])) {
          if (prefix < 1 || prefix >= fights) continue;
          const partial = farm(prefix);
          if (partial) examine(partial);
        }
        if (collectReserves && remainingSketchVictories(complete.state, id) === 0) {
          rememberReserve(node, sketch, farm, fights, previousHelperFights);
        }
        node = complete;
        progressed = true;
      }
    } while (progressed);
    return node;
  }

  function setups(node) {
    if (!targetAvailable(node)) return null;
    let top = examine(node);
    let setupCount = 0;
    const visible = visibleIds(node.state);
    const meditations = guaranteedGoldMeditations(node.state, sketches).filter(item => visible.has(item.id));
    meditations.sort((a, b) => meditationValue(node, b) - meditationValue(node, a));
    const usedWait = node.waitSeconds ?? 0;
    const nodeGenWait = nodeGeneratorWait(node);
    const nodeSkipCap = nodeTimeSkipSeconds(node);
    const baseRemaining = Math.max(0, nodeGenWait - usedWait);
    const skipRemaining = nodeSkipCap > 0 ? Math.max(0, nodeGenWait + nodeSkipCap - usedWait) : 0;
    const waitOptions = [];
    if (skipRemaining > baseRemaining) waitOptions.push({ add: skipRemaining, total: usedWait + skipRemaining, skips: timeSkipCharges });
    if (baseRemaining > 0) waitOptions.push({ add: baseRemaining, total: usedWait + baseRemaining, skips: node.timeSkipsUsed ?? 0 });
    waitOptions.push({ add: 0, total: usedWait, skips: node.timeSkipsUsed ?? 0 });
    for (const { add, total, skips } of waitOptions) {
      const carts = safely(() => economyChoices(node, add, node.stages.length, { allowReservedSpend: true })) ?? [];
      for (const cart of carts) {
        const option = { ...cart, waitSeconds: total, timeSkipsUsed: skips,
          timeSkipSeconds: skips ? nodeSkipCap : (node.timeSkipSeconds ?? 0) };
        top = strongest(top, examine(option));
        for (const meditation of meditations.slice(0, MAX_MEDITATIONS)) {
          if (setupCount >= MAX_SETUPS_PER_CHECKPOINT) break;
          setupCount++;
          const buffed = safely(() => projectGoldMeditation({ state: cart.state, baseStats: cart.stats, meditation }));
          if (buffed && statsKey(buffed.stats) !== statsKey(cart.stats)) {
            examine({ ...option, ...buffed, meditation });
          }
        }
      }
    }
    return top;
  }

  function checkDifficultOpenings(node) {
    const visible = visibleIds(node.state);
    const meditations = guaranteedGoldMeditations(node.state, sketches)
      .filter(item => visible.has(item.id))
      .sort((a, b) => meditationValue(node, b) - meditationValue(node, a))
      .slice(0, MAX_MEDITATIONS);
    const difficult = helpers.filter(helper => visible.has(helper.id) && !sketchAvailabilityReason(helper, node.state))
      .map(helper => ({ helper, before: safely(() => sample(node.stats, helper, HELPER_TRIALS, { nodeState: node.state })) }))
      .filter(({ before }) => before && before.winRate < MIN_HELPER_WIN_RATE);
    if (!difficult.length) return;
    function tryOpening(ready, helper, opening, meditation) {
      if (!opening?.wins) return;
      const projected = safely(() => tryFarmStage(ready, helper, 1, opening, maxCredits - node.totalWins,
        { afterStage: node.stages.length + 1, previousHelperFights: node.helperFights.get(helper.id) ?? 0,
          minimumRate: opening.winRate }));
      if (!projected) return;
      projected.stage.opening = { meditation, winRate: opening.winRate, trials: opening.trials };
      const paid = addStage(ready, projected);
      examine(paid);
      setups(walk(paid, { allowRisky: true }));
    }
    for (const { helper, before } of difficult) {
      if (getLimits().budgetHit || searchLimited) return;
      tryOpening(node, helper, before.wins ? before : safely(() => sample(node.stats, helper, OPENING_TRIALS, { nodeState: node.state })), null);
    }
    const seen = new Set([statsKey(node.stats)]);
    for (const meditation of meditations) {
      if (getLimits().budgetHit || searchLimited) return;
      const buffed = safely(() => projectGoldMeditation({ state: node.state, baseStats: node.stats, meditation }));
      if (!buffed || seen.has(statsKey(buffed.stats))) continue;
      seen.add(statsKey(buffed.stats));
      const ready = { ...node, ...buffed };
      for (const { helper, before } of difficult) {
        const opening = safely(() => sample(ready.stats, helper, HELPER_TRIALS, { nodeState: ready.state }));
        if (!opening || opening.wins <= before.wins) continue;
        tryOpening(ready, helper, opening, meditation);
      }
    }
  }

  function report(kind, node, count, screen) {
    if (!node || !targetAvailable(node)) return;
    const evalLimit = screen?.maxSeconds ?? horizon;
    const sample = fightTarget(node, count, kind, { maxSeconds: evalLimit });
    if (!sample) return;
    const { wins, trials, winRate, winRateLower95 } = sample;
    const { stages, totalWins, meditation, waitSeconds: waited = 0, timeSkipsUsed = 0, timeSkipSeconds: skipSec = 0,
      purchaseSteps = [], unlockedTools = [], erasedTools = [], boostedTools = [] } = node;
    const purchases = Object.keys(node.state.shopLevels ?? {}).flatMap(id => {
      const from = toNumber(start.state.shopLevels?.[id]);
      const to = toNumber(node.state.shopLevels[id]);
      return to > from ? [{ id, from, to }] : [];
    });
    for (const item of unlockedTools) seenUnlocked.set(item.id, item);
    for (const item of erasedTools) seenErased.set(item.id, item);
    for (const item of boostedTools) seenBoosted.set(item.id, item);
    const appliedBoosters = [...new Set([...(boosterId ? [boosterId] : []), ...autoBoosterIds, ...boostedTools.map(item => item.id)])]
      .filter(id => node.state.boostedSketchIds?.includes(id));
    const erasedIds = erasedTools.map(item => item.id);
    samples.push({ kind, wins, trials, winRate, winRateLower95, maxSeconds: evalLimit,
      ...(evalLimit > horizon && { horizonExtended: true }),
      stages, totalWins, ...(meditation && { meditation }),
      purchases, purchaseSteps, waitSeconds: waited,
      ...(timeSkipsUsed > 0 && { timeSkipsUsed, timeSkipSeconds: skipSec }),
      ...(unlockedTools.length && { unlockedTools }),
      boosterId: node.state.boostedSketchIds?.includes(boosterId) ? boosterId : null,
      ...(appliedBoosters.length && { boosterIds: appliedBoosters }),
      ...(erasedIds.length && { erasedIds }),
      ...(screen && { screening: { wins: screen.wins, trials: screen.trials } }) });
  }

  const processedReserves = new Set();
  function exploreReserves() {
    for (const { id, node, meditation } of [...reserves]) {
      if (getLimits().budgetHit || searchLimited) return;
      const key = `${id}:${node.totalWins}:${node.waitSeconds ?? 0}`;
      if (processedReserves.has(key)) continue;
      processedReserves.add(key);
      setups(walk(node, { reserve: id }));
      if (meditation && !getLimits().budgetHit && !searchLimited) {
        const buffed = safely(() => projectGoldMeditation({ state: node.state, baseStats: node.stats, meditation }));
        if (buffed && statsKey(buffed.stats) !== statsKey(node.stats)) {
          const carried = walk({ ...node, ...buffed, meditation }, { collectReserves: false });
          setups(carried);
        }
      }
    }
  }

  function continueAfterWait(baseNode, targetTotalWait, skipsUsed) {
    if (getLimits().budgetHit || searchLimited) return;
    const add = Math.max(0, targetTotalWait - (baseNode.waitSeconds ?? 0));
    if (add <= 0) return;
    const [cart] = safely(() => economyChoices(baseNode, add, baseNode.stages.length)) ?? [];
    const unlockedSomething = Boolean(cart) && (
      (cart.unlockedTools?.length ?? 0) > (baseNode.unlockedTools?.length ?? 0)
      || (cart.state.erasedSketchIds?.length ?? 0) > (baseNode.state.erasedSketchIds?.length ?? 0)
    );
    if (!cart || (!unlockedSomething && statsKey(cart.stats) === statsKey(baseNode.stats))) return;
    const waited = {
      ...cart,
      waitSeconds: targetTotalWait,
      timeSkipsUsed: Math.max(baseNode.timeSkipsUsed ?? 0, skipsUsed),
      timeSkipSeconds: skipsUsed ? nodeTimeSkipSeconds(baseNode) : (baseNode.timeSkipSeconds ?? 0),
    };
    const afterWalk = walk(waited, { collectReserves: true });
    if (afterWalk.totalWins > waited.totalWins || unlockedSomething) {
      setups(afterWalk);
      exploreReserves();
    }
    checkDifficultOpenings(afterWalk);
  }

  let startBuild = { ...start, stages: [], totalWins: 0, helperFights: new Map() };
  const requestedBoosters = [...new Set([...(boosterId ? [boosterId] : []), ...autoBoosterIds])];
  if (requestedBoosters.length) {
    const boosted = safely(() => {
      const projected = projectVictories({ state: start.state, baseStats: start.stats, sketches,
        ids: [], boostedIds: requestedBoosters, requireAvailability: true });
      requireFiniteEconomy(projected);
      return projected;
    });
    if (boosted) startBuild = { ...startBuild, ...boosted };
  }
  examine(startBuild);
  const [prepared = startBuild, ...otherCarts] = safely(() => economyChoices(startBuild)) ?? [];
  const farm = walk(prepared, { collectReserves: true });
  const farmSetup = setups(farm);
  const openedFarm = farmSetup?.node ?? (targetAvailable(farm) ? farm : null);
  let riskySetup;
  if (riskyIds.size) {
    let risky = walk(farm, { allowRisky: true });
    if (!risky.riskyRewards) risky = walk(prepared, { allowRisky: true, riskyFirst: true });
    if (risky.riskyRewards) riskySetup = setups(risky);
  }
  const farmWait = nodeGeneratorWait(farm);
  const farmSkipSeconds = nodeTimeSkipSeconds(farm);
  if (farmWait > 0) {
    continueAfterWait(farm, farmWait, 0);
  }
  exploreReserves();
  if (farm !== prepared) checkDifficultOpenings(farm);
  if (farmSkipSeconds > 0 && !combatState.targetWinObserved) {
    continueAfterWait(farm, farmWait + farmSkipSeconds, timeSkipCharges);
  }
  exploreReserves();
  checkDifficultOpenings(prepared);
  const freePurchases = toNumber(start.state.skillLevels?.["shop-free-purchases"]) >= 1;
  if (!freePurchases && hasPotentialTools && !getLimits().budgetHit && !searchLimited) {
    const savingStart = { ...startBuild, saveForTools: true };
    const [savingPrepared = savingStart] = safely(() => economyChoices(savingStart)) ?? [];
    const savingFarm = walk(savingPrepared, { collectReserves: true });
    setups(savingFarm);
    const savingWait = nodeGeneratorWait(savingFarm);
    const savingSkipSeconds = nodeTimeSkipSeconds(savingFarm);
    if (savingWait > 0) continueAfterWait(savingFarm, savingWait, 0);
    if (savingSkipSeconds > 0 && !combatState.targetWinObserved) {
      continueAfterWait(savingFarm, savingWait + savingSkipSeconds, timeSkipCharges);
    }
    exploreReserves();
    if (savingFarm !== savingPrepared) checkDifficultOpenings(savingFarm);
  }
  if (!freePurchases && farm.unlockedTools?.length && !otherCarts.some(cart => cart.skipToolPurchases)) {
    const [plainStart] = safely(() => economyChoices({ ...startBuild, skipToolPurchases: true })) ?? [];
    if (plainStart) otherCarts.push(plainStart);
  }
  for (const cart of otherCarts) {
    if (getLimits().budgetHit || searchLimited) break;
    examine(cart);
    const after = walk(cart, { allowRisky: true });
    setups(after);
    const afterWait = nodeGeneratorWait(after);
    const afterSkipSeconds = nodeTimeSkipSeconds(after);
    if (afterWait > 0) continueAfterWait(after, afterWait, 0);
    if (afterSkipSeconds > 0 && !combatState.targetWinObserved) {
      continueAfterWait(after, afterWait + afterSkipSeconds, timeSkipCharges);
    }
    checkDifficultOpenings(cart);
    if (cart !== after) checkDifficultOpenings(after);
  }
  report("farm", openedFarm, FARM_TRIALS, farmSetup?.screen);
  if (riskySetup) report("risky_rewards", riskySetup.node, FARM_TRIALS, riskySetup.screen);
  let best;
  for (const { node, screen } of finalists) {
    const evalLimit = screen.maxSeconds ?? horizon;
    let refine = fightTarget(node, FINALIST_TRIALS, "refine", { rankDamage: true, maxSeconds: evalLimit });
    if (!refine) continue;
    let combined;
    if (refine.timeouts > 0 && canExtendHorizon(evalLimit)) {
      const extendedRefine = fightTarget(node, FINALIST_TRIALS, "refine-extended", { rankDamage: true, maxSeconds: EXTENDED_HORIZON });
      if (extendedRefine && (extendedRefine.winRate > refine.winRate
          || (extendedRefine.winRate === refine.winRate && extendedRefine.enemyHp < refine.enemyHp))) {
        combined = {
          wins: extendedRefine.wins,
          trials: extendedRefine.trials,
          winRate: extendedRefine.winRate,
          enemyHp: extendedRefine.enemyHp,
          maxSeconds: EXTENDED_HORIZON,
        };
      }
    }
    if (!combined) {
      const trials = screen.trials + refine.trials;
      const wins = screen.wins + refine.wins;
      const enemyHp = (screen.enemyHp * screen.trials + refine.enemyHp * refine.trials) / trials;
      combined = { wins, trials, winRate: wins / trials, enemyHp, maxSeconds: evalLimit };
    }
    best = strongest(best, { node, screen: combined });
  }
  if (best) report("best_setup", best.node, SETUP_TRIALS, best.screen);
  return result();
}

function statsKey(stats) {
  return JSON.stringify(Object.entries(stats).filter(([, value]) => value !== 0).sort());
}

function meditationValue(node, meditation) {
  return meditation.stats.reduce((total, stat) => total + Math.log1p(Math.max(0, toNumber(node.stats[stat]))), 0);
}

function compareSetups(a, b) {
  return (b.timeSkipsUsed ?? 0) - (a.timeSkipsUsed ?? 0)
    || Number(Boolean(a.meditation)) - Number(Boolean(b.meditation))
    || Number(Boolean(a.purchaseSteps?.length)) - Number(Boolean(b.purchaseSteps?.length))
    || (b.waitSeconds ?? 0) - (a.waitSeconds ?? 0);
}
