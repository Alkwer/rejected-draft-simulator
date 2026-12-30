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
// A slot counts as worth keeping when the build after farming the board beats it this often.
const SLOT_FARM_WIN_RATE = 0.5;
// A replacement's rewards count only when the build after farming the board can collect them.
const ROLL_FARM_WIN_RATE = 0.25;

const formatPercent = value => `${(value * 100).toFixed(1)}%`;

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

/** Universe and save rules that decide which slots a Creative Pivot may swap and into which rarity. */
export function creativePivotRules(state) {
  const universeId = state.multiverse?.currentUniverseId ?? "mv-original";
  const universe = STEAM_UNIVERSES[universeId] ?? {};
  const higherRarityChance = HIGHER_RARITY_PIVOT_UNIVERSES.has(universeId) ? 1 : 0;
  const scrapRarityChance = toNumber(universe.scrapRarityChance, 100);
  return {
    universeId,
    higherRarityChance,
    canPivotScrap: higherRarityChance > 0 || scrapRarityChance < 100,
    masterpieceUnlocked: toNumber(state.fundamentals?.masterpieceSwapper) > 0,
  };
}

/**
 * The rarity a pivot of this sketch draws from: the next rarity in a higher-rarity universe
 * when that pool has a candidate, otherwise the sketch's own rarity.
 */
export function pivotDestinationRarity(rarity, rules, poolSizeForRarity) {
  if (rules.higherRarityChance === 1) {
    const promoted = nextRarity(rarity);
    if (promoted && poolSizeForRarity(promoted) > 0) return promoted;
  }
  return rarity;
}

export function replacementPoolForRarity({ rarity, sketches, state, availableSet, banished, retired }) {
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

/**
 * The swaps Auto Swapper makes on a board. The game swaps each unbeaten auto-swapper sketch it
 * reveals, in catalog order, until its uses run out. A swap takes the first sketch of the
 * destination rarity's pre-selected pivot list that is not on the board, banished at redraw or
 * retired. The game fixes that list at redraw, so a drawn board's swaps are known from its save.
 * Once the list runs out the game draws at random. Then `pick` chooses from the pool. Without
 * `pick`, the swap still spends a use but its result is unknown (`to: null`) and the slot stays.
 * When uses remain and the random replacement may itself be an auto-swapper sketch, every later
 * swap is unknown too. With nothing left to draw the game makes no swap and spends no use.
 * `preselected` in the result holds what is left of the lists for later calls.
 * Pass `preselected: null` for a board drawn later, whose list is not known yet, and `unlocked`
 * when Sketch Swapper will be bought later in the run. `revealed(board)` returns the sketches the
 * lookahead shows; without it every sketch counts as revealed, as when the farm clears the board.
 */
export function projectAutoSwaps({
  state, board, sketches, configured = state.autoSwapperSketches, preselected = state.preSelectedPivotSketches, pick = null,
  unlocked = state.sketchSwapperUnlocked === true, revealed = null,
}) {
  const swapped = new Set(sketchIds(state.swappedSketchIds) ?? []);
  const swapIds = new Set(sketchIds(configured) ?? []);
  if (!swapIds.size || !unlocked) return { board, pivoted: [], swappedSketchIds: [...swapped] };
  const maxUses = 1 + toNumber(state.fundamentals?.swapperUses);
  const rules = creativePivotRules(state);
  const redrawBanished = new Set(sketchIds(state.redrawBanishedSketchIds) ?? []);
  const banished = new Set([
    ...redrawBanished,
    ...Object.values(state.banishedSketchSelections ?? {}).flat().filter(id => typeof id === "string"),
  ]);
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds) ?? []);
  // A drawn board lists its guarantees. A board drawn later is protected by the guarantee selections.
  const guaranteed = new Set(sketchIds(state.guaranteedSketchIds)
    ?? Object.values(state.guaranteedSketchSelections ?? {}).flat().filter(id => typeof id === "string"));
  const bonus = new Set(sketchIds(state.bonusSketchIds) ?? []);
  const hidden = new Set(sketchIds(state.hiddenSketches) ?? []);
  const lists = preselected && typeof preselected === "object" && !Array.isArray(preselected)
    ? Object.fromEntries(Object.entries(preselected).map(([rarity, ids]) => [rarity, sketchIds(ids) ?? []]))
    : null;
  const next = [...board];
  const onBoard = new Set(next);
  const open = id => Object.hasOwn(sketches, id) && !onBoard.has(id) && !redrawBanished.has(id) && !retired.has(id);
  const pool = rarity => replacementPoolForRarity({ rarity, sketches, state, availableSet: onBoard, banished, retired });
  const stuck = new Set();
  const eligible = id => {
    const sketch = sketches[id];
    if (!onBoard.has(id) || !swapIds.has(id) || swapped.has(id) || stuck.has(id) || hidden.has(id)) return false;
    if (toNumber(state.sketchVictories?.[id]) > 0 || PARAGON_IDS.has(id) || guaranteed.has(id) || bonus.has(id)) return false;
    if (!RARITY_ORDER.includes(sketch?.rarity)) return false;
    if (sketch.rarity === "masterpiece" && !rules.masterpieceUnlocked) return false;
    return sketch.rarity !== "scrap" || rules.canPivotScrap;
  };
  const pivoted = [];
  // A replacement can itself be an auto-swapper sketch, so each swap rescans the board.
  while (swapped.size < maxUses) {
    const shown = revealed?.(next);
    const id = Object.keys(sketches).find(candidate => eligible(candidate) && (!shown || shown.has(candidate)));
    if (!id) break;
    const rarity = pivotDestinationRarity(sketches[id].rarity, rules, candidate => pool(candidate).length);
    const listed = lists?.[rarity]?.find(open);
    if (listed) lists[rarity] = lists[rarity].filter(other => other !== listed);
    const candidates = listed ? null : pool(rarity);
    // The game makes no swap when nothing is left to draw.
    if (candidates && !candidates.length) {
      stuck.add(id);
      continue;
    }
    const replacement = listed ?? (pick ? pick(candidates)?.id : null);
    swapped.add(id);
    pivoted.push({ from: id, to: replacement ?? null });
    if (!replacement) {
      if (swapped.size < maxUses && candidates.some(candidate => swapIds.has(candidate.id))) {
        for (const other of Object.keys(sketches).filter(eligible)) {
          swapped.add(other);
          pivoted.push({ from: other, to: null });
        }
        break;
      }
      continue;
    }
    next[next.indexOf(id)] = replacement;
    onBoard.delete(id);
    onBoard.add(replacement);
  }
  return { board: next, pivoted, swappedSketchIds: [...swapped], preselected: lists };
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
  farmOutlook = null,
  qOutlook = null,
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

  const pivotRules = creativePivotRules(state);
  const { higherRarityChance, canPivotScrap } = pivotRules;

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
  const { masterpieceUnlocked } = pivotRules;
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
  const recommendedRoute = recommendation?.qPlan?.routes?.find(route => route.id === recommendation.qPlan.bestId);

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
    let score;
    let helpful;
    let verified = false;
    // Victory rewards need a win; meditation only needs the sketch on the board.
    let meditationHelpful = false;
    const optimizeQ = nextMoveGoal === "pending_q" || Boolean(qOutlook);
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
        meditationHelpful = med >= 2;
        helpful = reward >= 1.5 || meditationHelpful;
      }
    } else if (optimizeQ) {
      score = qSketchScore(sketch);
      helpful = score >= 3;
    } else {
      score = boardRewardScore(sketch) + (glossary && !glossary.has(sketch.id) ? 1.5 : 0);
      helpful = score >= 2;
    }
    return { sketch, score, helpful, verified, meditationHelpful, isDirectTarget };
  }

  function rollSummary(entry) {
    return {
      id: entry.sketch.id,
      name: entry.sketch.name ?? entry.sketch.id,
      helpful: entry.helpful,
      verified: entry.verified,
      meditationHelpful: entry.meditationHelpful,
      isTarget: entry.isDirectTarget,
      isNewGlossary: Boolean(glossary && !glossary.has(entry.sketch.id)),
      winRate: null,
      farmWinRate: null,
      unbeatable: false,
    };
  }

  // Judge known rolls for the slot being pivoted: its own wins cannot feed the farm that follows.
  function withRollOutlook(poolInfo, slotId) {
    if (!farmOutlook || poolInfo.rollSource !== "preselected") return poolInfo;
    const preselectedRolls = poolInfo.preselectedRolls.map(roll => {
      const outlook = farmOutlook.evaluate(roll.id, { excludeId: slotId });
      // Fishing for the target only needs it on the board; victory rewards also need a win.
      const unbeatable = Boolean(outlook && !roll.isTarget && outlook.farmWinRate < ROLL_FARM_WIN_RATE);
      return {
        ...roll,
        helpful: roll.helpful && (!unbeatable || roll.meditationHelpful),
        verified: roll.verified && !unbeatable,
        winRate: outlook?.winRate ?? null,
        farmWinRate: outlook?.farmWinRate ?? null,
        unbeatable,
      };
    });
    const nextRoll = preselectedRolls[0];
    return {
      ...poolInfo,
      preselectedRolls,
      nextRoll,
      helpfulCount: nextRoll.helpful ? 1 : 0,
      verifiedHelpfulCount: nextRoll.verified && !nextRoll.isTarget ? 1 : 0,
      helpfulChance: nextRoll.helpful ? 1 : 0,
      topReplacements: preselectedRolls.filter(roll => roll.helpful),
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

  function pivotSlot(id) {
    const sketch = Object.hasOwn(sketches, id) && sketches[id];
    if (!sketch || !visible.has(id) || hidden.has(id) || retired.has(id)) return null;
    if (!RARITY_ORDER.includes(sketch.rarity)) return null;
    if (nextMoveGoal === "target" && id === target?.id) return null;
    if (swappedIds.has(id)) return null;
    if (toNumber(state.sketchVictories?.[id]) > 0) return null;
    if (sketch.rarity === "masterpiece" && !masterpieceUnlocked) return null;
    if (PARAGON_IDS.has(id) || guaranteed.has(id) || bonus.has(id)) return null;
    if (sketch.rarity === "scrap" && !canPivotScrap) return null;
    const destRarity = pivotDestinationRarity(sketch.rarity, pivotRules, rarity => getPool(rarity).length);
    return { id, sketch, destRarity, upgradesRarity: destRarity !== sketch.rarity };
  }

  const slots = board.map(pivotSlot).filter(Boolean);
  // A same-rarity slot can be pivoted again after its replacement arrives, so it can use every
  // remaining pivot. An upgrading slot (mv-hard-5) reaches its destination rarity only once.
  const upgradeSlotsByDest = new Map();
  const repeatableDests = new Set();
  for (const slot of slots) {
    if (slot.upgradesRarity) upgradeSlotsByDest.set(slot.destRarity, (upgradeSlotsByDest.get(slot.destRarity) ?? 0) + 1);
    else repeatableDests.add(slot.destRarity);
  }
  function pivotAttempts(destRarity) {
    return repeatableDests.has(destRarity)
      ? usesRemaining
      : Math.min(usesRemaining, upgradeSlotsByDest.get(destRarity) ?? 0);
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
      const attempts = pivotAttempts(destRarity);
      const targetIndex = preselectedRolls.findIndex(roll => roll.isTarget);
      const fixedReach = targetIndex >= 0 && targetIndex < attempts;
      // Once the fixed list is used up, later pivots roll from the remaining pool.
      const tailAttempts = targetIndex < 0 ? Math.max(0, attempts - sequence.length) : 0;
      const tailPoolSize = poolSize - pool.filter(s => sequence.includes(s.id)).length;
      const targetInTail = Boolean(tailAttempts > 0 && tailPoolSize > 0 && targetFishable && pool.some(s => s.id === target.id));
      const tailChance = targetInTail ? 1 - Math.pow(1 - 1 / tailPoolSize, tailAttempts) : 0;
      summary = {
        destRarity,
        poolSize,
        rollSource: "preselected",
        nextRoll,
        preselectedRolls,
        targetInPool: fixedReach || targetInTail,
        targetHitChance: targetIndex === 0 ? 1 : 0,
        targetPivotNumber: fixedReach ? targetIndex + 1 : null,
        targetAttempts: fixedReach ? targetIndex + 1 : targetInTail ? attempts : 0,
        targetMultiUseChance: fixedReach ? 1 : tailChance,
        randomTailAttempts: targetInTail ? tailAttempts : 0,
        randomTailPoolSize: targetInTail ? tailPoolSize : 0,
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
  const qSlots = qOutlook ? slots.filter(slot => preselectedSequence(slot.destRarity).length).length : 0;
  for (const { id, sketch, destRarity, upgradesRarity } of slots) {
    const pool = summarizePool(destRarity);
    if (pool.poolSize === 0) continue;
    const poolInfo = withRollOutlook(pool, id);

    const row = rowById.get(id);
    const delta = activeDeltas?.[id];
    const winRate = row?.winRate ?? null;
    const winRateDelta = toNumber(delta?.winRateDelta);
    const detrimental = hasDetrimentalReward(sketch);
    const isRecommendedFight = id === recommendedFightId || Boolean(recommendedRoute?.steps.some(step => step.id === id));
    const isBestMeditation = id === meditationTopId;
    const isNewGlossary = Boolean(glossary && !glossary.has(id));
    const qValue = qSketchScore(sketch);
    const profileValue = profileRewardScore(sketch, profile);
    const outlook = farmOutlook && winRate != null && winRate < SLOT_FARM_WIN_RATE ? farmOutlook.evaluate(id) : null;
    const farmWinRate = outlook?.farmWinRate ?? null;
    const beatableAfterFarm = farmWinRate != null && farmWinRate >= SLOT_FARM_WIN_RATE;
    const lostCause = farmWinRate != null ? farmWinRate < 0.05 : winRate === 0;
    // Quote "now" from the same paired sample as the farm estimate so the two compare directly.
    const afterFarm = farmWinRate != null
      ? ` (${formatPercent(outlook.winRate)} now, ${formatPercent(farmWinRate)} after farming the board)` : "";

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
    const optimizeQ = nextMoveGoal === "pending_q" || Boolean(qOutlook);
    if (optimizeQ && qValue >= 4 && (winRate == null || winRate > 0.05)) {
      keepCost += 45;
      keepReasons.push("high Q value");
    }
    if (isNewGlossary && winRate != null && winRate >= 0.25) {
      keepCost += 12;
      keepReasons.push("beatable new glossary entry");
    }
    if (beatableAfterFarm && !detrimental) {
      keepCost += 25;
      keepReasons.push(`beatable after farming the board (${formatPercent(farmWinRate)})`);
    }
    if (!detrimental && winRate != null && winRate >= 0.5 && keepCost === 0 && (nextMoveGoal === "board" ? boardRewardScore(sketch) > 1.5 : profileValue > 2)) {
      keepCost += 8;
      keepReasons.push("easy positive rewards");
    }

    if (!beatableAfterFarm) {
      if (afterFarm && winRate < 0.15) replaceReasons.push(`low win chance${afterFarm}`);
      else if (winRate === 0) replaceReasons.push("0% win chance now");
      else if (winRate != null && winRate < 0.15) replaceReasons.push(`low win chance (${formatPercent(winRate)})`);
    }
    if (winRateDelta < 0) replaceReasons.push("hurts target odds");
    else if (detrimental) replaceReasons.push("has negative stat rewards");
    else if (nextMoveGoal === "target" && delta && winRateDelta === 0 && !isBestMeditation) {
      replaceReasons.push("no target gain");
    } else if (optimizeQ && qValue === 0) {
      replaceReasons.push("low Q value");
    }
    if (upgradesRarity) replaceReasons.push(`upgrades slot to ${destRarity}`);

    let upside = 0;
    if (poolInfo.targetInPool) {
      upside += 120 + (poolInfo.rollSource !== "preselected" ? poolInfo.targetHitChance * 100
        : poolInfo.targetPivotNumber === 1 ? 100
        : poolInfo.targetPivotNumber ? 50
        : poolInfo.targetMultiUseChance * 100);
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
    if (lostCause) upside += 10;
    if (detrimental || winRateDelta < 0) upside += 12;

    const score = Number((upside - keepCost).toFixed(3));
    const lowCost = keepCost < 20;
    const lowValueForGoal = lostCause || detrimental
      || (nextMoveGoal === "target" && Boolean(delta) && winRateDelta <= 0)
      || (optimizeQ && qValue === 0)
      || (nextMoveGoal === "board" && !optimizeQ && boardRewardScore(sketch) <= 0);
    const compareQ = qOutlook && poolInfo.rollSource === "preselected";
    const qComparison = compareQ ? qOutlook.evaluate(id, poolInfo.nextRoll.id, qSlots) : null;
    const worthPivoting = compareQ ? Boolean(qComparison?.improves && !isRecommendedFight && !isBestMeditation)
      : poolInfo.targetInPool
      ? !isRecommendedFight && !isBestMeditation && winRateDelta <= 0.02
      : lowCost && (upgradesRarity || (poolInfo.helpfulCount > 0 && lowValueForGoal));

    candidates.push({
      id,
      name: sketch.name ?? id,
      rarity: sketch.rarity,
      destRarity,
      upgradesRarity,
      winRate,
      farmWinRate,
      winRateDelta: delta ? winRateDelta : null,
      score,
      keepCost: Number(keepCost.toFixed(1)),
      worthPivoting,
      keepReasons,
      replaceReasons,
      ...(compareQ && { qComparison }),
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
    // Preselected rolls already account for slot limits and the random tail in summarizePool.
    if (candidate.rollSource === "preselected") continue;
    if (!candidate.targetInPool || candidate.poolSize <= 0) {
      candidate.targetAttempts = 0;
      candidate.targetMultiUseChance = 0;
      continue;
    }
    if (candidate.upgradesRarity) {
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
    || Number(Boolean(b.qComparison)) - Number(Boolean(a.qComparison))
    || (a.qComparison && b.qComparison ? qOutlook.compare(b.qComparison.pivot, a.qComparison.pivot) : 0)
    || b.score - a.score
    || a.keepCost - b.keepCost
    || rarityRank(b.destRarity) - rarityRank(a.destRarity)
    || a.name.localeCompare(b.name));

  const best = candidates[0];
  const targetAlreadyReady = nextMoveGoal === "target" && recommendation?.action === "fight_target";
  const action = !targetAlreadyReady && best.worthPivoting ? "pivot" : "hold";
  const decisionReason = action === "hold"
    ? (targetAlreadyReady ? "target_ready" : "keep_current_board")
    : best.qComparison ? "more_pending_q"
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
    farmOutlook: farmOutlook ? {
      helperCount: farmOutlook.helperIds.length,
      helperNames: farmOutlook.helperIds.map(id => sketches[id]?.name ?? id),
      winsPerHelper: farmOutlook.winsPerHelper,
    } : null,
    best,
    candidates,
    ...targetMeta,
  };
}
