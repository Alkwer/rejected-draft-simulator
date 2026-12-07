import { STEAM_UNIVERSES } from "./combat/steam-universes.js";
import { getGlossaryUnlocks, isRedrawRarityEnabled, PARAGON_IDS } from "./redraw-chances.js";
import { isFullSteamSave, sketchIds, toNumber } from "./save.js";
import { meditationStatPool } from "./steam-meditation.js";
import { targetProfile } from "./target-profile.js";
import { visibleFarmSketchIds } from "./tool-rules.js";

const RARITY_ORDER = ["scrap", "rough", "framed", "opus", "masterpiece"];
const CURRENCY_TIERS = new Map([
  ["Graphite", 1], ["Wax", 2], ["Charcoal", 3], ["Coffee", 4], ["Ink", 5],
  ["Marker", 6], ["Acrylic", 7], ["Spray", 8], ["Photon", 9], ["Gold Leaf", 10],
]);
const Q_PRIORITY_IDS = new Set(["art_istotle", "marie_blur_ie"]);
const HIGHER_RARITY_PIVOT_UNIVERSES = new Set(["mv-hard-5"]);

function nextRarity(rarity) {
  const index = RARITY_ORDER.indexOf(rarity);
  return index >= 0 && index + 1 < RARITY_ORDER.length ? RARITY_ORDER[index + 1] : null;
}

function rarityRank(rarity) {
  return Math.max(0, RARITY_ORDER.indexOf(rarity));
}

function isDetrimentalStatReward(reward) {
  const amount = toNumber(reward?.amount);
  return reward?.statName === "attackSpeed" ? amount > 0 : amount < 0;
}

function hasDetrimentalReward(sketch) {
  return (sketch?.rewards ?? []).some(isDetrimentalStatReward);
}

function profileRewardScore(sketch, profile) {
  if (!sketch || !profile) return 0;
  let score = 0;
  for (const reward of sketch.rewards ?? []) {
    const weight = toNumber(profile.statWeights?.[reward?.statName]);
    const amount = toNumber(reward?.amount);
    if (!weight || !amount) continue;
    const magnitude = Math.log10(1 + Math.abs(amount));
    score += isDetrimentalStatReward(reward) ? -magnitude * weight * 1.5 : magnitude * weight;
  }
  return score;
}

function profileMeditationScore(sketch, profile, state) {
  if (!sketch || !profile) return 0;
  const pool = meditationStatPool(Object.keys(sketch.stats ?? {}), state.fundamentals);
  return pool.reduce((sum, stat) => sum + toNumber(profile.statWeights?.[stat]), 0);
}

function qSketchScore(sketch) {
  if (!sketch) return 0;
  let score = Q_PRIORITY_IDS.has(sketch.id) ? 10 : 0;
  for (const reward of sketch.currencyRewards ?? []) {
    const tier = CURRENCY_TIERS.get(reward?.name) ?? 0;
    const amount = toNumber(reward?.amount);
    if (tier >= 7 && amount > 0) score += (tier - 5) + Math.min(3, Math.log10(1 + amount) * 0.25);
    else if (tier >= 4 && amount > 0) score += 0.5;
  }
  return score;
}

function boardRewardScore(sketch) {
  if (!sketch) return 0;
  let score = 0;
  for (const reward of sketch.rewards ?? []) {
    const amount = toNumber(reward?.amount);
    if (!amount) continue;
    const magnitude = Math.log10(1 + Math.abs(amount));
    score += isDetrimentalStatReward(reward) ? -magnitude * 1.5 : magnitude;
  }
  for (const reward of sketch.currencyRewards ?? []) {
    const amount = toNumber(reward?.amount);
    if (amount > 0) score += Math.log10(1 + amount) * 0.3;
  }
  return score;
}

function replacementPoolForRarity({ rarity, sketches, state, availableSet, banished, retired }) {
  if (!isRedrawRarityEnabled(state, rarity)) return [];
  return Object.values(sketches).filter(sketch =>
    sketch?.id
    && sketch.rarity === rarity
    && !sketch.id.startsWith("training_dummy_")
    && !PARAGON_IDS.has(sketch.id)
    && !availableSet.has(sketch.id)
    && !banished.has(sketch.id)
    && !retired.has(sketch.id));
}

export function planCreativePivot({
  save,
  sketches = {},
  targetId = null,
  nextMoveGoal = "target",
  activeSketches = [],
  activeDeltas = {},
  rollWishlist = null,
  recommendation = null,
  meditationPlan = null,
} = {}) {
  const rawState = save?.state ?? save ?? {};
  const isSteam = isFullSteamSave(save ?? rawState);
  const target = targetId && Object.hasOwn(sketches, targetId) ? sketches[targetId] : null;
  const targetMeta = {
    goal: nextMoveGoal,
    targetId: target?.id ?? targetId ?? null,
    targetName: target?.name ?? targetId ?? null,
  };
  if (!isSteam) return { status: "unavailable", reason: "steam_demo", ...targetMeta };

  const state = { ...rawState, saveProfile: "steam" };
  const board = sketchIds(state.availableSketches);
  if (!board) return { status: "unavailable", reason: "board_missing", ...targetMeta };

  const universeId = state.multiverse?.currentUniverseId ?? "mv-original";
  const universe = STEAM_UNIVERSES[universeId] ?? {};
  const higherRarityChance = HIGHER_RARITY_PIVOT_UNIVERSES.has(universeId) ? 1 : 0;
  const scrapRarityChance = toNumber(universe.scrapRarityChance, 100);
  const canPivotScrap = higherRarityChance > 0 || scrapRarityChance < 100;

  const swappedIds = new Set(sketchIds(state.swappedSketchIds) ?? []);
  const maxUses = 1 + toNumber(state.fundamentals?.swapperUses);
  const usesUsed = swappedIds.size;
  const usesRemaining = Math.max(0, maxUses - usesUsed);

  if (state.sketchSwapperUnlocked === false) {
    return { status: "unavailable", reason: "locked", usesUsed, maxUses, usesRemaining: 0, ...targetMeta };
  }
  if (state.sketchSwapperUnlocked !== true) {
    return { status: "unavailable", reason: "incomplete", ...targetMeta };
  }
  if (usesRemaining <= 0) {
    return { status: "unavailable", reason: "no_uses", usesUsed, maxUses, usesRemaining: 0, ...targetMeta };
  }

  const visible = visibleFarmSketchIds({ ...state, availableSketches: board }, sketches);
  const hidden = new Set(sketchIds(state.hiddenSketches) ?? []);
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds) ?? []);
  const guaranteed = new Set(sketchIds(state.guaranteedSketchIds) ?? []);
  const bonus = new Set(sketchIds(state.bonusSketchIds) ?? []);
  const banished = new Set(sketchIds(state.redrawBanishedSketchIds) ?? []);
  const availableSet = new Set(board);
  const glossary = getGlossaryUnlocks(state);
  const masterpieceUnlocked = toNumber(state.fundamentals?.masterpieceSwapper) > 0;
  const rawPreselected = state.preSelectedPivotSketches;
  const preselectedPivots = rawPreselected && typeof rawPreselected === "object" && !Array.isArray(rawPreselected)
    ? rawPreselected
    : null;

  const targetOnBoard = Boolean(target?.id && availableSet.has(target.id) && !hidden.has(target.id));
  const profile = target ? targetProfile(target, target.id) : null;
  const wishlistById = new Map((rollWishlist?.items ?? []).map(item => [item.id, item]));
  const rowById = new Map((activeSketches ?? []).map(row => [row.id, row]));
  const meditationTop = meditationPlan?.status === "ranked" ? meditationPlan.candidates?.[0] ?? null : null;
  const meditationTopId = meditationTop
    && (meditationTop.clearGain || meditationTop.winRate > (meditationPlan.baselineWinRate ?? 0) + 0.02)
    ? meditationTop.id
    : null;
  const recommendedFightId = ["fight_target", "finish_first", "farm_current_run", "farm_for_q"].includes(recommendation?.action)
    ? recommendation.targetId
    : null;

  const poolCache = new Map();
  function getPool(rarity) {
    if (!poolCache.has(rarity)) {
      poolCache.set(rarity, replacementPoolForRarity({ rarity, sketches, state, availableSet, banished, retired }));
    }
    return poolCache.get(rarity);
  }

  const targetFishable = Boolean(nextMoveGoal === "target" && target && !targetOnBoard);

  function scoreReplacement(sketch) {
    const isDirectTarget = targetFishable && sketch.id === target.id;
    const wish = wishlistById.get(sketch.id);
    let score = 0;
    let helpful = false;
    let verified = false;
    if (isDirectTarget) {
      score = 1000;
      helpful = true;
      verified = true;
    } else if (nextMoveGoal === "target") {
      if (wish && toNumber(wish.targetWinRateDelta) > 0) {
        score = 100 + toNumber(wish.targetWinRateDelta) * 100 * (0.35 + 0.65 * toNumber(wish.candidateWinRate));
        helpful = true;
        verified = true;
      } else {
        const reward = profileRewardScore(sketch, profile);
        const med = profileMeditationScore(sketch, profile, state);
        score = reward + med * 0.4;
        helpful = reward >= 1.5 || med >= 2;
      }
    } else if (nextMoveGoal === "pending_q") {
      score = qSketchScore(sketch);
      helpful = score >= 3;
    } else {
      score = boardRewardScore(sketch) + (glossary && !glossary.has(sketch.id) ? 1.5 : 0);
      helpful = score >= 2;
    }
    return { sketch, score, helpful, verified, isDirectTarget };
  }

  function rollSummary(entry) {
    return {
      id: entry.sketch.id,
      name: entry.sketch.name ?? entry.sketch.id,
      helpful: entry.helpful,
      verified: entry.verified,
      isTarget: entry.isDirectTarget,
      isNewGlossary: Boolean(glossary && !glossary.has(entry.sketch.id)),
    };
  }

  // The game fixes Creative Pivot results at redraw: each rarity keeps an ordered list in
  // preSelectedPivotSketches, and a pivot takes the first entry that is not on the board,
  // banished or retired. It rolls randomly only after that list runs out.
  function preselectedSequence(destRarity) {
    if (!preselectedPivots) return [];
    return (sketchIds(preselectedPivots[destRarity]) ?? []).filter(id =>
      Object.hasOwn(sketches, id)
      && !availableSet.has(id)
      && !banished.has(id)
      && !retired.has(id));
  }

  const poolSummaryCache = new Map();
  function summarizePool(destRarity) {
    if (poolSummaryCache.has(destRarity)) return poolSummaryCache.get(destRarity);
    const pool = getPool(destRarity);
    const poolSize = pool.length;
    const newGlossaryCount = glossary ? pool.filter(s => !glossary.has(s.id)).length : 0;
    const sequence = preselectedSequence(destRarity);

    let summary;
    if (sequence.length) {
      const preselectedRolls = sequence.map(id => rollSummary(scoreReplacement(sketches[id])));
      const nextRoll = preselectedRolls[0];
      const targetIndex = preselectedRolls.findIndex(roll => roll.isTarget);
      const targetInPool = targetIndex >= 0 && targetIndex < usesRemaining;
      summary = {
        destRarity,
        poolSize,
        rollSource: "preselected",
        nextRoll,
        preselectedRolls,
        targetInPool,
        targetHitChance: targetIndex === 0 ? 1 : 0,
        targetPivotNumber: targetInPool ? targetIndex + 1 : null,
        helpfulCount: nextRoll.helpful ? 1 : 0,
        verifiedHelpfulCount: nextRoll.verified && !nextRoll.isTarget ? 1 : 0,
        helpfulChance: nextRoll.helpful ? 1 : 0,
        newGlossaryCount,
        topReplacements: preselectedRolls.filter(roll => roll.helpful),
      };
    } else {
      const targetInPool = Boolean(targetFishable && pool.some(s => s.id === target.id));
      const helpfulEntries = pool.map(scoreReplacement)
        .filter(entry => entry.helpful)
        .sort((a, b) => b.score - a.score || (a.sketch.name ?? a.sketch.id).localeCompare(b.sketch.name ?? b.sketch.id));
      summary = {
        destRarity,
        poolSize,
        rollSource: "random",
        nextRoll: null,
        preselectedRolls: [],
        targetInPool,
        targetHitChance: targetInPool && poolSize > 0 ? 1 / poolSize : 0,
        targetPivotNumber: null,
        helpfulCount: helpfulEntries.length,
        verifiedHelpfulCount: helpfulEntries.filter(entry => entry.verified && !entry.isDirectTarget).length,
        helpfulChance: poolSize > 0 ? helpfulEntries.length / poolSize : 0,
        newGlossaryCount,
        topReplacements: helpfulEntries.slice(0, 3).map(rollSummary),
      };
    }
    poolSummaryCache.set(destRarity, summary);
    return summary;
  }

  const candidates = [];
  for (const id of board) {
    const sketch = Object.hasOwn(sketches, id) && sketches[id];
    if (!sketch || !visible.has(id) || hidden.has(id) || retired.has(id)) continue;
    if (!RARITY_ORDER.includes(sketch.rarity)) continue;
    if (nextMoveGoal === "target" && id === target?.id) continue;
    if (swappedIds.has(id)) continue;
    if (toNumber(state.sketchVictories?.[id]) > 0) continue;
    if (sketch.rarity === "masterpiece" && !masterpieceUnlocked) continue;
    if (PARAGON_IDS.has(id) || guaranteed.has(id) || bonus.has(id)) continue;
    if (sketch.rarity === "scrap" && !canPivotScrap) continue;

    let destRarity = sketch.rarity;
    let upgradesRarity = false;
    if (higherRarityChance === 1) {
      const promoted = nextRarity(sketch.rarity);
      if (promoted && getPool(promoted).length > 0) {
        destRarity = promoted;
        upgradesRarity = true;
      }
    }
    const poolInfo = summarizePool(destRarity);
    if (poolInfo.poolSize === 0) continue;

    const row = rowById.get(id);
    const delta = activeDeltas?.[id];
    const winRate = row?.winRate ?? null;
    const winRateDelta = toNumber(delta?.winRateDelta);
    const detrimental = hasDetrimentalReward(sketch);
    const isRecommendedFight = id === recommendedFightId;
    const isBestMeditation = id === meditationTopId;
    const isNewGlossary = Boolean(glossary && !glossary.has(id));
    const qValue = qSketchScore(sketch);
    const profileValue = profileRewardScore(sketch, profile);

    let keepCost = 0;
    const keepReasons = [];
    const replaceReasons = [];

    if (isRecommendedFight) {
      keepCost += 100;
      keepReasons.push("recommended fight");
    }
    if (isBestMeditation) {
      keepCost += 60;
      keepReasons.push("best meditation target");
    }
    if (nextMoveGoal === "target" && winRateDelta > 0.01) {
      keepCost += Math.min(50, 12 + winRateDelta * 100);
      keepReasons.push(`improves target odds (+${(winRateDelta * 100).toFixed(1)} pp)`);
    }
    if (nextMoveGoal === "pending_q" && qValue >= 4 && (winRate == null || winRate > 0.05)) {
      keepCost += 45;
      keepReasons.push("high Q value");
    }
    if (isNewGlossary && winRate != null && winRate >= 0.25) {
      keepCost += 12;
      keepReasons.push("beatable new glossary entry");
    }
    if (!detrimental && winRate != null && winRate >= 0.5 && keepCost === 0 && (nextMoveGoal === "board" ? boardRewardScore(sketch) > 1.5 : profileValue > 2)) {
      keepCost += 8;
      keepReasons.push("easy positive rewards");
    }

    if (winRate === 0) replaceReasons.push("0% win chance now");
    else if (winRate != null && winRate < 0.15) replaceReasons.push(`low win chance (${(winRate * 100).toFixed(1)}%)`);
    if (winRateDelta < 0) replaceReasons.push("hurts target odds");
    else if (detrimental) replaceReasons.push("has negative stat rewards");
    else if (nextMoveGoal === "target" && delta && winRateDelta === 0 && !isBestMeditation) {
      replaceReasons.push("no target gain");
    } else if (nextMoveGoal === "pending_q" && qValue === 0) {
      replaceReasons.push("low Q value");
    }
    if (upgradesRarity) replaceReasons.push(`upgrades slot to ${destRarity}`);

    let upside = 0;
    if (poolInfo.targetInPool) {
      upside += 120 + (poolInfo.rollSource === "preselected"
        ? (poolInfo.targetPivotNumber === 1 ? 100 : 50)
        : poolInfo.targetHitChance * 100);
    } else if (poolInfo.rollSource === "preselected") {
      const roll = poolInfo.nextRoll;
      if (roll.helpful) upside += 40 + (roll.verified ? 20 : 0);
      if (upgradesRarity) upside += 30 + rarityRank(destRarity) * 5;
      if (roll.isNewGlossary) upside += 8;
      upside += rarityRank(destRarity) * 2;
    } else {
      upside += poolInfo.helpfulChance * 40;
      if (poolInfo.verifiedHelpfulCount > 0) upside += 15 + Math.min(20, poolInfo.verifiedHelpfulCount * 5);
      if (upgradesRarity) upside += 30 + rarityRank(destRarity) * 5;
      if (poolInfo.newGlossaryCount > 0) upside += Math.min(8, (poolInfo.newGlossaryCount / poolInfo.poolSize) * 10);
      upside += rarityRank(destRarity) * 2;
    }
    if (winRate === 0) upside += 10;
    if (detrimental || winRateDelta < 0) upside += 12;

    const score = Number((upside - keepCost).toFixed(3));
    const lowCost = keepCost < 20;
    const lowValueForGoal = winRate === 0 || detrimental
      || (nextMoveGoal === "target" && Boolean(delta) && winRateDelta <= 0)
      || (nextMoveGoal === "pending_q" && qValue === 0)
      || (nextMoveGoal === "board" && boardRewardScore(sketch) <= 0);
    const worthPivoting = poolInfo.targetInPool
      ? !isRecommendedFight && !isBestMeditation && winRateDelta <= 0.02
      : lowCost && (upgradesRarity || (poolInfo.helpfulCount > 0 && lowValueForGoal));

    candidates.push({
      id,
      name: sketch.name ?? id,
      rarity: sketch.rarity,
      destRarity,
      upgradesRarity,
      winRate,
      winRateDelta: delta ? winRateDelta : null,
      score,
      keepCost: Number(keepCost.toFixed(1)),
      worthPivoting,
      keepReasons,
      replaceReasons,
      ...poolInfo,
    });
  }

  if (!candidates.length) {
    return { status: "unavailable", reason: "no_candidates", usesUsed, maxUses, usesRemaining, ...targetMeta };
  }

  // Compute cumulative target odds based on actual repeatable attempts for each candidate.
  // In normal universes a single same-rarity slot can be pivoted repeatedly (with replacement after slot reuse).
  // In higher-rarity upgrade universes (mv-hard-5), each upgrading slot only rolls destRarity once (without replacement).
  const upgradingTargetSlots = new Map();
  for (const candidate of candidates) {
    if (!candidate.targetInPool || !candidate.upgradesRarity || !candidate.worthPivoting) continue;
    upgradingTargetSlots.set(candidate.destRarity, (upgradingTargetSlots.get(candidate.destRarity) ?? 0) + 1);
  }
  for (const candidate of candidates) {
    if (!candidate.targetInPool || candidate.poolSize <= 0) {
      candidate.targetAttempts = 0;
      candidate.targetMultiUseChance = 0;
      continue;
    }
    if (candidate.rollSource === "preselected") {
      // Known order: the target arrives on this rarity's Nth pivot, so the chance is 0 or 1.
      const slots = candidate.upgradesRarity
        ? Math.max(1, upgradingTargetSlots.get(candidate.destRarity) ?? 0)
        : usesRemaining;
      const reachable = candidate.targetPivotNumber <= Math.min(usesRemaining, slots);
      candidate.targetAttempts = reachable ? candidate.targetPivotNumber : 0;
      candidate.targetMultiUseChance = reachable ? 1 : 0;
    } else if (candidate.upgradesRarity) {
      const slots = Math.max(1, upgradingTargetSlots.get(candidate.destRarity) ?? 0);
      candidate.targetAttempts = Math.min(usesRemaining, slots);
      candidate.targetMultiUseChance = Math.min(1, candidate.targetAttempts / candidate.poolSize);
    } else {
      candidate.targetAttempts = usesRemaining;
      candidate.targetMultiUseChance = 1 - Math.pow(1 - candidate.targetHitChance, candidate.targetAttempts);
    }
  }

  candidates.sort((a, b) =>
    Number(b.worthPivoting) - Number(a.worthPivoting)
    || Number(b.targetInPool) - Number(a.targetInPool)
    || b.score - a.score
    || a.keepCost - b.keepCost
    || rarityRank(b.destRarity) - rarityRank(a.destRarity)
    || a.name.localeCompare(b.name));

  const best = candidates[0];
  const targetAlreadyReady = nextMoveGoal === "target" && recommendation?.action === "fight_target";
  const action = !targetAlreadyReady && best.worthPivoting ? "pivot" : "hold";
  const decisionReason = action === "hold"
    ? (targetAlreadyReady ? "target_ready" : "keep_current_board")
    : best.targetInPool ? "target_fish"
    : best.upgradesRarity ? "rarity_upgrade"
    : "replace_low_value";

  return {
    status: "ranked",
    action,
    decisionReason,
    usesUsed,
    maxUses,
    usesRemaining,
    upgradesRarity: higherRarityChance === 1,
    best,
    candidates,
    ...targetMeta,
  };
}
