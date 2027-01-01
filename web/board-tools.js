import { isOnBoard } from "./board-status.js";
import { duration, formatPendingQ } from "./framed-q-summary.js";

const percent = value => `${(value * 100).toFixed(1)}%`;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function statLabel(stat) {
  return String(stat)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/\bhp\b/g, "HP")
    .replace(/\bdmg\b/g, "damage");
}

function rarityLabel(rarity) {
  return rarity ? rarity.charAt(0).toUpperCase() + rarity.slice(1) : "";
}

function formatBonusPercent(multiplier) {
  return `${Number(((multiplier - 1) * 100).toFixed(2))}%`;
}

function formatActiveBuffs(buffs = []) {
  return buffs.map(buff => `${statLabel(buff.stat)} +${formatBonusPercent(buff.multiplier)}`).join(", ");
}

export function formatZeroBuffNote(stats = []) {
  if (!stats.length) return "";
  const labels = stats.map(statLabel);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
  const subject = list.charAt(0).toUpperCase() + list.slice(1);
  return labels.length > 1
    ? ` ${subject} are 0 in your build, so those buffs have no effect.`
    : ` ${subject} is 0 in your build, so that buff has no effect.`;
}

function formatRollList(bestRolls = []) {
  return bestRolls
    .map(roll => `${roll.stats.map(statLabel).join(" + ")} (${percent(roll.winRate)})`)
    .join(", ");
}

function meditationStatsSummary(item, profile) {
  const names = item.stats.map(statLabel).join(", ");
  if (profile) return `Priority stats: ${names}`;
  if (item.drawCount === item.stats.length) return `Guaranteed gold: ${names}`;
  return `Rolls ${item.drawCount} of ${item.stats.length}: ${names}`;
}

const meditationUnavailable = {
  locked: "Unlock Pre-Battle Meditation in the shop to compare sketches.",
  board_missing: "Load a save with an active board.",
  steam_demo: "Meditation forecasts require the full Steam edition.",
  permanent: "Permanent meditation is already active in this universe.",
  in_progress: "Finish the open meditation in the game and reload the save.",
  incomplete: "The save is missing meditation or combat data.",
  no_candidates: "No visible sketch on this board is eligible for a new meditation.",
};

// Without data or anything to choose, a tool offers no decision, so it takes no space on the page.
const nothingToDecide = new Set(["locked", "board_missing", "steam_demo", "incomplete", "no_candidates"]);
const hasDecision = plan => Boolean(plan) && (Boolean(plan.activeBuffs?.length) || !nothingToDecide.has(plan.reason));

const pivotUnavailable = {
  locked: "Creative Pivot is still locked in this run.",
  no_uses: "All Creative Pivot uses for this run are already spent.",
  board_missing: "Load a save with an active board.",
  steam_demo: "Creative Pivot guidance requires the full Steam edition.",
  incomplete: "This save does not report Creative Pivot unlock state.",
  no_candidates: "No visible 0-victory, non-guaranteed sketch on this board is eligible to pivot.",
};

export function initBoardTools({ api, requestSettings }) {
  const panel = document.querySelector("#boardToolsPanel");
  const context = document.querySelector("#boardToolsContext");
  const medCard = document.querySelector("#boardMeditationCard");
  const pivotCard = document.querySelector("#boardPivotCard");
  const medHeadline = document.querySelector("#boardMeditationHeadline");
  const medBody = document.querySelector("#boardMeditationBody");
  const deepButton = document.querySelector("#boardDeepMeditation");
  const pivotUses = document.querySelector("#boardPivotUses");
  const pivotHeadline = document.querySelector("#boardPivotHeadline");
  const pivotBody = document.querySelector("#boardPivotBody");

  let currentAnalysis = null;
  let deepController = null;

  function clear() {
    deepController?.abort();
    deepController = null;
    currentAnalysis = null;
    panel.hidden = true;
    context.textContent = "";
    medHeadline.textContent = "";
    medHeadline.dataset.tone = "";
    medBody.replaceChildren();
    deepButton.hidden = true;
    deepButton.disabled = false;
    pivotUses.textContent = "";
    pivotHeadline.textContent = "";
    pivotHeadline.dataset.tone = "";
    pivotBody.replaceChildren();
  }

  function renderMeditation(plan, { deep = false, targetOnBoard = true, goal = "target" } = {}) {
    medBody.replaceChildren();
    if (!plan) {
      medHeadline.textContent = "Meditation unavailable";
      medHeadline.dataset.tone = "";
      deepButton.hidden = true;
      return;
    }

    const targetName = plan.targetName ?? currentAnalysis?.target?.name ?? "selected target";
    const first = plan.candidates?.[0];
    deepButton.hidden = !(plan.status === "ranked" && first && !deep);
    deepButton.disabled = false;

    if (plan.status === "profile") {
      medHeadline.dataset.tone = first ? "go" : "";
      medHeadline.textContent = first ? `Meditate on ${first.name}` : "No priority meditation match";
      if (first) {
        medBody.append(element("p", `Ranked by stat priorities for ${targetName}.`));
        medBody.append(element("p", meditationStatsSummary(first, true)));
        appendMeditationCandidates(medBody, plan.candidates, true);
      } else {
        medBody.append(element("p", "No available sketch on this board matches this target’s stat priorities."));
      }
      return;
    }

    if (plan.status !== "ranked" || !first) {
      medHeadline.dataset.tone = "";
      medHeadline.textContent = plan.reason === "permanent" ? "Permanent meditation active"
        : plan.reason === "in_progress" ? "Meditation in progress" : "No new meditation";
      medBody.append(element("p", meditationUnavailable[plan.reason] ?? "No eligible meditation is available on this board."));
      if (plan.activeBuffs?.length) {
        medBody.append(element("p", `Active now: ${formatActiveBuffs(plan.activeBuffs)}${plan.activeSketch ? ` (${plan.activeSketch.name})` : ""}.${formatZeroBuffNote(plan.activeZeroStats)}`));
      }
      return;
    }

    const deltaPp = (first.winRate - plan.baselineWinRate) * 100;
    const improves = first.winRate > plan.baselineWinRate;
    const bonus = formatBonusPercent(plan.multiplier);

    if (first.clearGain) {
      medHeadline.dataset.tone = "go";
      medHeadline.textContent = `Meditate on ${first.name}`;
    } else if (improves) {
      medHeadline.dataset.tone = "neutral";
      medHeadline.textContent = `${first.name} leads (uncertain gain)`;
    } else {
      medHeadline.dataset.tone = "neutral";
      medHeadline.textContent = "Keep current setup";
    }

    const deltaText = deltaPp > 0.05 ? ` (+${deltaPp.toFixed(1)} pp)` : "";
    if (improves) {
      medBody.append(element("p", `For ${targetName}: ${percent(plan.baselineWinRate)} now → ${percent(first.winRate)} with ${first.name}${deltaText}.`));
    } else {
      medBody.append(element("p", `Current setup is ${percent(plan.baselineWinRate)} against ${targetName} — no eligible sketch improved the sampled win chance.`));
    }

    if (goal === "target" && !targetOnBoard) {
      medBody.append(element("p", `${targetName} is not on this board yet — meditate once it appears or before a helper fight.`));
    }

    if (plan.activeBuffs?.length) {
      const fromText = plan.activeSketch ? ` from ${plan.activeSketch.name}` : "";
      medBody.append(element("p", `Active now: ${formatActiveBuffs(plan.activeBuffs)}${fromText}.${formatZeroBuffNote(plan.activeZeroStats)} Meditating replaces current buffs.`));
    }

    if (improves) {
      const names = first.stats.map(statLabel).join(", ");
      if (first.drawCount === first.stats.length) {
        medBody.append(element("p", `Hit gold on ${first.name} for guaranteed +${bonus} to ${names}.`));
      } else {
        const rollGuide = first.bestRolls?.length ? ` Best rolls to keep: ${formatRollList(first.bestRolls)}.` : "";
        medBody.append(element("p", `Hit gold on ${first.name} (rolls ${first.drawCount} of ${first.stats.length}: ${names}).${rollGuide}`));
      }
      if (first.zeroStats?.length) {
        medBody.append(element("p", `Zero in your build right now: ${first.zeroStats.map(statLabel).join(", ")} (no effect if rolled).`));
      }
    }

    if (plan.cooldownSeconds > 0) {
      medBody.append(element("p", `Cooldown at save time: ${plan.cooldownSeconds} s remaining.`));
    }

    appendMeditationCandidates(medBody, plan.candidates, false);
    const configuredLimit = requestSettings?.()?.maxSeconds;
    const extendedLimit = plan.horizonExtended || (Number.isFinite(configuredLimit) && plan.maxSeconds > configuredLimit);
    const limitNote = extendedLimit
      ? ` · ${Number.isInteger(plan.maxSeconds / 60) ? plan.maxSeconds / 60 : (plan.maxSeconds / 60).toFixed(1)} min limit`
      : "";
    medBody.append(element("small", `${deep ? "Deep check" : "Auto preview"} · ${plan.trials.toLocaleString("en-US")} fights/option · gold hits give +${bonus}${limitNote}.`));
  }

  function appendMeditationCandidates(container, candidates, profile) {
    if (!candidates || candidates.length < 2) return;
    const details = document.createElement("details");
    const list = document.createElement("ol");
    for (const item of candidates.slice(0, 8)) {
      const row = element("li", profile ? item.name : `${item.name} · ${percent(item.winRate)} win chance`);
      let detail = meditationStatsSummary(item, profile);
      if (!profile && item.bestRolls?.length) detail += ` · Best: ${formatRollList(item.bestRolls)}`;
      row.append(element("small", detail));
      list.append(row);
    }
    details.append(element("summary", `Compare ${candidates.length} sketches`), list);
    container.append(details);
  }

  function rollOdds(roll) {
    if (roll?.farmWinRate == null) return "";
    return ` (${percent(roll.winRate)} win chance now, ${percent(roll.farmWinRate)} after farming the board)`;
  }

  function appendFarmNote(plan) {
    const used = plan.candidates.some(item => item.farmWinRate != null || item.nextRoll?.farmWinRate != null);
    if (!plan.farmOutlook || !used) return;
    const { helperNames = [], winsPerHelper } = plan.farmOutlook;
    const shown = helperNames.slice(0, 4);
    const more = helperNames.length - shown.length;
    const names = more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
    pivotBody.append(element("small", `"After farming the board" assumes up to ${winsPerHelper} wins against each sketch you beat at least half the time and whose victories lower no stat (${names}), then the best shop upgrades you can afford with those rewards and the generator income earned while the fights run.`));
  }

  function appendPreselectedNotes(best, usesRemaining) {
    const later = best.preselectedRolls.slice(1, usesRemaining);
    if (later.length) {
      pivotBody.append(element("p", `Following ${rarityLabel(best.destRarity)} pivot: ${later.map(roll => roll.name).join(", ")}.`));
    }
    if (best.nextRoll.isNewGlossary) {
      pivotBody.append(element("small", `${best.nextRoll.name} is a new glossary entry.`));
    }
  }

  function pivotQSummary({ keep, pivot, goalAmount }) {
    let digits = 4;
    while (digits < 13 && keep.pendingQ !== pivot.pendingQ
      && formatPendingQ(keep.pendingQ, digits) === formatPendingQ(pivot.pendingQ, digits)) digits++;
    const amounts = `Keep: ${formatPendingQ(keep.pendingQ, digits)} pending Q · Pivot: ${formatPendingQ(pivot.pendingQ, digits)} pending Q.`;
    return goalAmount
      ? `${amounts} Chance to reach ${formatPendingQ(goalAmount)} Q: ${percent(keep.goalChance)} if you keep, ${percent(pivot.goalChance)} if you pivot.`
      : amounts;
  }

  function renderCreativePivot(plan) {
    pivotBody.replaceChildren();
    if (!plan) {
      pivotUses.textContent = "";
      pivotHeadline.textContent = "Creative Pivot unavailable";
      pivotHeadline.dataset.tone = "";
      return;
    }

    pivotUses.textContent = Number.isFinite(plan.maxUses) && plan.reason !== "locked"
      ? `${plan.usesRemaining}/${plan.maxUses} left`
      : "";

    if (plan.status !== "ranked" || !plan.best) {
      pivotHeadline.dataset.tone = "";
      pivotHeadline.textContent = plan.reason === "no_uses" ? "No pivots left" : "No Creative Pivot action";
      pivotBody.append(element("p", pivotUnavailable[plan.reason] ?? "No eligible Creative Pivot target is available on this board."));
      return;
    }

    const best = plan.best;
    const srcRarity = rarityLabel(best.rarity);
    const dstRarity = rarityLabel(best.destRarity);
    const knownQRoll = Object.hasOwn(best, "qComparison");

    if (knownQRoll) {
      const { qComparison, nextRoll } = best;
      const shouldPivot = plan.action === "pivot";
      pivotHeadline.dataset.tone = shouldPivot ? "go" : "neutral";
      pivotHeadline.textContent = shouldPivot ? `Pivot ${best.name} → ${nextRoll.name}`
        : qComparison ? "Save Creative Pivot" : "Creative Pivot Q forecast unavailable";
      if (qComparison) {
        pivotBody.append(element("p", `Expected Q in ${duration(qComparison.horizonSeconds)}. ${pivotQSummary(qComparison)}`));
        if (!shouldPivot && qComparison.improves) {
          pivotBody.append(element("p", `Keep ${best.name} for the current plan (${best.keepReasons.join(", ")}).`));
        } else if (!shouldPivot) {
          pivotBody.append(element("p", `Replacing ${best.name} with ${nextRoll.name} shows no Q gain in this window.`));
        }
        pivotBody.append(element("small", `Each forecast considers farming just ${shouldPivot ? "the outgoing sketch or its replacement" : "one sketch in this slot"}, or letting Concept Synthesis run for the whole window.`));
      } else {
        pivotBody.append(element("p", `The next ${dstRarity} roll is ${nextRoll.name}. The simulator could not compare its Q with ${best.name} in this window.`));
      }
      appendPreselectedNotes(best, plan.usesRemaining);
    } else if (plan.action === "pivot") {
      pivotHeadline.dataset.tone = "go";
      if (plan.decisionReason === "target_fish") {
        pivotHeadline.textContent = `Pivot ${best.name} for ${plan.targetName}`;
      } else if (plan.decisionReason === "rarity_upgrade") {
        pivotHeadline.textContent = `Pivot ${best.name} → ${dstRarity}`;
      } else {
        pivotHeadline.textContent = `Pivot ${best.name}`;
      }

      if (best.rollSource === "preselected") {
        const slot = best.upgradesRarity ? `${srcRarity} slot (upgrades to ${dstRarity})` : `${srcRarity} slot`;
        if (best.targetInPool && best.targetPivotNumber > 1) {
          pivotBody.append(element("p", `${plan.targetName} is the preselected ${dstRarity} roll for pivot ${best.targetPivotNumber}. The first pivot gives ${best.nextRoll.name}.`));
        } else if (best.targetInPool && !best.targetPivotNumber) {
          const tail = best.randomTailAttempts;
          pivotBody.append(element("p", `Next ${dstRarity} roll: ${best.nextRoll.name}${rollOdds(best.nextRoll)}. After the preselected list runs out, ${plan.targetName} is a 1/${best.randomTailPoolSize} roll (${percent(best.targetMultiUseChance)} across ${tail} more ${tail === 1 ? "pivot" : "pivots"}).`));
        } else {
          pivotBody.append(element("p", `Next ${dstRarity} roll: ${best.nextRoll.name}${rollOdds(best.nextRoll)}. The game fixed it at redraw, so any eligible ${slot} gets the same sketch.`));
        }
      } else if (best.targetInPool) {
        const attempts = best.targetAttempts ?? plan.usesRemaining;
        const multi = attempts > 1
          ? ` · ${percent(best.targetMultiUseChance)} across ${attempts} uses`
          : "";
        pivotBody.append(element("p", `Roll chance for ${plan.targetName}: 1/${best.poolSize} (${percent(best.targetHitChance)}) per pivot${multi}.`));
      } else if (best.upgradesRarity) {
        pivotBody.append(element("p", `Upgrades a ${srcRarity} slot to ${dstRarity} (${best.poolSize} eligible replacements · ${best.helpfulCount} helpful, ${percent(best.helpfulChance)}).`));
      } else {
        pivotBody.append(element("p", `Replaces a ${srcRarity} slot (${best.poolSize} eligible replacements · ${best.helpfulCount} helpful, ${percent(best.helpfulChance)}).`));
      }

      if (best.replaceReasons?.length) {
        pivotBody.append(element("p", `Why ${best.name}: ${best.replaceReasons.join(" · ")}.`));
      }

      if (best.rollSource === "preselected") {
        appendPreselectedNotes(best, plan.usesRemaining);
      } else {
        const examples = (best.topReplacements ?? []).filter(item => !item.isTarget);
        if (examples.length) {
          pivotBody.append(element("p", `${best.targetInPool ? "Other useful rolls" : "Best possible rolls"}: ${examples.map(item => item.name).join(", ")}.`));
        }
        if (best.newGlossaryCount > 0) {
          pivotBody.append(element("small", `${best.newGlossaryCount} unbeaten glossary ${best.newGlossaryCount === 1 ? "sketch" : "sketches"} in the ${dstRarity} pool.`));
        }
      }
    } else {
      pivotHeadline.dataset.tone = "neutral";
      pivotHeadline.textContent = "Save Creative Pivot";
      if (plan.decisionReason === "target_ready") {
        pivotBody.append(element("p", `${plan.targetName} is already favorable on this board. Save Creative Pivot for a tougher roll.`));
      } else {
        const keepNote = best.keepReasons?.length ? ` Least costly option: ${best.name} (${best.keepReasons.join(", ")}).` : "";
        pivotBody.append(element("p", `Eligible slots on this board are worth keeping or offer little upgrade value.${keepNote}`));
      }
      if (best.rollSource === "preselected") {
        const rollVerdict = best.nextRoll.helpful ? ""
          : best.nextRoll.unbeatable ? ". It stays too strong even after farming the board"
            : ", which does not help this goal";
        pivotBody.append(element("p", `Next ${dstRarity} roll would be ${best.nextRoll.name}${rollOdds(best.nextRoll)}${rollVerdict}.`));
        appendPreselectedNotes(best, plan.usesRemaining);
      }
    }

    if (!knownQRoll) appendFarmNote(plan);

    if (plan.candidates.length > 1) {
      const details = document.createElement("details");
      const list = document.createElement("ol");
      for (const item of plan.candidates.slice(0, 8)) {
        const slot = item.upgradesRarity ? `${rarityLabel(item.rarity)} → ${rarityLabel(item.destRarity)}` : rarityLabel(item.rarity);
        const odds = Object.hasOwn(item, "qComparison") ? `next roll ${item.nextRoll.name}`
          : item.rollSource === "preselected"
          ? `next roll ${item.nextRoll.name}${item.nextRoll.helpful ? " (helpful)" : item.nextRoll.unbeatable ? " (too strong)" : ""}`
          : item.targetInPool
            ? `1/${item.poolSize} (${percent(item.targetHitChance)}) for ${plan.targetName}`
            : `${item.helpfulCount}/${item.poolSize} (${percent(item.helpfulChance)}) helpful`;
        const row = element("li", `${item.name} · ${slot} · ${odds}`);
        if (Object.hasOwn(item, "qComparison")) {
          row.append(element("small", item.qComparison ? pivotQSummary(item.qComparison) : "Q forecast unavailable."));
        }
        const notes = [...(item.replaceReasons ?? []), ...(item.keepReasons?.map(r => `keep: ${r}`) ?? [])];
        if (notes.length) row.append(element("small", notes.join(" · ")));
        list.append(row);
      }
      details.append(element("summary", `Compare ${plan.candidates.length} pivot targets`), list);
      pivotBody.append(details);
    }
  }

  function setAnalysis(analysis) {
    deepController?.abort();
    deepController = null;
    currentAnalysis = analysis;
    const tools = analysis?.boardTools;
    if (!tools) {
      clear();
      return;
    }
    panel.hidden = false;
    const goalLabels = { target: `Goal: ${analysis.target?.name ?? "target"}`, board: "Goal: board farm", artist: "Goal: beat the Artist", pending_q: "Goal: most Q" };
    context.textContent = goalLabels[analysis.nextMoveGoal] ?? "";
    renderMeditation(tools.meditation, {
      deep: false,
      targetOnBoard: isOnBoard(analysis.targetBoardStatus),
      goal: analysis.nextMoveGoal,
    });
    renderCreativePivot(tools.creativePivot);
    medCard.hidden = !hasDecision(tools.meditation);
    pivotCard.hidden = !hasDecision(tools.creativePivot);
    panel.hidden = medCard.hidden && pivotCard.hidden;
  }

  deepButton.addEventListener("click", async () => {
    const plan = currentAnalysis?.boardTools?.meditation;
    if (!plan?.targetId || deepButton.disabled) return;
    deepController?.abort();
    deepController = new AbortController();
    const { signal } = deepController;
    deepButton.disabled = true;
    medHeadline.textContent = `Running deeper check for ${plan.targetName ?? currentAnalysis.target.name}…`;
    medHeadline.dataset.tone = "neutral";
    try {
      const settings = requestSettings();
      const effectiveLimit = Math.max(settings.maxSeconds ?? 300, currentAnalysis?.result?.timeLimit?.effectiveMaxSeconds ?? 0);
      const { plan: deepPlan } = await api("/api/meditation", {
        method: "POST",
        signal,
        body: JSON.stringify({ ...settings, maxSeconds: effectiveLimit, targetId: plan.targetId }),
      });
      if (signal.aborted) return;
      renderMeditation(deepPlan, {
        deep: true,
        targetOnBoard: isOnBoard(currentAnalysis.targetBoardStatus),
        goal: currentAnalysis.nextMoveGoal,
      });
    } catch (error) {
      if (!signal.aborted) {
        medHeadline.dataset.tone = "caution";
        medHeadline.textContent = error.message;
        deepButton.disabled = false;
      }
    }
  });

  return { setAnalysis, clear };
}
