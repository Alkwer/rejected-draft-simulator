import { initFirstWin } from "./first-win.js";
import { initFarmProgress } from "./farm-progress.js";
import { describeFarmOpening } from "./target-farm-summary.js";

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
  search_budget: "The search reached its calculation limit.",
  target_confidence_limit: "The selected goal exceeds what this sample can confirm.",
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

export function initLongFarm({ api, requestSettings }) {
  const shortcut = document.querySelector("#findMultiStepFarm");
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
  let savedChoice = "";
  const showSession = initFirstWin({ api, requestSettings });
  const track = initFarmProgress(api);

  function clear() {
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
    if (next.targetBoardStatus !== "available") {
      const boardMessages = { hidden: reasons.target_hidden, completed: reasons.target_maxed, absent: reasons.target_off_board };
      status.textContent = boardMessages[next.targetBoardStatus] ?? reasons.board_missing;
      return;
    }
    const options = [...next.longFarmBoosters].sort((a, b) => a.name.localeCompare(b.name));
    booster.replaceChildren(new Option("Use saved boosters", ""), ...options.map(item => new Option(item.name, item.id)));
    booster.disabled = options.length === 0;
    booster.value = options.some(item => item.id === savedChoice) ? savedChoice : "";
    form.hidden = false;
    shortcut.hidden = next.nextAction?.type !== "no_target_farm";
    prompt();
  }

  shortcut.addEventListener("click", () => {
    document.querySelector("#farmPlanner").open = true;
    document.querySelector("#longFarmTitle").focus();
    if (!submit.disabled) form.requestSubmit();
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
    try {
      const settings = requestSettings();
      const { plan, redrawCount, slotName, runKey, targetCredits, saveHash } = await api("/api/long-farm", {
        method: "POST", signal, body: JSON.stringify({
          ...settings, waitSeconds: minutes.valueAsNumber * 60,
          targetWinRate: analysis.farmWinGoal,
          boosterId: booster.value || undefined,
        }),
      });
      if (signal.aborted) return;
      const message = { ready: "Try the target now.", found: "Route reaches your win goal." };
      status.textContent = (redrawCount == null ? "" : `Board #${redrawCount} · `)
        + (message[plan.status] ?? reasons[plan.reason] ?? "No confirmed route to the win goal.");
      if (plan.baseline && plan.forecast) {
        const win = plan.forecast;
        if (slotName && saveHash) checkpointForecast = { saveHash, freshManual: true, trials: win.trials,
          maxSeconds: settings.maxSeconds, seed: settings.seed + ":long-farm:" + plan.targetId, projectedWinRate: win.winRate };
        const stages = plan.stages;
        const odds = [`Now ${rate(plan.baseline.winRate)}`];
        if (stages.length || plan.finalMeditation) {
          const actions = [];
          if (stages.length) actions.push(count(plan.totalWins) + " credited victories");
          if (plan.finalMeditation) actions.push("gold meditation on " + plan.finalMeditation.name);
          odds.push(`after ${actions.join(" and ")} ${rate(plan.beforeWait.winRate)}`);
        }
        else if (plan.baseline.winRate !== plan.beforeWait.winRate) odds.push(`after purchases and tools ${rate(plan.beforeWait.winRate)}`);
        if (plan.waitSeconds) odds.push(`after ${plan.waitSeconds / 60} min and purchases ${rate(win.winRate)}`);
        output.append(element("p", odds.join(" → ") + ` (${count(win.wins)}/${count(win.trials)} final trials).`));
        output.append(element("p", `Lower 95% bound ${rate(win.winRateLower95)} · win goal ${rate(plan.requestedTargetWinRate)}.`));
        if (stages.length) {
          const first = stages[0];
          if (first.opening) output.append(element("p", describeFarmOpening(first.name, first.opening)));
          output.append(element("strong", `Farm ${first.name} first · reach ${count(first.to)} credited victories (+${count(first.wins)}).`));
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
        if (slotName && runKey && (stages.length || plan.upgradesPurchased || plan.waitSeconds)) {
          track({ plan, targetCredits, settings: { ...settings, scenarioSlot: slotName, scenarioRunKey: runKey } });
        }
      }
      if (plan.boosterId) output.append(element("p", "Reward Booster: " + (analysis.longFarmBoosters.find(x => x.id === plan.boosterId)?.name ?? plan.boosterId)));
      if (plan.boosterReason) output.append(element("p", reasons[plan.boosterReason] ?? "The selected booster could not be applied."));
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) submit.disabled = false;
    }
  });
  return { setAnalysis, checkpointForecast: () => checkpointForecast };
}
