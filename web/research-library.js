import { readJsonResponse } from "./http-json.js";

const el = id => document.getElementById(id);
function text(tag, value) { const node = document.createElement(tag); node.textContent = value; return node; }
const show = value => { el("message").textContent = value; };
const format = value => value == null ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value);
const snapshotDate = snapshot => new Date(snapshot.chronologicalAt).toLocaleString();
function showSnapshotDates() {
  for (const id of ["left", "right"]) {
    const snapshot = snapshots.find(item => item.id === el(id).value);
    el(id + "Date").textContent = snapshot ? snapshotDate(snapshot) : "";
  }
}
let snapshots = [];
const manuallySelected = new Set();
let targetOptions = [];
let targetEdition = null;
let targetsRequest = 0;
let comparisonRequest;
let historyPage = 1, trendPage = 1, excludedPage = 1, group = "";
let historyRequest = 0, trendRequest = 0, exclusionsRequest = 0;
let decisionSnapshot, decisionForecast;
let downloadReady = false;

async function request(action = "", body, signal) {
  const res = await fetch("/api/library" + action, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal } : { signal });
  return readJsonResponse(res, "Library request failed.");
}
function table(container, headers, rows, empty) {
  container.replaceChildren();
  if (!rows.length) { container.append(text("p", empty)); return; }
  const wrap = document.createElement("div"); wrap.className = "table-wrap library-data"; wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", { history: "Progress history", trend: "Progress over time",
    profiles: "Observation profiles", comparison: "Snapshot changes", excluded: "Excluded observations" }[container.id]);
  const t = document.createElement("table");
  t.setAttribute("role", "table");
  const heading = t.createTHead();
  heading.setAttribute("role", "rowgroup");
  const head = heading.insertRow();
  head.setAttribute("role", "row");
  for (const h of headers) {
    const th = text("th", h);
    th.scope = "col";
    th.setAttribute("role", "columnheader");
    head.append(th);
  }
  const body = t.createTBody();
  body.setAttribute("role", "rowgroup");
  for (const row of rows) {
    const tr = body.insertRow();
    tr.setAttribute("role", "row");
    for (const [i, value] of row.entries()) {
      const cell = tr.insertCell();
      const label = text("span", headers[i]);
      label.className = "library-cell-label";
      label.setAttribute("aria-hidden", "true");
      cell.setAttribute("role", "cell");
      cell.append(label, value instanceof Node ? value : text("span", format(value)));
    }
  }
  wrap.append(t); container.append(wrap);
}
function profileDetails(group) {
  const details = document.createElement("details");
  details.className = "profile-details";
  details.append(text("summary", "Setup and timing"));
  const list = document.createElement("dl");
  list.className = "log-stats";
  const values = [
    ["Build / model", group.build + " / " + group.model],
    ["Patch / schema", [group.patch ?? "—", group.schema ?? "—"].join(" / ")],
    ["Fight limit", group.maxSeconds + " s"],
    ["Setup / conditions", [group.setup, group.conditionsId.slice(0,12)].filter(Boolean).join(" / ")],
    ["Timing outliers", group.unusualDurations],
    ["Additional fights¹", group.additionalForTenPoints],
  ];
  for (const [label, value] of values) list.append(text("dt", label), text("dd", format(value)));
  details.append(list);
  return details;
}
function pageControls(id, { page, pages, total }, change) {
  const control = el(id);
  const [previous, next] = control.querySelectorAll("button");
  control.hidden = pages === 1;
  control.querySelector("span").textContent = "Page " + page + " of " + pages + " · " + total + " records";
  previous.disabled = page === 1;
  next.disabled = page === pages;
  previous.onclick = () => change(page - 1);
  next.onclick = () => change(page + 1);
}
const urlQuery = (route, params) => route + "?" + new URLSearchParams(params);
const choice = snapshot => new Option(snapshot.name + " · " + snapshotDate(snapshot) + " · " + snapshot.id.slice(0,8), snapshot.id);

async function progressTrend() {
  if (!el("trendDetails").open) return;
  const current = ++trendRequest;
  const select = el("trendMetric");
  el("trend").setAttribute("aria-busy", "true");
  try {
    const data = await request(urlQuery("/trend", { group, page: trendPage, metric: select.value }));
    if (current !== trendRequest) return;
    trendPage = data.page;
    select.replaceChildren(...data.metrics.map(metric => new Option(metric, metric)));
    if (data.metrics.includes(data.metric)) select.value = data.metric;
    table(el("trend"), ["Save time or import time", "Snapshot", data.metric],
      data.entries.map(point => [snapshotDate(point), point.name, point.value]), "No values recorded for this metric.");
    pageControls("trendPage", data, page => { trendPage = page; void progressTrend(); });
  } catch (error) {
    if (current === trendRequest) el("trend").replaceChildren(text("p", error.message));
  } finally {
    if (current === trendRequest) el("trend").removeAttribute("aria-busy");
  }
}

function historyAction(snapshot) {
  const button = text("button", "Edit notes");
  button.type = "button";
  button.className = "mini-button";
  button.setAttribute("aria-label", "Edit notes for " + snapshot.name);
  button.onclick = () => editDecision(snapshot);
  return button;
}

async function refresh() {
  const current = ++historyRequest;
  const data = await request(urlQuery("", { page: historyPage, group }));
  if (current !== historyRequest) return;
  historyPage = data.history.page;
  const selectors = ["left", "right", "associated"];
  const previous = selectors.map(id => el(id).value);
  const pinned = new Set([...previous.filter((id, i) => manuallySelected.has(selectors[i])), el("followUp").value, decisionSnapshot?.followUpId]);
  const selected = snapshots.filter(snapshot => pinned.has(snapshot.id));
  snapshots = [...new Map([...selected, ...data.endpoints, ...data.snapshots].map(snapshot => [snapshot.id, snapshot])).values()]
    .sort((a, b) => a.chronologicalAt - b.chronologicalAt || a.importedAt.localeCompare(b.importedAt));
  for (const [i,id] of selectors.entries()) {
    const select = el(id);
    select.replaceChildren(...(id === "associated" ? [new Option("No snapshot","")] : []), ...snapshots.map(choice));
    select.value = manuallySelected.has(id) && [...select.options].some(o => o.value === previous[i]) ? previous[i]
      : (i === 0 ? data.endpoints[0] : i === 1 ? data.endpoints.at(-1) : null)?.id ?? "";
  }
  updateFollowUpChoices(el("followUp").value);
  showSnapshotDates();
  if (previous[0] !== el("left").value || previous[1] !== el("right").value) invalidateComparison();
  void refreshTargets();
  table(el("history"), ["Snapshot", "Quintessence", "Redraw", "Save time or import time", "Slot or run", "Tags", "Decision", "Notes"],
    data.snapshots.map(s => [s.name, s.q, s.redraw, snapshotDate(s), s.group, s.tags, s.decision, historyAction(s)]),
    group ? "No snapshots match this slot or run." : "Import a save to start a local progress history.");
  pageControls("historyPage", data.history, page => { historyPage = page; void refresh().catch(error => show(error.message)); });
  table(el("profiles"), ["Target","Wins","Result","Expected wins","Details"],
    data.profiles.map(g => [g.targetId, g.wins + "/" + g.count, g.review ? "Review observed win rate" : "Within sampling interval",
      g.expectedWins.toFixed(2), profileDetails(g)]),
    "No comparable fight groups yet.");
  el("profiles").append(text("p",data.observations + " imported · " + data.ungrouped + " excluded from profiles."));
  if (data.profiles.length) el("profiles").append(text("p","¹ Approximate sample for ±10 percentage points at 95% confidence under independent, repeated conditions."));
  el("libraryWarnings").textContent = data.warnings.join(" ");
  el("excludedDetails").hidden = !data.ungrouped;
  void showExclusions();
  void progressTrend();
}

const issueLabels = {
  unexpected_csv_column_count: "Unexpected number of CSV columns.",
  invalid_quoted_csv_cell: "Invalid quoting in a CSV field.",
  unclosed_csv_field_remaining_rows_ambiguous: "Unclosed quoted CSV field. The boundaries of the remaining rows are ambiguous.",
  calibration_combat_assumptions_missing: "Historical combat settings are missing.",
  calibration_combat_assumptions_invalid: "Historical combat settings are invalid or incomplete for this edition.",
  calibration_player_stats_missing: "Recorded player stats are incomplete.",
  calibration_player_stats_invalid: "Recorded player stats are invalid.",
  calibration_target_stats_incomplete: "Recorded target stats are incomplete.",
  profile_build_missing: "The game build is missing.",
  profile_forecast_missing: "A model version or forecast win rate is missing.",
  profile_timing_incomplete: "The duration or fight limit is missing or inconsistent.",
};
const issueMessage = code => issueLabels[code] ?? code.replaceAll("_", " ");

function observationSource(observation) {
  const details = document.createElement("details");
  details.append(text("summary", "Source record"));
  const body = text("pre", "");
  details.append(body);
  let loading = false;
  details.addEventListener("toggle", async () => {
    if (!details.open || details.dataset.loaded || loading) return;
    loading = true;
    body.textContent = "Loading source record…";
    try {
      const { source } = await request(urlQuery("/observation", { id: observation.id }));
      body.textContent = JSON.stringify(source, null, 2);
      details.dataset.loaded = "true";
    } catch (error) { body.textContent = error.message; }
    finally { loading = false; }
  });
  return details;
}

async function showExclusions() {
  if (!el("excludedDetails").open || el("excludedDetails").hidden) return;
  const current = ++exclusionsRequest;
  el("excluded").setAttribute("aria-busy", "true");
  try {
    const data = await request(urlQuery("/exclusions", { page: excludedPage }));
    if (current !== exclusionsRequest) return;
    excludedPage = data.page;
    table(el("excluded"), ["Target", "Build", "Reason", "Source"],
      data.entries.map(item => [item.targetId, [item.patch, item.build].filter(Boolean).join(" · ") || null,
        issueMessage(item.exclusion), observationSource(item)]), "No excluded observations.");
    pageControls("excludedPage", data, page => { excludedPage = page; void showExclusions(); });
  } catch (error) {
    if (current === exclusionsRequest) el("excluded").replaceChildren(text("p", error.message));
  } finally {
    if (current === exclusionsRequest) el("excluded").removeAttribute("aria-busy");
  }
}

function updateFollowUpChoices(selected) {
  if (!decisionSnapshot) return;
  const choices = snapshots.filter(s => s.id !== decisionSnapshot.id && s.chronologicalAt >= decisionSnapshot.chronologicalAt);
  const select = el("followUp");
  select.replaceChildren(new Option("No follow-up", ""), ...choices.map(choice));
  if (selected && !choices.some(snapshot => snapshot.id === selected)) select.add(new Option("Linked snapshot · " + selected.slice(0, 8), selected));
  select.value = selected ?? "";
}

function showDecisionForecast() {
  el("decisionForecast").textContent = decisionForecast
    ? decisionForecast.targetId + " · " + decisionForecast.wins + "/" + decisionForecast.trials + " wins · model " + decisionForecast.model
    : "No forecast attached.";
  el("removeForecast").hidden = !decisionForecast;
}

function editDecision(snapshot, forecast = snapshot.forecast, followUpId = snapshot.followUpId) {
  decisionSnapshot = snapshot;
  decisionForecast = forecast;
  el("decisionSnapshot").textContent = snapshot.name + " · " + snapshotDate(snapshot);
  el("decisionGroup").value = snapshot.group ?? "";
  el("decisionText").value = snapshot.decision ?? "";
  el("decisionNote").value = snapshot.note ?? "";
  el("decisionOutcome").value = snapshot.outcome ?? "";
  el("decisionStatus").textContent = "";
  updateFollowUpChoices(followUpId);
  showDecisionForecast();
  downloadReady = true;
  updateDownload();
  const editor = el("decisionEditor");
  editor.hidden = false;
  editor.open = true;
  el("decisionText").focus();
}

function updateDownload() {
  const download = el("downloadDecision");
  download.hidden = !downloadReady;
  if (downloadReady) download.href = "/api/library" + urlQuery("/decision-report", { id: decisionSnapshot.id });
}

function comparisonStatus(message = "", error = false) {
  el("comparisonStatus").textContent = message;
  el("comparisonStatus").dataset.error = String(error);
}

function invalidateComparison() {
  comparisonRequest?.abort();
  el("comparison").replaceChildren();
  comparisonStatus();
}

function filterTargets() {
  const choice = el("targetChoice");
  const previous = choice.value;
  const query = el("opponent").value.trim().toLowerCase();
  const matches = targetOptions.filter(target => [target.id, target.name].some(value => value.toLowerCase().includes(query)));
  const exact = matches.filter(target => [target.id, target.name].some(value => value.toLowerCase() === query));
  choice.replaceChildren(new Option("Compare saved fields only", ""), ...matches.map(target => new Option(target.name, target.id)));
  if (matches.some(target => target.id === previous)) choice.value = previous;
  else if (exact.length === 1) choice.value = exact[0].id;
  el("targetStatus").textContent = query && !matches.length ? "No targets match this search." : "";
}

async function refreshTargets() {
  const left = snapshots.find(snapshot => snapshot.id === el("left").value);
  const right = snapshots.find(snapshot => snapshot.id === el("right").value);
  const edition = left?.edition === right?.edition ? left?.edition : null;
  if (edition && edition === targetEdition) return;
  const request = ++targetsRequest;
  targetEdition = null;
  targetOptions = [];
  filterTargets();
  el("targetChoice").disabled = true;
  el("opponent").disabled = true;
  if (!edition) {
    el("targetStatus").textContent = "Choose two snapshots of the same edition to compare fight odds.";
    return;
  }
  el("targetStatus").textContent = "Loading targets…";
  try {
    const response = await fetch("/api/targets?" + new URLSearchParams({ edition }));
    const data = await readJsonResponse(response, "Could not load targets.");
    if (!data.ok) throw new Error(data.error ?? "Could not load targets.");
    if (request !== targetsRequest) return;
    targetOptions = data.targets;
    targetEdition = edition;
    el("targetChoice").disabled = false;
    el("opponent").disabled = false;
    filterTargets();
  } catch (error) {
    if (request === targetsRequest) el("targetStatus").textContent = error.message + " Refresh the library to try again.";
  }
}
function handle(form, operation) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try { await operation(); } catch (e) { show(e.message); } finally { button.disabled = false; }
  });
}
handle(el("snapshotForm"), async () => {
  let added = 0, duplicates = 0, recovered = 0;
  const errors = [];
  for (const file of el("files").files) {
    try {
      const prefix = el("label").value.trim();
      const name = prefix && el("files").files.length > 1 ? prefix + " · " + file.name : prefix || file.name;
      const result = await request("/snapshots", { name, tags: el("tags").value, decision: el("decision").value,
        group: el("snapshotGroup").value, note: el("note").value, saveText: await file.text() });
      if (result.created) added++;
      else if (result.recovered) recovered++;
      else duplicates++;
    } catch (e) { errors.push(file.name + " · " + e.message); }
  }
  await refresh();
  show(added + " saved · " + duplicates + " already in library."
    + (recovered ? " " + recovered + " recovered. Previous files were kept." : "") + " " + errors.join(" "));
});
handle(el("observationForm"), async () => {
  const file = el("observations").files[0];
  const issues = el("importIssues");
  issues.hidden = true;
  const r = await request("/observations", { text: await file.text(), filename: file.name, snapshotId: el("associated").value });
  await refresh();
  show(r.created + " added · " + r.duplicates + " duplicates · " + r.issues.length + " rejected.");
  if (r.issues.length) {
    const rows = document.createDocumentFragment();
    for (const i of r.issues) rows.append(text("li", (i.line ? "Line " + i.line : "Record " + i.record) + " · "
      + issueMessage(i.code) + (i.differences ? " (" + i.differences.join(", ") + ")" : "")));
    el("importIssueList").replaceChildren(rows);
    issues.hidden = false;
  }
});
handle(el("historyFilter"), async () => {
  group = el("groupFilter").value.trim();
  historyPage = trendPage = 1;
  await refresh();
});
handle(el("decisionForm"), async () => {
  const snapshot = decisionSnapshot;
  const status = el("decisionStatus");
  status.textContent = "Saving decision notes…";
  status.dataset.error = "false";
  try {
    const { annotation } = await request("/annotation", { id: snapshot.id, group: el("decisionGroup").value,
      decision: el("decisionText").value, note: el("decisionNote").value, outcome: el("decisionOutcome").value,
      followUpId: el("followUp").value, forecast: decisionForecast ?? null });
    if (snapshot !== decisionSnapshot) return;
    decisionSnapshot = { ...snapshot, ...annotation };
    downloadReady = true;
    updateDownload();
    status.textContent = "Decision notes saved.";
    await refresh();
  } catch (error) {
    if (snapshot.id !== decisionSnapshot.id) return;
    status.dataset.error = "true";
    status.textContent = error.message;
  }
});
el("decisionForm").addEventListener("input", () => { downloadReady = false; updateDownload(); });
el("removeForecast").onclick = () => {
  decisionForecast = null;
  showDecisionForecast();
  downloadReady = false;
  updateDownload();
  el("decisionText").focus();
};
el("trendDetails").addEventListener("toggle", () => { void progressTrend(); });
el("trendMetric").addEventListener("change", () => { trendPage = 1; void progressTrend(); });
el("excludedDetails").addEventListener("toggle", () => { void showExclusions(); });
for (const id of ["left", "right", "associated"]) {
  el(id).addEventListener("change", () => {
    manuallySelected.add(id);
    if (id === "associated") return;
    showSnapshotDates();
    invalidateComparison();
    void refreshTargets();
  });
}
el("opponent").addEventListener("input", () => {
  invalidateComparison();
  filterTargets();
});
el("targetChoice").addEventListener("change", () => {
  invalidateComparison();
  if (!el("targetChoice").value) {
    el("opponent").value = "";
    filterTargets();
  }
});
handle(el("compareForm"), async () => {
  invalidateComparison();
  const left = snapshots.find(s => s.id === el("left").value);
  const right = snapshots.find(s => s.id === el("right").value);
  if (!left || !right) return;
  const targetId = el("targetChoice").value;
  if (!targetId && el("opponent").value.trim() && !el("opponent").disabled) {
    comparisonStatus("Choose a target from the results or clear the search to compare saved fields only.", true);
    return;
  }
  const controller = new AbortController();
  comparisonRequest = controller;
  comparisonStatus("Comparing snapshots…");
  let comparison;
  try {
    ({ comparison } = await request("/compare", { left: left.id, right: right.id, targetId: targetId || undefined }, controller.signal));
  } catch (error) {
    if (!controller.signal.aborted) comparisonStatus(error.message, true);
    return;
  }
  if (controller.signal.aborted) return;
  table(el("comparison"), ["Section","Field","First snapshot","Second snapshot"], comparison.changes.map(c => [c.section,c.key,c.before,c.after]), "The tracked fields are identical.");
  el("comparison").prepend(text("p", left.name + " (" + snapshotDate(left) + ") → " + right.name + " (" + snapshotDate(right) + ")"));
  if (comparison.results) {
    const odds = comparison.results.map(r => (100*r.winRate).toFixed(1) + "%").join(" → ");
    const [before, after] = comparison.results;
    for (const warning of new Set(comparison.results.flatMap(r => (r.warnings ?? []).map(w => w.message)))) el("comparison").append(text("p",warning));
    const direction = after.interval.lower > before.interval.upper ? "The second snapshot has higher estimated odds."
      : before.interval.lower > after.interval.upper ? "The first snapshot has higher estimated odds." : "The 95% win-rate intervals overlap.";
    el("comparison").prepend(text("p", direction));
    el("comparison").prepend(text("p",comparison.targetId + " · " + odds + " · " + comparison.results[0].trials + " trials per snapshot · model " + comparison.model));
    const save = text("button", "Attach first forecast to decision");
    save.type = "button";
    save.className = "mini-button";
    save.onclick = () => {
      // Notes may have been saved since this comparison ran. Edit the current record, not the old copy.
      const current = snapshots.find(s => s.id === left.id) ?? left;
      editDecision(current, { targetId, model: String(comparison.model), catalog: comparison.catalog, seed: comparison.seed,
        maxSeconds: comparison.maxSeconds, wins: before.wins, trials: before.trials },
      right.id !== current.id && right.chronologicalAt >= current.chronologicalAt ? right.id : current.followUpId);
      downloadReady = false;
      updateDownload();
    };
    el("comparison").append(save);
  }
  comparisonStatus("Comparison complete.");
});
el("refresh").onclick = () => refresh().catch(e => show(e.message));
await refresh().catch(e => show(e.message));
