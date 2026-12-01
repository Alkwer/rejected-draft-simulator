function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function field(labelText, { name, type = "text", value = "", ...attributes } = {}) {
  const label = element("label", labelText);
  const input = element("input");
  Object.assign(input, { name, type, value, ...attributes });
  label.append(input);
  return { label, input };
}

function button(text, type = "button") {
  const control = element("button", text, "mini-button");
  control.type = type;
  return control;
}

function parseList(value) {
  return value.split(",").map(part => part.trim()).filter(Boolean);
}

function choice(labelText, options) {
  const label = element("label", labelText);
  const select = element("select");
  for (const [value, text] of options) {
    const option = element("option", text);
    option.value = value;
    select.append(option);
  }
  label.append(select);
  return { label, select };
}

function loadoutEditor(index, remove) {
  const block = element("details", "", "disclosure");
  block.open = true;
  const title = element("summary", `Loadout ${index}`);
  const content = element("div", "", "tool-content");
  const grid = element("div", "", "compact-grid");
  const name = field("Loadout name", { name: "name", value: `Loadout ${index}`, maxLength: 80, required: true });
  name.input.addEventListener("input", () => { title.textContent = name.input.value.trim() || `Loadout ${index}`; });
  const route = field("Route fights in order", { name: "routeIds", maxLength: 808 });
  const boosted = field("Reward Booster sketches", { name: "boostedIds", maxLength: 202 });
  const erased = field("Precise Eraser sketches", { name: "erasedIds", maxLength: 808 });
  const guarantees = field("Additional redraw guarantees", { name: "guaranteedIds", maxLength: 1212 });
  grid.append(name.label, route.label, boosted.label, erased.label, guarantees.label);
  const options = element("details", "", "disclosure");
  const extras = element("div", "", "compact-grid");
  const sketch = field("Meditation sketch", { name: "meditationSketch", maxLength: 100 });
  const stats = field("Rolled meditation stats", { name: "meditationStats", maxLength: 505 });
  const zone = choice("Meditation zone", [["gold", "Gold"], ["teal", "Teal"], ["normal", "Normal"]]);
  const minimums = field("Rarity minimums", { name: "minimums", placeholder: "rough=3, framed=2", maxLength: 100 });
  extras.append(sketch.label, stats.label, zone.label, minimums.label);
  options.append(element("summary", "Meditation and rarity minimums"), extras);
  const removeButton = button("Remove loadout");
  removeButton.addEventListener("click", remove);
  const actions = element("div", "", "tool-actions");
  actions.append(removeButton);
  content.append(grid, options, actions);
  block.append(title, content);
  return { block, read() {
    const loadout = { name: name.input.value.trim(), routeIds: parseList(route.input.value),
      boostedIds: parseList(boosted.input.value), erasedIds: parseList(erased.input.value),
      guaranteedIds: parseList(guarantees.input.value) };
    if (sketch.input.value.trim() || stats.input.value.trim()) {
      loadout.meditation = { sketchId: sketch.input.value.trim(), stats: parseList(stats.input.value), zone: zone.select.value };
    }
    if (minimums.input.value.trim()) {
      loadout.minimums = Object.fromEntries(parseList(minimums.input.value).map(pair => {
        const [rarity, amount, extra] = pair.split("=").map(part => part.trim());
        if (!rarity || !/^\d+$/.test(amount ?? "") || extra != null) {
          options.open = true;
          minimums.input.focus();
          throw new Error("Enter rarity minimums as rough=3, framed=2.");
        }
        return [rarity, Number(amount)];
      }));
    }
    return loadout;
  } };
}

const percent = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const displayStat = {
  attack: "Attack", maxHp: "HP", armorPen: "Armor penetration", burnDamage: "Burn damage",
  bleedDamage: "Bleed damage", poisonDamage: "Poison damage",
};

function renderComparison(result, comparison) {
  const { rows, budget, targetName, attemptGoal } = comparison;
  const heading = element("h3", `Loadouts for ${targetName}`);
  const budgetLine = element("p", `${budget.fightTrials} trials per fight · ${budget.redrawTrials} draws per loadout · ${budget.maxSeconds} s fight limit`);
  const tableWrapper = element("div", "", "table-wrap");
  tableWrapper.tabIndex = 0;
  tableWrapper.setAttribute("role", "region");
  tableWrapper.setAttribute("aria-label", "Loadout comparison table");
  const table = element("table");
  const head = table.createTHead().insertRow();
  for (const label of ["Loadout", "Current board win", "Target on redraw", "Full set on redraw", `Attempts for ${percent(attemptGoal)}`]) {
    const cell = element("th", label);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  const explanations = element("ul");
  const sort = choice("Sort loadouts", [["input", "Entered order"], ["fight", "Current board win"],
    ["target", "Target on redraw"], ["full", "Full set on redraw"]]);
  const rowEntries = [];
  for (const { loadout, redraw, fight } of rows) {
    const row = body.insertRow();
    const rowHeader = element("th", loadout.name);
    rowHeader.scope = "row";
    row.append(rowHeader);
    row.insertCell().textContent = fight.status === "ok" ? percent(fight.winRate) : "Unavailable";
    row.insertCell().textContent = percent(redraw.targetChance);
    row.insertCell().textContent = percent(redraw.loadoutChance);
    row.insertCell().textContent = fight.attempts ?? "—";
    rowEntries.push({ row, fight: fight.winRate, target: redraw.targetChance, full: redraw.loadoutChance });
    const details = element("details");
    details.append(element("summary", loadout.name));
    if (fight.status === "ok") {
      details.append(element("p", `${fight.wins}/${fight.trials} wins · 95% interval ${percent(fight.lower)} to ${percent(fight.upper)}`));
      if (fight.cautiousAttempts != null && fight.cautiousAttempts !== fight.attempts) {
        details.append(element("p", `At the lower bound, allow ${fight.cautiousAttempts} attempts for ${percent(attemptGoal)}.`));
      }
      if (fight.steps.length) {
        details.append(element("p", "Target odds assume the route fights were won."));
      }
      if (fight.meditation) {
        details.append(element("p", `Fight odds assume the specified meditation roll. Saved cooldown ${fight.meditation.cooldownSeconds} s.`));
      }
      if (fight.sensitivity.length) {
        details.append(element("p", "Win chance change with one stat increased by 10%"));
        const statsList = element("ul");
        for (const stat of fight.sensitivity) {
          const change = (stat.gain * 100).toFixed(1);
          statsList.append(element("li", `${displayStat[stat.stat]} · ${stat.gain > 0 ? "+" : ""}${change} pp`));
        }
        details.append(statsList);
      }
    } else details.append(element("p", `Current board · ${fight.reason}`));
    if (redraw.status === "ok") details.append(element("p", `${redraw.acceptedDraws}/${redraw.draws} draws accepted the rarity minimums.`));
    else details.append(element("p", `Redraw · ${redraw.reason}`));
    const item = element("li");
    item.append(details);
    explanations.append(item);
  }
  sort.select.addEventListener("change", () => {
    const key = sort.select.value;
    const ordered = key === "input" ? rowEntries : [...rowEntries].sort((a, b) => (b[key] ?? -1) - (a[key] ?? -1));
    body.append(...ordered.map(entry => entry.row));
  });
  tableWrapper.append(table);
  const detailGroup = element("details", "", "disclosure");
  detailGroup.append(element("summary", "Fight samples and sensitivity"), explanations);
  const note = element("p", "Redraw odds count which sketches appear together after the rarity minimums. Fight odds use the current build.");
  const controls = element("div", "", "compact-grid");
  controls.append(sort.label);
  result.replaceChildren(heading, budgetLine, controls, tableWrapper, note, detailGroup);
}

function downloadCsv(csv) {
  const link = element("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "rejected-draft-loadouts.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

export function initWhatIf({ api, requestSettings }) {
  const root = document.querySelector("#whatIfContent");
  if (!root) return;
  const form = element("form", "", "tool-content");
  const introduction = element("p", "Compare the saved setup and up to five loadouts. Separate sketch IDs with commas and repeat an ID for multiple route fights.");
  const editors = element("div", "", "tool-content");
  const settings = element("div", "", "compact-grid");
  const candidates = field("Search single boosters and pairs", { name: "boosterCandidates", maxLength: 404 });
  const trials = field("Trials per fight", { name: "trials", type: "number", value: "100", min: "1", max: "512", required: true });
  const draws = field("Redraw trials per loadout", { name: "redrawTrials", type: "number", value: "500", min: "1", max: "2000", required: true });
  settings.append(trials.label, draws.label, candidates.label);
  const searchHint = element("p", "Enter up to four booster sketch IDs. The search uses the first loadout’s route and other tools.");
  const actions = element("div", "", "tool-actions");
  const compare = button("Compare loadouts", "submit");
  const add = button("Add loadout");
  const download = button("Download CSV");
  download.hidden = true;
  actions.append(compare, add, download);
  const status = element("p");
  status.setAttribute("role", "status");
  const result = element("div", "", "tool-content");
  const entries = [];
  let editorIndex = 0;
  let controller;
  let comparison;
  function clear() {
    controller?.abort();
    compare.disabled = false;
    result.replaceChildren();
    status.textContent = "";
    download.hidden = true;
    comparison = null;
  }
  function addEditor() {
    const editor = loadoutEditor(++editorIndex, () => {
      entries.splice(entries.indexOf(editor), 1);
      editor.block.remove();
      add.disabled = false;
      add.focus();
      clear();
    });
    entries.push(editor);
    editors.append(editor.block);
    add.disabled = entries.length === 5;
    return editor;
  }
  add.addEventListener("click", () => {
    clear();
    addEditor().block.querySelector("input").focus();
  });
  download.addEventListener("click", () => { if (comparison) downloadCsv(comparison.csv); });
  form.addEventListener("input", clear);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    clear();
    const saved = requestSettings();
    if (!saved.targetId) {
      status.textContent = "Load a full Steam save and choose a target first.";
      return;
    }
    controller = new AbortController();
    const { signal } = controller;
    const requestKey = JSON.stringify(saved);
    compare.disabled = true;
    status.textContent = "Comparing fight outcomes and redraws…";
    try {
      const loadouts = entries.map(entry => entry.read()).filter(loadout =>
        loadout.routeIds.length || loadout.boostedIds.length || loadout.erasedIds.length || loadout.guaranteedIds.length ||
        loadout.meditation || loadout.minimums);
      const { comparison: payload } = await api("/api/what-if", { method: "POST", signal, body: JSON.stringify({
        ...saved, loadouts, boosterCandidates: parseList(candidates.input.value),
        trials: trials.input.valueAsNumber, redrawTrials: draws.input.valueAsNumber,
      }) });
      if (signal.aborted) return;
      if (JSON.stringify(requestSettings()) !== requestKey) {
        status.textContent = "The save or target changed. Compare the current selection again.";
        return;
      }
      if (payload.status !== "ok") {
        status.textContent = payload.reason;
        return;
      }
      comparison = payload;
      renderComparison(result, payload);
      status.textContent = `${payload.rows.length} loadouts compared.`;
      download.hidden = false;
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) compare.disabled = false;
    }
  });
  addEditor();
  form.append(introduction, editors, settings, searchHint, actions, status);
  root.append(form, result);
  return clear;
}
