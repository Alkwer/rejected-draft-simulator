// @ts-check
import { readJsonResponse } from "./http-json.js";
import { duration } from "./framed-q-summary.js";

/** @typedef {{ maxed: number, credits: number, seconds: number, stuckAt?: { id: string, name: string } }} RunSummary */
/** @typedef {{ id: string, name: string, priority: number | null, saved: number | null, settable: boolean, seconds: number | null }} OrderRow */
/** @typedef {{ status: string, reason?: string, better: boolean, unfinished: number, trials: number, maxSeconds: number, current: RunSummary, suggested: RunSummary, rows: OrderRow[], preset: Record<string, number>, autoAdvance: boolean, randomizer: boolean }} ClearOrder */

const unavailable = /** @type {Record<string, string>} */ ({
  priorities_locked: "Buy Portfolio Prioritization in the Skill Tree to set sketch priorities.",
  board_finished: "Every sketch on this board is finished.",
  board_missing: "Load a save with an active board.",
});

const sketches = (/** @type {number} */ count) => `${count} ${count === 1 ? "sketch" : "sketches"}`;
const result = (/** @type {RunSummary} */ run) => (run.maxed ? `maxes ${sketches(run.maxed)} in ${duration(run.seconds)}` : "maxes no sketch");
const numberText = (/** @type {number | null} */ value) => (value === 0 ? "Skip" : value === null ? "None" : String(value));

/** The headline and the notes under it. @param {ClearOrder} plan */
export function clearOrderSummary({ status, reason, better, current, suggested, autoAdvance, randomizer }) {
  if (status !== "ok") return [unavailable[reason ?? ""] ?? "This save lacks the stats or victory counts needed to plan a fight order."];
  const run = better ? suggested : current;
  const lines = [better ? `With new priorities the run ${result(suggested)}. With your current ones it ${result(current)}.`
    : `Keep your priorities. The run ${result(current)}, and no other order was clearly faster.`];
  if (run.stuckAt) lines.push(`The run then stops at ${run.stuckAt.name}, which you win less than 1 time in 10. Hide it in the game to let Auto-Advance go on.`);
  if (!autoAdvance) lines.push("Turn on Auto-Advance in the game. Without it, priorities do not choose your fights.");
  if (randomizer) lines.push("Turn off Randomizer in the game. It overrides this order.");
  return lines;
}

/** Sketches the run fights and every number that changes. The others stay as they are. @param {ClearOrder} plan */
export function clearOrderRows({ rows }) {
  return rows.filter(({ seconds, priority, saved, settable }) => seconds !== null || (settable && priority !== saved))
    .map(({ name, priority, saved, settable, seconds }) => ({ name, now: numberText(saved), next: settable ? numberText(priority) : "Set after the first win",
      changed: settable && priority !== saved, time: seconds === null ? "Not fought" : duration(seconds) }));
}

/** Panel for the fight order. Returns a function that clears it when the save changes. @param {() => any} getSavePayload @param {{ trackPlan?: (operation: () => Promise<any>) => Promise<any> }} [options] */
export function initClearOrder(getSavePayload, { trackPlan = operation => operation() } = {}) {
  const button = /** @type {HTMLButtonElement} */ (document.querySelector("#findClearOrder"));
  const output = /** @type {HTMLElement} */ (document.querySelector("#clearOrderResult"));
  /** @type {AbortController | null} */
  let controller = null;
  const element = (/** @type {string} */ tag, /** @type {string} */ text) => Object.assign(document.createElement(tag), { textContent: text });

  function clear() {
    controller?.abort();
    controller = null;
    button.disabled = false;
    output.replaceChildren();
  }

  /** @param {ClearOrder} plan */
  function show(plan) {
    const [headline, ...notes] = clearOrderSummary(plan);
    output.replaceChildren(element("strong", headline), ...notes.map(text => element("p", text)));
    if (plan.status !== "ok" || !plan.better) return;
    const table = document.createElement("table");
    table.append(Object.assign(element("caption", "Sketches in the order the run fights them"), { className: "visually-hidden" }));
    const head = table.createTHead().insertRow();
    head.append(...["Sketch", "Now", "New", "Time"].map(text => Object.assign(element("th", text), { scope: "col" })));
    const body = table.createTBody();
    for (const { name, now, next, changed, time } of clearOrderRows(plan)) {
      body.insertRow().append(Object.assign(element("th", name), { scope: "row" }), element("td", now), Object.assign(element("td", next), { className: changed ? "order-changed" : "" }), element("td", time));
    }
    const save = Object.assign(element("button", "Download priorities.json"), { type: "button", className: "mini-button" });
    save.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(plan.preset, null, 2)], { type: "application/json" }));
      Object.assign(document.createElement("a"), { href: url, download: "priorities.json" }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    const actions = Object.assign(document.createElement("div"), { className: "tool-actions" });
    actions.append(save);
    output.append(actions, element("p", "Import the file as a priority preset in the game’s glossary. It changes only these numbers."), table,
      element("p", `${plan.trials} fights per step with a ${plan.maxSeconds} s limit. Assumes you buy every shop upgrade you can afford.`));
  }

  button.addEventListener("click", async () => {
    clear();
    const save = getSavePayload();
    if (!save) {
      output.textContent = "Load a full Steam save first.";
      return;
    }
    const current = new AbortController();
    controller = current;
    button.disabled = true;
    output.textContent = "Playing out the board…";
    try {
      const data = await trackPlan(async () => readJsonResponse(await fetch("/api/clear-order", {
        method: "POST", headers: { "content-type": "application/json" }, signal: current.signal, body: JSON.stringify(save),
      }), "Could not plan the fight order."));
      if (!data.ok) throw new Error(data.error ?? "Could not plan the fight order.");
      if (!current.signal.aborted) show(data.plan);
    } catch (error) {
      if (!current.signal.aborted) output.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (!current.signal.aborted) button.disabled = false;
    }
  });
  return clear;
}
