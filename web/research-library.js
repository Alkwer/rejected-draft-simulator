const el = id => document.getElementById(id);
function text(tag, value) { const node = document.createElement(tag); node.textContent = value; return node; }
const show = value => { el("message").textContent = value; };
const format = value => value == null ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value);
async function request(action = "", body) {
  const res = await fetch("/api/library" + action, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
function table(container, headers, rows, empty) {
  container.replaceChildren();
  if (!rows.length) { container.append(text("p", empty)); return; }
  const wrap = document.createElement("div"); wrap.className = "table-wrap"; wrap.tabIndex = 0;
  wrap.setAttribute("role","region"); wrap.setAttribute("aria-label",headers.join(", "));
  const t = document.createElement("table");
  const head = t.createTHead().insertRow();
  for (const h of headers) { const th = text("th", h); th.scope = "col"; head.append(th); }
  const body = t.createTBody();
  for (const row of rows) { const tr = body.insertRow(); for (const cell of row) tr.insertCell().textContent = format(cell); }
  wrap.append(t); container.append(wrap);
}
function progressTrend(snapshots) {
  const select = el("trendMetric"), selected = select.value;
  const keys = [...new Set(["Quintessence", ...snapshots.flatMap(s => Object.keys(s.metrics ?? {}))])];
  select.replaceChildren(...keys.map(k => new Option(k,k)));
  if (keys.includes(selected)) select.value = selected;
  function rows() {
    const value = s => select.value === "Quintessence" ? s.q : s.metrics?.[select.value];
    const timestamp = s => {
      const t = new Date(s.savedAt ?? s.importedAt).getTime();
      return Number.isFinite(t) ? t : Date.parse(s.importedAt);
    };
    const history = [...snapshots].filter(s => value(s) != null).sort((a,b) => timestamp(a)-timestamp(b));
    table(el("trend"),["Save time or import time","Snapshot",select.value],history.map(s => [
      new Date(timestamp(s)).toLocaleString(),s.name,value(s)]),"No values recorded for this metric.");
  }
  select.onchange = rows;
  rows();
}
async function refresh() {
  const data = await request();
  const snapshots = data.snapshots;
  progressTrend(snapshots);
  const previous = [el("left").value, el("right").value, el("associated").value];
  for (const [i,id] of ["left","right","associated"].entries()) {
    const select = el(id);
    select.replaceChildren(...(id === "associated" ? [new Option("No snapshot","")] : []),
      ...snapshots.map(s => new Option(s.name + " · " + s.id.slice(0,8),s.id)));
    select.value = [...select.options].some(o => o.value === previous[i]) ? previous[i]
      : (i === 0 ? snapshots[0] : i === 1 ? snapshots.at(-1) : null)?.id ?? "";
  }
  table(el("history"), ["Snapshot","Imported","Q","Redraw","Tags","Decision","Notes"],
    snapshots.map(s => [s.name, new Date(s.importedAt).toLocaleString(),s.q,s.redraw,s.tags,s.decision,s.note]), "Import a save to start a local progress history.");
  table(el("profiles"), ["Target / build / model","Patch / schema / horizon","Setup","Wins","Expected wins","Timing outliers","Additional fights¹","Result"],
    data.profiles.map(g => [g.targetId + " / " + g.build + " / " + g.model, [g.patch ?? "—",g.schema ?? "—",g.maxSeconds + " s"].join(" / "), g.setup, g.wins + "/" + g.count, g.expectedWins.toFixed(2), g.unusualDurations,
      g.additionalForTenPoints, g.review ? "Review observed win rate" : "Within sampling interval"]), "No comparable fight groups yet.");
  el("profiles").append(text("p",data.observations + " imported · " + data.ungrouped + " without comparable setup or timing."));
  if (data.profiles.length) el("profiles").append(text("p","¹ Approximate sample for ±10 percentage points at 95% confidence under independent, repeated conditions."));
  if (data.warnings.length) show(data.warnings.join(" "));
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
  const r = await request("/observations", { text: await el("observations").files[0].text(), snapshotId: el("associated").value });
  await refresh();
  show(r.created + " added · " + r.duplicates + " duplicates · " + r.issues.length + " rejected. " +
    r.issues.slice(0,10).map(i => (i.line ?? i.record ?? "?") + " · " + i.code).join(", "));
});
handle(el("compareForm"), async () => {
  const { comparison } = await request("/compare", { left: el("left").value, right: el("right").value, targetId: el("opponent").value.trim() || undefined });
  table(el("comparison"), ["Section","Field","Earlier","Later"], comparison.changes.map(c => [c.section,c.key,c.before,c.after]), "The tracked fields are identical.");
  if (comparison.results) {
    const odds = comparison.results.map(r => (100*r.winRate).toFixed(1) + "%").join(" → ");
    const [before, after] = comparison.results;
    for (const warning of new Set(comparison.results.flatMap(r => (r.warnings ?? []).map(w => w.message)))) el("comparison").append(text("p",warning));
    const direction = after.interval.lower > before.interval.upper ? "The later snapshot has stronger evidence."
      : before.interval.lower > after.interval.upper ? "The earlier snapshot has stronger evidence." : "The 95% win-rate intervals overlap.";
    el("comparison").prepend(text("p", direction));
    el("comparison").prepend(text("p",comparison.targetId + " · " + odds + " · " + comparison.results[0].trials + " trials per snapshot · model " + comparison.model));
  }
  show("Comparison complete.");
});
el("refresh").onclick = () => refresh().catch(e => show(e.message));
await refresh().catch(e => show(e.message));
