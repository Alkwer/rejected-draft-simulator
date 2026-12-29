import { initArtist, initUniverse } from "./artist.js";
import { createAnalysisHistory } from "./analysis-history.js";
import { initWhatIf } from "./what-if.js";
import { parseSaveEnvelope, isSteamSave } from "./save-format.js";
import { readAnalysisResponse } from "./analysis-response.js";
import { describeDecision, describeDecisionReason } from "./decision-reasons.js";
import { boardQDigits, boardQReason, boardWins, describeBoardQSwitch, describeFramedQ, describeForecastNotes, formatPendingQ,
  formatReportedNumber } from "./framed-q-summary.js";
import { initRedrawWatch } from "./redraw-watch.js";
import { initFarmCheckpoint } from "./farm-checkpoint.js";
import { initLongFarm } from "./long-farm.js";
import { initMeditation } from "./meditation.js";
import { initSlotFollow } from "./slot-follow.js";
import { initStatCurve } from "./stat-curve.js";
import { fightHealthChart, fightTimeChart } from "./fight-charts.js";
import { isOnBoard } from "./board-status.js";
import { initBoardTools } from "./board-tools.js";
import { decisionTone } from "./decision-tone.js";
import { boardAttemptDetails, boardAttemptNote, boardChainNote, boardWinChance, boardWinLabel, boardWinMeter } from "./board-odds.js";
import { initBatchSweep } from "./batch-sweep.js";
import { initDecisionExport } from "./decision-export.js";
import { renderPatchDiff } from "./patch-diff.js";
import { initSkillRanking } from "./skill-ranking.js";
import { initAppUpdate, initGameBuild } from "./game-build.js";
import { initAllPercent, initQPresets } from "./q-presets.js";
import { initAlertSettings, initRunJournal } from "./run-journal.js";
import { formatDuration } from "./run-journal-text.js";
import { initShortcuts } from "./shortcuts.js";
import { loadSketchArt, sketchArt } from "./sketch-art.js";
import { formatAmount, statLabel } from "./stat-format.js";
import { initViews, revealView, showView } from "./views.js";
import { renderUiDiagnostics as renderUiDiagnosticsPanel } from "./ui-diagnostics.js";

// Preserve changes for this page when browser storage is blocked or full.
const sessionStorageFallback = new Map();
// Opponents without a sampled win fold into one row once there are this many of them.
const ZERO_FOLD_SIZE = 8;
const RELIABLE_WIN_RATE = 0.8;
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
  specsSource: document.querySelector("#specsSource"),
  importBundleButton: document.querySelector("#importBundleButton"),
  analyzeButton: document.querySelector("#analyzeButton"),
  newSampleButton: document.querySelector("#newSampleButton"),
  runAnalyzeButton: document.querySelector("#runAnalyzeButton"),
  saveInput: document.querySelector("#saveInput"),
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
  riskTolerance: document.querySelector("#riskTolerance"),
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
  nextActionPanel: document.querySelector("#nextActionPanel"),
  nextActionArt: document.querySelector("#nextActionArt"),
  nextActionStats: document.querySelector("#nextActionStats"),
  reliableFights: document.querySelector("#reliableFights"),
  reliableRows: document.querySelector("#reliableRows"),
  nextMoveGoal: document.querySelector("#nextMoveGoal"),
  redrawWindow: document.querySelector("#redrawWindow"),
  pendingQGoal: document.querySelector("#pendingQGoal"),
  redrawMinutes: document.querySelector("#redrawMinutes"),
  forecastDetails: document.querySelector("#forecastDetails"),
  otherSave: document.querySelector("#otherSave"),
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
  sketchDeltaPanel: document.querySelector("#sketchDeltaPanel"),
  sketchDeltaBody: document.querySelector("#sketchDeltaBody"),
  rollWishlistSummary: document.querySelector("#rollWishlistSummary"),
  rollWishlistList: document.querySelector("#rollWishlistList"),
  redrawFarmTarget: document.querySelector("#redrawFarmTarget"),
  redrawFarmSummary: document.querySelector("#redrawFarmSummary"),
  redrawFarmPlans: document.querySelector("#redrawFarmPlans"),
  redrawFarmNote: document.querySelector("#redrawFarmNote"),
  routePreviewSummary: document.querySelector("#routePreviewSummary"),
  buildComparison: document.querySelector("#buildComparison"),
  uiDiagnosticsBadge: document.querySelector("#uiDiagnosticsBadge"),
  uiDiagnosticsList: document.querySelector("#uiDiagnosticsList"),
  fullCompareTable: document.querySelector("#fullCompareTable"),
  historyList: document.querySelector("#historyList"),
  clearHistoryButton: document.querySelector("#clearHistoryButton"),
};

const state = {
  assumed: new Map(),
  routeIds: [],
  hiddenSketchIds: new Set(),
  targetOptions: [],
  chosenPlanningTarget: null,
  restoredTargetId: null,
  forecastTargetId: null,
  manuallySelectedGoal: false,
  refineBoard: false,
  assumedWinLimit: null,
  routeStepLimit: null,
  activeSketches: [],
  boardItems: [],
  selectedSketchId: null,
  showZeroRows: false,
  autoAnalyzeTimer: null,
  pendingAnalysis: false,
  analysisController: null,
  analysisGeneration: 0,
  lastAnalysis: null,
  isBusy: false,
  slotName: null,
  savedAt: null,
  runKey: null,
  seed: null,
  platform: null,
  targetRequest: 0,
  modelVersion: null,
};

// Plans the player asked for. A followed save must not cut them short.
let runningPlans = 0;

const emptyResultFields = [
  els.stripQ, els.stripQDelta, els.stripTarget, els.stripWin, els.stripWinDetail, els.stripTimeout,
  els.stripTimeDetail, els.stripDecision, els.nextActionBody, els.targetLabel, els.targetAvailability,
  els.winRate, els.winRateCi, els.timeoutRate, els.fightTime, els.forecastConfidenceLabel, els.forecastConfidenceReason,
  els.failureBreakdown, els.thresholds, els.confidenceBadge, document.querySelector("#forecastTitle"),
  document.querySelector("#strategyDecisionLabel"),
].map((element) => ({ element, text: element.textContent, className: element.className }));

const redrawWatch = initRedrawWatch({ storage, api, loadedRun: () => ({ slotName: state.slotName, runKey: state.runKey }),
  reloadSteamSlot: () => analyze({ loadSlot: true }),
  planInSteamSlot: (id) => analyze({ loadSlot: !state.slotName, planningTarget: id }) });
const { renderHistory, pushHistory } = createAnalysisHistory({ storage, state, list: els.historyList, analyze, openTargetForecast, escapeHtml, percent });
const boardPlanSettings = () => ({
  expectedCatalogHash: state.lastAnalysis?.replayIdentity?.catalogHash,
  expectedCatalogRevision: state.lastAnalysis?.replayIdentity?.catalogRevision,
  saveSource: state.slotName ? "steam" : "export",
  saveText: state.slotName ? undefined : els.saveInput.value,
  scenarioSlot: state.slotName, scenarioRunKey: state.runKey, targetId: state.lastAnalysis?.target.id,
  hiddenSketchIds: [...state.hiddenSketchIds], maxSeconds: els.maxSecondsInput.valueAsNumber, seed: state.seed,
});
const checkpoint = initFarmCheckpoint({ api, getPinSettings: () => {
  const analysis = state.lastAnalysis;
  if (state.isBusy || !state.slotName || !analysis?.longFarmBoosters) return null;
  const farm = analysis.recommendation?.farm;
  const projectedWinRate = analysis.assumedVictoryIds.length ? analysis.result.winRate : farm?.best?.afterWinRate;
  return { scenarioSlot: state.slotName, scenarioRunKey: state.runKey, targetId: analysis.target.id,
    trials: analysis.result.trials, maxSeconds: analysis.result.timeLimit.effectiveMaxSeconds,
    seed: state.seed + ":" + analysis.target.id, saveHash: analysis.replayIdentity?.saveHash, projectedWinRate,
    ...longFarm.checkpointForecast() };
} });
const longFarm = initLongFarm({ api, requestSettings: boardPlanSettings });
const clearWhatIf = initWhatIf({ api, requestSettings: boardPlanSettings, storage,
  getSketches: () => ({ all: state.targetOptions, board: state.boardItems }) });
const meditation = initMeditation({ api, requestSettings: boardPlanSettings });
const statCurve = initStatCurve({ api, requestSettings: boardPlanSettings });
const slotFollow = initSlotFollow({ storage, loaded: () => ({ slotName: state.slotName, savedAt: state.savedAt }),
  settings: followSettings,
  show: (followed) => analyze({ followed }),
  situation: () => ({
    busy: state.isBusy || state.pendingAnalysis || !state.lastAnalysis,
    planning: runningPlans > 0 || longFarm.isChecking(),
    scenario: state.assumed.size > 0 || state.routeIds.length > 0,
    otherView: document.querySelector('[data-view="now"]').hidden,
    editing: document.activeElement?.matches("input:not([type=checkbox]), select, textarea") ?? false,
  }) });
const boardTools = initBoardTools({ api, requestSettings: boardPlanSettings });
const savePayloadForTools = () => {
  if (state.slotName) return { saveSource: "steam" };
  if (els.saveInput.value.trim()) return { saveSource: "export", saveText: els.saveInput.value };
  return null;
};
const updateDecisionExport = initDecisionExport({
  getAnalysis: () => state.lastAnalysis,
  onStatus: (text) => showMessage(text, "ok"),
});
const clearAllPercent = initAllPercent(savePayloadForTools);
const clearArtist = initArtist(savePayloadForTools);
const renderUniverse = initUniverse();
const clearSkillRanking = initSkillRanking(savePayloadForTools);
const clearSavePlans = () => { clearAllPercent(); clearSkillRanking(); clearArtist(); };
const checkGameBuild = initGameBuild({ api, refresh: () => { if (!state.isBusy) void importBundle(); }, checked: () => {
  showMessage("Quintessence production matches the game. Forecasts are on.", "ok");
  analyzeIfReady();
} });
void initAppUpdate({ api });
initRunJournal({ api });
initAlertSettings({ api });
initQPresets({
  getSavePayload: savePayloadForTools,
  getTargetId: () => state.lastAnalysis?.target?.id ?? els.targetSelect.value,
  onUseMinimums: (minimumsText) => redrawWatch.applyAutoRedrawMinimums(minimumsText),
});
initBatchSweep({
  getSavePayload: savePayloadForTools,
  getTargetId: () => state.lastAnalysis?.target?.id ?? els.targetSelect.value,
});
initShortcuts({
  reloadSteam: () => { if (!state.isBusy) void analyze({ loadSlot: true }); },
  setGoal: (goal) => {
    if (els.nextMoveGoal.value === goal) return;
    els.nextMoveGoal.value = goal;
    els.nextMoveGoal.dispatchEvent(new Event("change"));
  },
  focusTargetFilter,
  openHelp: () => {
    const help = document.querySelector("#helpGlossary");
    if (!help) return;
    const visible = help.getClientRects().length > 0;
    revealView(help);
    // Open every panel around the glossary so the toggle is always visible.
    for (let parent = help.parentElement?.closest("details"); parent; parent = parent.parentElement?.closest("details")) {
      parent.open = true;
    }
    help.open = !(visible && help.open);
    if (help.open) help.scrollIntoView({ behavior: "smooth", block: "nearest" });
  },
});
init();

async function init() {
  applyDensityMode(storage.getItem("rd-sim-density") ?? "comfortable");
  bindEvents();
  initViews();
  // Drawings can arrive after the first board, so repaint the rows that already show initials.
  void loadSketchArt().then((count) => {
    if (count && state.lastAnalysis && !state.isBusy) {
      renderBoard(state.boardItems, state.lastAnalysis.recommendation);
      renderActionFight(state.lastAnalysis);
      renderReliableFights(state.lastAnalysis);
    }
  });
  document.querySelector("#copyDiagnostics").addEventListener("click", copyDiagnostics);
  renderHistory();
  renderUiDiagnostics();
  await loadCatalogWithRetry("steam");
  renderUiDiagnostics();
}

function bindEvents() {
  document.querySelector("#diagnosticsDetails").addEventListener("toggle", renderUiDiagnostics);
  els.startSteamButton.addEventListener("click", () => analyze({ loadSlot: true }));
  els.importBundleButton.addEventListener("click", importBundle);
  els.analyzeButton.addEventListener("click", () => analyze());
  els.newSampleButton.addEventListener("click", () => analyze({ newSeed: true }));
  els.runAnalyzeButton.addEventListener("click", () => {
    if (!els.saveInput.value.trim()) {
      showMessage("Paste a save export or choose a save file.");
      els.saveInput.focus();
      return;
    }
    analyze({ importing: true });
  });
  document.querySelector("#openTargetForecast").addEventListener("click", openTargetForecast);
  document.querySelector("#changeForecastTarget").addEventListener("click", focusTargetFilter);
  els.boardRows.addEventListener("click", (event) => {
    if (event.target.closest("#boardZeroToggle")) {
      state.showZeroRows = !state.showZeroRows;
      const selected = els.boardRows.querySelector(`[data-zero][data-row="${CSS.escape(state.selectedSketchId ?? "")}"]`);
      if (!state.showZeroRows && selected) inspectSketch(null);
      syncZeroRows();
      return;
    }
    const button = event.target.closest("button[data-opponent]");
    if (!button) return;
    inspectSketch(button.dataset.opponent === state.selectedSketchId ? null : button.dataset.opponent);
  });
  els.saveInput.addEventListener("input", () => {
    resetSaveAnalysis();
    leaveSteamSlot();
    els.saveFile.value = "";
    els.saveFileLabel.textContent = "Choose save file";
    els.saveInput.placeholder = "Paste your export here";
    syncExportTargets();
  });
  els.targetSelect.addEventListener("change", () => {
    choosePlanningTarget(els.targetSelect.value);
    analyzeIfReady();
  });
  els.targetFilterInput.addEventListener("input", renderTargetOptions);
  els.targetFilterInput.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || els.targetSelect.disabled) return;
    const match = els.targetSelect.querySelector("option:not(:disabled)");
    if (!match) return;
    event.preventDefault();
    els.targetSelect.value = match.value;
    choosePlanningTarget(match.value);
    analyzeIfReady();
  });
  els.trialsSelect.addEventListener("change", () => {
    state.refineBoard = els.nextMoveGoal.value === "board";
    scheduleAnalyze();
  });
  // The browser can restore a selected goal after a reload without a change event.
  const syncRedrawWindow = () => { els.redrawWindow.hidden = els.nextMoveGoal.value !== "pending_q"; };
  syncRedrawWindow();
  window.addEventListener("pageshow", syncRedrawWindow);
  els.nextMoveGoal.addEventListener("change", () => {
    state.manuallySelectedGoal = true;
    syncRedrawWindow();
    if (els.nextMoveGoal.value === "target" && !hasSelectedTarget()) selectTarget(state.lastAnalysis?.target.id);
    analyzeIfReady();
  });
  els.redrawMinutes.addEventListener("input", scheduleAnalyze);
  els.pendingQGoal.addEventListener("input", scheduleAnalyze);
  els.maxSecondsInput.addEventListener("input", scheduleAnalyze);
  els.observedOutcomeSelect.addEventListener("change", () => renderObservation(state.lastAnalysis?.diagnostics));
  els.traceSecondsInput.addEventListener("input", drawFightTrace);
  document.querySelector("#traceFight").addEventListener("change", drawFightTrace);
  els.densityModeSelect.addEventListener("change", () => {
    applyDensityMode(els.densityModeSelect.value);
    renderUiDiagnostics();
  });
  for (const input of [
    els.strategyProfileSelect,
    els.strategyModeSelect,
    els.riskTolerance,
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
    const restoredCount = getAssumedCount(id);
    state.assumed.delete(id);
    state.hiddenSketchIds.delete(id);
    setAssumedCount(id, restoredCount, assumedBudgetLeft());
    renderRestoreSketch();
    renderRoutePlanner();
    analyzeIfReady();
  });
  els.clearButton.addEventListener("click", () => {
    resetSaveAnalysis();
    leaveSteamSlot();
    els.saveInput.placeholder = "Paste your export here";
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
    leaveSteamSlot();
    els.saveInput.placeholder = "Paste your export here";
    els.saveFileLabel.textContent = file.name;
    els.saveInput.value = text;
    if (state.isBusy) state.pendingAnalysis = true;
    else await analyze({ importing: true });
  });
  els.clearHistoryButton.addEventListener("click", () => {
    storage.removeItem("rd-sim-history");
    renderHistory();
  });
}

function resetInvalidRedrawWindow() {
  if (!els.pendingQGoal.validity.valid) {
    els.pendingQGoal.value = "";
    validRedrawWindow();
  }
  if (!els.redrawMinutes.validity.valid || !(els.redrawMinutes.valueAsNumber > 0)) {
    els.redrawMinutes.value = els.redrawMinutes.defaultValue;
    validRedrawWindow();
  }
}

function leaveSteamSlot() {
  state.slotName = null;
  state.savedAt = null;
  slotFollow.update();
}

function resetSaveAnalysis() {
  clearSavePlans();
  // The goal controls are hidden until the new save's first recommendation.
  resetInvalidRedrawWindow();
  clearWhatIf();
  longFarm.setAnalysis(null);
  meditation.setTarget(null);
  statCurve.setTarget(null);
  boardTools.clear();
  state.runKey = null;
  state.refineBoard = false;
  state.seed = null;
  state.analysisGeneration += 1;
  state.targetRequest += 1;
  state.pendingAnalysis = false;
  window.clearTimeout(state.autoAnalyzeTimer);
  if (state.analysisController) {
    state.analysisController.abort();
    state.analysisController = null;
    setBusy(false);
  }
  state.assumed.clear();
  state.routeIds = [];
  state.hiddenSketchIds.clear();
  state.selectedSketchId = null;
  state.lastAnalysis = null;
  checkpoint.update();
  els.plannerTarget.hidden = true;
  els.saveSourceLabel.textContent = "";
  els.startSteamButton.textContent = "Use active Steam slot";
  els.nextActionPanel.hidden = true;
  document.body.classList.remove("has-analysis");
  document.body.classList.remove("board-preview");
  els.resultAssumptions.hidden = true;
  document.body.classList.remove("primary-result-only");
  hideMessage();
  renderCurrentSpecs();
  renderActiveSketches([]);
  renderRoutePlanner();
  renderHistory();
  renderDiagnostics(null);
  renderAssumptionComparisons([]);
  renderFightTraces(null);
  renderStrategyPlan(null);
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
  if (!validRedrawWindow()) return;
  if (state.isBusy) {
    state.pendingAnalysis = true;
    if (analysisTargetId() && !els.targetSelect.disabled) state.analysisController?.abort();
    return;
  }
  if (!(els.saveInput.value.trim() || state.slotName) || !analysisTargetId()) return;
  analyze();
}

function focusTargetFilter() {
  revealView(els.targetFilterInput);
  els.targetFilterInput.focus();
}

function openTargetForecast() {
  revealView(els.forecastDetails);
  els.forecastDetails.open = true;
  document.querySelector("#forecastHeading").focus();
}

function scheduleAnalyze() {
  if (!validRedrawWindow()) return;
  clearWhatIf();
  longFarm.setAnalysis(null);
  meditation.setTarget(null);
  statCurve.setTarget(null);
  boardTools.clear();
  if (state.isBusy) {
    if (!analysisTargetId()) return;
    state.pendingAnalysis = true;
    if (!els.targetSelect.disabled) state.analysisController?.abort();
    return;
  }
  if (!(els.saveInput.value.trim() || state.slotName) || !analysisTargetId()) return;
  window.clearTimeout(state.autoAnalyzeTimer);
  state.autoAnalyzeTimer = window.setTimeout(analyzeIfReady, 450);
}

function validRedrawWindow() {
  const minutes = els.redrawMinutes.valueAsNumber;
  const invalid = els.nextMoveGoal.value === "pending_q" && !(minutes > 0 && minutes <= 1440);
  const goal = els.pendingQGoal.value.trim();
  const match = goal.match(/^\+?(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i);
  const invalidGoal = els.nextMoveGoal.value === "pending_q" && goal !== "" &&
    (!match || !/[1-9]/.test(match[1]) || !Number.isSafeInteger(Number(match[2] ?? 0)));
  const goalError = invalidGoal ? "Enter a positive pending Q goal, such as 1e400." : "";
  els.pendingQGoal.setCustomValidity(goalError);
  els.pendingQGoal.setAttribute("aria-invalid", String(invalidGoal));
  document.querySelector("#pendingQError").textContent = goalError;
  const error = invalid ? "Enter a redraw time greater than zero and up to 1,440 minutes to update the forecast." : "";
  els.redrawMinutes.setCustomValidity(error);
  els.redrawMinutes.setAttribute("aria-invalid", String(invalid));
  document.querySelector("#redrawError").textContent = error;
  if (invalid || invalidGoal) {
    window.clearTimeout(state.autoAnalyzeTimer);
    state.pendingAnalysis = false;
    state.analysisController?.abort();
  }
  return !invalid && !invalidGoal;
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
  const platformChanged = Boolean(state.platform && state.platform !== data.bundle.platform);
  if (platformChanged) {
    els.targetFilterInput.value = "";
    state.chosenPlanningTarget = null;
    state.restoredTargetId = null;
  }
  state.platform = data.bundle.platform;
  renderBundle(data.bundle);
  state.targetOptions = data.targets;
  if (platformChanged || !data.targets.some(target => target.id === state.forecastTargetId)) {
    const savedTarget = storage.getItem(`rd-sim-target:${state.platform}`);
    const restored = savedTarget && data.targets.find(target => target.id === savedTarget)?.id;
    state.restoredTargetId = restored ?? null;
    if (restored) {
      state.forecastTargetId = restored;
    } else if (state.platform === "steam") {
      state.forecastTargetId = data.targets.find(target => target.rarity === "opus")?.id
        ?? data.targets[0]?.id ?? null;
    } else {
      state.forecastTargetId = data.targets.find(target => target.id === "duct_taped_banana")?.id
        ?? data.targets[0]?.id ?? null;
    }
  }
  state.assumedWinLimit = data.assumedWinLimit ?? null;
  state.routeStepLimit = data.routeStepLimit ?? null;
  renderTargetOptions();
  state.modelVersion = data.modelVersion;
  renderHistory();
}

function renderTargetOptions() {
  const current = state.forecastTargetId;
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
  if (currentOption) currentOption.selected = true;
  else {
    const prompt = new Option("Choose a matching target", "", true, true);
    prompt.disabled = true;
    els.targetSelect.prepend(prompt);
  }
}

function hasSelectedTarget() {
  return Boolean(els.targetSelect.value && !els.targetSelect.selectedOptions[0]?.disabled);
}

function analysisTargetId() {
  return state.forecastTargetId;
}

async function importBundle() {
  let reanalyze = false;
  setBusy(true);
  try {
    const data = await api("/api/import-bundle", { method: "POST" });
    renderPatchDiff(document.querySelector("#patchDiffPanel"), data.patchDiff);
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
  void checkGameBuild();
  if (reanalyze && !state.isBusy) analyzeIfReady();
}

/** Without a chosen target, the Steam forecast follows the next move. @param {string} edition */
function choosesTargetItself(edition) {
  return edition === "steam" && !state.chosenPlanningTarget && !state.restoredTargetId
    && !redrawWatch.soleWatchedTarget() && els.nextMoveGoal.value !== "target";
}

function forecastSettings({ loadSlot = false, autoTarget = false } = {}) {
  return {
    targetId: analysisTargetId(),
    ...(autoTarget && { autoTarget: true }),
    nextMoveGoal: els.nextMoveGoal.value,
    redrawInSeconds: els.nextMoveGoal.value === "pending_q" ? els.redrawMinutes.valueAsNumber * 60 : 3600,
    ...(els.nextMoveGoal.value === "pending_q" && els.pendingQGoal.value.trim() && { pendingQGoal: els.pendingQGoal.value.trim() }),
    assumedVictories: loadSlot ? [] : assumedVictoriesPayload(),
    routeIds: loadSlot ? [] : state.routeIds.filter((id) => !state.hiddenSketchIds.has(id)),
    hiddenSketchIds: loadSlot ? [] : [...state.hiddenSketchIds],
    trials: els.trialsSelect.value,
    ...(els.nextMoveGoal.value === "board" && state.refineBoard && { refineBoard: true }),
    maxSeconds: els.maxSecondsInput.valueAsNumber,
    observedOutcome: els.observedOutcomeSelect.value,
    traceSeconds: Number(els.traceSecondsInput.value || 60),
    strategyOptions: strategyOptionsPayload(),
  };
}

/** What the server calculates for each new save of the followed slot, or null while a setting is invalid. */
function followSettings() {
  if (!validRedrawWindow() || !els.maxSecondsInput.validity.valid || !analysisTargetId()) return null;
  return { ...forecastSettings({ autoTarget: choosesTargetItself("steam") }), seed: state.seed ?? "web-ui",
    scenarioSlot: state.slotName, scenarioRunKey: state.runKey, interactiveDiagnostics: true };
}

/** `followed` is a finished analysis of the followed slot. It is shown without another request. */
async function analyze({ loadSlot = false, replay = null, newSeed = false, importing = false, planningTarget = null, followed = null } = {}) {
  if (state.isBusy) return;
  const following = Boolean(followed);
  if (loadSlot || replay) clearSavePlans();
  if (!replay && !planningTarget && !validRedrawWindow()) {
    // Loading a save must not stall on an unfinished goal field: restore its defaults instead.
    if (loadSlot || importing) resetInvalidRedrawWindow();
    if (!validRedrawWindow()) {
      showMessage("Fix the highlighted Most Q field to update the forecast.");
      if (!els.redrawWindow.contains(document.activeElement)) {
        const field = els.redrawMinutes.validity.valid ? els.pendingQGoal : els.redrawMinutes;
        revealView(field);
        field.focus();
      }
      return;
    }
  }
  if (!replay && !els.maxSecondsInput.validity.valid) {
    revealView(els.maxSecondsInput);
    els.maxSecondsInput.reportValidity();
    els.maxSecondsInput.focus();
    return;
  }
  els.historyList.querySelectorAll(".history-forecast").forEach(button => button.remove());
  clearWhatIf();
  longFarm.setAnalysis(null);
  meditation.setTarget(null);
  statCurve.setTarget(null);
  boardTools.clear();
  window.clearTimeout(state.autoAnalyzeTimer);
  const generation = state.analysisGeneration;
  const controller = new AbortController();
  state.analysisController = controller;
  let focusedRowControl;
  function rememberRowFocus() {
    const control = document.activeElement;
    if (control === document.body) return;
    const row = control.closest("#activeSketches [data-sketch-id]");
    focusedRowControl = row && { id: row.dataset.sketchId, index: [...row.querySelectorAll("input, button")].indexOf(control) };
  }
  let showImportedBoard = loadSlot || importing || Boolean(planningTarget);
  function finishImportView() {
    if (!showImportedBoard) return;
    showImportedBoard = false;
    const focus = document.activeElement;
    if (focus !== document.body && focus !== els.startSteamButton && !els.otherSave.contains(focus)
      && !focus.closest(".watch-plan, #watchReload")) return;
    showView("now");
    els.otherSave.open = false;
    for (const panel of document.querySelectorAll(".decision-workspace details[open]")) {
      if (!panel.parentElement.closest("details")) panel.open = false;
    }
    const heading = els.nextActionPanel.hidden ? document.querySelector("#boardTitle") : els.nextActionBody;
    heading.focus();
  }
  // A followed save replaces the numbers once they are complete, so nothing flickers or announces its progress.
  const previousFocus = following ? document.activeElement : null;
  setBusy(true);
  if (loadSlot) els.startSteamButton.textContent = "Loading Steam slot…";
  if (!following) showMessage("Reading the save and checking the current board…", "ok");
  try {
    const exportText = els.saveInput.value;
    let expectedInput = exportText;
    // A replay reads the same kind of save it recorded, whichever save is loaded now.
    const fromSlot = replay?.saveSource ? replay.saveSource === "steam" : Boolean(loadSlot || state.slotName);
    if (replay && !fromSlot && !exportText.trim()) throw new Error("Load the original save to repeat this analysis.");
    const edition = fromSlot || isSteamSave(parseSaveEnvelope(exportText)) ? "steam" : "web";
    if (!replay) await loadTargets(edition);
    if (generation !== state.analysisGeneration || els.saveInput.value !== exportText) return;
    if (planningTarget) {
      if (!state.targetOptions.some(target => target.id === planningTarget)) throw new Error("This watched target is unavailable in the Steam catalog.");
      selectTarget(planningTarget);
      els.nextMoveGoal.value = "target";
      els.redrawWindow.hidden = true;
    } else if (loadSlot && !state.manuallySelectedGoal && state.chosenPlanningTarget !== state.forecastTargetId) {
      const watched = redrawWatch.soleWatchedTarget();
      if (watched) selectTarget(watched, { explicit: false });
      els.nextMoveGoal.value = watched ? "target" : "board";
    }
    if ((loadSlot || importing) && !hasSelectedTarget()) {
      els.targetFilterInput.value = "";
      renderTargetOptions();
    }
    const targetId = analysisTargetId();
    if (!replay && !targetId) throw new Error("Choose a target before running the simulation.");
    const autoTarget = Boolean(!replay && !planningTarget && choosesTargetItself(edition));
    const now = Date.now();
    // The simulator adds each opponent's ID and trial number to this base seed.
    const currentSeed = loadSlot || importing ? null : state.seed;
    const settings = replay?.settings ?? { ...forecastSettings({ loadSlot, autoTarget }), referenceTimeMs: now,
      seed: newSeed ? `sample-${crypto.getRandomValues(new Uint32Array(2)).join("-")}` : currentSeed ?? "web-ui" };
    const saveSource = fromSlot ? "steam" : "export";
    const payload = {
      ...settings, saveSource, saveText: fromSlot ? undefined : exportText,
      scenarioSlot: fromSlot && !loadSlot && !replay ? state.slotName : undefined,
      scenarioRunKey: fromSlot && !loadSlot && !replay ? state.runKey : undefined,
      interactiveDiagnostics: true, streamBoard: true,
      // Earlier history entries included their analysis time in the generated seed.
      referenceTimeMs: settings.referenceTimeMs ?? Number(/^web-(\d+)$/.exec(settings.seed)?.[1] ?? now),
      expectedSaveHash: replay?.saveHash, expectedCatalogHash: replay?.catalogHash,
      expectedCatalogRevision: replay?.catalogRevision,
      expectedModelVersion: replay?.modelVersion,
    };
    let sourceAccepted = false;
    function acceptSource(data) {
      if (sourceAccepted) return;
      sourceAccepted = true;
      if (loadSlot || data.slotChanged || data.runChanged || (data.slotName ?? null) !== state.slotName) {
        clearSavePlans();
        // Follow-up plans must not combine this save with the previous save's completed analysis.
        state.lastAnalysis = null;
        checkpoint.update();
      }
      if (loadSlot || data.slotChanged || data.runChanged) {
        state.assumed.clear();
        state.routeIds = [];
        state.hiddenSketchIds.clear();
        state.selectedSketchId = null;
        expectedInput = els.saveInput.value = "";
        els.saveFile.value = "";
        els.saveFileLabel.textContent = "Choose save file";
        if (data.slotChanged || data.runChanged) Object.assign(settings, { assumedVictories: {}, routeIds: [], hiddenSketchIds: [] });
      }
      if (data.slotName) {
        state.slotName = data.slotName;
        state.runKey = data.runKey;
        state.savedAt = data.savedAt ?? null;
        els.saveInput.placeholder = `Using Steam ${data.slotName}. Paste an export to switch saves.`;
      }
      if (replay) restoreAnalysisSettings(settings);
    }
    const requestAnalysis = () => fetch("/api/analyze", {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify(payload),
    });
    const isCurrent = () => !controller.signal.aborted && generation === state.analysisGeneration &&
      !state.pendingAnalysis && els.saveInput.value === expectedInput;
    const sourceLabel = name => fromSlot ? `Steam · ${name}` : (els.saveFile.files[0]?.name || "Pasted export");
    const data = followed ?? await readAnalysisResponse(await requestAnalysis(), (primary, source) => {
      if (!isCurrent()) return;
      // Older servers identify the active slot only in the completed response.
      if (fromSlot && !source.slotName) return;
      acceptSource(source);
      if (autoTarget && primary.target?.id) {
        selectTarget(primary.target.id, { explicit: false });
        settings.targetId = primary.target.id;
      }
      state.seed = settings.seed;
      els.targetSelect.disabled = false;
      rememberRowFocus();
      document.body.classList.remove("board-preview");
      document.body.classList.add("primary-result-only", "has-analysis");
      renderBundle(primary.bundle);
      els.saveSourceLabel.textContent = sourceLabel(source.slotName);
      renderCurrentSpecs(primary);
      renderResourceStrip(primary);
      renderResult(primary);
      renderBoard(primary.activeSketches, primary.recommendation);
      renderNextAction(primary);
      finishImportView();
      showMessage(["Calculating strategy and comparisons.", ...primary.warnings.map((item) => item.message)].join(" "), "ok");
    }, progress => {
      if (!isCurrent()) return;
      rememberRowFocus();
      document.body.classList.add("board-preview");
      renderBoard(progress.board ?? progress.roster, progress.boardDecision?.recommendation, true);
      renderNextAction({ ...progress.boardDecision, activeSketches: progress.board });
      const status = progress.boardDecision ? "Calculating the target forecast…" :
        progress.board ? "Choosing the next move…" : "Waiting for fight estimates…";
      const wait = progress.queueWaitMs >= 1000 ? ` (queued for ${seconds(progress.queueWaitMs / 1000)})` : "";
      showMessage(`${sourceLabel(progress.slotName)}${wait} · ${status}`, "ok");
    });
    if (controller.signal.aborted || generation !== state.analysisGeneration || els.saveInput.value !== expectedInput) return;
    acceptSource(data);
    if (!replay && data.analysis.bundle.platform && state.platform !== data.analysis.bundle.platform) {
      await loadTargets(data.analysis.bundle.platform);
    }
    if (controller.signal.aborted || generation !== state.analysisGeneration || state.pendingAnalysis) return;
    if (autoTarget && data.analysis.target?.id) {
      selectTarget(data.analysis.target.id, { explicit: false });
      settings.targetId = data.analysis.target.id;
    }
    state.seed = settings.seed;
    els.saveSourceLabel.textContent = data.slotName ? `Steam · ${data.slotName}` : (els.saveFile.files[0]?.name || "Pasted export");
    rememberRowFocus();
    document.body.classList.remove("primary-result-only", "board-preview");
    if (!following) hideMessage();
    state.lastAnalysis = data.analysis;
    document.body.classList.add("has-analysis");
    renderAnalysis(data.analysis, data.queueWaitMs);
    if (data.slotName && !replay && redrawWatch.watches(data.analysis.target.id)) longFarm.checkWatchedTarget();
    if (focusedRowControl && document.activeElement === document.body && !loadSlot && !data.slotChanged && !data.runChanged) {
      const row = els.activeSketches.querySelector(`[data-sketch-id="${CSS.escape(focusedRowControl.id)}"]`);
      row?.querySelectorAll("input, button")[focusedRowControl.index]?.focus({ preventScroll: true });
    }
    finishImportView();
    const messages = data.analysis.warnings.map((item) => item.message);
    if (replay && data.analysis.replayCatalogArchived) {
      messages.unshift(`Repeated the saved analysis using its archived catalog. Follow-up plans use ${data.analysis.bundle.gameVersion ?? "this version"} (${data.analysis.replayIdentity.catalogHash.slice(0, 8)}).`);
    }
    if (data.slotChanged) messages.unshift(`Switched to Steam ${data.slotName}. Cleared the previous slot's assumed victories, route and hidden sketches.`);
    if (data.runChanged) messages.unshift(`New run in Steam ${data.slotName}. Cleared the previous run's assumed victories, route and hidden sketches.`);
    const message = messages.join(" ");
    // Repeating an unchanged warning after every save would announce it each time.
    if (!message) hideMessage();
    else if (!following || els.messageBar.textContent !== message) showMessage(message, data.analysis.warnings.length ? "warning" : "ok");
    // Following a slot would push every other entry out of the history.
    if (following) return true;
    if (!replay) {
      const historySettings = { ...settings };
      delete historySettings.autoTarget;
      pushHistory(data.analysis, { ...data.analysis.replayIdentity, settings: historySettings, saveSource });
    }
    else if (!messages.length) showMessage("Repeated the saved analysis with its original settings.", "ok");
    renderHistory(replay);
    return true;
  } catch (error) {
    if (!controller.signal.aborted && generation === state.analysisGeneration && !state.pendingAnalysis) {
      if (document.body.classList.contains("primary-result-only")) {
        els.forecastConfidenceLabel.textContent = "Model confidence unavailable";
        els.forecastConfidenceReason.textContent = "Run the simulation again to complete the model checks.";
      }
      // A followed slot reports the problem beside its switch and keeps the last complete numbers.
      if (!following) showMessage(error.message);
    }
  } finally {
    if (state.analysisController === controller) {
      if (document.body.classList.contains("board-preview")) {
        document.body.classList.remove("board-preview");
        renderBoard(state.boardItems, state.lastAnalysis?.recommendation);
        renderNextAction(state.lastAnalysis ?? {});
        renderReliableFights(state.lastAnalysis);
      }
      state.analysisController = null;
      els.startSteamButton.textContent = state.slotName ? "Reload Steam slot" : "Use active Steam slot";
      setBusy(false);
      slotFollow.update();
      if (previousFocus && document.activeElement === document.body) restoreFocus(previousFocus);
    }
  }
}

/** Returns focus after an update, to the same opponent when its row was drawn again. */
function restoreFocus(element) {
  const id = element.dataset?.opponent;
  const next = element.isConnected ? element : id && els.boardRows.querySelector(`button[data-opponent="${CSS.escape(id)}"]`);
  if (next) next.focus({ preventScroll: true });
}

function renderAnalysis(analysis, queueWaitMs) {
  longFarm.setAnalysis(analysis);
  meditation.setTarget(analysis.target);
  statCurve.setTarget(analysis.longFarmBoosters ? analysis.target : null, analysis.baseStats);
  boardTools.setAnalysis(analysis);
  renderUniverse(analysis.universe);
  renderBundle(analysis.bundle);
  renderResourceStrip(analysis);
  renderCurrentSpecs(analysis);
  renderActiveSketches(analysis.activeSketches);
  renderResult(analysis);
  renderDiagnostics(analysis.diagnostics, queueWaitMs);
  renderAssumptionComparisons(analysis.assumptionComparisons);
  renderFightTraces(analysis);
  renderNextAction(analysis);
  renderReliableFights(analysis);
  renderStrategyPlan(analysis.strategicPlan);
  renderRollWishlist(analysis.rollWishlist);
  renderRedrawFarmPlans(analysis.redrawFarmPlan, analysis.target);
  renderRoutePlanner(analysis.routePreview);
  renderTargetComparisons(analysis.targetComparisons, analysis.comparisonMaxSeconds);
  renderBuildComparison(analysis.buildComparison);
  updateDecisionExport();
  renderUiDiagnostics();
}

function renderBundle(bundle) {
  if (!bundle) return;
  const parts = [
    bundle.platform === "steam" ? "Steam" : "Legacy web",
    bundle.gameVersion ?? "unknown",
    `${bundle.totalSketches ?? 0} sketches`,
    bundle.buildId ? `build ${bundle.buildId}` : null,
  ];
  els.bundleStatus.textContent = `Game data: ${parts.filter(Boolean).join(" · ")}`;
  if (els.stripBundle) {
    els.stripBundle.textContent = bundle.gameVersion ?? "local";
  }
}

function renderResourceStrip(analysis) {
  if (!analysis) return;
  const result = analysis.result ?? {};
  const q = analysis.strategicPlan?.approach?.resources?.quintessence;
  els.stripQ.textContent = q?.current == null ? "--" : formatNumber(q.current);
  els.stripQDelta.textContent = !q ? "--" : q.ready == null ? "Q goal unknown" : q.goal == null ? "No Q goal"
    : q.ready ? "ready" : `missing ${formatNumber(q.missing)}`;
  els.stripTarget.textContent = analysis.target?.name ?? "--";
  els.stripWin.textContent = percent(result.winRate);
  els.stripWinDetail.textContent = `95% CI ${confidenceRange(result.winRateCi95)}`;
  els.stripTimeout.textContent = percent(result.timeoutRate ?? 0);
  els.stripTimeDetail.textContent = `p90 ${seconds(result.p90Seconds, result.p90Censored)}`;
  els.stripDecision.textContent = compactDecision(analysis.recommendation?.action ?? "--");
}

function renderCurrentSpecs(analysis) {
  if (!els.currentSpecsGrid) return;
  const count = analysis?.assumedVictoryIds?.length ?? 0;
  const source = analysis?.statSource === "runStats" ? "currentRunStats" : analysis?.statSource;
  const stages = [];
  if (!count || analysis.baseStats) stages.push("saved");
  if (count) stages.push(`after ${count} assumed ${count === 1 ? "victory" : "victories"}`);
  const description = stages.join(" → ");
  els.specsSource.textContent = source ? `${source} · ${description}` : "";
  // Older reports contain only the final build, including any assumed victories.
  const displayedStats = analysis?.baseStats ?? analysis?.finalStats;
  for (const cell of els.currentSpecsGrid.querySelectorAll("[data-stat-key]")) {
    const key = cell.dataset.statKey;
    const projected = analysis?.finalStats?.[key];
    const saved = displayedStats?.[key];
    const label = saved == null ? "--" : formatNumber(saved);
    const changed = count && saved !== projected && projected != null;
    const after = formatNumber(projected);
    cell.querySelector("strong").textContent = changed
      ? label === after ? `${saved} → ${projected}` : `${label} → ${after}`
      : label;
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
    state.selectedSketchId = null;
  }
  renderBoard(visibleItems, state.lastAnalysis?.recommendation);
  els.activeCount.textContent = String(visibleItems.length);
  els.activeSketches.innerHTML = "";
  document.querySelector("#assumedBudget").hidden = !visibleItems.length || state.assumedWinLimit == null;
  if (visibleItems.length === 0) {
    els.activeSketches.className = "sketch-list empty-state";
    els.activeSketches.textContent = "No data";
    renderSketchDelta(state.lastAnalysis);
    return;
  }
  els.activeSketches.className = "sketch-list";
  for (const item of visibleItems) {
    const maxCount = Math.max(0, Number(item.remainingToMax) || 0);
    const count = getAssumedCount(item.id);
    const row = document.createElement("div");
    row.className = "sketch-row";
    row.dataset.sketchId = item.id;
    row.dataset.remaining = String(maxCount);
    row.innerHTML = `
      <button type="button" class="sketch-main" aria-controls="sketchDeltaPanel" aria-label="Inspect rewards for ${escapeHtml(item.name)}">
        <strong>${escapeHtml(item.name)}</strong>
        <span>${boardWinChance(item)} win chance · ${maxCount} wins left</span>
      </button>
      <span class="kill-controls">
        <span aria-hidden="true">Extra wins</span>
        <input class="kill-count" type="number" min="0" max="${maxCount}" step="1" value="${count}" aria-label="Extra victories against ${escapeHtml(item.name)}" aria-describedby="assumedBudget">
        <button class="mini-button" type="button" data-tooltip="Use the available victory budget">Max</button>
      </span>
      <span class="quick-actions">
        <button class="mini-button route-button" type="button">Add to route</button>
        <button class="text-button target-button" type="button">Make it the target</button>
        <button class="text-button hide-button" type="button">Hide</button>
      </span>
    `;
    const countInput = row.querySelector(".kill-count");
    const maxButton = row.querySelector(".mini-button");
    const routeButton = row.querySelector(".route-button");
    const targetButton = row.querySelector(".target-button");
    const hideButton = row.querySelector(".hide-button");
    for (const [button, action] of [[maxButton, "Assume maximum victories against"], [routeButton, "Add to route:"], [targetButton, "Simulate target:"], [hideButton, "Hide"]]) {
      button.setAttribute("aria-label", action + " " + item.name);
    }
    routeButton.disabled = state.routeStepLimit != null && state.routeIds.length >= state.routeStepLimit;
    const updateControls = () => {
      const nextCount = getAssumedCount(item.id);
      countInput.value = String(nextCount);
      row.classList.toggle("selected", nextCount > 0);
      row.classList.toggle("inspected", state.selectedSketchId === item.id);
      row.querySelector(".sketch-main").setAttribute("aria-expanded", String(state.selectedSketchId === item.id));
    };
    row.addEventListener("click", (event) => {
      if (event.target.closest("button,input") && !event.target.closest(".sketch-main")) return;
      inspectSketch(item.id === state.selectedSketchId ? null : item.id);
    });
    function changeAssumed(value) {
      setAssumedCount(item.id, value, Number(countInput.max));
      updateControls();
      refreshAssumedLimits();
      scheduleAnalyze();
    }
    countInput.addEventListener("input", () => changeAssumed(countInput.value));
    maxButton.addEventListener("click", () => changeAssumed(countInput.max));
    routeButton.addEventListener("click", () => {
      if (!addRouteId(item.id)) return;
      inspectSketch(item.id);
      renderRoutePlanner();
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
  refreshAssumedLimits();
  renderSketchDelta(state.lastAnalysis);
}

function renderBoard(items, recommendation, preview = false) {
  if (!preview) state.boardItems = items;
  const loaded = preview || document.body.classList.contains("has-analysis");
  const sampleSizes = [...new Set(items.map((item) => item.trials).filter((trials) => Number.isFinite(trials) && trials > 0))];
  // Name the sample so board intervals are not compared with the larger target forecast sample.
  els.boardCount.textContent = loaded ? [`${items.length} available`, sampleSizes.length === 1 ? `${sampleSizes[0]} fights each` : null].filter(Boolean).join(" · ") : "";
  els.boardEmpty.hidden = items.length > 0;
  els.boardEmpty.textContent = loaded ? "No available opponents in this scenario." : "Load a save to see available opponents.";
  els.boardTable.hidden = !items.length;
  const preferred = ["fight_target", "finish_first", "farm_current_run", "farm_for_q"].includes(recommendation?.action) ? recommendation.targetId : null;
  const pick = recommendation?.action === "finish_first" && recommendation.farm?.best?.opening?.meditation
    ? "Farm after meditation" : "Recommended fight";
  els.boardInspector.closest("tr")?.remove();
  // Boards late in a run are mostly opponents without a single sampled win. Fold them so the usable fights fit on screen.
  const isZero = (item) => boardWinMeter(item) === 0 && item.id !== preferred;
  // Among opponents without a sampled win, the ones closest to losing come first.
  const zeroItems = items.filter(isZero).sort((a, b) => (a.enemyHpLeft?.median ?? 1) - (b.enemyHpLeft?.median ?? 1));
  const folds = zeroItems.length >= ZERO_FOLD_SIZE && zeroItems.length < items.length;
  const rowMarkup = (item) => `
    <tr data-row="${escapeHtml(item.id)}"${folds && isZero(item) ? " data-zero" : ""}${item.id === preferred ? " data-pick" : ""}><th scope="row">${preview ? `<span class="board-name">${escapeHtml(item.name)}</span>` : `<button type="button" data-opponent="${escapeHtml(item.id)}"
      aria-controls="boardInspector" aria-expanded="false" aria-label="Inspect ${escapeHtml(item.name)}"><span class="board-name">${escapeHtml(item.name)}</span></button>`}
      ${item.id === preferred ? `<small class="board-pick">${pick}</small>` : ""}</th>
    <td>${boardOddsMarkup(item)}</td></tr>`;
  const zeroToggle = `<tr class="board-zero"><td colspan="2"><button type="button" id="boardZeroToggle"><span class="board-chevron" aria-hidden="true"></span>${zeroItems.length} opponents with no sampled win</button></td></tr>`;
  els.boardRows.innerHTML = folds
    ? items.filter((item) => !isZero(item)).map(rowMarkup).join("") + zeroToggle + zeroItems.map(rowMarkup).join("")
    : [...items.filter((item) => !isZero(item)), ...zeroItems].map(rowMarkup).join("");
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const row of els.boardRows.querySelectorAll("[data-row]")) {
    const name = row.querySelector(".board-name");
    name.before(sketchArt(byId.get(row.dataset.row)));
  }
  syncZeroRows();
  if (preview) els.boardInspector.hidden = true;
  else renderBoardInspector();
}

function syncZeroRows() {
  const toggle = els.boardRows.querySelector("#boardZeroToggle");
  if (!toggle) return;
  toggle.setAttribute("aria-expanded", String(state.showZeroRows));
  for (const row of els.boardRows.querySelectorAll("[data-zero]")) row.hidden = !state.showZeroRows;
}

function boardOddsMarkup(item) {
  const meter = boardWinMeter(item);
  // Odds still being sampled show a plain dash until the estimate arrives.
  if (meter == null) return escapeHtml(boardWinChance(item));
  return `<span class="board-odds" aria-hidden="true">${escapeHtml(boardWinChance(item))}</span>`
    + `<span class="board-meter" aria-hidden="true"><span style="width: ${meter.toFixed(1)}%"></span></span>`
    + `<span class="visually-hidden">${escapeHtml(boardWinLabel(item))}</span>`
    + [boardAttemptNote(item), boardChainNote(item)].filter(Boolean).map((note) => `<small class="board-note">${escapeHtml(note)}</small>`).join("");
}

function inspectSketch(id) {
  state.selectedSketchId = id;
  for (const row of els.activeSketches.querySelectorAll("[data-sketch-id]")) {
    const selected = row.dataset.sketchId === id;
    row.classList.toggle("inspected", selected);
    row.querySelector(".sketch-main").setAttribute("aria-expanded", String(selected));
  }
  renderBoardInspector();
  renderSketchDelta(state.lastAnalysis);
}

function renderBoardInspector() {
  const item = state.boardItems.find((row) => row.id === state.selectedSketchId);
  let selected;
  for (const button of els.boardRows.querySelectorAll("button[data-opponent]")) {
    const active = button.dataset.opponent === item?.id;
    button.setAttribute("aria-expanded", String(active));
    if (active) selected = button;
  }
  els.boardInspector.closest("tr")?.remove();
  if (selected) {
    if (selected.closest("[data-zero][hidden]")) {
      state.showZeroRows = true;
      syncZeroRows();
    }
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    row.append(cell);
    cell.colSpan = 2;
    cell.append(els.boardInspector);
    selected.closest("tr").after(row);
  } else els.boardTable.after(els.boardInspector);
  els.boardInspector.hidden = !item;
  const attempts = item && boardAttemptDetails(item);
  els.boardInspector.innerHTML = item ? `
    <h3>${escapeHtml(item.name)}</h3>
    <dl><dt>Win chance</dt><dd>${percent(item.winRate)}</dd>
    <dt>95% interval</dt><dd>${confidenceRange(item.winRateCi95)}</dd>
    ${item.chained ? `<dt>Win chance with Auto Challenge</dt><dd>${percent(item.chained.winRate)}</dd>` : ""}
    <dt>Median fight time</dt><dd>${seconds(item.medianSeconds, item.medianCensored)}</dd>
    <dt>p90 time</dt><dd>${item.p90Seconds == null ? "—" : seconds(item.p90Seconds, item.p90Censored)}</dd>
    <dt>Timeout</dt><dd>${percent(item.timeoutRate)}</dd>
    ${attempts.rows.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`).join("")}
    ${rewardText(item.id) ? `<dt>Reward per victory</dt><dd>${escapeHtml(rewardText(item.id))}</dd>` : ""}</dl>
    <p>${item.trials} simulated fights with the current build.${item.chained ? " Auto Challenge starts the fight after a win with your remaining health and statuses. Farm times use its win chance." : ""}${attempts.note ? ` ${escapeHtml(attempts.note)}` : ""}</p>` : "";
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
    unrevealed: "On the board · not revealed yet",
    unknown: "Board unavailable in this save",
  };
  els.targetAvailability.textContent = boardStatuses[analysis.targetBoardStatus] ?? boardStatuses.unknown;
  els.winRate.textContent = percent(result.winRate);
  els.winRateCi.textContent = `${result.wins} wins in ${result.trials} attempts · 95% CI ${confidenceRange(result.winRateCi95)}`;
  document.querySelector("#forecastTitle").textContent = `Target forecast · ${analysis.target.name} · ${boardWinChance(result)}${Number.isFinite(result.trials) ? ` · ${result.trials} fights` : ""}`;
  els.timeoutRate.textContent = percent(result.timeoutRate ?? 0);
  els.fightTime.textContent = `median ${seconds(result.medianSeconds, result.medianCensored)} · p90 ${seconds(result.p90Seconds, result.p90Censored)}${timeLimitNote(result)}`;
  const confidence = analysis.diagnostics?.confidence;
  els.forecastConfidenceLabel.textContent = confidence ? `Model confidence: ${confidence.level}` : "Assessing model confidence…";
  els.forecastConfidenceLabel.dataset.level = confidence?.level ?? "";
  els.forecastConfidenceReason.textContent = confidence
    ? confidence.reasons.map(describeDecisionReason).join(" ") || "The sample, encounter mechanics and game build passed the model’s confidence checks."
    : "The target simulation is ready. Model checks are still running.";
  els.plannerTarget.hidden = !confidence;
  if (confidence) els.plannerTargetSummary.textContent = `${els.targetAvailability.textContent} · ${confidence.level} model confidence`;

  document.querySelector("#fightTimeChart").replaceChildren(...[fightTimeChart(result)].filter(Boolean));
  renderBreakdown(analysis.report.breakdowns.failures);
  renderThresholds(analysis.report.thresholds);
}

function timeLimitNote(result = {}) {
  if (!result.timeLimit?.extended) return "";
  return ` · window extended ${seconds(result.timeLimit.configuredMaxSeconds)} -> ${seconds(result.timeLimit.effectiveMaxSeconds)}`;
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
    row.innerHTML = `<strong>${escapeHtml(compactDecision(item.code))}</strong><span>${item.count} · ${percent(item.rate)}</span>`;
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

function renderDiagnostics(diagnostics, queueWaitMs) {
  els.diagnosticSample.parentElement.hidden = !diagnostics;
  els.diagnosticSample.textContent = diagnostics
    ? `Win rate 95% CI ${confidenceRange(diagnostics.sample.ci95)} · ${diagnostics.sample.trials} attempts` : "";
  if (Number.isFinite(queueWaitMs)) els.diagnosticSample.textContent += ` · Analysis queue wait ${queueWaitMs} ms`;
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
    // Titles such as "0% may be suspicious" already carry their status.
    title: String(item.title ?? "").toLowerCase().includes(String(item.status ?? "").toLowerCase()) ? item.title : `${item.status}: ${item.title}`,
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

const TRACE_LABELS = { win: "Typical win", loss: "Typical loss", timeout: "Typical unfinished fight", closest: "Closest to a win" };

/** Offers the fights replayed from the forecast's sample. The most common outcome comes first. */
function renderFightTraces(analysis) {
  const select = document.querySelector("#traceFight");
  const chosen = select.value;
  const traces = analysis?.fightTraces ?? [];
  select.replaceChildren(...traces.map(({ kind }) => new Option(TRACE_LABELS[kind] ?? kind, kind)));
  if (traces.some(({ kind }) => kind === chosen)) select.value = chosen;
  document.querySelector("#traceFightField").hidden = traces.length < 2;
  drawFightTrace();
}

function drawFightTrace() {
  const kind = document.querySelector("#traceFight").value;
  const analysis = state.lastAnalysis;
  renderFightTrace(analysis?.fightTraces?.find((trace) => trace.kind === kind) ?? analysis?.fightTrace ?? null);
}

function renderFightTrace(trace) {
  const windowSeconds = Math.min(120, Math.max(5, els.traceSecondsInput.valueAsNumber || 60));
  const events = trace?.events.filter((event) => event.time <= windowSeconds) ?? [];
  document.querySelector("#fightHealthChart").replaceChildren(...[fightHealthChart(trace, windowSeconds)].filter(Boolean));
  if (events.length === 0) {
    renderSimpleList(els.fightTraceList, []);
    els.fightTraceList.textContent = "No trace";
    return;
  }
  renderSimpleList(els.fightTraceList, events.slice(0, 24).map((event) => ({
    title: `${seconds(event.time)} ${event.event}`,
    detail: `${traceAction(event)} · HP P ${formatNumber(event.playerHp)} / E ${formatNumber(event.enemyHp)} · dmg P/E ${formatNumber(event.damage?.player?.total)} / ${formatNumber(event.damage?.enemy?.total)} · status ${traceStatuses(event.statuses)}`,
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

/** The opponent the next move names, if it names one. */
function actionFight({ nextAction, recommendation, activeSketches = [] }) {
  const id = nextAction?.targetId ?? recommendation?.targetId;
  const row = activeSketches.find((item) => item.id === id);
  return row && nextAction?.title.endsWith(` ${row.name}`) ? row : null;
}

function renderActionFight(analysis) {
  const row = actionFight(analysis);
  const meditation = analysis.recommendation?.farm?.best?.opening?.meditation;
  const subject = row ?? (meditation && analysis.nextAction?.title.endsWith(` ${meditation.name}`) ? meditation : null);
  els.nextActionArt.hidden = !subject?.id;
  els.nextActionArt.replaceChildren(...(subject?.id ? [sketchArt(subject, { eager: true })] : []));
  els.nextActionStats.hidden = !row;
  if (!row) return els.nextActionStats.replaceChildren();
  const stats = [
    ["Win chance", boardWinChance(row)],
    // Names the second odds figure so nobody has to guess which one a percentage means.
    row.chained && ["With Auto Challenge", percent(row.chained.winRate)],
    row.p90Seconds != null && ["90% of fights end within", seconds(row.p90Seconds, row.p90Censored)],
    Number(row.maxVictories) > 0 && ["Victories so far", `${formatNumber(row.totalVictories)}/${formatNumber(row.maxVictories)}`],
  ].filter(Boolean);
  els.nextActionStats.innerHTML = stats.map(([label, value]) =>
    `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("");
}

function rewardText(id) {
  // Until the full analysis arrives, the rewards on hand belong to the previous one.
  if (document.body.matches(".primary-result-only, .board-preview")) return "";
  const delta = state.lastAnalysis?.activeDeltas?.[id];
  const signed = (amount) => `${Number(amount) < 0 ? "−" : "+"}${formatAmount(Math.abs(Number(amount)))}`;
  return [
    ...(delta?.statRewards ?? []).map((item) => `${signed(item.amount)} ${statLabel(item.statName)}`),
    ...(delta?.currencyRewards ?? []).map((item) => `${signed(item.amount)} ${item.name}`),
  ].join(", ");
}

/** Safe alternatives to the recommended fight, in the board's own win-rate order. */
function renderReliableFights(analysis) {
  const pick = analysis && actionFight(analysis)?.id;
  const rows = (analysis?.activeSketches ?? [])
    .filter((item) => item.id !== pick && !state.hiddenSketchIds.has(item.id) && item.winRate >= RELIABLE_WIN_RATE)
    .slice(0, 5);
  els.reliableFights.hidden = !rows.length;
  els.reliableRows.innerHTML = rows.map((item) => `<tr data-row="${escapeHtml(item.id)}">
    <th scope="row"><span class="reliable-name">${escapeHtml(item.name)}</span></th>
    <td>${boardOddsMarkup(item)}</td>
    <td>${item.p90Seconds == null ? "—" : seconds(item.p90Seconds, item.p90Censored)}</td>
    <td>${escapeHtml(rewardText(item.id) || "—")}</td></tr>`).join("");
  for (const [index, name] of [...els.reliableRows.querySelectorAll(".reliable-name")].entries()) name.before(sketchArt(rows[index]));
}

function renderNextAction(analysis) {
  const action = analysis.nextAction;
  els.nextActionPanel.hidden = !action;
  renderActionFight(analysis);
  if (!action) {
    els.nextActionBody.replaceChildren();
    return;
  }
  const qPlan = analysis.recommendation?.qPlan;
  document.querySelector("#nextActionLabel").textContent = analysis.nextMoveGoal === "target" ? `Next move for ${analysis.target.name}` : "Next move";
  // The strip under the verdict shows these two numbers, so the sentence keeps only the reasoning.
  const reasoning = els.nextActionStats.hidden ? action.detail : action.detail.replace(/^Win chance .+? · p90 .+?\.(?=\s|$)\s*/, "");
  const canCheckRoute = action.type === "no_target_farm" && isOnBoard(analysis.targetBoardStatus)
    && Array.isArray(analysis.longFarmBoosters);
  els.nextActionBody.dataset.tone = canCheckRoute ? "neutral" : decisionTone(action);
  els.nextActionBody.innerHTML = `
    <h2>${escapeHtml(canCheckRoute ? "Check this board before farming" : action.title)}</h2>
    ${reasoning ? `<span>${escapeHtml(reasoning)}</span>` : ""}
  `;
  if (qPlan?.baseline != null) renderBoardQComparison(qPlan);
  if (action.batch) {
    const { wins, counter, limit, reason } = action.batch;
    const line = document.createElement("p");
    const count = document.createElement("strong");
    count.textContent = wins === 1 ? "Win 1 fight." : `Win ${action.batch.upTo ? "up to" : "about"} ${wins} fights.`;
    line.className = "farm-batch";
    line.append(count);
    const odds = action.batch.victoryLimitOdds;
    if (odds) {
      const wins = odds.earliestWins === odds.latestWins ? odds.earliestWins : odds.earliestWins + "–" + odds.latestWins;
      line.append(" Reaching the limit takes " + wins + " wins with the sampled payouts. Chance in this series: " + percent(odds.chanceByWins) + ".");
    }
    if (counter != null) line.append(` Expect the victory counter near ${counter}/${limit}.`);
    line.append(" ", describeDecisionReason(reason));
    els.nextActionBody.append(line);
  }
  if (action.notes?.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = action.type === "buy_upgrades" ? "Upgrades to buy"
      : action.batch?.reason === "buy_after_target_farm" ? "Upgrades and farm calculation" : "Farm calculation";
    details.append(summary);
    for (const note of action.notes) {
      const line = document.createElement("p");
      line.textContent = note;
      details.append(line);
    }
    els.nextActionBody.append(details);
  }
  if (action.type === "target_complete") return;
  renderDecisionEvidence(analysis);
  if (action.type !== "uncertain") return;
  const selectedTrials = Number(els.trialsSelect.value) || 0;
  const nextTrials = Array.from(els.trialsSelect.options, (option) => Number(option.value))
    .find((count) => count > action.trials && count >= selectedTrials);
  if (!nextTrials) {
    els.nextActionBody.querySelector("h2").textContent = "Fight odds remain close to 50%";
    els.nextActionBody.dataset.tone = "neutral";
    return;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mini-button";
  button.textContent = `Run ${nextTrials} trials`;
  button.disabled = state.isBusy;
  button.addEventListener("click", () => {
    if (analysis.nextMoveGoal === "board") state.refineBoard = true;
    else selectTarget(action.targetId, { explicit: false });
    els.trialsSelect.value = String(nextTrials);
    analyzeIfReady();
  });
  els.nextActionBody.append(button);
}

function renderDecisionEvidence(analysis) {
  const { recommendation, diagnostics, activeSketches = [] } = analysis;
  if (!recommendation || !diagnostics) return;
  const evidence = [];
  const row = activeSketches.find(item => item.id === recommendation.targetId);
  const farm = recommendation.farm;
  if (farm?.best && farm.runnerUp) {
    evidence.push([farm.best, farm.runnerUp].map(option => option.name + ": " + formatNumber(option.pointsPerMinute)
      + " percentage points of target win chance per minute").join(" vs ") + " (" + farm.trials + " paired target attempts per build).");
  }
  if (row?.winRateCi95) {
    evidence.push(row.name + ": " + row.trials + " attempts, 95% win-rate interval " + confidenceRange(row.winRateCi95) + ".");
    if (recommendation.reason === "best_board_reward_rate") {
      const rival = activeSketches.find(item => item.id !== row.id && !item.hidden && item.winRateCi95
        && item.winRateCi95.lower <= row.winRateCi95.upper && item.winRateCi95.upper >= row.winRateCi95.lower);
      if (rival) evidence.push("The odds overlap with " + rival.name + " (" + confidenceRange(rival.winRateCi95) + "). Expected reward per time informed the choice.");
    }
    const p = row.winRateCi95.lower;
    if (p > 0 && p < 1) {
      const losses = Math.ceil(Math.log(0.05) / Math.log1p(-p));
      if (losses <= 30) evidence.push((losses === 1 ? "Review the setup after a loss." : "Review the setup after " + losses + " consecutive losses.")
        + " With unchanged odds and independent attempts, " + (losses === 1 ? "a loss has" : "that streak has") + " at most a 5% chance at the lower confidence bound.");
    }
  }
  if (recommendation.qPlan?.routesComplete === false) evidence.push("Only part of the Q route search fit the calculation budget.");
  if (row?.p90Censored) evidence.push("The time limit censored the upper fight duration. Recheck the reward rate with a longer fight limit.");
  if (diagnostics.confidence?.reasons?.includes("uncertain_mechanics")) evidence.push("The selected target has uncertain combat mechanics. Recheck the forecast against an observed fight.");
  if (analysis.warnings?.length) evidence.push("Check the save and catalog warnings before following this plan.");
  if (recommendation.batch || farm?.best) evidence.push("Recalculate after a sketch disappears, a different reward is paid, or a planned upgrade changes.");
  if (!evidence.length) return;
  const details = document.createElement("details");
  const heading = document.createElement("summary");
  heading.textContent = "Decision evidence and when to recheck";
  details.append(heading);
  for (const text of evidence) { const line = document.createElement("p"); line.textContent = text; details.append(line); }
  els.nextActionBody.append(details);
}

function renderBoardQComparison(plan) {
  const details = document.createElement("details");
  const hasGoal = plan.goalAmount != null;
  const routes = [{ name: "Synthesis alone", pendingQ: plan.baseline, goalChance: plan.baselineGoalChance }, ...plan.rows, ...(plan.routes ?? [])];
  const digits = boardQDigits(plan);
  details.innerHTML = `<summary>Compare pending Q at redraw</summary>
    <table class="board-table q-comparison" aria-label="Projected pending Q by route">
      <thead><tr><th scope="col">Route</th><th scope="col">Pending Q</th>${hasGoal ? '<th scope="col">Chance to reach goal</th>' : ""}</tr></thead>
      <tbody>${routes.map(row => {
        const info = [];
        if (row.switchAfter) info.push(describeBoardQSwitch(row));
        if (row.wins > 0) info.push(boardWins(row));
        if (row.status && row.status !== "ok") info.push(boardQReason(row.reason ?? row.status));
        return `<tr><th scope="row">${escapeHtml(row.name)}${info.length ? `<small>${escapeHtml(info.join(" · "))}</small>` : ""}</th>
          <td title="${escapeHtml(row.pendingQ ?? "")}">${escapeHtml(formatPendingQ(row.pendingQ, digits))}</td>${hasGoal ? `<td>${row.goalChance == null ? "Unavailable" : percent(row.goalChance)}</td>` : ""}</tr>`;
      }).join("")}</tbody>
    </table>
    <p>Synthesis runs throughout each route and claims affordable milestones. Farms keep current upgrades. Pending Q averages the sampled routes, including losses and recovery.</p>
    ${plan.routesComplete === false ? "<p>Only part of the two-opponent search was evaluated.</p>" : ""}`;
  els.nextActionBody.append(details);
}

function renderSketchDelta(analysis) {
  const selectedRow = els.activeSketches.querySelector(".sketch-row.inspected");
  els.sketchDeltaPanel.hidden = !selectedRow;
  if (!selectedRow) {
    els.activeSketches.after(els.sketchDeltaPanel);
    return;
  }
  selectedRow.after(els.sketchDeltaPanel);
  const delta = analysis?.activeDeltas?.[state.selectedSketchId];
  const name = selectedRow.querySelector(".sketch-main strong").textContent;
  els.sketchDeltaName.textContent = `${name} · Rewards and target odds`;
  if (!delta) {
    els.sketchDeltaBody.textContent = "No reward forecast available for this sketch.";
    return;
  }
  renderSimpleList(els.sketchDeltaBody, [
    {
      title: "Target win rate",
      detail: `${percent(delta.winRate)} (${signedPercent(delta.winRateDelta)}) · p90 ${seconds(delta.p90Seconds, delta.p90Censored)} (${delta.p90Delta == null ? "change unknown" : signedSeconds(delta.p90Delta)})`,
    },
    {
      title: "Stat rewards",
      detail: (delta.statRewards ?? []).map((item) => `${statLabel(item.statName)} ${signedNumber(item.amount)}`).join(", ") || "none",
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
    if (result.unconditionalPlanOdds) note.push("Chance of a board with a route that works for every sampled payout: " + boardChance(result.unconditionalPlanOdds) + ".");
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
    if (plan.payoutRequirements?.length) facts.push("Required payouts after winning: " + plan.payoutRequirements.map(r =>
      (plan.required.find(s => s.id === r.id)?.name ?? r.id) + " (fight " + r.fight + "): " + r.credits + " credits").join(", ")
      + ". Estimated chance of those payouts conditional on the wins: " + percent(plan.payoutChance) + ".");
    const certain = plan.required.filter((sketch) => sketch.alwaysDrawn);
    if (certain.length) facts.unshift(`Always drawn with these settings: ${certain.map((sketch) => sketch.name).join(", ")}.`);
    if (result.hasMinimums) facts.push(plan.minimumOdds
      ? `Among draws meeting your saved rarity minimums: ${boardChance(plan.minimumOdds)} (${plan.minimumOdds.hits}/${plan.minimumOdds.draws}).`
      : "No sampled draws met your saved rarity minimums.");
    for (const purchase of plan.purchases ?? []) facts.push("After fight " + purchase.afterFight + ", buy " +
      purchase.upgrades.map(upgrade => upgrade.id + " (" + upgrade.spent + " " + upgrade.currency + ")").join(", ") + ".");
    if (plan.purchases?.length && result.searchLimits) facts.push("Search budget: " + result.searchLimits.shopProjections +
      " shop projections, up to " + result.searchLimits.levelsPerCheckout + " levels per checkout.");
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
    title: `${index + 1}. ${item.name} (${item.rarity})`,
    detail: [
      `Target ${signedPercent(item.targetWinRateDelta)} to ${percent(item.targetWinRate)}`,
      `you beat it ${percent(item.candidateWinRate)}`,
      item.rollShare == null ? "redraw chance unavailable" : `on ${percent(item.rollShare)} of redraws`,
    ].join(" · "),
    note: rewardSummary(item),
  })));
}

function rewardSummary(item) {
  const stats = (item.statRewards ?? [])
    .map((reward) => `${statLabel(reward.name)} ${signedNumber(reward.amount)}`)
    .join(", ");
  const currencies = (item.currencyRewards ?? [])
    .map((reward) => `${reward.name} ${formatNumber(reward.amount)}`)
    .join(", ");
  return [stats, currencies].filter(Boolean).join(" / ");
}

function renderRoutePlanner(preview) {
  const focusedRow = document.activeElement?.closest("#routePlannerList .route-item");
  const focusPosition = focusedRow ? [...els.routePlannerList.children].indexOf(focusedRow) : -1;
  const budget = document.querySelector("#routeBudget");
  budget.hidden = !state.routeIds.length || state.routeStepLimit == null;
  budget.textContent = budget.hidden ? "" : state.routeIds.length + " of " + state.routeStepLimit + " route steps used.";
  for (const button of els.activeSketches.querySelectorAll(".route-button")) {
    button.disabled = state.routeStepLimit != null && state.routeIds.length >= state.routeStepLimit;
  }
  els.clearRouteButton.hidden = !state.routeIds.length;
  const steps = preview?.steps ?? [];
  els.routePreviewSummary.hidden = !steps.length;
  let targetStatus = "";
  if (preview?.targetAvailableNow === false) targetStatus = " · target unavailable this run";
  else if (preview?.targetAvailabilityReasonAfterRoute === "payout_search_limit") targetStatus = " · payout search limit reached, target availability unverified";
  else if (preview?.targetAvailabilityUncertain) targetStatus = " · some victory payouts remove the target";
  else if (preview?.targetAvailableAfterRoute === false) {
    targetStatus = preview.targetAvailabilityReasonAfterRoute === "max_victories"
      ? " · target capped after route" : " · route removes target from this run";
  }
  const payout = preview?.payoutForecast;
  const payoutSummary = payout ? " · Target win across payouts " + (payout.complete ? percent(payout.winRate)
    : percent(payout.winRateLower) + " to " + percent(payout.winRateUpper)) : "";
  const forecast = preview?.routeForecast;
  const chanceRange = (lower, upper) => lower === upper ? percent(lower) : percent(lower) + " to " + percent(upper);
  const winBounds = forecast?.outcomeBounds?.winRate;
  const conditional = forecast ? " · Target available " + chanceRange(forecast.availableProbability, forecast.availableProbabilityUpper)
    + " · Win if available " + (winBounds ? chanceRange(winBounds.lower, winBounds.upper) : "unavailable") : "";
  els.routePreviewSummary.textContent = steps.length ? `${steps.length} ${steps.length === 1 ? "step" : "steps"} · assuming victories${targetStatus}${conditional}${payoutSummary}` : "";
  if (!state.routeIds.some((id) => !state.hiddenSketchIds.has(id))) {
    els.routePlannerList.className = "breakdown-list empty-state";
    els.routePlannerList.textContent = "No route";
    if (focusedRow) (els.activeSketches.querySelector(".route-button") ?? document.querySelector("#plannerManual > summary")).focus();
    return;
  }
  els.routePlannerList.className = "breakdown-list";
  els.routePlannerList.innerHTML = "";
  state.routeIds.forEach((id, index) => {
    if (state.hiddenSketchIds.has(id)) return;
    const position = els.routePlannerList.childElementCount;
    const step = steps[position];
    const active = state.activeSketches.find((item) => item.id === id);
    const row = document.createElement("div");
    row.className = "route-item";
    row.innerHTML = `
      <span><strong>${position + 1}. ${escapeHtml(active?.name ?? id)}</strong></span>
      <button class="mini-button" type="button" aria-label="Remove step ${position + 1}, ${escapeHtml(active?.name ?? id)}" title="Remove from route" data-tooltip="Remove from route">Remove</button>
    `;
    if (step?.id === id) {
      const outcome = document.createElement("p");
      outcome.textContent = routeStepOutcome(step);
      row.append(outcome);
    }
    row.querySelector("button").addEventListener("click", () => {
      state.routeIds.splice(index, 1);
      renderRoutePlanner();
      scheduleAnalyze();
    });
    els.routePlannerList.append(row);
  });
  if (focusPosition >= 0) els.routePlannerList.children[Math.min(focusPosition, els.routePlannerList.children.length - 1)]?.querySelector("button")?.focus();
}

function routeStepOutcome(step) {
  const reason = step.status === "skipped_max_victories" ? "Victory limit reached" : step.availabilityReason;
  const changes = (step.availabilityChanges ?? []).map(({ id, retired }) => {
    const name = state.targetOptions.find((entry) => entry.id === id)?.name ?? id;
    return `${retired ? "Retired" : "Removed from this run"}: ${name}`;
  });
  const payout = step.victoryCreditOptions?.length
    ? "Credits on win: " + step.victoryCreditOptions.map(option => option.credits + " (" + percent(option.probability) + ")").join(", ")
    : step.victoryCredits > 1 ? step.victoryCredits + " victory credits" : "";
  return [reason && compactDecision(reason), payout, step.targetMayBeRemoved && "Some payouts remove the target", `Target win ${percent(step.targetWinRate)}`,
    `p90 ${seconds(step.p90Seconds, step.p90Censored)}`, `ATK ${formatNumber(step.finalStats?.attack)}`,
    `HP ${formatNumber(step.finalStats?.maxHp)}`, ...changes].filter(Boolean).join(" · ");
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

function renderTargetComparisons(items = [], maxSeconds) {
  const limitLabel = Number.isFinite(maxSeconds) ? `Fight limit ${maxSeconds} s` : "";
  document.querySelector("#targetComparisonLimit").textContent = limitLabel;
  document.querySelector("#buildComparisonLimit").textContent = limitLabel;
  els.fullCompareTable.innerHTML = "";
  for (const item of items) {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${item.source === "key_target" ? "Key" : "Run"}</td>
      <td><button type="button" class="forecast-link" aria-label="View target forecast for ${escapeHtml(item.name)}">${escapeHtml(item.name)}</button></td>
      <td>${escapeHtml(item.rarity)}</td>
      <td>${percent(item.winRate)}</td>
      <td>${confidenceRange(item.winRateCi95)}</td>
      <td>${seconds(item.p90Seconds, item.p90Censored)}</td>
      <td>${escapeHtml(item.problem ?? "none")}</td>
    `;
    row.addEventListener("click", async () => {
      if (state.isBusy) return;
      selectTarget(item.id);
      if (await analyze() && (document.activeElement === document.body || row.contains(document.activeElement))) {
        openTargetForecast();
      }
    });
    els.fullCompareTable.append(row);
  }
}

function renderStrategyPlan(plan) {
  renderFramedQ(plan?.framedQ);
  if (!plan) {
    els.strategySummary.textContent = "none";
    document.querySelector("#strategyDecisionLabel").textContent = "For your planning target";
    els.strategyDecision.textContent = "--";
    els.strategyReadiness.textContent = "--";
    els.strategySoftcap.textContent = "--";
    els.strategySoftcapReason.textContent = "--";
    renderSoftcapNotes("");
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
    ? ` · 95% CI ${percent(winRate.ci95Lower)}–${percent(winRate.ci95Upper)}` : "";
  const qGap = plan.approach?.resources?.quintessence;
  const farmGoal = plan.farmPlan?.goal ?? {};
  const targetName = plan.target?.name ?? sketchName(plan.target?.id);
  els.strategySummary.textContent = plan.profile?.id === "custom"
    ? (targetName ? `Custom · ${targetName}` : "Custom") : plan.profile?.label ?? targetName ?? "strategy";
  // Name the target so this verdict is not read as the board-wide next move.
  document.querySelector("#strategyDecisionLabel").textContent = targetName ? `For ${targetName}` : "For your planning target";
  els.strategyDecision.textContent = describeDecision(plan.approach?.decision);
  els.strategyReadiness.textContent = `Win chance ${percent(winRate?.current)}, goal ${percent(winRate?.target)}${interval}${qGap?.goal == null ? "" : ` · missing Q ${formatNumber(qGap.missing)}`}`;
  els.strategySoftcap.textContent = describeDecision(plan.softcap?.decision);
  const softcapReason = describeDecisionReason(plan.softcap?.reason);
  // The verdict stays short; what the forecast assumes is one click away.
  els.strategySoftcapReason.textContent = plan.softcap?.secondsToSoftcap > 0
    ? `${seconds(plan.softcap.secondsToSoftcap)} (${compactDecision(plan.softcap.timeSource ?? "estimate")}) · ${softcapReason}` : softcapReason;
  renderSoftcapNotes(describeForecastNotes(plan.softcap ?? {}));
  // The metric shows the remaining gap; the caption names what is being farmed.
  const winGap = farmGoal.type === "win_rate";
  els.strategyFarmGoal.textContent = farmGoal.type === "currency"
    ? farmGoal.currency
    : farmGoal.basis === "pending" ? "Pending Quintessence before redraw"
      : winGap ? (Number(farmGoal.missing) > 0 ? `${percent(farmGoal.missing)} to go` : "Goal reached") : compactDecision(farmGoal.type);
  const missing = winGap ? (Number(farmGoal.missing) > 0 ? "Win chance still needed to reach the goal" : "No farming needed for this target") : `Missing ${formatNumber(farmGoal.missing)}`;
  els.strategyFarmEta.textContent = farmGoal.estimatedSeconds == null ? missing : `${missing} · ETA ${seconds(farmGoal.estimatedSeconds)}`;

  renderSimpleList(
    els.strategyOpusList,
    (plan.opusValues ?? []).slice(0, 5).map((item) => ({
      title: item.name ?? item.id,
      detail: `Value ${Math.round(item.score)} · ${Math.round(item.currencyScore)} from currency, ${Math.round(item.statScore)} from stats`,
    })),
  );

  const bestBooster = plan.boosters?.recommendation;
  const stop = plan.stopFarming;
  const farmRoute = stop?.targetStep && stop.curve.slice(0, stop.targetStep).map((step) => step.name).join(" → ");
  renderSimpleList(els.strategyDecisionsList, [
    // A custom plan has no profile progress to report.
    ...(plan.profile?.id && plan.profile.id !== "custom" ? [{
      title: "Profile",
      detail: [compactDecision(plan.profile.id), compactDecision(plan.profile.mode?.id ?? "auto"), profileProgressLabel(plan.profileProgress)].join(" · "),
    }] : []),
    {
      title: targetName ? `If farming for ${targetName}` : "If farming for the planning target",
      detail: farmRoute ? `Win in order: ${farmRoute}` : decisionDetail(stop),
    },
    {
      title: "If looking for a Masterpiece",
      detail: decisionDetail(plan.masterpieceRoll),
    },
    {
      title: "If finishing this run",
      detail: decisionDetail(plan.runCompletion),
    },
    ...(bestBooster || plan.boosters?.choices?.length ? [{
      title: "Booster",
      detail: bestBooster ? `${bestBooster.ids.join(", ")} · win route ${percent(bestBooster.routeWinRate)} · ${bestBooster.jointWinRate == null ? "target unavailable this run" : "win route and target " + percent(bestBooster.jointWinRate)}`
        : "No booster route improved the forecast",
    }] : []),
  ]);

  renderSimpleList(
    els.strategyProfileList,
    (plan.profileComparison ?? []).map((item) => ({
      title: `${item.label ?? item.id} · ${compactDecision(item.mode)}`,
      detail: ([
        item.estimatedRuns == null ? null : `${formatNumber(item.estimatedRuns)} runs`,
        item.estimatedRedraws == null ? null : `${formatNumber(item.estimatedRedraws)} redraws`,
        item.bestSketchId ? `best ${sketchName(item.bestSketchId)}` : null,
      ].filter(Boolean).join(" · ") || "No estimate for this save yet")
        + (item.failureCostComparison ? ` · For one win, using p90 fight times, ${item.failureCostComparison.saferId} takes less time than ${item.failureCostComparison.otherId} when recovery exceeds ${formatNumber(item.failureCostComparison.recoverySeconds)} s per failed attempt.` : ""),
    })),
  );
  renderEconomyPlan(plan.economy, plan.runEV);
}

function renderSoftcapNotes(text) {
  const notes = document.querySelector("#strategySoftcapNotes");
  notes.hidden = !text;
  notes.querySelector("p").textContent = text;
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
      title: `Buy now: ${statLabel(item.statName)} level ${item.nextLevel}`,
      detail: `${item.currency} ${formatNumber(item.cost)} · ROI ${formatNumber(item.roi)}`,
    })),
    ...(economy.purchasePlan?.delay ?? []).slice(0, 4).map((item) => ({
      title: `Not yet: ${statLabel(item.statName)} level ${item.nextLevel}`,
      detail: `You have ${formatNumber(item.currentCurrency)} of ${formatNumber(item.cost)} ${item.currency}`,
    })),
  ];
  renderSimpleList(els.economyBuyList, buyRows.slice(0, 8));

  renderSimpleList(
    els.economyBottleneckList,
    // Several upgrades can wait for one currency. The first of each is the most urgent.
    [...new Map((economy.bottlenecks ?? []).toReversed().map((item) => [item.currency, item])).values()].toReversed().slice(0, 5).map((item) => ({
      title: item.currency,
      detail: `${item.reason === "upgrade_currency_shortfall" ? "" : `${compactDecision(item.reason)} · `}${formatNumber(item.missing)} short${item.secondsToClear > 0 && item.secondsToClear < 30 * 86400 ? ` · ready in ${formatDuration(item.secondsToClear)}` : ""}`,
    })),
  );

  renderSimpleList(
    els.economyForecastList,
    (economy.currencyForecasts ?? []).filter((item) => Number(item.expectedPerRun) > 0 || Number(runEV.currencies[item.currency]?.expected) > 0).slice(0, 8).map((item) => {
      const ev = runEV.currencies[item.currency];
      const fullRoute = ev?.passiveExpectedPerRun === null ? "full route (battle only)" : "full route";
      const window = runEV.windowTimingIncomplete ? "timed rewards in" : "in";
      const runs = Math.ceil(item.runsToGoal ?? 0);
      const goal = Number(item.goal) > 0 ? ` · goal ${formatNumber(item.goal)}${runs > 0 ? ` in ${formatNumber(runs)} ${runs === 1 ? "run" : "runs"}` : ""}` : "";
      return {
        title: item.currency,
        detail: `${formatNumber(ev?.expected ?? 0)} ${window} ${Math.round(runEV.windowSeconds / 60)} min · ${formatNumber(item.expectedPerRun)} per ${fullRoute}${goal}`,
      };
    }),
  );

  renderSimpleList(
    els.economyWasteList,
    (economy.wastedRewards ?? []).slice(0, 8).map((item) => ({
      title: item.name ?? item.id,
      detail: `${compactDecision(item.reason)} · ${item.detail ?? ""}`,
    })),
  );
  els.economyWasteList.parentElement.hidden = !economy.wastedRewards?.length;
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
    row.innerHTML = `<strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span>${item.note ? `<small>${escapeHtml(item.note)}</small>` : ""}`;
    container.append(row);
  }
}

function addRouteId(id) {
  if (!id || (state.routeStepLimit != null && state.routeIds.length >= state.routeStepLimit)) return false;
  state.routeIds.push(id);
  return true;
}

function choosePlanningTarget(id) {
  state.forecastTargetId = id;
  state.chosenPlanningTarget = id;
  state.restoredTargetId = null;
  if (state.platform && id) storage.setItem(`rd-sim-target:${state.platform}`, id);
  if (els.nextMoveGoal.value === "board") els.nextMoveGoal.value = "target";
}

function selectTarget(id, { explicit = true } = {}) {
  if (!state.targetOptions.some((target) => target.id === id)) return;
  state.forecastTargetId = id;
  if (explicit) choosePlanningTarget(id);
  els.targetFilterInput.value = "";
  renderTargetOptions();
  const option = [...els.targetSelect.options].find((item) => item.value === id);
  if (option) option.selected = true;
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

function applyDensityMode(mode) {
  const normalized = ["comfortable", "compact", "dense"].includes(mode) ? mode : "comfortable";
  document.body.dataset.density = normalized;
  els.densityModeSelect.value = normalized;
  storage.setItem("rd-sim-density", normalized);
}

function renderUiDiagnostics() {
  renderUiDiagnosticsPanel({
    uiDiagnosticsBadge: els.uiDiagnosticsBadge,
    uiDiagnosticsList: els.uiDiagnosticsList,
  });
}

async function api(url, options = {}) {
  if (options.method !== "POST") return request(url, options);
  runningPlans += 1;
  try {
    return await request(url, options);
  } finally {
    runningPlans -= 1;
  }
}

async function request(url, options) {
  const response = await fetch(url, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw Object.assign(new Error(data.error ?? "API error"), { status: response.status });
  return data;
}

function setBusy(isBusy) {
  state.isBusy = isBusy;
  checkpoint.update();
  redrawWatch.setPlanningBusy(isBusy);
  for (const button of els.historyList.querySelectorAll("button")) button.disabled = isBusy;
  for (const button of els.fullCompareTable.querySelectorAll("button")) button.disabled = isBusy;
  const retryTrials = els.nextActionBody.querySelector("button");
  if (retryTrials) retryTrials.disabled = isBusy;
  els.analyzeButton.disabled = isBusy;
  els.newSampleButton.disabled = isBusy;
  els.runAnalyzeButton.disabled = isBusy;
  els.startSteamButton.disabled = isBusy;
  els.importBundleButton.disabled = isBusy;
  document.querySelector("#gameBuildRefresh").disabled = isBusy;
  els.targetSelect.disabled = isBusy;
  els.saveInput.disabled = isBusy;
  els.saveFile.disabled = isBusy;
  if (!isBusy && state.pendingAnalysis) {
    state.pendingAnalysis = false;
    analyzeIfReady();
  }
}

let lastDiagnosticError = "";
async function copyDiagnostics() {
  const panel = document.querySelector("#copyStatus");
  try {
    const health = await api("/api/health");
    const text = ["Simulator: " + location.origin, "Application: " + health.appVersion, "Model: " + health.modelVersion,
      "Runtime: " + health.runtime, ...(health.loadoutCache ? ["Repeated loadouts reused this session: "
        + health.loadoutCache.reused + "/" + health.loadoutCache.comparisons] : []), els.bundleStatus.textContent, "Last error: " + (lastDiagnosticError || "none")].join("\n");
    try { await navigator.clipboard.writeText(text); panel.textContent = "Copied."; }
    catch { panel.textContent = text; }
  } catch (error) { panel.textContent = error.message; }
}

function showMessage(message, kind = "error") {
  if (kind === "error") lastDiagnosticError = message;
  els.messageBar.classList.remove("hidden");
  els.messageBar.classList.toggle("ok", kind === "ok");
  els.messageBar.classList.toggle("warning", kind === "warning");
  els.messageBar.classList.toggle("error", kind === "error");
  // Errors interrupt; progress and warnings wait for a pause in speech.
  els.messageBar.setAttribute("role", kind === "error" ? "alert" : "status");
  els.messageBar.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
  els.messageBar.textContent = message;
}

function hideMessage() {
  els.messageBar.classList.add("hidden");
  els.messageBar.classList.remove("ok", "error", "warning");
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
  return formatReportedNumber(value, formatFiniteNumber);
}

function formatFiniteNumber(number) {
  if (Math.abs(number) >= 1e9 || Math.abs(number) < 0.001 && number !== 0) return number.toExponential(2);
  if (Math.abs(number) >= 1e6) return `${(number / 1e6).toFixed(2)}M`;
  if (Math.abs(number) >= 1e3) return `${(number / 1e3).toFixed(2)}K`;
  return `${Math.round(number * 1000) / 1000}`;
}

function profileProgressLabel(progress) {
  const parts = [
    progress?.averageRuns == null ? null : `${formatNumber(progress.averageRuns)} runs`,
    progress?.averageRedraws == null ? null : `${formatNumber(progress.averageRedraws)} redraws`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "no ETA yet";
}

function decisionDetail(entry) {
  const reason = describeDecisionReason(entry?.reason);
  return reason ? `${describeDecision(entry?.decision)}. ${reason}` : describeDecision(entry?.decision);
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

function assumedBudgetLeft() {
  if (state.assumedWinLimit == null) return Infinity;
  return Math.max(0, state.assumedWinLimit - Object.values(assumedVictoriesPayload()).reduce((sum, count) => sum + count, 0));
}

function refreshAssumedLimits() {
  const left = assumedBudgetLeft();
  if (!Number.isFinite(left)) return;
  document.querySelector("#assumedBudget").textContent = `${left} of ${state.assumedWinLimit} assumed victories available.`;
  for (const row of els.activeSketches.querySelectorAll("[data-sketch-id]")) {
    const max = Math.min(Number(row.dataset.remaining), left + getAssumedCount(row.dataset.sketchId));
    row.querySelector(".kill-count").max = String(max);
    for (const control of row.querySelectorAll(".kill-controls :is(input, button)")) control.disabled = max === 0;
  }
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
    targetWinRate: els.strategyWinGoal, riskTolerance: els.riskTolerance,
    compareProfiles: els.strategyCompareProfilesInput, goalQuintessence: els.strategyGoalQInput,
    goalCurrency: els.strategyGoalCurrencyInput, softcapSeconds: els.strategySoftcapSecondsInput,
    farmSeconds: els.strategyFarmSecondsInput, boosterCandidates: els.strategyBoosterCandidatesInput,
  };
}

function strategyOptionsPayload() {
  return Object.fromEntries(Object.entries(strategyFields()).map(([key, input]) => [key, input.value.trim()]));
}

function restoreAnalysisSettings(settings) {
  state.refineBoard = settings.refineBoard === true;
  selectTarget(settings.targetId);
  state.manuallySelectedGoal = true;
  els.nextMoveGoal.value = settings.nextMoveGoal ?? "target";
  els.redrawWindow.hidden = els.nextMoveGoal.value !== "pending_q";
  els.pendingQGoal.value = settings.pendingQGoal ?? "";
  els.redrawMinutes.value = settings.redrawInSeconds === null ? "" : (settings.redrawInSeconds ?? 3600) / 60;
  validRedrawWindow();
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

function sketchName(id) {
  if (id == null) return null;
  return state.targetOptions.find((target) => target.id === id)?.name ?? compactDecision(id);
}

function compactDecision(value) {
  return String(value ?? "--").replaceAll("_", " ").replaceAll("-", " ");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
