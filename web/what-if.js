import { validRedrawMinimums } from "./redraw-minimums.js";
import { createPicker, sketchChoices, statChoices } from "./sketch-picker.js";
import { statLabel } from "./stat-format.js";

const PRESET_STORAGE_KEY = "rejectedDraftSimulator.whatIfPresets.v1";
const MAX_SAVED_PRESETS = 20;
const MAX_EDITORS = 5;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

let hintCounter = 0;

function field(labelText, { name, type = "text", value = "", hint = "", ...attributes } = {}) {
  const label = element("label", labelText);
  const input = element("input");
  Object.assign(input, { name, type, value, ...attributes });
  label.append(input);
  if (!hint) return { root: label, label, input };
  const wrapper = element("div", "", "field");
  const hintId = `whatIfHint-${++hintCounter}`;
  const note = element("small", hint, "field-hint");
  note.id = hintId;
  input.setAttribute("aria-describedby", hintId);
  wrapper.append(label, note);
  return { root: wrapper, label, input };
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

function loadoutEditor(index, initial, catalog, remove, save) {
  const block = element("details");
  block.open = true;
  const defaultName = `Loadout ${index}`;
  const title = element("summary", initial?.name ?? defaultName);
  const content = element("div", "", "tool-content");
  const grid = element("div", "", "compact-grid");
  const name = field("Loadout name", { name: "name", value: initial?.name ?? defaultName, maxLength: 80, required: true });
  name.input.addEventListener("input", () => { title.textContent = name.input.value.trim() || defaultName; });
  const picker = options => createPicker({ getChoices: catalog.sketches, ...options });
  const route = picker({ label: "Route fights in order", limit: 8, ordered: true, ids: initial?.routeIds, getSuggested: catalog.board });
  const boosted = picker({ label: "Reward Booster sketches", limit: 2, ids: initial?.boostedIds });
  const erased = picker({ label: "Precise Eraser sketches", limit: 8, ids: initial?.erasedIds });
  const guarantees = picker({ label: "Additional redraw guarantees", limit: 12, ids: initial?.guaranteedIds });
  grid.append(name.label, route.root, boosted.root);
  const options = element("details");
  const extras = element("div", "", "compact-grid");
  const sketch = picker({ label: "Meditation sketch", limit: 1, ids: initial?.meditation ? [initial.meditation.sketchId] : [] });
  const stats = picker({ label: "Rolled meditation stats", noun: "stat", limit: 5, ids: initial?.meditation?.stats,
    getChoices: () => statChoices(catalog.meditationStats(sketch.ids[0])) });
  // Each sketch offers its own stats, so a new sketch drops the ones it cannot roll.
  sketch.root.addEventListener("input", () => {
    const offered = catalog.meditationStats(sketch.ids[0]);
    if (stats.ids.some(stat => !offered.includes(stat))) stats.ids = stats.ids.filter(stat => offered.includes(stat));
  });
  const zone = choice("Meditation zone", [["gold", "Gold"], ["teal", "Teal"], ["normal", "Normal"]]);
  zone.select.value = initial?.meditation?.zone ?? "gold";
  const minimums = field("Rarity minimums", {
    name: "minimums",
    placeholder: "scrap=1, rough=3",
    maxLength: 100,
    hint: "Comma-separated rarity=count pairs (scrap, rough, framed, opus, masterpiece).",
    value: Object.entries(initial?.minimums ?? {}).map(([rarity, amount]) => `${rarity}=${amount}`).join(", "),
  });
  extras.append(erased.root, guarantees.root, sketch.root, stats.root, zone.label, minimums.root);
  options.append(element("summary", "Erasers, guarantees, meditation and minimums"), extras);
  options.open = Boolean(initial?.erasedIds.length || initial?.guaranteedIds.length || initial?.meditation || initial?.minimums);
  const removeButton = button("Remove loadout");
  removeButton.className = "text-button";
  removeButton.addEventListener("click", remove);
  const saveButton = button("Save preset");
  saveButton.className = "text-button";
  saveButton.addEventListener("click", () => { if (name.input.reportValidity()) save(read); });
  const actions = element("div", "", "tool-actions");
  actions.append(saveButton, removeButton);
  content.append(grid, options, actions);
  block.append(title, content);
  function read() {
    const loadout = { name: name.input.value.trim(), routeIds: route.read(), boostedIds: boosted.read(),
      erasedIds: erased.read(), guaranteedIds: guarantees.read() };
    const [sketchId = ""] = sketch.read();
    const rolled = stats.read();
    if (sketchId || rolled.length) loadout.meditation = { sketchId, stats: rolled, zone: zone.select.value };
    if (minimums.input.value.trim()) {
      loadout.minimums = Object.fromEntries(parseList(minimums.input.value).map(pair => {
        const [rarity, amount, extra] = pair.split("=").map(part => part.trim());
        if (!rarity || !/^\d+$/.test(amount ?? "") || extra != null) {
          options.open = true;
          minimums.input.focus();
          throw new Error("Enter rarity minimums as scrap=1, rough=3.");
        }
        return [rarity, Number(amount)];
      }));
      if (!validRedrawMinimums(loadout.minimums)) {
        options.open = true;
        minimums.input.focus();
        throw new Error("Use Scrap, Rough, Framed, Opus or Masterpiece minimums from 0 to 100.");
      }
    }
    return loadout;
  }
  const pickers = [route, boosted, erased, guarantees, sketch, stats];
  return { block, read, refresh: () => pickers.forEach(entry => entry.refresh()), focus: () => name.input.focus() };
}

function validPreset(loadout) {
  const ids = (value, limit) => Array.isArray(value) && value.length <= limit &&
    value.every(id => typeof id === "string" && id.trim().length > 0 && id.length <= 100);
  if (!loadout || typeof loadout.name !== "string" || !loadout.name.trim() || loadout.name.length > 80) return false;
  if (!ids(loadout.routeIds, 8) || !ids(loadout.boostedIds, 2) ||
      !ids(loadout.erasedIds, 8) || !ids(loadout.guaranteedIds, 12)) return false;
  if (!validRedrawMinimums(loadout.minimums)) return false;
  return !loadout.meditation || ids([loadout.meditation.sketchId], 1) && loadout.meditation.stats?.length &&
    ids(loadout.meditation.stats, 5) &&
    ["gold", "teal", "normal"].includes(loadout.meditation.zone);
}

function readPresets(storage) {
  try {
    const stored = JSON.parse(storage.getItem(PRESET_STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter(validPreset).slice(0, MAX_SAVED_PRESETS) : [];
  } catch {
    return [];
  }
}

const percent = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const displayStat = {
  attack: "Attack", maxHp: "HP", armorPen: "Armor penetration", burnDamage: "Burn damage",
  bleedChance: "Bleed chance", poisonChance: "Poison chance",
};
const points = value => `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}`;

/** The change, its range and a warning when the sample cannot tell the change from luck. */
export function formatSensitivity({ stat, gain, lower, upper }) {
  const unclear = lower <= 0 && upper >= 0 ? " · no clear change at this sample" : "";
  return `${displayStat[stat]} · ${points(gain)} pp (${points(lower)} to ${points(upper)})${unclear}`;
}

function renderComparison(result, comparison, useLoadout, sketchName) {
  const { rows, budget, targetName, attemptGoal, search } = comparison;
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
    const payout = fight.payoutForecast;
    row.insertCell().textContent = fight.status === "ok" ? percent(fight.winRate)
      : payout ? [payout.winRateLower, payout.winRateUpper].map(percent).join(" to ") : "Unavailable";
    row.insertCell().textContent = percent(redraw.targetChance);
    row.insertCell().textContent = percent(redraw.loadoutChance);
    row.insertCell().textContent = fight.attempts ?? "—";
    // A payout range sorts by its lower bound rather than below every measured loss.
    rowEntries.push({ row, fight: fight.winRate ?? payout?.winRateLower, target: redraw.targetChance, full: redraw.loadoutChance });
    const details = element("details");
    details.append(element("summary", loadout.name));
    for (const [label, ids] of [["Booster", loadout.boostedIds], ["Eraser", loadout.erasedIds], ["Guarantees", loadout.guaranteedIds]]) {
      if (ids.length) details.append(element("p", `${label} · ${ids.map(sketchName).join(", ")}`));
    }
    if (payout) {
      details.append(element("p", "Target odds assume route victories and include the chance that the payout leaves the target available."));
      if (!payout.complete) details.append(element("p", percent(payout.unexaminedProbability) + " of payout outcomes exceeded the search budget."));
      const outcomes = element("ul");
      for (const branch of payout.branches) {
        const credits = branch.credits.map(value => value ?? "—").join(" → ");
        const creditLabel = credits === "1" ? "victory credit" : "victory credits";
        const outcome = branch.available ? percent(branch.winRate) + " target win chance" : "target unreachable after route";
        outcomes.append(element("li", credits + " " + creditLabel + " · " + percent(branch.probability) + " of payouts · " + outcome));
      }
      details.append(outcomes);
    } else if (fight.status === "ok") {
      details.append(element("p", `${fight.wins}/${fight.trials} wins · 95% interval ${percent(fight.lower)} to ${percent(fight.upper)}`));
      if (fight.cautiousAttempts != null && fight.cautiousAttempts !== fight.attempts) {
        details.append(element("p", `At the lower bound, allow ${fight.cautiousAttempts} attempts for ${percent(attemptGoal)}.`));
      }
      if (fight.steps.length) {
        details.append(element("p", "Target odds assume the route fights were won."));
      }
    } else details.append(element("p", `Current board · ${fight.reason}`));
    if (fight.status === "ok" || payout) {
      if (fight.meditation) {
        details.append(element("p", `Meditation · ${sketchName(fight.meditation.sketchId)} · ${fight.meditation.stats.map(statLabel).join(", ")} · ${fight.meditation.cooldownSeconds} s cooldown`));
      }
      if (fight.sensitivity.length) {
        details.append(element("p", "Win chance change with one stat increased by 10%, with its 95% range"));
        const statsList = element("ul");
        for (const stat of fight.sensitivity) {
          statsList.append(element("li", formatSensitivity(stat)));
        }
        details.append(statsList);
      }
    }
    const minimums = Object.entries(redraw.minimums ?? loadout.minimums ?? {}).filter(([, value]) => value > 0);
    if (minimums.length) details.append(element("p", "Rarity minimums · " + minimums.map(([rarity, value]) => rarity + "=" + value).join(", ")));
    if (redraw.status === "ok") details.append(element("p", `${redraw.acceptedDraws}/${redraw.draws} draws accepted the rarity minimums.`));
    else details.append(element("p", `Redraw · ${redraw.reason}`));
    if (loadout.name !== "Saved setup") {
      const use = button("Copy to editor");
      use.addEventListener("click", () => useLoadout(loadout));
      details.append(use);
    }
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
  const detailGroup = element("details");
  detailGroup.append(element("summary", "Fight samples and sensitivity"), explanations);
  const note = element("p", "Redraw odds count which sketches appear together after the rarity minimums. Fight odds use the current build.");
  const controls = element("div", "", "compact-grid");
  controls.append(sort.label);
  result.replaceChildren(heading, budgetLine);
  if (search) {
    const text = `Checked ${search.checked} of ${search.candidates} combinations · ${search.compared} compared · ${search.rejected.length} rejected.`
      + (search.truncated ? ` Search stopped at the ${search.branchLimit}-combination budget.` : "");
    const summary = element("p", text);
    summary.id = "whatIfSearchSummary";
    result.append(summary);
    if (search.rejected.length) {
      const failed = element("details");
      const list = element("ul");
      list.append(...search.rejected.map(({ name, reason }) => element("li", `${name} · ${reason}`)));
      failed.append(element("summary", "Rejected combinations"), list);
      result.append(failed);
    }
  }
  result.append(controls, tableWrapper, note, detailGroup);
}

function downloadCsv(csv) {
  const link = element("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "rejected-draft-loadouts.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// The dashboard passes its storage wrapper, which keeps presets for the session when browser storage is blocked.
export function initWhatIf({ api, requestSettings, getSketches, storage = window.localStorage }) {
  const root = document.querySelector("#whatIfContent");
  if (!root) return;
  const sketchName = id => getSketches().all.find(sketch => sketch.id === id)?.name ?? id;
  const catalog = {
    sketches: () => sketchChoices(getSketches()),
    // A route runs on the current board. Offer the whole catalog only while no board is loaded.
    board: () => {
      const choices = sketchChoices(getSketches());
      const onBoard = choices.filter(choice => choice.onBoard);
      return onBoard.length ? onBoard.map(({ id, name }) => ({ id, name })) : choices;
    },
    meditationStats: id => {
      const { all } = getSketches();
      return all.find(sketch => sketch.id === id)?.meditationStats
        ?? [...new Set(all.flatMap(sketch => sketch.meditationStats ?? []))].sort();
    },
  };
  const form = element("form", "", "tool-content");
  const introduction = element("p", "Compare the saved setup and up to five loadouts. Pick a route fight again to repeat it.");
  const presetActions = element("div", "", "tool-actions");
  const presetsField = choice("Saved loadout presets", []);
  const loadPreset = button("Load preset");
  const deletePreset = button("Delete preset");
  presetsField.select.id = "whatIfPresetSelect";
  loadPreset.id = "whatIfLoadPreset";
  deletePreset.id = "whatIfDeletePreset";
  presetActions.append(presetsField.label, loadPreset, deletePreset);
  const editors = element("div", "", "tool-content");
  const settings = element("div", "", "compact-grid");
  const trials = field("Trials per fight", { name: "trials", type: "number", value: "100", min: "1", max: "512", required: true });
  const draws = field("Redraw trials per loadout", { name: "redrawTrials", type: "number", value: "500", min: "1", max: "2000", required: true });
  settings.append(trials.label, draws.label);
  // The default sample suits most comparisons. An invalid entry opens the section, so the browser can point at it.
  const sampling = element("details");
  sampling.id = "whatIfSampling";
  sampling.append(element("summary", "Sample size"), settings);
  sampling.addEventListener("invalid", () => { sampling.open = true; }, true);
  const toolSearch = element("details");
  toolSearch.id = "whatIfToolSearch";
  const searchContent = element("div", "", "tool-content");
  const searchFields = element("div", "", "compact-grid");
  const searchPickers = [
    ["Booster candidates", "whatIfBoosterCandidates"],
    ["Eraser candidates", "whatIfEraserCandidates"],
    ["Guarantee candidates", "whatIfGuaranteeCandidates"],
    ["Meditation candidates", "whatIfMeditationCandidates"],
  ].map(([label, id]) => createPicker({ label, id, limit: 4, getChoices: catalog.sketches }));
  searchFields.append(...searchPickers.map(({ root: fieldRoot }) => fieldRoot));
  const searchHint = element("p", "Pick up to four sketches per tool. Each combination uses the first loadout’s route. Meditation candidates need a guaranteed Gold roll.");
  searchContent.append(searchFields, searchHint);
  toolSearch.append(element("summary", "Search tool combinations"), searchContent);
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
  let presets = readPresets(storage);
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
  function refreshPresetActions() {
    const chosen = presetsField.select.value;
    const placeholder = element("option", "Choose a preset");
    placeholder.value = "";
    presetsField.select.replaceChildren(placeholder, ...presets.map(({ name }) => {
      const option = element("option", name);
      option.value = name;
      return option;
    }));
    presetsField.select.value = presets.some(({ name }) => name === chosen) ? chosen : "";
    presetActions.hidden = presets.length === 0;
    loadPreset.disabled = !presetsField.select.value || entries.length >= MAX_EDITORS;
    deletePreset.disabled = !presetsField.select.value;
  }
  function storePresets(next) {
    storage.setItem(PRESET_STORAGE_KEY, JSON.stringify(next));
    presets = next;
    refreshPresetActions();
  }
  function savePreset(read) {
    try {
      const loadout = read();
      if (!validPreset(loadout)) throw new Error("Enter a name and a complete loadout before saving a preset.");
      const sameName = preset => preset.name.toLowerCase() === loadout.name.toLowerCase();
      const existing = presets.some(sameName);
      if (!existing && presets.length >= MAX_SAVED_PRESETS) throw new Error(`Delete a preset before saving another. The limit is ${MAX_SAVED_PRESETS}.`);
      storePresets([loadout, ...presets.filter(preset => !sameName(preset))]);
      presetsField.select.value = loadout.name;
      refreshPresetActions();
      status.textContent = `${existing ? "Updated" : "Saved"} preset ${loadout.name}.`;
    } catch (error) {
      status.textContent = error.message;
    }
  }
  function addEditor(initial) {
    const editor = loadoutEditor(++editorIndex, initial, catalog, () => {
      entries.splice(entries.indexOf(editor), 1);
      editor.block.remove();
      add.disabled = false;
      refreshPresetActions();
      add.focus();
      clear();
    }, savePreset);
    entries.push(editor);
    editors.append(editor.block);
    add.disabled = entries.length >= MAX_EDITORS;
    refreshPresetActions();
    return editor;
  }
  function useLoadout(loadout) {
    if (entries.length >= MAX_EDITORS) {
      status.textContent = "Remove a loadout before adding another.";
      return;
    }
    clear();
    addEditor(loadout).focus();
  }
  add.addEventListener("click", () => useLoadout());
  presetsField.select.addEventListener("change", refreshPresetActions);
  loadPreset.addEventListener("click", () => {
    const selected = presets.find(({ name }) => name === presetsField.select.value);
    if (!selected) return;
    useLoadout(selected);
    status.textContent = `Loaded preset ${selected.name}.`;
  });
  deletePreset.addEventListener("click", () => {
    const selected = presetsField.select.value;
    if (!selected) return;
    try {
      storePresets(presets.filter(({ name }) => name !== selected));
      status.textContent = `Deleted preset ${selected}.`;
    } catch (error) {
      status.textContent = error.message;
    }
  });
  download.addEventListener("click", () => { if (comparison) downloadCsv(comparison.csv); });
  form.addEventListener("input", event => { if (event.target !== presetsField.select) clear(); });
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
      const [boosterCandidates, eraserIds, guaranteeIds, meditationIds] = searchPickers.map(entry => entry.read());
      const { comparison: payload } = await api("/api/what-if", { method: "POST", signal, body: JSON.stringify({
        ...saved, loadouts, boosterCandidates, toolSearch: { eraserIds, guaranteeIds, meditationIds },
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
      renderComparison(result, payload, useLoadout, sketchName);
      status.textContent = `${payload.rows.length} loadouts compared.`;
      download.hidden = false;
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) compare.disabled = false;
    }
  });
  addEditor();
  form.append(introduction, presetActions, editors, actions, sampling, toolSearch, status);
  root.append(form, result);
  // Editors are built before the catalog arrives, so names are filled in when the tool opens.
  root.closest("details")?.addEventListener("toggle", () => [...entries, ...searchPickers].forEach(entry => entry.refresh()));
  return clear;
}
