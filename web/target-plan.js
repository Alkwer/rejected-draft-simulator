// @ts-check
// The answer of the Plan view: how the chosen target stands, and the farm that improves the odds.
import { boardWinChance, healthShare } from "./board-odds.js";
import { isOnBoard } from "./board-status.js";
import { describeDecision } from "./decision-reasons.js";
import { formatNumber, percent, seconds } from "./number-format.js";
import { sketchArt } from "./sketch-art.js";
import { approximateTime, describeFarmOpening, purchaseList } from "./target-farm-summary.js";

/** @typedef {{ id: string, name: string, rarity?: string, searchText?: string }} Target */
/** @typedef {{ sketch: { id: string, name: string } | null, title: string, hint: string, winRate: number | null, detail: string }} Step */
/** @typedef {{ title: string, steps?: Step[], text?: string, action?: { label: string, opens: string } }} Route */

const SHOWN_PICKS = 6;
const times = (/** @type {number} */ wins, /** @type {boolean} */ upTo) =>
  (upTo ? `up to ${wins} times` : wins === 1 ? "once" : wins === 2 ? "twice" : `${wins} times`);

/** @param {{ purchases: any[], weight: number }[]} plans @returns {Pick<Step, "title" | "hint" | "detail">} */
function describePurchases(plans) {
  const currencies = [...new Set(plans.flatMap(({ purchases }) => purchases.map(({ currency }) => currency)))];
  const hint = `With ${currencies.join(", ")}`;
  if (plans.length === 1 && plans[0].weight >= 1 - 1e-9) {
    const { purchases } = plans[0];
    return { title: purchases.length === 1 ? "Buy an upgrade" : `Buy ${purchases.length} upgrades`, hint, detail: `Buy ${purchaseList(purchases)}.` };
  }
  return { title: "Buy upgrades", hint,
    detail: `The rewards vary. ${plans.map(({ purchases, weight }) => `In ${percent(weight)} of batches buy ${purchaseList(purchases)}.`).join(" ")}` };
}

/** The farm the simulator measured for this target, as steps in order. @param {any} analysis @returns {Route | null} */
export function describeTargetRoute({ target, targetBoardStatus, recommendation, result, nextMoveGoal, strategicPlan }) {
  if (targetBoardStatus === "completed") return null;
  const farm = recommendation?.farm?.targetId === target.id ? recommendation.farm : null;
  const onBoard = isOnBoard(targetBoardStatus);
  if (!farm) {
    if (nextMoveGoal === "target" || result.winRate === 1 || !onBoard) return null;
    return { title: "Is a farm worth it?", text: "The next move follows another goal, so farms for this target are not compared yet.",
      action: { label: "Compare farms for this target", opens: "compare" } };
  }
  const { best, baseline } = farm;
  /** @param {number} winRate @returns {Step} */
  const fight = winRate => ({ sketch: target, title: `Fight ${target.name}`, hint: `${percent(winRate)} win chance`, winRate,
    detail: `Sampled in ${farm.trials} fights with the build after this route.` });
  // The next move fights at 50%, but the player's own goal can be higher.
  const goalMet = strategicPlan?.approach?.winRate?.decision === "ready";
  // Once the goal is met, a gain of a few fights in the sample is not worth a detour.
  if (best && goalMet && (best.afterWinRate - baseline.winRate) * farm.trials < 5) return null;
  if (best && recommendation.action !== "buy_upgrades") {
    const meditation = best.opening?.meditation;
    /** @type {Step[]} */
    const steps = [];
    if (meditation) steps.push({ sketch: meditation, title: `Meditate on ${meditation.name}`, hint: "Hit gold", winRate: null,
      detail: describeFarmOpening(best.name, best.opening) });
    steps.push({ sketch: best, title: `Beat ${best.name} ${times(best.wins, best.upTo)}`, hint: `About ${approximateTime(best.seconds)}`, winRate: best.directWinRate,
      detail: !meditation && best.opening ? describeFarmOpening(best.name, best.opening) : `The chance to beat ${best.name} is ${percent(best.winRate)} per fight. The time includes failed attempts.` });
    if (best.purchasePlans.length) steps.push({ sketch: null, ...describePurchases(best.purchasePlans), winRate: best.afterWinRate });
    steps.push(fight(best.afterWinRate));
    return { title: goalMet ? "Optional farm first" : "Farm first", steps };
  }
  if (baseline.purchases.length) {
    const last = fight(baseline.winRate);
    if (best) last.detail += ` Beating ${best.name} ${times(best.wins, best.upTo)} first could raise it to ${percent(best.afterWinRate)}.`;
    return { title: "Buy upgrades first", steps: [
      { sketch: null, ...describePurchases([{ purchases: baseline.purchases, weight: 1 }]), winRate: baseline.winRate }, last] };
  }
  if (recommendation.action !== "no_target_farm") return null;
  const tried = `Up to ${farm.maxBatchWins} wins against one opponent showed no gain.`;
  return onBoard
    ? { title: "No short farm helps", text: `${tried} Farming several in sequence may still improve your odds.`, action: { label: "Open farm route", opens: "#plannerRoute" } }
    : { title: "No short farm helps", text: `${tried} Another board may offer better helpers.`, action: { label: "Open boards to redraw for", opens: "#plannerRedraw" } };
}

/** @param {any} analysis */
export function describeTargetPlan(analysis) {
  const { target, targetBoardStatus, result, strategicPlan, assumedVictoryIds = [] } = analysis;
  const approach = strategicPlan?.approach;
  const { winRate, trials, wins } = result;
  const goal = approach?.winRate?.target ?? null;
  const decision = approach?.decision;
  const { name } = target;
  let headline = name;
  if (targetBoardStatus === "completed" || decision === "target_complete") headline = `${name} reached its victory limit`;
  else if (decision === "ready_to_attempt") headline = targetBoardStatus === "available" ? `Fight ${name}` : `Ready for ${name}`;
  else if (decision === "farm_more") headline = winRate === 0 ? `${name} is out of reach for now` : `Not ready for ${name} yet`;
  else if (decision === "increase_trials") headline = `Run more trials for ${name}`;
  else if (decision) headline = `${name}: ${describeDecision(decision).toLowerCase()}`;

  const lead = [];
  if (winRate === 0) {
    lead.push(`No wins in ${trials} simulated fights.`);
    if (Number(result.timeoutRate) === 0 && Number.isFinite(result.medianSeconds)) lead.push(`You last about ${seconds(result.medianSeconds)}.`);
    // Rounding up would read as a full bar after a real scratch, so a scratch is named as one.
    const closest = result.enemyHpLeft?.closest;
    if (closest != null) lead.push(closest > 0.99 ? "No attempt did it real harm." : `The closest attempt left it at ${healthShare(closest)} HP.`);
  } else lead.push(`You won ${wins} of ${trials} simulated fights.`);
  const interval = approach?.winRate;
  if (interval?.decision === "increase_trials" && interval.ci95Lower != null && interval.ci95Upper != null)
    lead.push(`The real chance is probably between ${percent(interval.ci95Lower)} and ${percent(interval.ci95Upper)}.`);
  const q = approach?.resources?.quintessence;
  if (q?.goal != null && Number(q.missing) !== 0) lead.push(`You still miss ${formatNumber(q.missing)} Q for your goal.`);
  if (assumedVictoryIds.length) lead.push(`Includes ${assumedVictoryIds.length} assumed ${assumedVictoryIds.length === 1 ? "victory" : "victories"}.`);
  // The route needs the finished analysis, so a preliminary one never says that nothing helps.
  return { headline, lead: lead.join(" "), winRate, chance: boardWinChance(result), goal, route: strategicPlan ? describeTargetRoute(analysis) : null };
}

/** Opponents on the board, or the first matches of the filter. @param {Target[]} targets @param {string} query @param {Target[]} board */
export function pickTargets(targets, query, board) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return board.flatMap(({ id }) => targets.find(target => target.id === id) ?? []).slice(0, SHOWN_PICKS);
  return targets.filter(target => tokens.every(token => target.searchText?.includes(token))).slice(0, SHOWN_PICKS);
}

/** @param {string} tag @param {string} className @param {string} [text] */
const element = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });

function upgradeIcon() {
  const card = element("span", "sketch-art");
  card.setAttribute("aria-hidden", "true");
  card.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M12 3 5 10h4v10h6V10h4z"/></svg>';
  return card;
}

/** @param {{ choose: (id: string) => void, compareFarms: () => void, open: (selector: string) => void }} options */
export function initTargetPlan({ choose, compareFarms, open }) {
  const find = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
  const art = find("#targetArt");
  const headline = find("#targetHeadline");
  const lead = find("#targetLead");
  const odds = find("#targetOdds");
  const label = find("#targetOddsLabel");
  const value = find("#targetOddsValue");
  const fill = find("#targetOddsFill");
  const mark = find("#targetOddsGoal");
  const goalNote = find("#targetGoalNote");
  const route = find("#targetRoute");
  const picks = find("#targetPicks");
  const picksTitle = find("#targetPicksTitle");
  let drawn = "";
  let shown = "";

  /** @param {string} name @param {string} text @param {number | null} width */
  function setOdds(name, text, width) {
    label.textContent = name;
    value.textContent = text;
    if (width != null) fill.style.width = `${width * 100}%`;
  }

  /** @param {ReturnType<typeof describeTargetPlan>} plan */
  function drawRoute(plan) {
    const { route: data } = plan;
    const now = () => setOdds("Win chance now", plan.chance, plan.winRate);
    route.hidden = !data;
    route.replaceChildren();
    if (!data) return;
    route.append(element("h3", "", data.title));
    if (data.text) route.append(element("p", "", data.text));
    if (data.action) {
      const { label: text, opens } = data.action;
      const button = /** @type {HTMLButtonElement} */ (element("button", "sheet-button", text));
      button.type = "button";
      button.addEventListener("click", () => (opens === "compare" ? compareFarms() : open(opens)));
      route.append(button);
    }
    if (!data.steps) return;
    const hint = "Select a step to see the win chance after it.";
    const note = element("p", "step-note", hint);
    note.setAttribute("role", "status");
    const list = element("ol", "steps");
    for (const step of data.steps) {
      const item = document.createElement("li");
      const button = /** @type {HTMLButtonElement} */ (document.createElement("button"));
      button.type = "button";
      button.setAttribute("aria-pressed", "false");
      button.append(step.sketch ? sketchArt(step.sketch) : upgradeIcon(), element("strong", "", step.title), element("small", "", step.hint));
      button.addEventListener("click", () => {
        const on = button.getAttribute("aria-pressed") !== "true";
        for (const other of list.querySelectorAll("button")) other.setAttribute("aria-pressed", String(on && other === button));
        note.textContent = on ? step.detail : hint;
        if (on && step.winRate != null) setOdds("Win chance after this step", percent(step.winRate), step.winRate);
        else now();
      });
      item.append(button);
      list.append(item);
    }
    route.append(list, note);
  }

  /** @param {Target | null} target */
  function drawArt(target) {
    const key = target ? target.id : "";
    if (key === drawn && art.childElementCount) return;
    drawn = key;
    art.replaceChildren(...(target ? [sketchArt(target, { eager: true })] : []));
  }

  return {
    /** Repaints the drawings once the installed game's art is known. */
    refreshArt() { drawn = ""; shown = ""; },
    /**
     * @param {{ target: Target | null, analysis: any, busy: boolean, loaded: boolean }} view
     */
    show({ target, analysis, busy, loaded }) {
      drawArt(target);
      const current = target && analysis?.target?.id === target.id ? analysis : null;
      odds.hidden = !current;
      if (!current) {
        headline.textContent = target?.name ?? "Choose a target";
        lead.textContent = !target ? "" : busy ? "Calculating your win chance…" : loaded ? "Run the simulation to see your win chance." : "Load a save to see your win chance.";
        route.hidden = true;
        route.replaceChildren();
        shown = "";
        return;
      }
      const plan = describeTargetPlan(current);
      // An unchanged answer keeps the step the user picked.
      const key = JSON.stringify([target?.id, plan]);
      if (key === shown) return;
      shown = key;
      headline.textContent = plan.headline;
      lead.textContent = plan.lead;
      setOdds("Win chance now", plan.chance, plan.winRate);
      mark.hidden = goalNote.hidden = plan.goal == null;
      if (plan.goal != null) {
        mark.style.left = `${plan.goal * 100}%`;
        goalNote.textContent = `The line marks your ${Number((plan.goal * 100).toFixed(1))}% goal`;
      }
      drawRoute(plan);
    },
    /**
     * @param {{ targets: Target[], query: string, board: any[], currentId: string | null, disabled: boolean }} view
     */
    showPicks({ targets, query, board, currentId, disabled }) {
      const rows = pickTargets(targets, query, board);
      picksTitle.textContent = query.trim() ? "Matches" : "On this board";
      picksTitle.hidden = picks.hidden = !rows.length;
      const focused = document.activeElement instanceof HTMLElement && picks.contains(document.activeElement) ? document.activeElement.dataset.target : null;
      picks.replaceChildren(...rows.map(target => {
        const button = /** @type {HTMLButtonElement} */ (document.createElement("button"));
        button.type = "button";
        button.dataset.target = target.id;
        button.setAttribute("aria-pressed", String(target.id === currentId));
        button.setAttribute("aria-disabled", String(disabled));
        const text = element("span", "pick-name", target.name);
        text.append(element("small", "", target.rarity));
        const row = board.find(({ id }) => id === target.id);
        button.append(sketchArt(target), text, element("strong", "", row?.winRate == null ? "" : boardWinChance(row)));
        button.addEventListener("click", () => { if (!disabled) choose(target.id); });
        return button;
      }));
      if (focused) /** @type {HTMLElement | null} */ (picks.querySelector(`[data-target="${CSS.escape(focused)}"]`))?.focus({ preventScroll: true });
    },
  };
}
