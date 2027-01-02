import { readAnalysisResponse } from "./analysis-response.js";
import { skillRankingText } from "./skill-ranking-text.js";

/** Panel that ranks Skill Tree levels. Returns a function that clears it when the save changes. */
export function initSkillRanking(getSavePayload, { trackPlan = fn => fn() } = {}) {
  const form = document.querySelector("#skillRankingForm");
  const hours = document.querySelector("#skillRankingHours");
  const button = document.querySelector("#rankSkills");
  const cancel = document.querySelector("#cancelRankSkills");
  const status = document.querySelector("#skillRankingStatus");
  const result = document.querySelector("#skillRanking");
  let controller = null;

  const element = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props);

  function reset() {
    controller?.abort();
    controller = null;
    const hadFocus = document.activeElement === cancel;
    button.disabled = false;
    cancel.hidden = true;
    if (hadFocus) button.focus();
  }

  function clear() {
    reset();
    status.textContent = "";
    result.replaceChildren();
  }

  function show(plan) {
    const text = skillRankingText(plan);
    status.textContent = text.message ?? "";
    if (text.message) return;
    result.append(element("p", text.intro));
    for (const { title, column, rows, empty } of text.tables) {
      result.append(element("h3", title));
      if (!rows.length) { result.append(element("p", empty)); continue; }
      const table = document.createElement("table");
      table.createTHead().insertRow().append(...["Skill", "Price", column].map(label => element("th", label, { scope: "col" })));
      const body = table.createTBody();
      for (const { skill, price, gain } of rows) body.insertRow().append(element("th", skill, { scope: "row" }), element("td", price), element("td", gain));
      result.append(table);
    }
    result.append(...text.notes.map(note => element("p", note)));
  }

  hours.addEventListener("input", clear);
  cancel.addEventListener("click", () => { clear(); status.textContent = "Ranking canceled."; });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    clear();
    const save = getSavePayload();
    if (!save) { status.textContent = "Load a full Steam save first."; return; }
    const { signal } = controller = new AbortController();
    button.disabled = true;
    cancel.hidden = false;
    status.textContent = "Simulating the next run…";
    try {
      const { plan } = await trackPlan(async () => {
        const response = await fetch("/api/skill-ranking", {
          method: "POST", headers: { "content-type": "application/json" }, signal,
          body: JSON.stringify({ ...save, qHorizonHours: hours.valueAsNumber }),
        });
        return readAnalysisResponse(response, ({ progress }) => {
          if (!signal.aborted) status.textContent = `Simulated ${progress.completed} of ${progress.total} builds…`;
        }, undefined, "plan");
      });
      if (!signal.aborted) show(plan);
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) reset();
    }
  });
  return clear;
}
