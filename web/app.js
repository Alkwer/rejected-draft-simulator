import { parseSaveEnvelope, isSteamSave } from "./save-format.js";
import { readAnalysisResponse } from "./analysis-response.js";
import { describeDecisionReason } from "./decision-reasons.js";
import { describeFramedQ } from "./framed-q-summary.js";
import { initRedrawWatch } from "./redraw-watch.js";
import { initLongFarm } from "./long-farm.js";

// Preserve changes for this page when browser storage is blocked or full.
const sessionStorageFallback = new Map();
function savePreference(key, value) {
  let pending = false;
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    pending = true;
  }
  sessionStorageFallback.set(key, { value, pending });
}
const storage = {
  getItem(key) {
    const cached = sessionStorageFallback.get(key);
    if (cached?.pending) return cached.value;
    try {
      const value = window.localStorage.getItem(key);
      sessionStorageFallback.set(key, { value, pending: false });
      return value;
    } catch {
      return cached?.value ?? null;
    }
  },
  setItem: savePreference,
  removeItem(key) {
    savePreference(key, null);
  },
};

const els = {
  startFileButton: document.querySelector("#startFileButton"),
  startSteamButton: document.querySelector("#startSteamButton"),
  resultAssumptions: document.querySelector("#resultAssumptions"),
  bundleStatus: document.querySelector("#bundleStatus"),
  stripQ: document.querySelector("#stripQ"),
  stripQDelta: document.querySelector("#stripQDelta"),
  stripTarget: document.querySelector("#stripTarget"),
  stripWin: document.querySelector("#stripWin"),
  stripWinDetail: document.querySelector("#stripWinDetail"),
  stripTimeout: document.querySelector("#stripTimeout"),
  stripTimeDetail: document.querySelector("#stripTimeDetail"),
  stripDecision: document.querySelector("#stripDecision"),
  stripBundle: document.querySelector("#stripBundle"),
  currentSpecsGrid: document.querySelector("#currentSpecsGrid"),
  importBundleButton: document.querySelector("#importBundleButton"),
  analyzeButton: document.querySelector("#analyzeButton"),
  runAnalyzeButton: document.querySelector("#runAnalyzeButton"),
  compareTargetsButton: document.querySelector("#compareTargetsButton"),
  saveInput: document.querySelector("#saveInput"),
  steamSlotButton: document.querySelector("#steamSlotButton"),
  saveFile: document.querySelector("#saveFile"),
  saveFileLabel: document.querySelector("#saveFileLabel"),
  clearButton: document.querySelector("#clearButton"),
  targetFilterInput: document.querySelector("#targetFilterInput"),
  targetSelect: document.querySelector("#targetSelect"),
  trialsSelect: document.querySelector("#trialsSelect"),
  maxSecondsInput: document.querySelector("#maxSecondsInput"),
  observedOutcomeSelect: document.querySelector("#observedOutcomeSelect"),
  traceSecondsInput: document.querySelector("#traceSecondsInput"),
  densityModeSelect: document.querySelector("#densityModeSelect"),
  strategyPresetButtons: document.querySelector("#strategyPresetButtons"),
  strategyProfileSelect: document.querySelector("#strategyProfileSelect"),
  strategyModeSelect: document.querySelector("#strategyModeSelect"),
  strategyCompareProfilesInput: document.querySelector("#strategyCompareProfilesInput"),
  strategyGoalQInput: document.querySelector("#strategyGoalQInput"),
  strategyWinGoal: document.querySelector("#strategyWinGoal"),
  strategyGoalCurrencyInput: document.querySelector("#strategyGoalCurrencyInput"),
  strategySoftcapSecondsInput: document.querySelector("#strategySoftcapSecondsInput"),
  strategyFarmSecondsInput: document.querySelector("#strategyFarmSecondsInput"),
  strategyBoosterCandidatesInput: document.querySelector("#strategyBoosterCandidatesInput"),
  clearRouteButton: document.querySelector("#clearRouteButton"),
  routePlannerList: document.querySelector("#routePlannerList"),
  activeSketches: document.querySelector("#activeSketches"),
  activeCount: document.querySelector("#activeCount"),
  restoreSketchButton: document.querySelector("#restoreSketchButton"),
  messageBar: document.querySelector("#messageBar"),
  nextActionBody: document.querySelector("#nextActionBody"),
  boardRows: document.querySelector("#boardRows"),
  boardInspector: document.querySelector("#boardInspector"),
  boardEmpty: document.querySelector("#boardEmpty"),
  boardCount: document.querySelector("#boardCount"),
  boardTable: document.querySelector("#boardTable"),
  plannerTarget: document.querySelector("#plannerTarget"),
  plannerTargetSummary: document.querySelector("#plannerTargetSummary"),
  saveSourceLabel: document.querySelector("#saveSourceLabel"),
  targetLabel: document.querySelector("#targetLabel"),
  targetAvailability: document.querySelector("#targetAvailability"),
  forecastConfidenceLabel: document.querySelector("#forecastConfidenceLabel"),
  forecastConfidenceReason: document.querySelector("#forecastConfidenceReason"),
  winRate: document.querySelector("#winRate"),
  winRateCi: document.querySelector("#winRateCi"),
  timeoutRate: document.querySelector("#timeoutRate"),
  fightTime: document.querySelector("#fightTime"),
  failureBreakdown: document.querySelector("#failureBreakdown"),
  thresholds: document.querySelector("#thresholds"),
  confidenceBadge: document.querySelector("#confidenceBadge"),
  diagnosticSample: document.querySelector("#diagnosticSample"),
  modelBuildStatus: document.querySelector("#modelBuildStatus"),
  whyResultList: document.querySelector("#whyResultList"),
  sanityChecksList: document.querySelector("#sanityChecksList"),
  mechanicWarningsList: document.querySelector("#mechanicWarningsList"),
  observationMismatch: document.querySelector("#observationMismatch"),
  extremeStatsList: document.querySelector("#extremeStatsList"),
  assumptionComparisonTable: document.querySelector("#assumptionComparisonTable"),
  fightTraceList: document.querySelector("#fightTraceList"),
  strategySummary: document.querySelector("#strategySummary"),
  strategyDecision: document.querySelector("#strategyDecision"),
  strategyReadiness: document.querySelector("#strategyReadiness"),
  strategySoftcap: document.querySelector("#strategySoftcap"),
  strategySoftcapReason: document.querySelector("#strategySoftcapReason"),
  strategyFarmGoal: document.querySelector("#strategyFarmGoal"),
  strategyFarmEta: document.querySelector("#strategyFarmEta"),
  strategyOpusList: document.querySelector("#strategyOpusList"),
  strategyDecisionsList: document.querySelector("#strategyDecisionsList"),
  strategyProfileList: document.querySelector("#strategyProfileList"),
  economyBuyList: document.querySelector("#economyBuyList"),
  economyBottleneckList: document.querySelector("#economyBottleneckList"),
  economyForecastList: document.querySelector("#economyForecastList"),
  economyWasteList: document.querySelector("#economyWasteList"),
  sketchDeltaName: document.querySelector("#sketchDeltaName"),
  sketchDeltaBody: document.querySelector("#sketchDeltaBody"),
  rollWishlistSummary: document.querySelector("#rollWishlistSummary"),
  rollWishlistList: document.querySelector("#rollWishlistList"),
  redrawFarmTarget: document.querySelector("#redrawFarmTarget"),
  redrawFarmSummary: document.querySelector("#redrawFarmSummary"),
  redrawFarmPlans: document.querySelector("#redrawFarmPlans"),
  redrawFarmNote: document.querySelector("#redrawFarmNote"),
  routePreviewSummary: document.querySelector("#routePreviewSummary"),
  routePreviewList: document.querySelector("#routePreviewList"),
  buildComparison: document.querySelector("#buildComparison"),
  uiDiagnosticsBadge: document.querySelector("#uiDiagnosticsBadge"),
  uiDiagnosticsList: document.querySelector("#uiDiagnosticsList"),
  fullComparePanel: document.querySelector("#fullComparePanel"),
  fullCompareTable: document.querySelector("#fullCompareTable"),
  historyList: document.querySelector("#historyList"),
  clearHistoryButton: document.querySelector("#clearHistoryButton"),
  functionTabBar: document.querySelector("#functionTabBar"),
  mobileTabBar: document.querySelector("#mobileTabBar"),
};

const state = {
  assumed: new Map(),
  routeIds: [],
  hiddenSketchIds: new Set(),
  targetOptions: [],
  activeSketches: [],
  selectedSketchId: null,
  autoAnalyzeTimer: null,
  pendingAnalysis: false,
  analysisGeneration: 0,
  lastAnalysis: null,
  isBusy: false,
  slotName: null,
  runKey: null,
  seed: null,
  platform: null,
  targetRequest: 0,
  modelVersion: null,
};

const emptyResultFields = [
  els.stripQ, els.stripQDelta, els.stripTarget, els.stripWin, els.stripWinDetail, els.stripTimeout,
  els.stripTimeDetail, els.stripDecision, els.nextActionBody, els.targetLabel, els.targetAvailability,
  els.winRate, els.winRateCi, els.timeoutRate, els.fightTime, els.forecastConfidenceLabel, els.forecastConfidenceReason,
  els.failureBreakdown, els.thresholds, els.confidenceBadge,
].map((element) => ({ element, text: element.textContent, className: element.className }));

const redrawWatch = initRedrawWatch({ storage, api });
const longFarm = initLongFarm({ api, requestSettings: () => ({
  saveSource: state.slotName ? "steam" : "export",
  saveText: state.slotName ? undefined : els.saveInput.value,
  scenarioSlot: state.slotName, scenarioRunKey: state.runKey, targetId: els.targetSelect.value,
  hiddenSketchIds: [...state.hiddenSketchIds], maxSeconds: Number(els.maxSecondsInput.value || 300), seed: state.seed,
}) });
init();

async function init() {
  applyDensityMode(storage.getItem("rd-sim-density") ?? "comfortable");
  bindEvents();
  const savedFunctionTab = storage.getItem("rd-sim-function-tab");
  if (savedFunctionTab) setFunctionTab(savedFunctionTab);
  else setFunctionTab("results");
  setMobileTab("results");
  renderHistory();
  renderUiDiagnostics();
  await loadCatalogWithRetry("steam");
  renderUiDiagnostics();
}

function bindEvents() {
  els.startFileButton.addEventListener("click", () => els.saveFile.click());
  els.startSteamButton.addEventListener("click", () => els.steamSlotButton.click());
  els.importBundleButton.addEventListener("click", importBundle);
  const rerun = () => analyze({ newSeed: true });
  els.analyzeButton.addEventListener("click", rerun);
  els.runAnalyzeButton.addEventListener("click", rerun);
  document.querySelector("#openTargetForecast").addEventListener("click", () => {
    setFunctionTab("results");
    setMobileTab("results");
    document.querySelector("#forecastHeading").focus();
  });
  els.boardRows.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-opponent]");
    if (!button) return;
    setFunctionTab("strategy");
    setMobileTab("planner");
    inspectSketch(button.dataset.opponent);
    button.focus({ preventScroll: true });
    document.querySelector("#boardPanel").scrollIntoView({ block: "nearest" });
  });
  els.steamSlotButton.addEventListener("click", () => analyze({ loadSlot: true }));
  els.saveInput.addEventListener("input", () => {
    resetSaveAnalysis();
    state.slotName = null;
    els.saveFile.value = "";
    els.saveFileLabel.textContent = "Choose save file";
    els.saveInput.placeholder = "Or paste a save export";
    syncExportTargets();
  });
  els.targetSelect.addEventListener("change", analyzeIfReady);
  els.compareTargetsButton.addEventListener("click", toggleFullCompare);
  els.targetFilterInput.addEventListener("input", () => {
    const previous = els.targetSelect.value;
    renderTargetOptions();
    if (els.targetSelect.value !== previous) scheduleAnalyze();
  });
  els.trialsSelect.addEventListener("change", scheduleAnalyze);
  els.maxSecondsInput.addEventListener("input", scheduleAnalyze);
  els.observedOutcomeSelect.addEventListener("change", () => renderObservation(state.lastAnalysis?.diagnostics));
  els.traceSecondsInput.addEventListener("input", () => renderFightTrace(state.lastAnalysis?.fightTrace));
  els.densityModeSelect.addEventListener("change", () => {
    applyDensityMode(els.densityModeSelect.value);
    renderUiDiagnostics();
  });
  for (const input of [
    els.strategyProfileSelect,
    els.strategyModeSelect,
    els.strategyCompareProfilesInput,
    els.strategyGoalQInput,
    els.strategyWinGoal,
    els.strategyGoalCurrencyInput,
    els.strategySoftcapSecondsInput,
    els.strategyFarmSecondsInput,
    els.strategyBoosterCandidatesInput,
  ]) {
    input.addEventListener("input", scheduleAnalyze);
  }
  els.strategyPresetButtons.addEventListener("click", (event) => {
    const preset = event.target.closest("[data-strategy-preset]")?.dataset.strategyPreset;
    if (preset) applyStrategyPreset(preset);
  });
  els.clearRouteButton.addEventListener("click", () => {
    state.routeIds = [];
    renderRoutePlanner();
    scheduleAnalyze();
  });
  els.restoreSketchButton.addEventListener("click", () => {
    const id = [...state.hiddenSketchIds].at(-1);
    if (!id) return;
    state.hiddenSketchIds.delete(id);
    renderRestoreSketch();
    renderRoutePlanner();
    analyzeIfReady();
  });
  els.functionTabBar.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-function-tab]")?.dataset.functionTab;
    if (tab) setFunctionTab(tab);
  });
  els.functionTabBar.addEventListener("keydown", (event) => {
    const tabs = [...els.functionTabBar.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setFunctionTab(tabs[next].dataset.functionTab);
    tabs[next].focus();
  });
  els.mobileTabBar.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-mobile-tab]")?.dataset.mobileTab;
    if (tab) setMobileTab(tab);
  });
  els.clearButton.addEventListener("click", () => {
    resetSaveAnalysis();
    state.slotName = null;
    els.saveInput.placeholder = "Or paste a save export";
    els.saveInput.value = "";
    els.saveFile.value = "";
    els.saveFileLabel.textContent = "Choose save file";
  });
  els.saveFile.addEventListener("change", async () => {
    const [file] = els.saveFile.files;
    if (!file) return;
    let text;
    try {
      text = await file.text();
    } catch {
      if (file === els.saveFile.files[0]) {
        els.saveFile.value = "";
        showMessage("Could not read the save file. Choose the file again or paste its contents.");
      }
      return;
    }
    if (file !== els.saveFile.files[0]) return;
    resetSaveAnalysis();
    state.slotName = null;
    els.saveInput.placeholder = "Or paste a save export";
    els.saveFileLabel.textContent = file.name;
    els.saveInput.value = text;
    if (state.isBusy) state.pendingAnalysis = true;
    else await analyze();
  });
  els.clearHistoryButton.addEventListener("click", () => {
    storage.removeItem("rd-sim-history");
    renderHistory();
  });
}

function resetSaveAnalysis() {
  longFarm.setAnalysis(null);
  state.runKey = null;
  state.seed = null;
  state.analysisGeneration += 1;
  state.targetRequest += 1;
  state.pendingAnalysis = false;
  window.clearTimeout(state.autoAnalyzeTimer);
  state.assumed.clear();
  state.routeIds = [];
  state.hiddenSketchIds.clear();
  state.selectedSketchId = null;
  state.lastAnalysis = null;
  els.plannerTarget.hidden = true;
  els.saveSourceLabel.textContent = "Save not loaded";
  document.body.classList.remove("has-analysis");
  els.resultAssumptions.hidden = true;
  document.body.classList.remove("primary-result-only");
  hideMessage();
  renderCurrentSpecs();
  renderActiveSketches([]);
  renderRoutePlanner();
  renderRoutePreview(null);
  renderDiagnostics(null);
  renderAssumptionComparisons([]);
  renderFightTrace(null);
  renderStrategyPlan(null);
  renderSketchDelta(null);
  renderRollWishlist(null);
  renderRedrawFarmPlans(null);
  renderTargetComparisons([]);
  renderBuildComparison([]);
  for (const { element, text, className } of emptyResultFields) {
    element.textContent = text;
    element.className = className;
  }
  renderUiDiagnostics();
}

function analyzeIfReady() {
  if (state.isBusy) {
    state.pendingAnalysis = true;
    return;
  }
  if (!(els.saveInput.value.trim() || state.slotName) || !hasSelectedTarget()) return;
  analyze();
}

function scheduleAnalyze() {
  longFarm.setAnalysis(null);
  if (state.isBusy) {
    state.pendingAnalysis = true;
    return;
  }
  if (!(els.saveInput.value.trim() || state.slotName) || !hasSelectedTarget()) return;
  window.clearTimeout(state.autoAnalyzeTimer);
  state.autoAnalyzeTimer = window.setTimeout(analyzeIfReady, 450);
}

function syncExportTargets() {
  let save;
  try {
    save = parseSaveEnvelope(els.saveInput.value);
  } catch {
    // An export can be incomplete while the user is typing.
    state.targetRequest += 1;
    return;
  }
  void loadCatalogWithRetry(isSteamSave(save) ? "steam" : "web");
}

async function loadCatalogWithRetry(platform) {
  try {
    await loadTargets(platform);
  } catch (error) {
    showMessage(`Could not load the target catalog. ${error.message}`);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mini-button";
    button.textContent = "Retry loading targets";
    button.addEventListener("click", () => {
      hideMessage();
      void loadCatalogWithRetry(platform);
    });
    els.messageBar.append(" ", button);
  }
}

async function loadTargets(platform = "steam", refresh = false) {
  const request = ++state.targetRequest;
  if (state.platform === platform && !refresh) return;
  let data;
  try {
    data = await api(`/api/targets?edition=${encodeURIComponent(platform)}`);
  } catch (error) {
    if (request !== state.targetRequest) return;
    throw error;
  }
  if (platform === "steam") redrawWatch.setCatalog(data.targets);
  if (request !== state.targetRequest) return;
  if (state.platform && state.platform !== data.bundle.platform) els.targetFilterInput.value = "";
  state.platform = data.bundle.platform;
  renderBundle(data.bundle);
  state.targetOptions = data.targets;
  renderTargetOptions();
  state.modelVersion = data.modelVersion;
  renderHistory();
}

function renderTargetOptions() {
  const current = els.targetSelect.value;
  const queryTokens = els.targetFilterInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const targets = state.targetOptions.filter((target) => (
    queryTokens.length === 0 || queryTokens.every((token) => target.searchText?.includes(token))
  ));
  els.targetSelect.innerHTML = "";
  if (targets.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No targets match the filter";
    option.disabled = true;
    option.selected = true;
    els.targetSelect.append(option);
    return;
  }
  for (const target of targets) {
    const option = document.createElement("option");
    option.value = target.id;
    option.textContent = `${target.name} (${target.rarity})`;
    els.targetSelect.append(option);
  }
  const currentOption = [...els.targetSelect.options].find((option) => option.value === current);
  const duct = [...els.targetSelect.options].find((option) => option.value === "duct_taped_banana");
  if (currentOption) currentOption.selected = true;
  else if (duct) duct.selected = true;
  else if (els.targetSelect.options[0]) els.targetSelect.options[0].selected = true;
}

function hasSelectedTarget() {
  return Boolean(els.targetSelect.value && !els.targetSelect.selectedOptions[0]?.disabled);
}

async function importBundle() {
  let reanalyze = false;
  setBusy(true);
  try {
    const data = await api("/api/import-bundle", { method: "POST" });
    await loadTargets(state.platform ?? "steam", true);
    reanalyze = data.update?.updated && state.platform === "steam";
    if (data.update?.offline) {
      showMessage("Steam installation unavailable. Using the saved Steam catalog.");
    } else {
      showMessage(data.update?.updated ? "Steam catalog updated." : "Steam catalog is current.", "ok");
    }
  } catch (error) {
    showMessage(error.message);
  } finally {
    setBusy(false);
  }
  if (reanalyze && !state.isBusy) analyzeIfReady();
}

async function analyze({ loadSlot = false, replay = null, newSeed = false } = {}) {
  if (state.isBusy) return;
  longFarm.setAnalysis(null);
  window.clearTimeout(state.autoAnalyzeTimer);
  const generation = state.analysisGeneration;
  let openBattle = !replay && (loadSlot || !state.lastAnalysis);
  const { functionTab, mobileTab } = document.body.dataset;
  function showImportedBattle() {
    if (!openBattle) return;
    openBattle = false;
    if (document.body.dataset.functionTab !== functionTab || document.body.dataset.mobileTab !== mobileTab) return;
    setFunctionTab("results");
    setMobileTab("results");
    const bar = window.matchMedia("(max-width: 620px)").matches ? els.mobileTabBar : els.functionTabBar;
    bar.querySelector(".selected").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  setBusy(true);
  hideMessage();
  try {
    const exportText = els.saveInput.value;
    const fromSlot = Boolean(loadSlot || state.slotName || (replay?.saveSource === "steam" && !exportText.trim()));
    if (replay && !fromSlot && !exportText.trim()) throw new Error("Load the original save to repeat this analysis.");
    const edition = fromSlot || isSteamSave(parseSaveEnvelope(exportText)) ? "steam" : "web";
    await loadTargets(edition);
    if (generation !== state.analysisGeneration || els.saveInput.value !== exportText) return;
    if (!replay && !hasSelectedTarget()) throw new Error("Choose a target before running the simulation.");
    const now = Date.now();
    const settings = replay?.settings ?? {
      targetId: els.targetSelect.value,
      assumedVictories: loadSlot ? [] : assumedVictoriesPayload(),
      routeIds: loadSlot ? [] : state.routeIds.filter((id) => !state.hiddenSketchIds.has(id)),
      hiddenSketchIds: loadSlot ? [] : [...state.hiddenSketchIds],
      trials: els.trialsSelect.value,
      maxSeconds: Number(els.maxSecondsInput.value || 300),
      observedOutcome: els.observedOutcomeSelect.value,
      traceSeconds: Number(els.traceSecondsInput.value || 60),
      strategyOptions: strategyOptionsPayload(),
      referenceTimeMs: now,
      seed: newSeed || loadSlot || !state.seed ? `web-${now}` : state.seed,
    };
    const saveSource = fromSlot ? "steam" : "export";
    const payload = {
      ...settings, saveSource, saveText: fromSlot ? undefined : exportText,
      scenarioSlot: fromSlot && !loadSlot && !replay ? state.slotName : undefined,
      scenarioRunKey: fromSlot && !loadSlot && !replay ? state.runKey : undefined,
      interactiveDiagnostics: true,
      // Earlier history entries included their analysis time in the generated seed.
      referenceTimeMs: settings.referenceTimeMs ?? Number(/^web-(\d+)$/.exec(settings.seed)?.[1] ?? now),
      expectedSaveHash: replay?.saveHash, expectedCatalogHash: replay?.catalogHash,
      expectedModelVersion: replay?.modelVersion,
    };
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify(payload),
    });
    const data = await readAnalysisResponse(response, (primary) => {
      if (generation !== state.analysisGeneration || state.pendingAnalysis || els.saveInput.value !== exportText) return;
      document.body.classList.add("primary-result-only", "has-analysis");
      showImportedBattle();
      renderBundle(primary.bundle);
      els.saveSourceLabel.textContent = fromSlot ? "Reading Steam slot" : (els.saveFile.files[0]?.name || "Pasted export");
      renderCurrentSpecs(primary.finalStats);
      renderResourceStrip(primary);
      renderResult(primary);
      showMessage(["Fight result ready. Calculating strategy and comparisons.", ...primary.warnings.map((item) => item.message)].join(" "), "ok");
    });
    if (generation !== state.analysisGeneration || els.saveInput.value !== exportText) return;
    if (loadSlot || data.slotChanged || data.runChanged) {
      state.assumed.clear();
      state.routeIds = [];
      state.hiddenSketchIds.clear();
      state.selectedSketchId = null;
      els.saveInput.value = "";
      els.saveFile.value = "";
      els.saveFileLabel.textContent = "Choose save file";
      if (data.slotChanged || data.runChanged) Object.assign(settings, { assumedVictories: {}, routeIds: [], hiddenSketchIds: [] });
    }
    if (data.slotName) {
      state.slotName = data.slotName;
      state.runKey = data.runKey;
      els.saveInput.placeholder = `Using Steam ${data.slotName}. Paste an export to switch saves.`;
    }
    if (data.analysis.bundle.platform && state.platform !== data.analysis.bundle.platform) {
      await loadTargets(data.analysis.bundle.platform);
    }
    if (generation !== state.analysisGeneration || state.pendingAnalysis) return;
    if (replay) restoreAnalysisSettings(settings);
    state.seed = settings.seed;
    els.saveSourceLabel.textContent = data.slotName ? `Steam · ${data.slotName}` : (els.saveFile.files[0]?.name || "Pasted export");
    document.body.classList.remove("primary-result-only");
    hideMessage();
    state.lastAnalysis = data.analysis;
    document.body.classList.add("has-analysis");
    showImportedBattle();
    renderAnalysis(data.analysis);
    const messages = data.analysis.warnings.map((item) => item.message);
    if (data.slotChanged) messages.unshift(`Switched to Steam ${data.slotName}. Cleared the previous slot's assumed victories, route and hidden sketches.`);
    if (data.runChanged) messages.unshift(`New run in Steam ${data.slotName}. Cleared the previous run's assumed victories, route and hidden sketches.`);
    if (messages.length) showMessage(messages.join(" "), data.analysis.warnings.length ? "error" : "ok");
    if (!replay) pushHistory(data.analysis, { ...data.analysis.replayIdentity, settings, saveSource });
    else if (!data.analysis.warnings.length) showMessage("Repeated the saved analysis with its original settings.", "ok");
    renderHistory();
  } catch (error) {
    if (generation === state.analysisGeneration && !state.pendingAnalysis) {
      if (document.body.classList.contains("primary-result-only")) {
        els.forecastConfidenceLabel.textContent = "Model confidence unavailable";
        els.forecastConfidenceReason.textContent = "Run the simulation again to complete the model checks.";
      }
      showMessage(error.message);
    }
  } finally {
    setBusy(false);
  }
}

function renderAnalysis(analysis) {
  longFarm.setAnalysis(analysis);
  renderBundle(analysis.bundle);
  renderResourceStrip(analysis);
  renderCurrentSpecs(analysis.finalStats);
  renderActiveSketches(analysis.activeSketches);
  renderResult(analysis);
  renderDiagnostics(analysis.diagnostics);
  renderAssumptionComparisons(analysis.assumptionComparisons);
  renderFightTrace(analysis.fightTrace);
  renderNextAction(analysis);
  renderStrategyPlan(analysis.strategicPlan);
  renderSketchDelta(analysis);
  renderRollWishlist(analysis.rollWishlist);
  renderRedrawFarmPlans(analysis.redrawFarmPlan, analysis.target);
  renderRoutePlanner();
  renderRoutePreview(analysis.routePreview);
  renderTargetComparisons(analysis.targetComparisons);
  renderBuildComparison(analysis.buildComparison);
  renderHistory();
  renderUiDiagnostics();
}

function renderBundle(bundle) {
  if (!bundle) return;
  const parts = [
    bundle.platform === "steam" ? "Steam" : "Legacy web",
    bundle.gameVersion ?? "unknown",
    `${bundle.totalSketches ?? 0} sketches`,
    bundle.buildId ? `build ${bundle.buildId}` : bundle.asset ?? "local data",
  ];
  els.bundleStatus.textContent = `Bundle: ${parts.join(" | ")}`;
  if (els.stripBundle) {
    els.stripBundle.textContent = bundle.gameVersion ?? "local";
  }
}

function renderResourceStrip(analysis) {
  if (!analysis) return;
  const result = analysis.result ?? {};
  const q = analysis.strategicPlan?.approach?.resources?.quintessence;
  const farm = analysis.strategicPlan?.farmPlan?.goal;
  els.stripQ.textContent = q?.current == null ? "--" : formatNumber(q.current);
  els.stripQDelta.textContent = !q ? "--" : q.missing > 0 ? `missing ${formatNumber(q.missing)}` : farm?.estimatedSeconds != null ? `ETA ${seconds(farm.estimatedSeconds)}` : "ready";
  els.stripTarget.textContent = analysis.target?.name ?? "--";
  els.stripWin.textContent = percent(result.winRate);
  els.stripWinDetail.textContent = `95% CI ${confidenceRange(result.winRateCi95)}`;
  els.stripTimeout.textContent = percent(result.timeoutRate ?? 0);
  els.stripTimeDetail.textContent = `p90 ${seconds(result.p90Seconds, result.p90Censored)}`;
  els.stripDecision.textContent = compactDecision(analysis.recommendation?.action ?? "--");
}

function renderCurrentSpecs(stats = {}) {
  if (!els.currentSpecsGrid) return;
  for (const cell of els.currentSpecsGrid.querySelectorAll("[data-stat-key]")) {
    const key = cell.dataset.statKey;
    const value = stats?.[key];
    cell.querySelector("strong").textContent = value == null ? "--" : formatNumber(value);
  }
}

function renderRestoreSketch() {
  const lastHidden = [...state.hiddenSketchIds].at(-1);
  els.restoreSketchButton.hidden = !lastHidden;
  if (lastHidden) {
    const name = state.targetOptions.find((target) => target.id === lastHidden)?.name ?? lastHidden;
    els.restoreSketchButton.textContent = `Restore ${name}`;
  }
}

function renderActiveSketches(items) {
  state.activeSketches = items;
  renderRestoreSketch();
  const visibleItems = items.filter((item) => !state.hiddenSketchIds.has(item.id));
  syncAssumptionsWithItems(visibleItems);
  if (!state.selectedSketchId || !visibleItems.some((item) => item.id === state.selectedSketchId)) {
    state.selectedSketchId = visibleItems[0]?.id ?? null;
  }
  renderBoard(visibleItems);
  els.activeCount.textContent = String(visibleItems.length);
  els.activeSketches.innerHTML = "";
  if (visibleItems.length === 0) {
    els.activeSketches.className = "sketch-list empty-state";
    els.activeSketches.textContent = "No data";
    return;
  }
  els.activeSketches.className = "sketch-list";
  for (const item of visibleItems) {
    const maxCount = Math.max(0, Number(item.remainingToMax) || 0);
    const count = getAssumedCount(item.id);
    const row = document.createElement("div");
    row.className = "sketch-row";
    row.dataset.sketchId = item.id;
    row.innerHTML = `
      <input class="assumed-toggle" type="checkbox" title="Assume defeated before target" aria-label="Assume ${escapeHtml(item.name)} defeated before target" ${count > 0 ? "checked" : ""}>
      <button type="button" class="sketch-main" aria-label="Inspect rewards for ${escapeHtml(item.name)}">
        <strong>${escapeHtml(item.name)}</strong>
        <span>${escapeHtml(item.id)} | ${escapeHtml(item.rarity)} | kills ${item.totalVictories}/${item.maxVictories} | left ${maxCount}</span>
      </button>
      <span class="kill-controls">
        <input class="kill-count" type="number" min="0" max="${maxCount}" step="1" value="${count}" title="Extra kills">
        <button class="mini-button" type="button" data-tooltip="Assume all remaining kills">Max</button>
      </span>
      <span class="quick-actions">
        <button class="mini-button assume-one-button" type="button" title="Assume 1 kill" data-tooltip="Assume one extra kill">1</button>
        <button class="mini-button route-button" type="button" title="Add to route" data-tooltip="Add to route preview">Route</button>
        <button class="mini-button target-button" type="button" title="Simulate as target" data-tooltip="Simulate this sketch as target">Target</button>
        <button class="mini-button hide-button" type="button" title="Hide in UI" data-tooltip="Hide from this UI session">Hide</button>
      </span>
      <span class="sketch-rate">${percent(item.winRate)}</span>
    `;
    const toggle = row.querySelector(".assumed-toggle");
    const countInput = row.querySelector(".kill-count");
    const maxButton = row.querySelector(".mini-button");
    const assumeOneButton = row.querySelector(".assume-one-button");
    const routeButton = row.querySelector(".route-button");
    const targetButton = row.querySelector(".target-button");
    const hideButton = row.querySelector(".hide-button");
    const updateControls = () => {
      const nextCount = getAssumedCount(item.id);
      toggle.checked = nextCount > 0;
      countInput.value = String(nextCount);
      row.classList.toggle("selected", nextCount > 0);
      row.classList.toggle("inspected", state.selectedSketchId === item.id);
      row.querySelector(".sketch-main").setAttribute("aria-pressed", String(state.selectedSketchId === item.id));
    };
    row.addEventListener("click", (event) => {
      if (event.target.closest("button,input") && !event.target.closest(".sketch-main")) return;
      inspectSketch(item.id);
    });
    toggle.addEventListener("change", () => {
      setAssumedCount(item.id, toggle.checked ? Math.max(1, getAssumedCount(item.id)) : 0, maxCount);
      updateControls();
      scheduleAnalyze();
    });
    countInput.addEventListener("input", () => {
      setAssumedCount(item.id, countInput.value, maxCount);
      updateControls();
      scheduleAnalyze();
    });
    maxButton.addEventListener("click", () => {
      setAssumedCount(item.id, maxCount, maxCount);
      updateControls();
      scheduleAnalyze();
    });
    assumeOneButton.addEventListener("click", () => {
      setAssumedCount(item.id, 1, maxCount);
      updateControls();
      scheduleAnalyze();
    });
    routeButton.addEventListener("click", () => {
      addRouteId(item.id);
      state.selectedSketchId = item.id;
      renderRoutePlanner();
      renderSketchDelta(state.lastAnalysis);
      scheduleAnalyze();
    });
    targetButton.addEventListener("click", () => {
      selectTarget(item.id);
      state.selectedSketchId = item.id;
      analyzeIfReady();
    });
    hideButton.addEventListener("click", () => {
      state.hiddenSketchIds.add(item.id);
      renderActiveSketches(state.activeSketches);
      els.restoreSketchButton.focus();
      renderRoutePlanner();
      scheduleAnalyze();
    });
    updateControls();
    els.activeSketches.append(row);
  }
}

function renderBoard(items) {
  const loaded = Boolean(state.lastAnalysis);
  els.boardCount.textContent = loaded ? `${items.length} available` : "";
  els.boardEmpty.hidden = items.length > 0;
  els.boardEmpty.textContent = loaded ? "No available opponents in this scenario." : "Load a save to see available opponents.";
  els.boardTable.hidden = !items.length;
  const recommendation = state.lastAnalysis?.recommendation;
  const preferred = ["fight_target", "finish_first"].includes(recommendation?.action) ? recommendation.targetId : null;
  els.boardRows.innerHTML = items.map((item) => `
    <tr><th scope="row"><button type="button" data-opponent="${escapeHtml(item.id)}"
      aria-controls="boardInspector" aria-label="Inspect ${escapeHtml(item.name)} in planner">${escapeHtml(item.name)}</button>
      ${item.id === preferred ? '<small class="board-pick">Recommended fight</small>' : ""}</th>
    <td>${percent(item.winRate)}</td><td>${seconds(item.p90Seconds, item.p90Censored)}</td></tr>
  `).join("");
  renderBoardInspector();
}

function inspectSketch(id) {
  state.selectedSketchId = id;
  for (const row of els.activeSketches.querySelectorAll("[data-sketch-id]")) {
    const selected = row.dataset.sketchId === id;
    row.classList.toggle("inspected", selected);
    row.querySelector(".sketch-main").setAttribute("aria-pressed", String(selected));
  }
  renderBoardInspector();
  renderSketchDelta(state.lastAnalysis);
}

function renderBoardInspector() {
  const item = state.activeSketches.find((row) => row.id === state.selectedSketchId);
  for (const button of els.boardRows.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.opponent === item?.id));
  }
  els.boardInspector.hidden = !item;
  els.boardInspector.innerHTML = item ? `
    <h3>${escapeHtml(item.name)}</h3>
    <dl><dt>Win chance</dt><dd>${percent(item.winRate)}</dd>
    <dt>95% interval</dt><dd>${confidenceRange(item.winRateCi95)}</dd>
    <dt>Median fight time</dt><dd>${seconds(item.medianSeconds, item.medianCensored)}</dd>
    <dt>Timeout</dt><dd>${percent(item.timeoutRate)}</dd></dl>
    <p>${item.trials} simulated fights with the current build.</p>` : "";
}

function renderResult(analysis) {
  const result = analysis.result;
  const assumedCount = analysis.assumedVictoryIds?.length ?? 0;
  els.resultAssumptions.hidden = assumedCount === 0;
  els.resultAssumptions.textContent = `Forecast after ${assumedCount} assumed ${assumedCount === 1 ? "victory" : "victories"}.`;
  els.targetLabel.textContent = analysis.target.name;
  const boardStatuses = {
    available: "On the current board", absent: "Outside the current board",
    completed: "On the board · victory limit reached", hidden: "On the board · hidden from available fights",
    unknown: "Board unavailable in this save",
  };
  els.targetAvailability.textContent = boardStatuses[analysis.targetBoardStatus] ?? boardStatuses.unknown;
  els.winRate.textContent = percent(result.winRate);
  els.winRateCi.textContent = `${result.wins} wins in ${result.trials} attempts · 95% CI ${confidenceRange(result.winRateCi95)}`;
  els.timeoutRate.textContent = percent(result.timeoutRate ?? 0);
  els.fightTime.textContent = `median ${seconds(result.medianSeconds, result.medianCensored)} | p90 ${seconds(result.p90Seconds, result.p90Censored)}${timeLimitNote(result)}`;
  const confidence = analysis.diagnostics?.confidence;
  els.forecastConfidenceLabel.textContent = confidence ? `Model confidence: ${confidence.level}` : "Assessing model confidence…";
  els.forecastConfidenceLabel.dataset.level = confidence?.level ?? "";
  els.forecastConfidenceReason.textContent = confidence
    ? confidence.reasons.map(describeDecisionReason).join(" ") || "The sample, encounter mechanics and game build passed the model’s confidence checks."
    : "The target simulation is ready. Model checks are still running.";
  els.plannerTarget.hidden = !confidence;
  if (confidence) els.plannerTargetSummary.textContent = `${analysis.target.name} · ${els.targetAvailability.textContent} · ${percent(result.winRate)} win chance · ${confidence.level} model confidence`;

  renderBreakdown(analysis.report.breakdowns.failures);
  renderThresholds(analysis.report.thresholds);
}

function timeLimitNote(result = {}) {
  if (!result.timeLimit?.extended) return "";
  return ` | window extended ${seconds(result.timeLimit.configuredMaxSeconds)} -> ${seconds(result.timeLimit.effectiveMaxSeconds)}`;
}

function renderBreakdown(items) {
  els.failureBreakdown.innerHTML = "";
  if (!items || items.length === 0) {
    els.failureBreakdown.className = "breakdown-list empty-state";
    els.failureBreakdown.textContent = "No failures";
    return;
  }
  els.failureBreakdown.className = "breakdown-list";
  for (const item of items.slice(0, 6)) {
    const row = document.createElement("div");
    row.className = "breakdown-item";
    row.innerHTML = `<strong>${escapeHtml(item.code)}</strong><span>${item.count} | ${percent(item.rate)}</span>`;
    els.failureBreakdown.append(row);
  }
}

function renderThresholds(items) {
  els.thresholds.innerHTML = "";
  if (!items || items.length === 0) {
    els.thresholds.className = "threshold-list empty-state";
    els.thresholds.textContent = "No data";
    return;
  }
  els.thresholds.className = "threshold-list";
  for (const item of items.slice(0, 6)) {
    const row = document.createElement("div");
    row.className = "threshold-item";
    row.innerHTML = `<strong>${escapeHtml(item.stat)}</strong><span>Current ${formatNumber(item.current)} · Target ${formatNumber(item.target)}</span>`;
    els.thresholds.append(row);
  }
}

function renderDiagnostics(diagnostics) {
  els.diagnosticSample.parentElement.hidden = !diagnostics;
  els.diagnosticSample.textContent = diagnostics
    ? `Win rate 95% CI ${confidenceRange(diagnostics.sample.ci95)} · ${diagnostics.sample.trials} attempts` : "";
  els.modelBuildStatus.textContent = diagnostics?.modelBuild.label ?? "";
  if (!diagnostics) {
    els.confidenceBadge.textContent = "none";
    renderSimpleList(els.whyResultList, []);
    renderSimpleList(els.sanityChecksList, []);
    renderSimpleList(els.mechanicWarningsList, []);
    renderSimpleList(els.observationMismatch, []);
    renderSimpleList(els.extremeStatsList, []);
    return;
  }

  const confidence = diagnostics.confidence ?? {};
  els.confidenceBadge.textContent = `Estimate confidence: ${confidence.label ?? confidence.level ?? "none"}`;
  els.confidenceBadge.className = `counter confidence-badge ${confidence.level ?? "unknown"}`;
  renderSimpleList(els.whyResultList, (diagnostics.why ?? []).slice(0, 6).map((item) => ({
    title: item.title ?? item.code,
    detail: item.detail ?? item.code,
  })));
  renderSimpleList(els.sanityChecksList, (diagnostics.sanityChecks ?? []).map((item) => ({
    title: `${item.status}: ${item.title}`,
    detail: item.detail,
  })));
  renderSimpleList(els.mechanicWarningsList, (diagnostics.warnings ?? []).map((item) => ({
    title: `${item.severity}: ${item.title}`,
    detail: item.detail,
  })));
  renderObservation(diagnostics);
  renderSimpleList(els.extremeStatsList, (diagnostics.extremes ?? []).slice(0, 8).map((item) => ({
    title: `${item.severity}: ${item.stat}`,
    detail: item.interpretation,
  })));
}

function renderObservation(diagnostics) {
  const observation = diagnostics?.observations?.[els.observedOutcomeSelect.value] ?? diagnostics?.observation;
  renderSimpleList(els.observationMismatch, observation && observation.status !== "none"
    ? [{ title: `${observation.status}: ${observation.code}`, detail: observation.detail }] : []);
}

function renderAssumptionComparisons(items = []) {
  const sample = document.getElementById("assumptionSample");
  sample.hidden = items.length === 0;
  sample.textContent = items.length ? `${items[0].trials} paired trials` : "";
  els.assumptionComparisonTable.innerHTML = "";
  for (const item of items) {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${escapeHtml(item.label ?? item.id)}</td>
      <td>${percent(item.winRate)}</td>
      <td>${signedPercent(item.deltaWinRate)}</td>
      <td>${percent(item.timeoutRate)}</td>
      <td>${seconds(item.p90Seconds, item.p90Censored)}</td>
      <td>${escapeHtml(item.problem ?? "none")}</td>
    `;
    els.assumptionComparisonTable.append(row);
  }
}

function renderFightTrace(trace) {
  const windowSeconds = Math.min(120, Math.max(5, els.traceSecondsInput.valueAsNumber || 60));
  const events = trace?.events.filter((event) => event.time <= windowSeconds) ?? [];
  if (events.length === 0) {
    renderSimpleList(els.fightTraceList, []);
    els.fightTraceList.textContent = "No trace";
    return;
  }
  renderSimpleList(els.fightTraceList, events.slice(0, 24).map((event) => ({
    title: `${seconds(event.time)} ${event.event}`,
    detail: `${traceAction(event)} | HP P ${formatNumber(event.playerHp)} / E ${formatNumber(event.enemyHp)} | dmg P/E ${formatNumber(event.damage?.player?.total)} / ${formatNumber(event.damage?.enemy?.total)} | status ${traceStatuses(event.statuses)}`,
  })));
}

function traceAction(event) {
  if (event.winner) return `${event.winner}: ${event.reason}`;
  if (event.action?.type) return `${event.attackerSide}->${event.defenderSide} ${event.action.type}`;
  return event.attackerSide ? `${event.attackerSide}->${event.defenderSide}` : "snapshot";
}

function traceStatuses(statuses = {}) {
  const format = (side) => Object.entries(side ?? {})
    .filter(([, value]) => Number(value) > 0)
    .slice(0, 4)
    .map(([key, value]) => `${key}:${formatNumber(value)}`)
    .join(", ") || "none";
  return `P ${format(statuses.player)} / E ${format(statuses.enemy)}`;
}

function renderNextAction(analysis) {
  const action = analysis.nextAction;
  els.nextActionBody.className = "next-action-body";
  els.nextActionBody.innerHTML = `
    <h2>${escapeHtml(action.title)}</h2>
    <span>${escapeHtml(action.detail)}</span>
  `;
  if (action.type !== "uncertain") return;
  const selectedTrials = Number(els.trialsSelect.value) || 0;
  const nextTrials = Array.from(els.trialsSelect.options, (option) => Number(option.value))
    .find((count) => count > action.trials && count >= selectedTrials);
  if (!nextTrials) {
    els.nextActionBody.querySelector("h2").textContent = "Fight odds remain close to 50%";
    return;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mini-button";
  button.textContent = `Run ${nextTrials} trials`;
  button.addEventListener("click", () => {
    selectTarget(action.targetId);
    els.trialsSelect.value = String(nextTrials);
    analyzeIfReady();
  });
  els.nextActionBody.append(button);
}

function renderSketchDelta(analysis) {
  const delta = analysis?.activeDeltas?.[state.selectedSketchId];
  if (!delta) {
    els.sketchDeltaName.textContent = "none";
    renderSimpleList(els.sketchDeltaBody, []);
    els.sketchDeltaBody.textContent = "Select a sketch from the active run";
    return;
  }
  els.sketchDeltaName.textContent = delta.name ?? delta.id;
  renderSimpleList(els.sketchDeltaBody, [
    {
      title: "Target win rate",
      detail: `${percent(delta.winRate)} (${signedPercent(delta.winRateDelta)}) | p90 ${seconds(delta.p90Seconds, delta.p90Censored)} (${delta.p90Delta == null ? "change unknown" : signedSeconds(delta.p90Delta)})`,
    },
    {
      title: "Stat rewards",
      detail: (delta.statRewards ?? []).map((item) => `${item.statName} ${signedNumber(item.amount)}`).join(", ") || "none",
    },
    {
      title: "Currency",
      detail: (delta.currencyRewards ?? []).map((item) => `${item.name} ${formatNumber(item.amount)}`).join(", ") || "none",
    },
  ]);
}

function renderRedrawFarmPlans(result, target) {
  els.redrawFarmTarget.textContent = result?.targetName ?? target?.name ?? "";
  els.redrawFarmPlans.replaceChildren();
  const messages = {
    missing_draw_settings: "This export has no redraw rarity chances. Load a full save to estimate board odds.",
    redraw_limit: "This universe has reached its redraw limit.",
    target_unavailable: "The selected target is unavailable for a new fight.",
    outside_draw_pool: "The target cannot appear with the saved redraw settings.",
    target_not_sampled: "The target did not appear in the boards used to search for routes.",
    insufficient_confirmation_trials: `Even an all-winning sample of ${result?.targetTrials} fights cannot confirm this goal at 95% confidence. Choose a lower win goal.`,
    unsupported_culling: "Another fight can remove a required draft. The search could not verify a safe farm order.",
    not_found: "The search found no farm order that reached the selected win chance.",
  };
  const note = [];
  let summary = target ? "The redraw forecast is unavailable for this simulation." : "Load a save and choose a target to see possible boards.";
  if (result) {
    summary = messages[result.status] ?? "";
    if (result.anyPlanOdds) {
      summary = `Target win goal: ${percent(result.goal)}.`;
      if (result.plans.length > 1) summary += ` Chance of drawing at least one of these setups: ${boardChance(result.anyPlanOdds)}.`;
    }
    if (result.targetOdds) {
      if (!result.plans.length) note.push(`Target win goal: ${percent(result.goal)}. Target appeared on ${result.targetOdds.hits.toLocaleString("en-US")} of ${result.targetOdds.draws.toLocaleString("en-US")} independent redraws.`);
      note.push(result.basis === "steam_redraw" ? "Starts with reset Steam stats and saved fundamentals, before purchases or tools."
        : "Uses exported player stats as the estimated starting build, before new purchases or tools.");
      if (result.limited || result.status === "not_found") note.push("The search covers a limited set of routes. Other boards or longer routes may work.");
      if (result.skippedCulling && result.plans.length) note.push("Routes requiring uncertain sketch removals were skipped.");
      if (result.skippedProjection) note.push("Some rewards exceeded the simulation range.");
    }
  }
  els.redrawFarmSummary.textContent = summary;
  els.redrawFarmNote.textContent = note.join(" ");
  els.redrawFarmNote.hidden = !note.length;
  for (const [i, plan] of (result?.plans ?? []).entries()) {
    const details = document.createElement("details");
    details.open = i === 0;
    const heading = document.createElement("summary");
    const names = document.createElement("strong");
    names.textContent = plan.required.map((sketch) => sketch.name).join(" + ");
    const odds = document.createElement("span");
    odds.textContent = plan.boardOdds.hits ? `${boardChance(plan.boardOdds)} per redraw` : boardChance(plan.boardOdds);
    heading.append(names, odds);
    const steps = document.createElement("ol");
    for (const stage of plan.stages) {
      const step = document.createElement("li");
      step.textContent = `Farm ${stage.name} × ${stage.wins}`;
      steps.append(step);
    }
    const fight = document.createElement("li");
    fight.textContent = `Fight ${result.targetName} · ${percent(plan.targetWinRate)} win chance`;
    steps.append(fight);
    const evidence = document.createElement("p");
    const interval = confidenceRange(plan.boardOdds.ci95);
    const facts = [`Board found in ${plan.boardOdds.hits.toLocaleString("en-US")}/${plan.boardOdds.draws.toLocaleString("en-US")} redraws (95% CI ${interval}).`];
    const certain = plan.required.filter((sketch) => sketch.alwaysDrawn);
    if (certain.length) facts.unshift(`Always drawn with these settings: ${certain.map((sketch) => sketch.name).join(", ")}.`);
    if (result.hasMinimums) facts.push(plan.minimumOdds
      ? `Among draws meeting your saved rarity minimums: ${boardChance(plan.minimumOdds)} (${plan.minimumOdds.hits}/${plan.minimumOdds.draws}).`
      : "No sampled draws met your saved rarity minimums.");
    if (plan.wins) facts.push(`Target odds assume all ${plan.wins} farm ${plan.wins === 1 ? "win" : "wins"}. Lowest estimated farm fight chance: ${percent(plan.minHelperWinRate)}.`);
    else facts.push("No farming needed for this goal.");
    evidence.textContent = facts.join(" ");
    details.append(heading, steps, evidence);
    els.redrawFarmPlans.append(details);
  }
}

function boardChance(odds) {
  if (!odds.hits) return `unseen in ${odds.draws.toLocaleString("en-US")} draws`;
  return odds.rate.toLocaleString("en-US", { style: "percent", maximumFractionDigits: odds.rate < 0.001 ? 3 : 1 });
}

function renderRollWishlist(wishlist) {
  const items = wishlist?.items ?? [];
  els.rollWishlistSummary.textContent = wishlist
    ? `${items.length}/${wishlist.candidateCount ?? 0} shown`
    : "none";
  if (items.length === 0) {
    renderSimpleList(els.rollWishlistList, []);
    els.rollWishlistList.textContent = wishlist ? "No positive non-guaranteed hits found" : "No data";
    return;
  }
  renderSimpleList(els.rollWishlistList, items.map((item, index) => ({
    title: `${index + 1}. ${item.name} [${item.rarity}]`,
    detail: [
      `${item.feasibility}`,
      `target ${percent(item.targetWinRate)} (${signedPercent(item.targetWinRateDelta)})`,
      `kill ${percent(item.candidateWinRate)}`,
      `p90 ${seconds(item.p90Seconds, item.p90Censored)}`,
      item.rollShare == null ? "redraw chance unavailable" : `estimated redraw chance ${percent(item.rollShare)}`,
      rewardSummary(item),
    ].filter(Boolean).join(" | "),
  })));
}

function rewardSummary(item) {
  const stats = (item.statRewards ?? [])
    .map((reward) => `${reward.name} ${signedNumber(reward.amount)}`)
    .join(", ");
  const currencies = (item.currencyRewards ?? [])
    .map((reward) => `${reward.name} ${formatNumber(reward.amount)}`)
    .join(", ");
  return [stats, currencies].filter(Boolean).join(" / ");
}

function renderRoutePlanner() {
  if (!state.routeIds.some((id) => !state.hiddenSketchIds.has(id))) {
    els.routePlannerList.className = "breakdown-list empty-state";
    els.routePlannerList.textContent = "No route";
    return;
  }
  els.routePlannerList.className = "breakdown-list";
  els.routePlannerList.innerHTML = "";
  state.routeIds.forEach((id, index) => {
    if (state.hiddenSketchIds.has(id)) return;
    const active = state.activeSketches.find((item) => item.id === id);
    const row = document.createElement("div");
    row.className = "route-item";
    row.innerHTML = `
      <span><strong>${els.routePlannerList.childElementCount + 1}. ${escapeHtml(active?.name ?? id)}</strong><small>${escapeHtml(id)}</small></span>
      <button class="mini-button" type="button" title="Remove from route" data-tooltip="Remove from route">Remove</button>
    `;
    row.querySelector("button").addEventListener("click", () => {
      state.routeIds.splice(index, 1);
      renderRoutePlanner();
      scheduleAnalyze();
    });
    els.routePlannerList.append(row);
  });
}

function renderRoutePreview(preview) {
  const steps = preview?.steps ?? [];
  let targetStatus = "";
  if (preview?.targetAvailableNow === false) targetStatus = " · target unavailable this run";
  else if (preview?.targetAvailableAfterRoute === false) {
    targetStatus = preview.targetAvailabilityReasonAfterRoute === "max_victories"
      ? " · target capped after route" : " · route removes target from this run";
  }
  els.routePreviewSummary.textContent = steps.length === 0 ? "none" : `${steps.length} steps · assuming victories${targetStatus}`;
  if (steps.length === 0) {
    renderSimpleList(els.routePreviewList, []);
    els.routePreviewList.textContent = "No route";
    return;
  }
  renderSimpleList(els.routePreviewList, steps.map((step) => {
    const changes = (step.availabilityChanges ?? []).map(({ id, retired }) => {
      const name = state.targetOptions.find((entry) => entry.id === id)?.name ?? id;
      return `${retired ? "Retired" : "Removed from this run"}: ${name}`;
    });
    return {
      title: `${step.index}. ${step.name}${step.status === "skipped_max_victories" ? " (victory limit reached)" : step.availabilityReason ? ` (${compactDecision(step.availabilityReason)})` : ""}`,
      detail: [`target win ${percent(step.targetWinRate)} | p90 ${seconds(step.p90Seconds, step.p90Censored)} | atk ${formatNumber(step.finalStats?.attack)} | hp ${formatNumber(step.finalStats?.maxHp)}`, ...changes].join(" | "),
    };
  }));
}

function renderBuildComparison(items) {
  els.buildComparison.innerHTML = "";
  for (const item of items) {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${escapeHtml(item.label)}</td>
      <td>${escapeHtml(item.targetName)}</td>
      <td>${item.winRate == null ? "--" : percent(item.winRate)}</td>
      <td>${confidenceRange(item.winRateCi95)}</td>
      <td>${item.p90Seconds == null ? "--" : seconds(item.p90Seconds, item.p90Censored)}</td>
      <td>${escapeHtml(item.problem ?? "none")}</td>
    `;
    els.buildComparison.append(row);
  }
}

function renderTargetComparisons(items = []) {
  els.fullCompareTable.innerHTML = "";
  for (const item of items) {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${item.source === "key_target" ? "Key" : "Run"}</td>
      <td>${escapeHtml(item.name)}</td>
      <td>${escapeHtml(item.rarity)}</td>
      <td>${percent(item.winRate)}</td>
      <td>${confidenceRange(item.winRateCi95)}</td>
      <td>${seconds(item.p90Seconds, item.p90Censored)}</td>
      <td>${escapeHtml(item.problem ?? "none")}</td>
    `;
    row.addEventListener("click", () => {
      selectTarget(item.id);
      analyzeIfReady();
    });
    els.fullCompareTable.append(row);
  }
}

function renderStrategyPlan(plan) {
  renderFramedQ(plan?.framedQ);
  if (!plan) {
    els.strategySummary.textContent = "none";
    els.strategyDecision.textContent = "--";
    els.strategyReadiness.textContent = "--";
    els.strategySoftcap.textContent = "--";
    els.strategySoftcapReason.textContent = "--";
    els.strategyFarmGoal.textContent = "--";
    els.strategyFarmEta.textContent = "--";
    renderSimpleList(els.strategyOpusList, []);
    renderSimpleList(els.strategyDecisionsList, []);
    renderSimpleList(els.strategyProfileList, []);
    renderEconomyPlan(null);
    return;
  }

  const winRate = plan.approach?.winRate;
  const interval = winRate?.decision === "increase_trials" && winRate.ci95Lower != null && winRate.ci95Upper != null
    ? ` | 95% CI ${percent(winRate.ci95Lower)}–${percent(winRate.ci95Upper)}` : "";
  const qGap = plan.approach?.resources?.quintessence;
  const farmGoal = plan.farmPlan?.goal ?? {};
  els.strategySummary.textContent = plan.profile?.label ?? plan.target?.name ?? "strategy";
  els.strategyDecision.textContent = compactDecision(plan.approach?.decision);
  els.strategyReadiness.textContent = `win ${percent(winRate?.current)} / ${percent(winRate?.target)}${interval}${qGap?.goal == null ? "" : ` | missing Q ${formatNumber(qGap.missing)}`}`;
  els.strategySoftcap.textContent = compactDecision(plan.softcap?.decision);
  const softcapReason = describeDecisionReason(plan.softcap?.reason);
  els.strategySoftcapReason.textContent = plan.softcap?.secondsToSoftcap == null
    ? softcapReason : `${seconds(plan.softcap.secondsToSoftcap)} | ${softcapReason}`;
  els.strategyFarmGoal.textContent = farmGoal.type === "currency"
    ? farmGoal.currency
    : compactDecision(farmGoal.type);
  els.strategyFarmEta.textContent = farmGoal.estimatedSeconds == null
    ? `missing ${formatNumber(farmGoal.missing)}`
    : `missing ${formatNumber(farmGoal.missing)} | ETA ${seconds(farmGoal.estimatedSeconds)}`;

  renderSimpleList(
    els.strategyOpusList,
    (plan.opusValues ?? []).slice(0, 5).map((item) => ({
      title: item.name ?? item.id,
      detail: `score ${formatNumber(item.score)} | currency ${formatNumber(item.currencyScore)} | stat ${formatNumber(item.statScore)}`,
    })),
  );

  const bestBooster = plan.boosters?.recommendation;
  const stop = plan.stopFarming;
  const farmRoute = stop?.targetStep && stop.curve.slice(0, stop.targetStep).map((step) => step.name).join(" → ");
  renderSimpleList(els.strategyDecisionsList, [
    {
      title: "Profile",
      detail: `${plan.profile?.id ?? "custom"} | ${plan.profile?.mode?.id ?? "auto"} | ${profileProgressLabel(plan.profileProgress)}`,
    },
    {
      title: "If farming for the planning target",
      detail: farmRoute ? `Win in order: ${farmRoute}` : `${compactDecision(stop?.decision)} | ${describeDecisionReason(stop?.reason)}`,
    },
    {
      title: "If looking for a Masterpiece",
      detail: `${compactDecision(plan.masterpieceRoll?.decision)} | ${describeDecisionReason(plan.masterpieceRoll?.reason)}`,
    },
    {
      title: "If finishing this run",
      detail: `${compactDecision(plan.runCompletion?.decision)} | ${describeDecisionReason(plan.runCompletion?.reason)}`,
    },
    {
      title: "Booster",
      detail: bestBooster ? `${bestBooster.ids.join(", ")} · win route ${percent(bestBooster.routeWinRate)} · ${bestBooster.jointWinRate == null ? "target unavailable this run" : "win route and target " + percent(bestBooster.jointWinRate)}`
        : plan.boosters?.choices?.length ? "No booster route improved the forecast" : "No eligible booster route",
    },
  ]);

  renderSimpleList(
    els.strategyProfileList,
    (plan.profileComparison ?? []).map((item) => ({
      title: `${item.label ?? item.id} | ${item.mode}`,
      detail: `runs ${nullableNumber(item.estimatedRuns)} | redraws ${nullableNumber(item.estimatedRedraws)} | best ${item.bestSketchId ?? "none"}`,
    })),
  );
  renderEconomyPlan(plan.economy, plan.runEV);
}

function renderFramedQ(plan) {
  const panel = document.querySelector("#framedQPlan");
  panel.hidden = !plan;
  if (!plan) return;
  const { verdict, target, coverage, rows, details } = describeFramedQ(plan);
  panel.querySelector("p").textContent = [target, verdict, coverage].filter(Boolean).join(" ");
  const comparison = panel.querySelector("dl");
  comparison.replaceChildren();
  for (const { title, detail } of rows) {
    const term = document.createElement("dt");
    const value = document.createElement("dd");
    term.textContent = title;
    value.textContent = detail;
    comparison.append(term, value);
  }
  panel.querySelector("details").hidden = !details.length;
  panel.querySelector("ul").replaceChildren(...details.map(text => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
}

function renderEconomyPlan(economy, runEV) {
  if (!economy) {
    renderSimpleList(els.economyBuyList, []);
    renderSimpleList(els.economyBottleneckList, []);
    renderSimpleList(els.economyForecastList, []);
    renderSimpleList(els.economyWasteList, []);
    return;
  }

  const buyRows = [
    ...(economy.purchasePlan?.buyNow ?? []).map((item) => ({
      title: `${item.statName} L${item.nextLevel}`,
      detail: `${item.currency} ${formatNumber(item.cost)} | ROI ${formatNumber(item.roi)}`,
    })),
    ...(economy.purchasePlan?.delay ?? []).slice(0, 4).map((item) => ({
      title: `Delay ${item.statName} L${item.nextLevel}`,
      detail: `${item.currency} ${formatNumber(item.currentCurrency)} / ${formatNumber(item.cost)}`,
    })),
  ];
  renderSimpleList(els.economyBuyList, buyRows.slice(0, 8));

  renderSimpleList(
    els.economyBottleneckList,
    (economy.bottlenecks ?? []).slice(0, 8).map((item) => ({
      title: item.currency,
      detail: `${compactDecision(item.reason)} | missing ${formatNumber(item.missing)} | ETA ${item.secondsToClear == null ? "unknown" : seconds(item.secondsToClear)}`,
    })),
  );

  renderSimpleList(
    els.economyForecastList,
    (economy.currencyForecasts ?? []).slice(0, 8).map((item) => {
      const ev = runEV.currencies[item.currency];
      const fullRoute = ev?.passiveExpectedPerRun === null ? "full route (battle only)" : "full route";
      const window = runEV.windowTimingIncomplete ? "timed rewards in" : "in";
      const goal = item.goal == null ? "" : ` | goal ${formatNumber(item.goal)} | runs ${nullableNumber(item.runsToGoal)}`;
      return {
        title: item.currency,
        detail: `${formatNumber(ev?.expected ?? 0)} ${window} ${seconds(runEV.windowSeconds)} | ${formatNumber(item.expectedPerRun)} ${fullRoute} | ${formatNumber(item.perSecond)}/s${goal}`,
      };
    }),
  );

  renderSimpleList(
    els.economyWasteList,
    (economy.wastedRewards ?? []).slice(0, 8).map((item) => ({
      title: item.name ?? item.id,
      detail: `${compactDecision(item.reason)} | ${item.detail ?? ""}`,
    })),
  );
}

function renderSimpleList(container, items) {
  container.innerHTML = "";
  if (!items || items.length === 0) {
    container.className = "breakdown-list empty-state";
    container.textContent = "No data";
    return;
  }
  container.className = "breakdown-list";
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "breakdown-item";
    row.innerHTML = `<strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span>`;
    container.append(row);
  }
}

function pushHistory(analysis, replay) {
  const history = readHistory();
  history.unshift({
    at: new Date().toLocaleString("en-US"),
    edition: analysis.bundle.platform === "steam" ? `Steam ${analysis.bundle.gameVersion}` : "Legacy web",
    target: analysis.target.name,
    winRate: analysis.result.winRate,
    decision: analysis.recommendation.action,
    assumedCount: analysis.assumedVictoryIds.length,
    replay,
  });
  storage.setItem("rd-sim-history", JSON.stringify(history.slice(0, 12)));
}

function renderHistory() {
  const history = readHistory();
  els.historyList.innerHTML = "";
  if (history.length === 0) {
    els.historyList.className = "history-list empty-state";
    els.historyList.textContent = "No history";
    return;
  }
  els.historyList.className = "history-list";
  for (const item of history) {
    const row = document.createElement("div");
    row.className = "history-item";
    row.innerHTML = `
      <div>
        <strong>${escapeHtml(item.target)}</strong>
        <span>${escapeHtml(item.edition ?? "Legacy web")} | ${escapeHtml(item.at)} | ${escapeHtml(item.decision)} | kills ${escapeHtml(item.assumedCount)}</span>
      </div>
      <strong>${percent(item.winRate)}</strong>
    `;
    if (item.replay?.settings && item.replay.saveHash && item.replay.catalogHash) {
      const { settings } = item.replay;
      const details = document.createElement("span");
      const version = item.replay.modelVersion;
      details.textContent = `Seed ${settings.seed} · trials ${settings.trials} · limit ${settings.maxSeconds} s · ${version ? "model " + version : "model version unknown"}`;
      if (version && state.modelVersion && version !== state.modelVersion) {
        details.textContent += ` · replay unavailable with model ${state.modelVersion}`;
      }
      row.firstElementChild.append(details);
      if (version && version === state.modelVersion) {
        const repeat = document.createElement("button");
        repeat.type = "button";
        repeat.className = "mini-button";
        repeat.textContent = "Repeat analysis";
        repeat.disabled = state.isBusy;
        repeat.addEventListener("click", () => analyze({ replay: item.replay }));
        row.append(repeat);
      }
    }
    els.historyList.append(row);
  }
}

function readHistory() {
  try {
    const stored = JSON.parse(storage.getItem("rd-sim-history") ?? "[]");
    return Array.isArray(stored) ? stored.filter((item) => item && typeof item === "object") : [];
  } catch {
    return [];
  }
}

function addRouteId(id) {
  if (!id) return;
  state.routeIds.push(id);
}

function selectTarget(id) {
  if (!state.targetOptions.some((target) => target.id === id)) return;
  els.targetFilterInput.value = "";
  renderTargetOptions();
  const option = [...els.targetSelect.options].find((item) => item.value === id);
  if (option) option.selected = true;
}

function toggleFullCompare() {
  if (document.body.dataset.functionTab !== "compare-history") {
    setFunctionTab("compare-history");
    els.fullComparePanel.classList.remove("hidden");
    return;
  }
  els.fullComparePanel.classList.toggle("hidden");
}

function applyStrategyPreset(preset) {
  const setTargetIfExists = (id) => {
    if (state.targetOptions.some((target) => target.id === id)) selectTarget(id);
  };

  if (preset === "farm-q") {
    els.strategyProfileSelect.value = "farm-q";
    els.strategyModeSelect.value = "safe-farm";
    els.strategyGoalQInput.value = "";
    els.strategyGoalCurrencyInput.value = "";
    els.strategySoftcapSecondsInput.value = "";
    els.strategyFarmSecondsInput.value = "3600";
  } else if (preset === "farm-currency") {
    els.strategyProfileSelect.value = "farm-photon";
    els.strategyModeSelect.value = "greedy-farm";
    els.strategyGoalQInput.value = "";
    els.strategyGoalCurrencyInput.value = "Photon=1e230";
    els.strategySoftcapSecondsInput.value = "600";
    els.strategyFarmSecondsInput.value = "3600";
  } else if (preset === "masterpiece") {
    setTargetIfExists("duct_taped_banana");
    els.strategyProfileSelect.value = "3-masterpiece";
    els.strategyModeSelect.value = "redraw-fishing";
    els.strategyGoalQInput.value = "";
    els.strategyGoalCurrencyInput.value = "Photon=1e230";
    els.strategySoftcapSecondsInput.value = "900";
    els.strategyFarmSecondsInput.value = "3600";
  } else if (preset === "paragon") {
    setTargetIfExists("transcendent_paragon");
    els.strategyProfileSelect.value = "transcendent-paragon";
    els.strategyModeSelect.value = "boss-approach";
    els.strategyGoalQInput.value = "1e230";
    els.strategyGoalCurrencyInput.value = "";
    els.strategySoftcapSecondsInput.value = "1800";
    els.strategyFarmSecondsInput.value = "7200";
  } else if (preset === "finish-run") {
    els.strategyProfileSelect.value = "";
    els.strategyModeSelect.value = "";
    els.strategyGoalQInput.value = "";
    els.strategyGoalCurrencyInput.value = "";
    els.strategySoftcapSecondsInput.value = "";
    els.strategyFarmSecondsInput.value = "1800";
  }
  scheduleAnalyze();
}

function setMobileTab(tab) {
  document.body.dataset.mobileTab = tab;
  for (const button of els.mobileTabBar.querySelectorAll("[data-mobile-tab]")) {
    const selected = button.dataset.mobileTab === tab;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
}

function setFunctionTab(tab) {
  const validTabs = ["results", "run", "strategy", "diagnostics", "compare-history"];
  const normalized = validTabs.includes(tab) ? tab : "results";
  document.body.dataset.functionTab = normalized;
  storage.setItem("rd-sim-function-tab", normalized);
  for (const button of els.functionTabBar.querySelectorAll("[data-function-tab]")) {
    const selected = button.dataset.functionTab === normalized;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
}

function applyDensityMode(mode) {
  const normalized = ["comfortable", "compact", "dense"].includes(mode) ? mode : "comfortable";
  document.body.dataset.density = normalized;
  els.densityModeSelect.value = normalized;
  storage.setItem("rd-sim-density", normalized);
}

function renderUiDiagnostics() {
  if (!els.uiDiagnosticsList) return;
  const diagnostics = collectUiDiagnostics();
  const warnings = diagnostics.filter((item) => item.severity !== "ok");
  els.uiDiagnosticsBadge.textContent = warnings.length === 0 ? "OK" : `${warnings.length} warnings`;
  els.uiDiagnosticsBadge.className = `counter confidence-badge ${warnings.length === 0 ? "high" : "medium"}`;

  const rows = diagnostics.length === 0
    ? [{ title: "No UI gaps detected", detail: "Dark theme, labels, tooltips and layout checks passed.", severity: "ok" }]
    : diagnostics;
  els.uiDiagnosticsList.innerHTML = "";
  els.uiDiagnosticsList.className = "breakdown-list";
  for (const item of rows) {
    const row = document.createElement("div");
    row.className = "breakdown-item";
    row.dataset.severity = item.severity ?? "ok";
    row.innerHTML = `<strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span>`;
    els.uiDiagnosticsList.append(row);
  }
}

function collectUiDiagnostics() {
  const diagnostics = [];
  const requiredIds = [
    "resourceStrip",
    "currentSpecsPanel",
    "saveInput",
    "saveFile",
    "targetSelect",
    "trialsSelect",
    "densityModeSelect",
    "activeSketches",
    "strategyPresetButtons",
    "uiDiagnosticsPanel",
    "uiDiagnosticsBadge",
    "uiDiagnosticsList",
    "protocolRail",
  ];
  for (const id of requiredIds) {
    if (!document.getElementById(id)) {
      diagnostics.push({
        severity: "error",
        title: `Missing #${id}`,
        detail: "A required UI surface is missing from the page.",
      });
    }
  }

  const namelessControls = [...document.querySelectorAll("button,input,select,textarea")]
    .filter((control) => !control.closest("[hidden]"))
    .filter((control) => {
      if (control.id && document.querySelector(`label[for="${control.id}"]`)) return false;
      if (control.closest("label")) return false;
      const aria = control.getAttribute("aria-label");
      const title = control.getAttribute("title");
      const tooltip = control.dataset.tooltip;
      const text = control.textContent?.trim();
      return !aria && !title && !tooltip && !text;
    });
  if (namelessControls.length > 0) {
    diagnostics.push({
      severity: "warning",
      title: "Missing accessible labels",
      detail: `${namelessControls.length} controls need visible text, title, aria-label or tooltip.`,
    });
  }

  const tooltipGaps = [...document.querySelectorAll(".icon-only, .protocol-card, [data-strategy-preset], #clearRouteButton")]
    .filter((control) => !control.dataset.tooltip);
  if (tooltipGaps.length > 0) {
    diagnostics.push({
      severity: "warning",
      title: "Missing tooltips",
      detail: `${tooltipGaps.length} icon/planner controls need sketchbook tooltips.`,
    });
  }

  const bodyColor = window.getComputedStyle(document.body).backgroundColor;
  if (bodyColor === "rgb(255, 255, 255)" || bodyColor === "rgb(251, 249, 246)") {
    diagnostics.push({
      severity: "error",
      title: "Light page background",
      detail: `Body background is ${bodyColor}; expected the dark paper token.`,
    });
  }

  const viewportWidth = document.documentElement.clientWidth;
  const overflowItems = [...document.body.querySelectorAll("*")]
    .filter((element) => !element.closest(".table-wrap"))
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && (rect.right > viewportWidth + 2 || rect.left < -2));
  if (overflowItems.length > 0) {
    const worst = overflowItems
      .map(({ element, rect }) => ({
        name: element.id ? `#${element.id}` : element.className ? `.${String(element.className).split(/\s+/)[0]}` : element.tagName.toLowerCase(),
        overflow: Math.max(rect.right - viewportWidth, -rect.left),
      }))
      .sort((a, b) => b.overflow - a.overflow)[0];
    diagnostics.push({
      severity: "warning",
      title: "Horizontal overflow",
      detail: `${Math.ceil(worst.overflow)}px overflow near ${worst.name}. Check fixed widths or long labels.`,
    });
  }

  const density = document.body.dataset.density;
  if (!["comfortable", "compact", "dense"].includes(density)) {
    diagnostics.push({
      severity: "warning",
      title: "Density mode missing",
      detail: "Set comfortable, compact or dense density so large run lists remain usable.",
    });
  }

  return diagnostics;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw new Error(data.error ?? "API error");
  return data;
}

function setBusy(isBusy) {
  state.isBusy = isBusy;
  for (const button of els.historyList.querySelectorAll("button")) button.disabled = isBusy;
  const retryTrials = els.nextActionBody.querySelector("button");
  if (retryTrials) retryTrials.disabled = isBusy;
  els.analyzeButton.disabled = isBusy;
  els.runAnalyzeButton.disabled = isBusy;
  els.steamSlotButton.disabled = isBusy;
  els.startSteamButton.disabled = isBusy;
  els.startFileButton.disabled = isBusy;
  els.importBundleButton.disabled = isBusy;
  els.targetSelect.disabled = isBusy;
  els.saveInput.disabled = isBusy;
  els.saveFile.disabled = isBusy;
  if (!isBusy && state.pendingAnalysis) {
    state.pendingAnalysis = false;
    analyzeIfReady();
  }
}

function showMessage(message, kind = "error") {
  els.messageBar.classList.remove("hidden");
  els.messageBar.classList.toggle("ok", kind === "ok");
  els.messageBar.classList.toggle("error", kind !== "ok");
  els.messageBar.textContent = message;
}

function hideMessage() {
  els.messageBar.classList.add("hidden");
  els.messageBar.classList.remove("ok", "error");
}

function percent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return `${(number * 100).toFixed(1)}%`;
}

function confidenceRange(interval) {
  if (!Number.isFinite(interval?.lower) || !Number.isFinite(interval?.upper)) return "--";
  return percent(interval.lower) + "–" + percent(interval.upper);
}

function signedPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "+0.0%";
  return `${number >= 0 ? "+" : ""}${(number * 100).toFixed(1)}%`;
}

function seconds(value, censored = false) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return `${censored ? "≥" : ""}${number.toFixed(1)}s`;
}

function signedSeconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "+0.0s";
  return `${number >= 0 ? "+" : ""}${number.toFixed(1)}s`;
}

function formatNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  if (Math.abs(number) >= 1e9 || Math.abs(number) < 0.001 && number !== 0) return number.toExponential(2);
  if (Math.abs(number) >= 1e6) return `${(number / 1e6).toFixed(2)}M`;
  if (Math.abs(number) >= 1e3) return `${(number / 1e3).toFixed(2)}K`;
  return `${Math.round(number * 1000) / 1000}`;
}

function nullableNumber(value) {
  return value == null ? "n/a" : formatNumber(value);
}

function profileProgressLabel(progress) {
  if (!progress) return "no ETA";
  return `runs ${nullableNumber(progress.averageRuns)} | redraws ${nullableNumber(progress.averageRedraws)}`;
}

function signedNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "+0";
  return `${number >= 0 ? "+" : ""}${formatNumber(number)}`;
}

function syncAssumptionsWithItems(items) {
  const limits = new Map(items.map((item) => [item.id, Math.max(0, Number(item.remainingToMax) || 0)]));
  for (const [id, count] of [...state.assumed]) {
    if (state.hiddenSketchIds.has(id)) continue;
    const limit = limits.get(id);
    if (limit == null || limit <= 0) {
      state.assumed.delete(id);
    } else {
      setAssumedCount(id, count, limit);
    }
  }
}

function getAssumedCount(id) {
  return state.assumed.get(id) ?? 0;
}

function setAssumedCount(id, value, maxCount) {
  const count = Math.min(Math.max(0, Math.floor(Number(value) || 0)), Math.max(0, Math.floor(Number(maxCount) || 0)));
  if (count <= 0) state.assumed.delete(id);
  else state.assumed.set(id, count);
}

function assumedVictoriesPayload() {
  return Object.fromEntries([...state.assumed].filter(([id, count]) => count > 0 && !state.hiddenSketchIds.has(id)));
}

function strategyFields() {
  return {
    strategyProfile: els.strategyProfileSelect, strategyMode: els.strategyModeSelect,
    targetWinRate: els.strategyWinGoal,
    compareProfiles: els.strategyCompareProfilesInput, goalQuintessence: els.strategyGoalQInput,
    goalCurrency: els.strategyGoalCurrencyInput, softcapSeconds: els.strategySoftcapSecondsInput,
    farmSeconds: els.strategyFarmSecondsInput, boosterCandidates: els.strategyBoosterCandidatesInput,
  };
}

function strategyOptionsPayload() {
  return Object.fromEntries(Object.entries(strategyFields()).map(([key, input]) => [key, input.value.trim()]));
}

function restoreAnalysisSettings(settings) {
  els.targetFilterInput.value = "";
  renderTargetOptions();
  els.targetSelect.value = settings.targetId;
  els.trialsSelect.value = settings.trials;
  els.maxSecondsInput.value = settings.maxSeconds;
  els.traceSecondsInput.value = settings.traceSeconds;
  els.observedOutcomeSelect.value = settings.observedOutcome;
  for (const [key, input] of Object.entries(strategyFields())) input.value = settings.strategyOptions[key] ?? "";
  state.routeIds = [...settings.routeIds];
  state.assumed = new Map(Object.entries(settings.assumedVictories));
  state.hiddenSketchIds = new Set(settings.hiddenSketchIds);
  state.selectedSketchId = null;
}

function compactDecision(value) {
  return String(value ?? "--").replaceAll("_", " ");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
