import { readJsonResponse } from "./http-json.js";

const byId = (id) => document.getElementById(id);
const dashboardFrame = window.frameElement?.id === "steamFightLogFrame" ? window.frameElement : null;
const endpoint = "/api/steam-fights";
const outcomeLabels = { win: "Victory", loss: "Defeat", timeout: "Still fighting" };
const rangeLabels = { below: "Shorter than forecast range", within: "Within forecast range",
  above: "Longer than forecast range", indeterminate: "Time limit prevents comparison" };
const watchMessages = {
  waiting: "Waiting for Steam to save this fight’s result. You can switch back to the game.",
  settings: "Unlock the Combat Log and enable in-game Victory and Defeat notifications in Steam. Save a new pre-fight state or enter this result manually.",
  unavailable: "Waiting for the original Steam slot and its notification history to become available.",
  "missing-timing": "Steam saved the result without a combat start time. Enter this result manually.",
  "history-gap": "Steam’s saved notifications may be missing an earlier fight. Enter this result manually or capture a new pre-fight state.",
  "setup-changed": "The combat setup, Battle Speedup or game version changed before the fight. Save a new pre-fight state or enter this result manually.",
  "setup-unverified": "The original Steam save could not be checked. Enter this result manually.",
  superseded: "A newer forecast for this opponent and slot was saved before a result was found.",
};
const activeWatchStatuses = new Set(["waiting", "unavailable"]);
const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const timeNumbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const percentages = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });
const seconds = (value) => `${timeNumbers.format(value)} s`;
const quantile = (value, censored) => `${censored ? "≥ " : ""}${seconds(value)}`;
let current = null;
let captureId = null;
let targetsReady = false;
let resultEdited = false;
let working = false;
let selectionVersion = 0;
let watchTimer;

function status(id, message, error = false) {
  const el = byId(id);
  el.textContent = message;
  el.dataset.error = String(error);
}

async function api(url, method = "GET", body) {
  const response = await fetch(url, {
    method, cache: "no-store",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await readJsonResponse(response, "Request failed.");
  if (!payload.ok) throw Object.assign(new Error(payload.error ?? "Request failed."), { status: response.status });
  return payload;
}

function busy(active) {
  working = active;
  byId("captureFields").disabled = active || !targetsReady;
  byId("fightPicker").disabled = active;
  byId("resultFields").disabled = active || !current;
  byId("retryForecast").disabled = active;
}

function sourceLabel(source) {
  return source === "export" ? "Imported save" : source;
}

function pickerOption(fight) {
  const outcome = fight.outcome ?? fight.observation?.outcome;
  const state = fight.pending ? "Forecast pending" : outcome ? outcomeLabels[outcome] : "Awaiting result";
  const target = fight.target ?? fight.forecast.target;
  const option = new Option(`${dateTime.format(new Date(fight.capturedAt))} · ${target.name} · ${state}`, fight.id);
  if (fight.pending) option.dataset.pending = "true";
  return option;
}

function updateWatch(fight, monitorStatus) {
  const observation = fight.observation;
  let message;
  if (observation?.source === "steam-notification") {
    const start = dateTime.format(new Date(observation.startedAt));
    message = `Read from Steam · fight started ${start}. Duration is measured to the result notification and may differ slightly from the Combat Log.`;
  } else if (observation) message = "Result entered manually.";
  else if (monitorStatus != null) message = watchMessages[monitorStatus] ?? watchMessages.waiting;
  else message = "Enter this result manually. Automatic results require a new local Steam slot capture for a supported opponent.";
  if (byId("watchStatus").textContent !== message) status("watchStatus", message);
  scheduleObservation();
}

function showFight(fight, monitorStatus, preserveDraft = false) {
  const observationChanged = fight.observation && (current?.id !== fight.id || current.revision !== fight.revision);
  const { forecast, observation } = fight;
  const { duration, probabilities, assumptions, enemy } = forecast;
  const warnings = forecast.warnings ?? [];
  if (current?.id !== fight.id) byId("manualResult").open = monitorStatus == null && !fight.observation;
  current = { ...fight, monitorStatus };
  const picker = byId("fightPicker");
  picker.querySelector('option[value=""]')?.remove();
  const option = pickerOption(fight);
  const previous = [...picker.options].find((item) => item.value === fight.id);
  if (previous) previous.replaceWith(option);
  else picker.prepend(option);
  picker.value = fight.id;
  byId("retryForecast").hidden = true;
  if (dashboardFrame) {
    dashboardFrame.dispatchEvent(new CustomEvent("fight-log-selection", { detail: fight.id }));
  } else {
    const url = new URL(location.href);
    url.searchParams.set("fight", fight.id);
    history.replaceState(null, "", url);
  }

  byId("emptyFights").hidden = true;
  byId("fightPickerLabel").hidden = false;
  byId("fightDetail").hidden = false;
  byId("fightTitle").textContent = forecast.target.name;
  byId("resultState").textContent = observation ? "Result recorded" : "Awaiting result";
  byId("captureInfo").textContent = `${sourceLabel(fight.source)} · ${dateTime.format(new Date(fight.capturedAt))}`;
  const forecastWarnings = byId("forecastWarnings");
  forecastWarnings.replaceChildren(...warnings.map(({ message }) => {
    const item = document.createElement("li");
    item.textContent = message;
    return item;
  }));
  forecastWarnings.hidden = forecastWarnings.childElementCount === 0;
  byId("forecastOdds").textContent = `Victory ${percentages.format(probabilities.win)} · Defeat ${percentages.format(probabilities.loss)} · At limit ${percentages.format(probabilities.timeout)}`;
  byId("forecastMedian").textContent = `${quantile(duration.medianSeconds, duration.medianCensored)} median`;
  byId("forecastRange").textContent = `${quantile(duration.p10Seconds, duration.p10Censored)} – ${quantile(duration.p90Seconds, duration.p90Censored)}`;
  byId("forecastInfo").textContent = `${forecast.dataMetadata?.buildId ? `Steam build ${forecast.dataMetadata.buildId} · ` : ""}${numbers.format(forecast.trials)} simulated fights · ${seconds(forecast.maxSeconds)} limit · ${numbers.format(enemy.maxHp)} enemy HP${enemy.isPreciseErased ? " after Precise Eraser" : ""}.`;
  byId("actualOutcome").textContent = "—";
  byId("actualTime").textContent = "—";
  byId("actualRange").textContent = "—";
  if (observation) {
    const { outcome, elapsedSeconds, outcomeProbability, medianDeltaSeconds, rangeStatus } = observation;
    const probability = outcomeProbability === null ? "outside comparable window" : `${percentages.format(outcomeProbability)} of trials`;
    byId("actualOutcome").textContent = `${outcomeLabels[outcome]} · ${probability}`;
    const delta = medianDeltaSeconds === null ? "" : medianDeltaSeconds === 0 ? " · matches median"
      : ` · ${seconds(Math.abs(medianDeltaSeconds))} ${medianDeltaSeconds > 0 ? "longer" : "shorter"} than median`;
    const prefix = outcome === "timeout" ? "≥ " : observation.source === "steam-notification" ? "≈ " : "";
    byId("actualTime").textContent = `${prefix}${seconds(elapsedSeconds)}${delta}`;
    byId("actualRange").textContent = rangeLabels[rangeStatus];
  }
  const baseSpeed = assumptions.combatSpeedMultiplier;
  const boost = assumptions.battleSpeedup;
  const speedLabel = boost
    ? `${numbers.format(baseSpeed * boost.multiplier)}× for ${seconds(boost.remainingSeconds)}, then ${numbers.format(baseSpeed)}×`
    : `${numbers.format(baseSpeed)}×`;
  const fields = [
    ["Game patch", fight.gameVersion ?? "Unknown"],
    ["Save schema", forecast.saveVersion ?? "Unknown"],
    ["Simulator model", forecast.modelVersion ?? "Not recorded"],
    ["Catalog patch / build", [forecast.dataMetadata?.gameVersion, forecast.dataMetadata?.buildId].filter(Boolean).join(" / ") || "Unknown"],
    ["Player HP", numbers.format(forecast.player.maxHp)],
    ["Player attack", numbers.format(forecast.player.attack)],
    ["Combat speed", speedLabel],
    ["Universe", assumptions.steam.universeId],
  ];
  if (Number.isFinite(fight.gameSavedAt) && Number.isFinite(new Date(fight.gameSavedAt).getTime())) {
    fields.unshift(["Game saved at", dateTime.format(new Date(fight.gameSavedAt))]);
  }
  byId("snapshotStats").replaceChildren(...fields.flatMap(([key, value]) => {
    const term = document.createElement("dt");
    const definition = document.createElement("dd");
    term.textContent = key;
    definition.textContent = value;
    return [term, definition];
  }));
  byId("downloadSave").href = `${endpoint}/${encodeURIComponent(fight.id)}/save`;
  if (!preserveDraft) {
    byId("resultOutcome").value = observation?.outcome ?? "";
    byId("resultElapsed").value = observation?.elapsedSeconds ?? "";
    resultEdited = false;
  }
  byId("recordResult").textContent = observation ? "Update result" : "Save result";
  updateWatch(fight, monitorStatus);
  if (observationChanged && byId("archiveComparison").open) loadComparisons();
}

let comparisonRequest = 0;
async function loadComparisons() {
  const request = ++comparisonRequest;
  const container = byId("comparisonGroups");
  container.replaceChildren();
  status("comparisonStatus", "Loading comparisons…");
  try {
    const { groups, excluded } = await api(`${endpoint}/comparisons`);
    if (request !== comparisonRequest) return;
    const messages = [];
    if (!groups.length) messages.push("Record a comparable Steam result to see its group.");
    if (excluded) messages.push(`${excluded} recorded result(s) excluded due to missing version information or an early cutoff.`);
    status("comparisonStatus", messages.join(" "));
    for (const group of groups) {
      const section = document.createElement("section");
      const heading = document.createElement("h3");
      heading.textContent = `${group.target.name} · ${group.fights} ${group.fights === 1 ? "fight" : "fights"}`;
      const details = document.createElement("p");
      details.textContent = `${group.universe} · ${seconds(group.maxSeconds)} limit · ${group.gameVersion} · build ${group.build} · model ${group.modelVersion}`;
      const link = document.createElement("a");
      link.href = `?fight=${encodeURIComponent(group.exampleId)}`;
      link.textContent = "View this setup";
      if (dashboardFrame) link.addEventListener("click", async (event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        await selectFight(group.exampleId);
        byId("fightPicker").focus();
      });
      const table = document.createElement("table");
      table.className = "log-table";
      table.setAttribute("aria-label", `Observed and expected outcomes for ${group.target.name}`);
      const header = table.createTHead().insertRow();
      for (const title of ["Outcome at limit", "Observed", "Expected"]) {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = title;
        header.append(cell);
      }
      const body = table.createTBody();
      for (const [outcome, label] of Object.entries(outcomeLabels)) {
        const row = body.insertRow();
        const name = document.createElement("th");
        name.scope = "row";
        name.textContent = label;
        row.append(name);
        for (const count of [group.observed[outcome], group.expected[outcome]]) {
          row.insertCell().textContent = `${numbers.format(count)} (${percentages.format(count / group.fights)})`;
        }
      }
      const timing = document.createElement("p");
      const range = group.durationRange;
      const comparable = range.within + range.below + range.above;
      const coverage = comparable
        ? `${range.within} of ${comparable} comparable durations (${percentages.format(range.within / comparable)}) within the forecast p10–p90 range.`
        : "No durations could be compared with the forecast p10–p90 range.";
      timing.textContent = `${coverage} ${range.below} shorter, ${range.above} longer, ${range.indeterminate} indeterminate at cutoff. Timing sources: ${group.timingSources.steamNotification} Steam, ${group.timingSources.manual} manual.`;
      section.append(heading, details, table, timing, link);
      container.append(section);
    }
  } catch (error) {
    if (request === comparisonRequest) status("comparisonStatus", error.message, true);
  }
}

byId("archiveComparison").addEventListener("toggle", (event) => {
  if (event.currentTarget.open) loadComparisons();
});

async function loadFight(id, preserveDraft = false) {
  const version = ++selectionVersion;
  const retry = byId("retryForecast");
  const pending = [...byId("fightPicker").options].some((option) => option.value === id && option.dataset.pending);
  retry.hidden = true;
  if (pending) status("resultStatus", "Finishing the forecast from your saved pre-fight state…");
  try {
    const { fight, monitorStatus } = await api(`${endpoint}/${encodeURIComponent(id)}`);
    if (version !== selectionVersion) return;
    showFight(fight, monitorStatus, preserveDraft);
    status("resultStatus", "");
  } catch (error) {
    // A newer selection owns the result panel. Do not offer a retry for this older fight.
    if (version !== selectionVersion) return;
    if (pending) {
      retry.dataset.fightId = id;
      retry.hidden = false;
    }
    throw error;
  }
}

let refreshing = false;
function scheduleObservation() {
  clearTimeout(watchTimer);
  if (!document.hidden && !current?.observation && activeWatchStatuses.has(current?.monitorStatus)) {
    watchTimer = setTimeout(refreshObservation, 2500);
  }
}

async function refreshObservation() {
  clearTimeout(watchTimer);
  const previous = current;
  if (refreshing || !previous || previous.observation || !activeWatchStatuses.has(previous.monitorStatus) || document.hidden) return;
  if (byId("fightPicker").disabled) {
    scheduleObservation();
    return;
  }
  refreshing = true;
  try {
    const { fight, monitorStatus } = await api(`${endpoint}/${encodeURIComponent(previous.id)}`);
    if (current !== previous || byId("fightPicker").disabled) return;
    if (fight.revision !== previous.revision) {
      showFight(fight, monitorStatus, resultEdited);
      status("resultStatus", resultEdited ? "A result arrived while you were editing. Your unsaved values are still in the form." : "");
    } else {
      current.monitorStatus = monitorStatus;
      updateWatch(fight, monitorStatus);
    }
  } catch {
    if (current === previous) status("watchStatus", "Cannot reach the simulator. Retrying the Steam result check…", true);
  } finally {
    refreshing = false;
    scheduleObservation();
  }
}

async function loadTargets() {
  const { targets } = await api("/api/targets?edition=steam");
  targets.sort((a, b) => a.name.localeCompare(b.name));
  const select = byId("logTarget");
  select.replaceChildren(...targets.map((target) => {
    const option = new Option(target.name, target.id);
    option.dataset.automaticResult = String(Boolean(target.automaticResult));
    return option;
  }));
  if (targets.some((target) => target.id === "hyena_hulk")) select.value = "hyena_hulk";
  targetsReady = targets.length > 0;
  if (!targetsReady) throw new Error("Steam catalog is empty. Refresh Steam data in the simulator.");
  updateCaptureMode();
}

function updateCaptureMode() {
  const choice = byId("logTarget").selectedOptions[0];
  if (!choice) return;
  const eligible = choice.dataset.automaticResult === "true";
  const exported = byId("logSource").value === "export";
  byId("captureMode").textContent = exported ? "Manual result for an exported save."
    : eligible ? "Automatic result available with Steam notifications." : "Manual result for this target.";
}

let archiveRequest = 0;
let archiveOffset = 0;
let archiveInitialized = false;
let archiveSearchTimer;

function renderArchivePage(page, query) {
  const { fights, total, offset, previousOffset, nextOffset, indexing } = page;
  const readable = fights.filter(fight => !fight.unreadable);
  const unreadable = fights.filter(fight => fight.unreadable);
  const picker = byId("fightPicker");
  byId("unreadableFightIds").replaceChildren(...unreadable.map(({ id }) => {
    const item = document.createElement("li");
    item.textContent = id;
    return item;
  }));
  byId("unreadableFights").hidden = unreadable.length === 0;
  picker.replaceChildren(...readable.map(pickerOption));
  if (current && !readable.some(fight => fight.id === current.id)) {
    const pinned = pickerOption(current);
    pinned.textContent = "Open fight · " + pinned.textContent;
    picker.prepend(pinned);
  }
  if (current) picker.value = current.id;
  else if (picker.options.length) {
    const placeholder = new Option("Choose a saved fight", "");
    placeholder.disabled = true;
    picker.prepend(placeholder);
    picker.value = "";
  }
  byId("fightPickerLabel").hidden = !picker.options.length;
  const empty = byId("emptyFights");
  empty.hidden = !indexing && readable.length > 0;
  empty.textContent = indexing ? "Indexing saved fights…"
    : unreadable.length ? "No readable fights on this page."
    : query ? "No saved fights match this search."
    : "Saved forecasts and their results will appear here.";
  byId("archivePagination").hidden = indexing || (previousOffset === null && nextOffset === null);
  byId("archivePageStatus").textContent = `${offset + 1}–${offset + fights.length} of ${total}`;
  for (const [id, value] of [["archivePrevious", previousOffset], ["archiveNext", nextOffset]]) {
    const button = byId(id);
    button.disabled = value === null;
    button.dataset.offset = value ?? "";
  }
  return readable;
}

async function loadSaved(offset = archiveOffset, request = ++archiveRequest) {
  const version = selectionVersion;
  const query = byId("fightSearch").value.trim();
  const params = new URLSearchParams({ q: query, offset });
  const firstLoad = !archiveInitialized;
  if (firstLoad) params.set("preview", "1");
  let page = await api(endpoint + "?" + params);
  if (request !== archiveRequest) return;
  if (page.indexing) {
    renderArchivePage(page, query);
    params.delete("preview");
    page = await api(endpoint + "?" + params);
    if (request !== archiveRequest) return;
  }
  archiveOffset = offset;
  const readable = renderArchivePage(page, query);
  archiveInitialized = true;
  if (!firstLoad || version !== selectionVersion || current) return;
  const linked = new URL(location.href).searchParams.get("fight");
  if (linked !== null) {
    if (!/^[\da-f-]{36}$/i.test(linked)) {
      status("resultStatus", "The linked fight is unavailable.", true);
      return;
    }
    try { await loadFight(linked); }
    catch (error) {
      if (selectionVersion !== version + 1) return;
      status("resultStatus", error.status === 422 ? "The linked fight could not be read." : "The linked fight is unavailable.", true);
    }
  } else if (readable.length) {
    await loadFight(readable[0].id);
  }
}

// The browser restores the selected source after a reload, but not the chosen file.
function syncLogSource() {
  const file = byId("logSource").value === "export";
  byId("fileLabel").hidden = !file;
  byId("logFile").required = file;
  updateCaptureMode();
}
byId("logSource").addEventListener("change", syncLogSource);
window.addEventListener("pageshow", syncLogSource);
syncLogSource();
byId("logTarget").addEventListener("change", updateCaptureMode);

byId("captureForm").addEventListener("input", () => { captureId = null; });
byId("captureForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  busy(true);
  status("captureStatus", "Saving the pre-fight state and running the forecast…");
  try {
    captureId ??= crypto.randomUUID();
    const source = byId("logSource").value;
    const payload = { id: captureId, targetId: byId("logTarget").value, source,
      trials: byId("logTrials").valueAsNumber, maxSeconds: byId("logLimit").valueAsNumber };
    if (source === "export") {
      const file = byId("logFile").files[0];
      if (!file) throw new Error("Choose the Steam save file to read.");
      const bytes = await file.arrayBuffer();
      payload.saveText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    }
    const { fight, monitorStatus } = await api(endpoint, "POST", payload);
    selectionVersion++;
    showFight(fight, monitorStatus);
    captureId = null;
    status("captureStatus", "Pre-fight state saved.");
    status("resultStatus", "");
  } catch (error) {
    status("captureStatus", error.message, true);
  } finally {
    busy(false);
  }
});

async function selectFight(id) {
  const picker = byId("fightPicker");
  if (working) return;
  busy(true);
  try {
    await loadFight(id);
  } catch (error) {
    if (current) picker.value = current.id;
    status("resultStatus", error.message, true);
  } finally {
    busy(false);
  }
}

byId("fightPicker").addEventListener("change", (event) => selectFight(event.target.value));
byId("retryForecast").addEventListener("click", (event) => selectFight(event.currentTarget.dataset.fightId));

byId("resultForm").addEventListener("input", () => { resultEdited = true; });
byId("resultForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!current) return;
  busy(true);
  const url = `${endpoint}/${encodeURIComponent(current.id)}`;
  try {
    const { fight } = await api(`${url}/observation`, "PUT", {
      revision: current.revision, outcome: byId("resultOutcome").value, elapsedSeconds: byId("resultElapsed").valueAsNumber,
    });
    showFight(fight);
    status("resultStatus", "Steam result saved.");
  } catch (error) {
    status("resultStatus", error.message, true);
    if (error.status === 409) {
      try {
        await loadFight(current.id, true);
        status("resultStatus", "The saved result changed. Review it above, then submit again to save your values.", true);
      } catch (reloadError) {
        status("resultStatus", reloadError.message, true);
      }
    }
  } finally {
    busy(false);
  }
});

async function initializeSection(load, retryId, statusId) {
  const retry = byId(retryId);
  retry.hidden = true;
  status(statusId, "");
  try { await load(); }
  catch (error) {
    retry.hidden = false;
    status(statusId, error.message, true);
    if (retryId === "retryArchive") byId("emptyFights").textContent = "Could not load saved fights.";
  } finally { busy(working); }
}
function reloadTargets() { return initializeSection(loadTargets, "retryTargets", "captureStatus"); }
function reloadArchive() { return initializeSection(loadSaved, "retryArchive", "resultStatus"); }
// Searching and paging report under the archive, so they keep the result panel's messages.
function loadArchivePage(offset, request = ++archiveRequest) {
  return initializeSection(() => loadSaved(offset, request), "retryArchive", "archiveStatus");
}
byId("retryTargets").onclick = reloadTargets;
byId("retryArchive").onclick = reloadArchive;
byId("fightSearch").addEventListener("input", () => {
  const request = ++archiveRequest;
  clearTimeout(archiveSearchTimer);
  archiveSearchTimer = setTimeout(() => loadArchivePage(0, request), 200);
});
for (const id of ["archivePrevious", "archiveNext"]) {
  byId(id).addEventListener("click", event => loadArchivePage(Number(event.currentTarget.dataset.offset)));
}
busy(false);
void reloadTargets();
void reloadArchive();
document.addEventListener("visibilitychange", refreshObservation);
