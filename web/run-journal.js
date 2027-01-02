// The server records runs from the active Steam slot. This panel shows them and the redraw timing.
import { brushPlanSummary, closedGameSummary, formatDuration, formatQ, softcapPlanSummary } from "./run-journal-text.js";
import { initRedrawTiming } from "./redraw-timing.js";

const REFRESH_MS = 60_000;
const fromLog10 = value => (Number.isFinite(value) ? formatQ(`${10 ** (value - Math.floor(value))}e${Math.floor(value)}`) : "—");
/** Actual Q relative to the forecast, such as "0.85x". */
const ratio = log10 => {
  if (!Number.isFinite(log10)) return "—";
  return Math.abs(log10) >= 3 ? `1e${log10 > 0 ? "+" : ""}${log10.toFixed(0)}x` : `${Number((10 ** log10).toPrecision(2))}x`;
};
const post = body => ({ method: "POST", headers: { "content-type": "application/json", "x-redraw-control": "1" }, body: JSON.stringify(body) });

const SHOWN_LOADOUTS = 5;
const SHOWN_RUNS = 10;

function table(caption, headers, rows) {
  const element = document.createElement("table");
  element.createCaption().textContent = caption;
  const head = element.createTHead().insertRow();
  for (const label of headers) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }
  const body = element.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value);
  }
  return element;
}

function verdict(headline, details) {
  const lead = document.createElement("strong");
  lead.textContent = headline;
  const list = document.createElement("ul");
  list.append(...details.map(text => Object.assign(document.createElement("li"), { textContent: text })));
  return details.length ? [lead, list] : [lead];
}

export function initRunJournal({ api }) {
  const view = document.querySelector('[data-view="redraw"]');
  const timing = initRedrawTiming();
  const closedHours = view.querySelector("#closedHours");
  const closedResult = view.querySelector("#closedGame");
  const closedSection = closedResult.closest("section");
  const closedPresets = [...view.querySelectorAll("[data-closed-hours]")];
  const brushForm = document.querySelector("#brushPlanForm");
  const brushMinutes = brushForm.querySelector("#brushMinutes");
  const brushGoal = brushForm.querySelector("#brushGoal");
  const brushSoftcaps = brushForm.querySelector("#brushSoftcaps");
  const brushResult = document.querySelector("#brushPlan");
  const historyPanel = document.querySelector("#runHistoryDetails");
  const status = historyPanel.querySelector("#runJournalStatus");
  const loadouts = historyPanel.querySelector("#runLoadouts");
  const history = historyPanel.querySelector("#runHistory");
  // Timing and the journal come from one answer, so either section keeps both up to date.
  const reading = () => !view.hidden;
  const expanded = new Set();
  let timer;
  let generation = 0;
  let closedGeneration = 0;

  // An invalid entry falls back to the last valid one, so the timing and journal keep updating.
  let hours = closedHours.value;
  const journalUrl = () => `/api/run-journal?closedHours=${encodeURIComponent(hours)}`;

  async function rename(input, loadout) {
    try {
      const next = await api(journalUrl(), post({ action: "label", loadout, label: input.value }));
      show(next);
    } catch (error) { status.textContent = error.message; }
  }

  function loadoutCell({ loadout, label, setup }) {
    const cell = document.createElement("div");
    cell.className = "run-loadout";
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 60;
    input.value = label;
    input.placeholder = "Name this loadout";
    input.setAttribute("aria-label", `Name for loadout ${setup}`);
    input.addEventListener("change", () => rename(input, loadout));
    const detail = document.createElement("span");
    detail.textContent = setup;
    cell.append(input, detail);
    return cell;
  }

  function setupCell({ label, setup }) {
    const text = document.createElement("span");
    text.className = "run-setup";
    text.textContent = label || setup;
    return text;
  }

  function showClosed(forecast) {
    // An answer requested before the hours changed must not replace the newer forecast.
    if (forecast && forecast.seconds !== Number(hours) * 3600) return;
    // Without a readable slot there is nothing to forecast, and the sheet above already says why.
    closedSection.hidden = !forecast;
    const [headline, ...details] = closedGameSummary(forecast);
    const [span, amount] = headline.split(/(?<=: )/);
    // Only an amount gets the large type. A reason for having none reads as a normal sentence.
    const lead = document.createElement(amount ? "strong" : "p");
    // The amount is the answer, so the hours above it stay small.
    if (amount) lead.append(Object.assign(document.createElement("span"), { textContent: span }), amount.replace(/\.$/, ""));
    else lead.textContent = headline;
    closedResult.replaceChildren(lead,
      ...details.map(text => Object.assign(document.createElement("p"), { textContent: text })));
  }

  /** Adds a table that opens with its first rows. An expanded table stays expanded after a refresh. */
  function addTable(container, limit, name, ...content) {
    const element = table(...content);
    const rows = [...element.tBodies[0].rows];
    container.append(element);
    if (rows.length <= limit) return;
    const toggle = Object.assign(document.createElement("button"), { type: "button", className: "text-button" });
    const render = () => {
      const all = expanded.has(name);
      rows.forEach((row, index) => { row.hidden = !all && index >= limit; });
      toggle.textContent = all ? "Show fewer" : `Show all ${rows.length} ${name}`;
      toggle.setAttribute("aria-expanded", String(all));
    };
    toggle.addEventListener("click", () => {
      if (!expanded.delete(name)) expanded.add(name);
      render();
    });
    render();
    container.append(toggle);
  }

  function show(journal) {
    timing.show(journal.timing, journal.current?.savedAt);
    showClosed(journal.closed);
    const count = `${journal.total} ${journal.total === 1 ? "run" : "runs"} recorded.`;
    const search = journal.medianSearchSeconds == null ? "" : ` Finding a board takes ${formatDuration(journal.medianSearchSeconds)} (median).`;
    status.textContent = journal.total ? count + search
      : journal.watching ? "No finished runs yet. A run is recorded at your next redraw while the simulator is open."
        : "No finished runs yet. Start the simulator with its launcher to record runs.";
    loadouts.replaceChildren();
    history.replaceChildren();
    if (!journal.total) return;
    addTable(loadouts, SHOWN_LOADOUTS, "loadouts", "Loadouts by median Q per hour, search time included", ["Loadout", "Runs", "Q per hour", "Q", "Length", "Actual / forecast"],
      journal.loadouts.map(item => [loadoutCell(item), String(item.runs), fromLog10(item.medianLog10PerHour), fromLog10(item.medianLog10Q),
        formatDuration(item.medianSeconds), ratio(item.medianLog10ForecastRatio)]));
    addTable(history, SHOWN_RUNS, "runs", "Latest runs", ["Redraw", "Ended", "Loadout", "Q", "Q per hour", "Length", "Wins", "Maxed", "Actual / forecast"],
      journal.runs.map(run => [`#${run.redraw}`, new Date(run.endedAt).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" }),
        setupCell(run), `${run.exact || run.quintessence == null ? "" : "at least "}${formatQ(run.quintessence)}`, fromLog10(run.log10PerHour), formatDuration(run.seconds),
        String(run.victories), String(run.maxed), ratio(run.log10ForecastRatio)]));
  }

  async function refresh() {
    const current = ++generation;
    window.clearTimeout(timer);
    if (!reading()) return;
    // A refresh would drop a name that is still being typed.
    if (!loadouts.contains(document.activeElement) && !document.hidden) {
      try {
        const journal = await api(journalUrl());
        if (current === generation && !loadouts.contains(document.activeElement)) {
          closedGeneration += 1;
          show(journal);
        }
      } catch (error) {
        if (current === generation) {
          timing.fail(error.message);
          for (const output of [closedResult, status]) output.textContent = error.message;
        }
      }
    }
    if (current === generation && reading()) timer = window.setTimeout(refresh, REFRESH_MS);
  }
  const syncPresets = () => { for (const button of closedPresets) button.setAttribute("aria-pressed", String(button.dataset.closedHours === hours)); };
  syncPresets();
  for (const button of closedPresets) button.addEventListener("click", () => {
    closedHours.value = button.dataset.closedHours;
    closedHours.dispatchEvent(new Event("change"));
  });
  // Leaving the field can focus the loadout table, which holds back a refresh, so update only this forecast.
  closedHours.addEventListener("change", async () => {
    if (!closedHours.reportValidity()) return;
    hours = closedHours.value;
    syncPresets();
    const request = ++closedGeneration;
    try {
      const { closed } = await api(journalUrl());
      if (request === closedGeneration) showClosed(closed);
    } catch (error) {
      if (request === closedGeneration) closedResult.textContent = error.message;
    }
  });
  // A disabled field is left out of the form's validation. The browser can restore the goal without a change event.
  const syncBrushGoal = () => {
    const softcap = brushGoal.value === "softcap";
    brushForm.querySelector("#brushSoftcapsField").hidden = brushSoftcaps.disabled = !softcap;
    brushForm.querySelector("#brushMinutesField").hidden = brushMinutes.disabled = softcap;
  };
  syncBrushGoal();
  window.addEventListener("pageshow", syncBrushGoal);
  brushGoal.addEventListener("change", () => { syncBrushGoal(); brushResult.replaceChildren(); });
  // Planning can take a moment with many Brushes, so it runs only when asked.
  brushForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = brushForm.querySelector("button");
    button.disabled = true;
    brushResult.textContent = "Planning swaps…";
    try {
      const goal = brushGoal.value;
      const query = goal === "softcap" ? `brushSoftcaps=${encodeURIComponent(brushSoftcaps.value)}` : `brushMinutes=${encodeURIComponent(brushMinutes.value)}`;
      const { brushPlan, softcapPlan } = await api(`${journalUrl()}&${query}`);
      if (goal !== brushGoal.value) { button.disabled = false; return; }
      const [headline, ...details] = goal === "softcap" ? softcapPlanSummary(softcapPlan) : brushPlanSummary(brushPlan);
      brushResult.replaceChildren(...verdict(headline, details));
    } catch (error) { brushResult.textContent = error.message; }
    button.disabled = false;
  });
  historyPanel.addEventListener("toggle", refresh);
  document.addEventListener("viewchange", refresh);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && reading()) void refresh(); });
}

export function initAlertSettings({ api }) {
  const panel = document.querySelector("#alertSettings");
  const type = panel.querySelector("#alertType");
  const url = panel.querySelector("#alertUrl");
  const status = panel.querySelector("#alertStatus");
  const [save, test, remove] = ["#alertSave", "#alertTest", "#alertRemove"].map(id => panel.querySelector(id));
  const events = [...panel.querySelectorAll("[data-alert-event]")];
  const placeholders = { discord: "https://discord.com/api/webhooks/…", ntfy: "https://ntfy.sh/your-topic", json: "https://example.com/hook" };
  let config = { configured: false };
  let requestGeneration = 0;

  function render(message) {
    const saved = config.configured && config.type === type.value;
    url.placeholder = saved ? `Saved: ${config.address}` : placeholders[type.value];
    test.disabled = remove.disabled = !config.configured;
    status.textContent = message ?? (!config.configured ? "" : config.last?.ok === false
      ? `Last alert failed. ${config.last.error}` : `Alerts go to ${config.address}.`);
  }
  async function send(body, message) {
    const current = ++requestGeneration;
    for (const button of [save, test, remove]) button.disabled = true;
    try {
      const next = await api("/api/notifications", body ? post(body) : {});
      if (current !== requestGeneration) return;
      config = next;
      if (body?.action !== "test" && config.configured) {
        type.value = config.type;
        for (const box of events) box.checked = config.events.includes(box.dataset.alertEvent);
      }
      if (body?.action === "save" || body?.action === "remove") url.value = "";
      render(message);
    } catch (error) {
      if (current !== requestGeneration) return;
      render(error.message);
    } finally {
      if (current === requestGeneration) save.disabled = false;
    }
  }
  type.addEventListener("change", () => render());
  save.addEventListener("click", () => send({ action: "save", type: type.value, url: url.value,
    events: events.filter(box => box.checked).map(box => box.dataset.alertEvent) }, "Saved. Send a test alert to check it."));
  test.addEventListener("click", () => send({ action: "test" }, "Test alert sent."));
  remove.addEventListener("click", () => send({ action: "remove" }, "Alerts are off and the address is deleted."));
  panel.addEventListener("toggle", () => { if (panel.open) void send(); });
}
