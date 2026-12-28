import { isOnBoard } from "./board-status.js";
import { revealView } from "./views.js";
import { initFirstWin } from "./first-win.js";
import { initFarmProgress } from "./farm-progress.js";
import { describeFarmOpening } from "./target-farm-summary.js";
import { readAnalysisResponse } from "./analysis-response.js";
import { describeVerifiedFarm, renderFarmVerification } from "./farm-verification.js";
import { decisionTone } from "./decision-tone.js";

const reasons = {
  steam_only: "Load a full Steam save.",
  board_missing: "This save has no board to plan.",
  victory_cap_missing: "The save is missing its victory limit.",
  victory_counts_missing: "The save is missing its victory counts.",
  run_victory_counts_missing: "This board requires per-run victory counts to forecast removals.",
  invalid_player_stats: "The save is missing usable player stats.",
  target_unknown: "Choose a target from the Steam catalog.",
  target_hidden: "The target is hidden on this board.",
  target_retired: "The target is retired.",
  target_off_board: "The target is absent from this board.",
  target_maxed: "The target has reached its victory limit.",
  target_outside_lookahead: "The target is currently outside this run's lookahead window.",
  search_budget: "The search reached its calculation limit. Compare first-win chances before deciding whether to redraw.",
  target_confidence_limit: "This sample is too small to confirm the selected win goal. Lower the win goal and check again.",
  no_reachable_checkpoint: "The tested route did not confirm the selected win goal.",
  reward_range: "The reward projection exceeded the supported numeric range.",
  booster_locked: "The Reward Booster is locked.",
  booster_rarity_locked: "The booster's rarity is locked.",
  no_booster_uses: "All booster uses are allocated.",
  boosted_already_saved: "That booster is already saved.",
  booster_target: "Choose a helper for the additional booster.",
  booster_projection_budget: "The retroactive booster exceeds the calculation limit.",
};

const rate = value => (value * 100).toFixed(1) + "%";
const count = value => value.toLocaleString("en-US");
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function describeBoardDecision(plan, name, shortFarm) {
  if (plan.patchWarning) return { title: plan.compatibilityWarnings?.some(w => w.code !== "game_version_mismatch")
    ? "Forecast conditions need verification" : "Refresh Steam data before deciding", detail: plan.patchWarning };
  if (plan.status === "ready") return { title: `${plan.beatenThisRun ? "Rematch" : "Fight"} ${name} now`,
    detail: `The saved build won ${plan.baseline.wins}/${plan.baseline.trials} trials and meets your win goal.` };
  if (plan.status === "found") return { title: `Keep this board for ${name}`,
    detail: `The tested route reaches your ${rate(plan.requestedTargetWinRate)} win goal.`
      + (plan.stages.length ? ` Its first helper is ${plan.stages[0].name}.` : " Follow the setup in the route details.") };
  if (plan.beatenThisRun && plan.status === "limited") return { title: `${name} already beaten this run`,
    detail: "Choose your next target or switch to farming the current board for more rewards." };
  if (plan.verification) return describeVerifiedFarm(plan, name, shortFarm);
  if (plan.reason !== "no_reachable_checkpoint") return { title: "Board decision still open",
    detail: reasons[plan.reason] ?? "The search could not assess this board." };
  if (plan.targetWinObserved || plan.forecast?.wins || shortFarm?.currentWinRate > 0 || shortFarm?.baseline?.winRate > 0 || shortFarm?.best?.afterWinRate > 0) {
    return { title: `Compare first-win chances for ${name}`,
      detail: `Some trials produced a target win. The route search fell short of your ${rate(plan.requestedTargetWinRate)} win goal. Use the first-win session planner to compare attempts.` };
  }
  const opportunity = plan.glossaryOpportunity;
  return { title: `Redraw for ${name}`,
    detail: `The search found no winning route. Its best forecast for ${name} had 0 wins in ${plan.forecast?.trials ?? 0} trials. Try another draw for this target.`
      + (opportunity ? ` If you also want a new glossary entry, beat ${opportunity.name} once before redrawing (${opportunity.wins}/${opportunity.trials} simulated wins).` : "") };
}

export function renderLongFarmRoute(output, plan) {
  const win = plan.forecast;
  if (!win) return;
  const stages = plan.stages ?? [];
  const beforeWait = plan.beforeWait ?? win;
  const odds = [plan.baseline ? `Now ${rate(plan.baseline.winRate)}` : "Outside lookahead now"];
  if (stages.length || plan.finalMeditation) {
    const actions = [];
    if (stages.length) actions.push(count(plan.totalWins) + " credited victories");
    if (plan.finalMeditation) actions.push("gold meditation on " + plan.finalMeditation.name);
    odds.push(`after ${actions.join(" and ")} ${rate(beforeWait.winRate)}`);
  }
  else if (plan.baseline && plan.baseline.winRate !== beforeWait.winRate) odds.push(`after purchases and tools ${rate(beforeWait.winRate)}`);
  if (plan.waitSeconds) odds.push(`after ${plan.waitSeconds / 60} min and purchases ${rate(win.winRate)}`);
  output.append(element("p", odds.join(" → ") + ` (${count(win.wins)}/${count(win.trials)} final trials).`));
  output.append(element("p", `Lower 95% bound ${rate(win.winRateLower95)} · win goal ${rate(plan.requestedTargetWinRate)}.`));
  if (stages.length) {
    const first = stages[0];
    if (first.opening) output.append(element("p", describeFarmOpening(first.name, first.opening)));
    const firstStep = plan.status === "found" && !plan.patchWarning ? `Farm ${first.name} first` : `First tested helper: ${first.name}`;
    output.append(element("strong", `${firstStep} · reach ${count(first.to)} credited victories (+${count(first.wins)}).`));
    const details = document.createElement("details");
    const list = document.createElement("ol");
    for (const step of stages) {
      const text = `${step.name} · ${count(step.from)} → ${count(step.to)} (+${count(step.wins)})`;
      const detail = step.opening ? describeFarmOpening(step.name, step.opening) : rate(step.winRate) + " helper win chance";
      list.append(element("li", text + " · " + detail));
    }
    details.append(element("summary", `Farm order (${stages.length} stages)`), list);
    output.append(details);
  }
  if (plan.upgradesPurchased) {
    const details = document.createElement("details");
    const list = document.createElement("ul");
    for (const step of plan.purchaseSteps) {
      const when = step.waited ? "After generator time" : step.afterStage ? "After stage " + step.afterStage : "Before farming";
      const labels = step.purchases.map(item => item.id + " to level " + count(item.to));
      list.append(element("li", when + " · " + labels.join(", ")));
    }
    details.append(element("summary", `Shop purchases (${count(plan.upgradesPurchased)} levels)`), list);
    output.append(details);
  }
}

export function initLongFarm({ api, requestSettings }) {
  const shortcut = document.querySelector("#findMultiStepFarm");
  const decision = document.querySelector("#targetBoardDecision");
  const shortAction = document.querySelector("#nextActionBody");
  const form = document.querySelector("#longFarmForm");
  const minutes = document.querySelector("#longFarmMinutes");
  const booster = document.querySelector("#longFarmBooster");
  const target = document.querySelector("#longFarmTarget");
  const status = document.querySelector("#longFarmStatus");
  const output = document.querySelector("#longFarmResult");
  const submit = form.querySelector("button");
  let analysis;
  let checkpointForecast;
  let controller;
  let showDetails = false;
  let savedChoice = "";
  const showSession = initFirstWin({ api, requestSettings });
  const track = initFarmProgress(api);

  function showDecision(title, detail) {
    decision.dataset.tone = /…$/.test(title) ? "neutral" : decisionTone({ title });
    decision.replaceChildren(element("h2", title), element("span", detail));
    shortAction.hidden = true;
    decision.hidden = false;
  }

  function clear() {
    decision.hidden = true;
    shortAction.hidden = false;
    showDetails = false;
    shortcut.textContent = "Find a multi-step farm route";
    checkpointForecast = null;
    track(null);
    controller?.abort();
    controller = null;
    output.replaceChildren();
    submit.disabled = false;
  }

  function prompt() {
    const goal = analysis.farmWinGoal;
    status.textContent = `Win goal ${rate(goal)}. Start from saved victories and buy affordable stat upgrades after farming helpers.`;
  }

  function setAnalysis(next) {
    showSession(next);
    clear();
    analysis = next;
    target.textContent = next?.target?.name ?? "";
    form.hidden = true;
    shortcut.hidden = true;
    if (!next || !Array.isArray(next.longFarmBoosters)) {
      status.textContent = "Load a Steam save and choose a target on its board.";
      return;
    }
    if (!isOnBoard(next.targetBoardStatus)) {
      const boardMessages = { hidden: reasons.target_hidden, completed: reasons.target_maxed, absent: reasons.target_off_board };
      status.textContent = boardMessages[next.targetBoardStatus] ?? reasons.board_missing;
      return;
    }
    const options = [...next.longFarmBoosters].sort((a, b) => a.name.localeCompare(b.name));
    booster.replaceChildren(new Option("Use saved boosters", ""), ...options.map(item => new Option(item.name, item.id)));
    booster.disabled = options.length === 0;
    booster.value = options.some(item => item.id === savedChoice) ? savedChoice : "";
    form.hidden = false;
    shortcut.hidden = next.nextMoveGoal !== "target" || next.nextAction?.type !== "no_target_farm";
    prompt();
  }

  shortcut.addEventListener("click", () => {
    if (!showDetails && form.checkValidity()) {
      if (!submit.disabled) form.requestSubmit();
      return;
    }
    revealView(document.querySelector("#farmPlanner"));
    document.querySelector("#farmPlanner").open = true;
    document.querySelector("#plannerRoute").open = true;
    document.querySelector("#longFarmTitle").focus();
    form.reportValidity();
  });

  for (const input of [minutes, booster]) input.addEventListener("input", () => {
    savedChoice = booster.value;
    clear();
    prompt();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (form.hidden || submit.disabled || !form.reportValidity()) return;
    clear();
    controller = new AbortController();
    const { signal } = controller;
    submit.disabled = true;
    status.textContent = "Checking helper fights, purchases and the target…";
    if (!shortcut.hidden) {
      showDecision("Checking the farm route…", `Testing helpers and purchases for ${analysis.target.name}.`);
      shortcut.textContent = "View farm details";
      showDetails = true;
    }
    try {
      const settings = requestSettings();
      const response = await fetch("/api/long-farm", {
        method: "POST", signal, headers: { "content-type": "application/json", accept: "application/x-ndjson" }, body: JSON.stringify({
          ...settings, waitSeconds: minutes.valueAsNumber * 60,
          targetWinRate: analysis.farmWinGoal,
          boosterId: booster.value || undefined,
        }),
      });
      const { plan, redrawCount, slotName, runKey, targetCredits, saveHash } = await readAnalysisResponse(response, progress => {
        if (signal.aborted || progress.phase !== "verify_farm") return;
        const detail = `The initial search reached its limit. Comparing first wins and longer farms for ${analysis.target.name}.`;
        status.textContent = detail;
        if (!shortcut.hidden) showDecision("Checking a longer farm…", detail);
      }, undefined, "plan");
      if (signal.aborted) return;
      const sameSave = !slotName || saveHash === analysis.replayIdentity?.saveHash;
      const { title, detail } = describeBoardDecision(plan, analysis.target.name, sameSave && analysis.recommendation?.farm);
      const source = [slotName, redrawCount == null ? null : `Board #${redrawCount}`].filter(Boolean).join(" · ");
      const boardLabel = source ? source + " · " : "";
      status.textContent = boardLabel + title + ". " + detail;
      if (!shortcut.hidden) showDecision(title, boardLabel + detail);
      if (plan.verification) renderFarmVerification(output, plan.verification);
      else if (plan.forecast) {
        const win = plan.forecast;
        if (slotName && saveHash) checkpointForecast = { saveHash, freshManual: true, trials: win.trials,
          maxSeconds: settings.maxSeconds, seed: settings.seed + ":long-farm:" + plan.targetId, projectedWinRate: win.winRate };
        renderLongFarmRoute(output, plan);
        if (slotName && runKey && (plan.stages.length || plan.upgradesPurchased || plan.waitSeconds)) {
          track({ plan, targetCredits, settings: { ...settings, scenarioSlot: slotName, scenarioRunKey: runKey } });
        }
      }
      if (plan.boosterId) output.append(element("p", "Reward Booster: " + (analysis.longFarmBoosters.find(x => x.id === plan.boosterId)?.name ?? plan.boosterId)));
      if (plan.boosterReason) output.append(element("p", reasons[plan.boosterReason] ?? "The selected booster could not be applied."));
    } catch (error) {
      if (!signal.aborted) {
        status.textContent = error.message;
        if (!shortcut.hidden) {
          showDecision("Farm route check failed", error.message);
          shortcut.textContent = "Retry route check";
          showDetails = false;
        }
      }
    } finally {
      if (!signal.aborted) submit.disabled = false;
    }
  });
  return { setAnalysis, checkpointForecast: () => checkpointForecast,
    isChecking: () => !form.hidden && submit.disabled,
    checkWatchedTarget() {
      if (!shortcut.hidden && !submit.disabled && form.checkValidity()) form.requestSubmit();
    },
  };
}
