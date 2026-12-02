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

async function request(action = "", body, signal) {
  const res = await fetch("/api/library" + action, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
function table(container, headers, rows, empty) {
  container.replaceChildren();
  if (!rows.length) { container.append(text("p", empty)); return; }
  const wrap = document.createElement("div"); wrap.className = "table-wrap library-data"; wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", { history: "Progress history", trend: "Progress over time",
    profiles: "Observation profiles", comparison: "Snapshot changes" }[container.id]);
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
function progressTrend(snapshots) {
  const select = el("trendMetric"), selected = select.value;
  const keys = [...new Set(["Quintessence", ...snapshots.flatMap(s => Object.keys(s.metrics ?? {}))])];
  select.replaceChildren(...keys.map(k => new Option(k,k)));
  if (keys.includes(selected)) select.value = selected;
  function rows() {
    const value = s => select.value === "Quintessence" ? s.q : s.metrics?.[select.value];
    const history = snapshots.filter(s => value(s) != null);
    table(el("trend"),["Save time or import time","Snapshot",select.value],history.map(s => [
      snapshotDate(s),s.name,value(s)]),"No values recorded for this metric.");
  }
  select.onchange = rows;
  rows();
}
async function refresh() {
  const data = await request();
  snapshots = data.snapshots;
  progressTrend(snapshots);
  const previous = [el("left").value, el("right").value, el("associated").value];
  for (const [i,id] of ["left","right","associated"].entries()) {
    const select = el(id);
    select.replaceChildren(...(id === "associated" ? [new Option("No snapshot","")] : []),
      ...snapshots.map(s => new Option(s.name + " · " + snapshotDate(s) + " · " + s.id.slice(0,8),s.id)));
    select.value = manuallySelected.has(id) && [...select.options].some(o => o.value === previous[i]) ? previous[i]
      : (i === 0 ? snapshots[0] : i === 1 ? snapshots.at(-1) : null)?.id ?? "";
  }
  showSnapshotDates();
  if (previous[0] !== el("left").value || previous[1] !== el("right").value) invalidateComparison();
  void refreshTargets();
  table(el("history"), ["Snapshot","Quintessence","Redraw","Save time or import time","Tags","Decision","Notes"],
    snapshots.map(s => [s.name,s.q,s.redraw,snapshotDate(s),s.tags,s.decision,s.note]), "Import a save to start a local progress history.");
  table(el("profiles"), ["Target","Wins","Result","Expected wins","Details"],
    data.profiles.map(g => [g.targetId, g.wins + "/" + g.count, g.review ? "Review observed win rate" : "Within sampling interval",
      g.expectedWins.toFixed(2), profileDetails(g)]),
    "No comparable fight groups yet.");
  el("profiles").append(text("p",data.observations + " imported · " + data.ungrouped + " without comparable setup or timing."));
  if (data.profiles.length) el("profiles").append(text("p","¹ Approximate sample for ±10 percentage points at 95% confidence under independent, repeated conditions."));
  el("libraryWarnings").textContent = data.warnings.join(" ");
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
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not load targets.");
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
    const button = form.querySelector("button");
    button.disabled = true;
    try { await operation(); } catch (e) { show(e.message); } finally { button.disabled = false; }
  });
}
handle(el("snapshotForm"), async () => {
  let added = 0, duplicates = 0;
  const errors = [];
  for (const file of el("files").files) {
    try {
      const prefix = el("label").value.trim();
      const name = prefix && el("files").files.length > 1 ? prefix + " · " + file.name : prefix || file.name;
      const result = await request("/snapshots", { name, tags: el("tags").value, decision: el("decision").value,
        note: el("note").value, saveText: await file.text() });
      if (result.created) added++; else duplicates++;
    } catch (e) { errors.push(file.name + " · " + e.message); }
  }
  await refresh();
  show(added + " saved · " + duplicates + " already in library. " + errors.join(" "));
});
handle(el("observationForm"), async () => {
  const file = el("observations").files[0];
  const r = await request("/observations", { text: await file.text(), filename: file.name, snapshotId: el("associated").value });
  await refresh();
  show(r.created + " added · " + r.duplicates + " duplicates · " + r.issues.length + " rejected. " +
    r.issues.slice(0,10).map(i => (i.line ? "Line " + i.line : "Record " + i.record) + " · " + i.code.replaceAll("_", " ")
      + (i.differences ? " (" + i.differences.join(", ") + ")" : "")).join(", "));
});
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
  }
  comparisonStatus("Comparison complete.");
});
el("refresh").onclick = () => refresh().catch(e => show(e.message));
await refresh().catch(e => show(e.message));
