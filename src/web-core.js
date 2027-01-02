import { chainedFightOdds } from "./fight-chain.js";
import { buildMaxCappedBuffs } from "./buffstack-plan.js";
import { readAmount, reportAmount } from "./quintessence-amount.js";
import { createHash } from "node:crypto";
import { planArtistGoal } from "./artist-goal.js";
import { currentArtistOdds, universeProgress } from "./artist-plan.js";
import { createRunRecommendation, parseTrialsSetting, resolveTargetId, runCombatSimulation } from "./cli-convenience.js";
import { startBuffLimits } from "../web/start-buffs.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { timeToWin } from "./farm-timing.js";
import { compareObservedOutcome, createDiagnosticReport, createModelAssumptionComparisons } from "./diagnostics.js";
import { createFightTrace } from "./fight-trace.js";
import { createCombatReport } from "./report.js";
import { estimateRedrawOdds, isRedrawRarityEnabled, parseMinimums } from "./redraw-planner.js";
import { createRedrawBoardSampler } from "./redraw-boards.js";
import { planRedrawFarm } from "./redraw-farm-plan.js";
import { checkLongFarmRoute, freshFarmAssumptions, getLongFarmBoosterOptions, hasDeferredRunPotential, planLongFarm, sketchAvailabilityReason, visibleFarmSketchIds } from "./long-farm-plan.js";
import { planFirstWin } from "./first-win-plan.js";
import { createWinTrial, runMonteCarlo } from "./combat.js";
import { planMeditation } from "./meditation-plan.js";
import { meditationStatPool } from "./steam-meditation.js";
import { planCreativePivot } from "./creative-pivot-plan.js";
import { createPivotFarmOutlook } from "./pivot-farm-outlook.js";
import { createBrushHints } from "./brush-hints.js";
import { analyzeBuildAdvice } from "./build-advisor.js";
import { projectVictories, simulateRoute } from "./route.js";
import { parseRouteSpecs } from "./route-options.js";
import { analyzeActiveSketches, analyzeSave, analyzeStats, validateDataCompatibility } from "./save-analysis.js";
import { unrevealedSketchIds } from "./tool-rules.js";
import { decodeSaveText, isFullSteamSave, isSteamSave, projectionStateFromSave, toNumber } from "./save.js";
import { enemyFromSketch, sketchForEncounter } from "./combat/steam-encounter.js";
import { createStrategyPlan, resolveTargetWinRate } from "./strategy-planner.js";
import { validateStrategyInputs } from "./strategy-inputs.js";
import { remainingSketchVictories } from "./victory-limit.js";
import { RewardProjectionError } from "./rewards.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { describeDecisionReason } from "../web/decision-reasons.js";
import { describeTargetFarm } from "../web/target-farm-summary.js";
import { compareBoardQ, createPivotQOutlook } from "./framed-q-plan.js";
import { planRedrawTiming } from "./redraw-timing.js";
import { artistGoalNote, describeArtistFarm } from "../web/artist-text.js";
import { describeTimingWithoutSkips, formatDuration, formatQ, readySkipHeadline } from "../web/run-journal-text.js";
import { describeBoardQ, describeUnevaluatedUnrevealed, ROUTES_INCOMPLETE } from "../web/framed-q-summary.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { catalogFingerprint, matchesCatalogFingerprint } from "./catalog-identity.js";

function sortedJsonKeys(key, value) {
  // The game samples board slots in insertion order, including object-form saves.
  if (key === "availableSketches") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
}

export function serializeSave(save) {
  const json = JSON.stringify(save, sortedJsonKeys);
  return { json, saveHash: createHash("sha256").update(json).digest("hex") };
}

const IMPORTANT_TARGET_IDS = [
  "duct_taped_banana",
  "rose_window",
  "mobius_strip",
  "transcendent_paragon",
];
const WEB_AUXILIARY_TRIAL_CAP = 100;
const WEB_LONG_FIGHT_MAX_SECONDS = 1800;
const WEB_LONG_FIGHT_MIN_CONFIGURED_SECONDS = 60;
const WEB_LONG_FIGHT_MIN_SECONDS = 600;
const WEB_LONG_FIGHT_TIMEOUT_RATE = 0.05;
const WEB_LONG_FIGHT_WIN_DELTA = 0.05;
const WEB_LONG_FIGHT_TIMEOUT_DELTA = 0.25;
const WEB_BOARD_LONG_FIGHT_PROBE_TRIALS = 16;
const ROLL_WISHLIST_SCAN_LIMIT = 60;
const ROLL_WISHLIST_RESULT_LIMIT = 12;
const ROLL_WISHLIST_RARITIES = new Set(["rough", "framed", "opus", "masterpiece"]);

export function createWebMeditationPlan({ save, sketches, shopUpgrades, skillTree, targetId, hiddenSketchIds, ...options }) {
  if (!Object.hasOwn(sketches, targetId)) throw Object.assign(new Error("Choose a target from this save's catalog."), { status: 400 });
  const targetMeta = { targetId, targetName: sketches[targetId]?.name ?? targetId };
  const state = { ...save.state, hiddenSketches: [...normalizeIds(save.state.hiddenSketches), ...normalizeIds(hiddenSketchIds)] };
  if (isSteamSave(save)) {
    if (shopUpgrades) state[STEAM_SHOP_CATALOG] = shopUpgrades;
    if (skillTree) state[STEAM_SKILL_CATALOG] = skillTree;
    return planMeditation({ ...options, save: { ...save, state }, sketches, targetId });
  }
  if (!state.availableSketches) return { status: "unavailable", reason: "board_missing", ...targetMeta };
  if (state.preBattleMeditationUnlocked === false) return { status: "unavailable", reason: "locked", ...targetMeta };
  const advice = analyzeBuildAdvice({ sketches, state, targetId });
  return { status: "profile", candidates: advice.tools.meditation, activeBuffs: [], activeSketch: null, ...targetMeta };
}

function savedFarmBuild({ save, sketches, shopUpgrades, skillTree, targetId, hiddenSketchIds }) {
  if (!isFullSteamSave(save) || !Object.hasOwn(sketches, targetId)) {
    throw Object.assign(new Error("Choose a Steam save and a target from its catalog."), { status: 400 });
  }
  const hidden = new Set([...normalizeIds(save.state.hiddenSketches), ...normalizeIds(hiddenSketchIds)]);
  const state = {
    ...projectionStateFromSave(save), saveProfile: "steam", hiddenSketches: [...hidden],
    ...(shopUpgrades && { [STEAM_SHOP_CATALOG]: shopUpgrades }),
    ...(skillTree && { [STEAM_SKILL_CATALOG]: skillTree }),
  };
  const stats = analyzeStats(state, { steamSave: true });
  return { state, baseStats: stats.sources[stats.recommendedSource], sketches, targetId };
}

export function createWebFirstWinPlan(options) {
  return planFirstWin({ ...options, ...savedFarmBuild(options) });
}

export function createWebFarmProgress(options) {
  const { state, baseStats, sketches, targetId } = savedFarmBuild(options);
  const counters = state.sketchVictories;
  if (!counters || Array.isArray(counters) || typeof counters !== "object") return { reason: "victory_counts_missing" };
  if (state.availableSketches == null) return { counters, reason: "board_missing" };
  const availableIds = normalizeIds(state.availableSketches).filter(id => !sketchAvailabilityReason(sketches[id], state));
  const progress = { counters, availableIds, meditationBuffs: state.activeMeditationBuffs ?? [],
    reason: sketchAvailabilityReason(sketches[targetId], state) };
  if (progress.reason) return progress;
  const assumptions = freshFarmAssumptions(state);
  const { seed, maxSeconds, trials } = options;
  const enemy = enemyFromSketch(sketches[targetId]);
  const forecastKey = createHash("sha256").update(JSON.stringify([baseStats, enemy, assumptions, seed, maxSeconds, trials])).digest("hex");
  if (forecastKey === options.forecastKey) return { ...progress, forecastKey };
  const sample = runMonteCarlo({ player: baseStats, enemy, assumptions, seed: seed + ":long-farm:" + targetId, maxSeconds, trials });
  return { ...progress, forecastKey, forecast: { winRate: sample.winRate, lower: sample.winRateCi95.lower } };
}

export function createWebLongFarmPlan(options, onProgress) {
  const build = { maxSeconds: 300, seed: "current-board-long-farm", ...options, ...savedFarmBuild(options) };
  const plan = planLongFarm(build);
  const blockers = validateDataCompatibility(options).filter(warning => [
    "game_version_mismatch", "unverified_build", "unknown_universe", "stale_sketch_data",
    "steam_demo", "save_platform_mismatch", "conflicting_save_version",
  ].includes(warning.code));
  if (blockers.length) {
    plan.patchWarning = blockers.map(warning => warning.message).join(" ");
    plan.compatibilityWarnings = blockers;
  } else if (!plan.beatenThisRun && (plan.reason === "search_budget"
    || (plan.reason === "no_reachable_checkpoint"
      && hasDeferredRunPotential(build.state, build.sketches, build.targetId, {
        maxSeconds: build.maxSeconds, waitSeconds: build.waitSeconds, boosterId: build.boosterId, plan,
      })))) {
    onProgress?.({ phase: "verify_farm" });
    const verification = checkLongFarmRoute(build);
    const visible = visibleFarmSketchIds(build.state, build.sketches);
    if (visible.has(build.targetId)) {
      const candidates = new Set([
        ...normalizeIds(build.state.boostedSketchIds),
        ...verification.samples.flatMap(sample => sample.stages.map(stage => stage.id)), ...visible,
      ]);
      const helperIds = [...candidates].filter(id => id !== build.targetId && visible.has(id)
        && !sketchAvailabilityReason(build.sketches[id], build.state)).slice(0, 3);
      verification.firstWin = planFirstWin({ ...build, helperIds, sessionSeconds: 3600, seed: build.seed + ":verification" });
    }
    plan.verification = verification;
  }
  for (const purchase of plan.purchases) {
    const upgrade = options.shopUpgrades?.[purchase.id];
    if (upgrade) Object.assign(purchase, { stat: upgrade.statName, currency: upgrade.currency });
  }
  return plan;
}

export function verifyReplaySave({ save, expectedModelVersion, expectedSaveHash, expectedCatalogHash }) {
  if ((expectedModelVersion || expectedSaveHash || expectedCatalogHash) && expectedModelVersion !== ANALYSIS_MODEL_VERSION) {
    throw Object.assign(new Error("This analysis used a different or unknown model version. Run a new analysis with the current model."), { status: 409 });
  }
  const serialized = serializeSave(save);
  if (expectedSaveHash && serialized.saveHash !== expectedSaveHash) {
    throw Object.assign(new Error("The save has changed. Load the original save to repeat this analysis."), { status: 409 });
  }
  return serialized;
}

export function createWebAnalysis({
  saveText,
  save = decodeSaveText(saveText),
  sketches = {},
  dataMetadata = null,
  shopUpgrades,
  skillTree,
  targetId = "duct_taped_banana",
  autoTarget = false,
  assumedVictoryIds = [],
  assumedVictories = null,
  trials = "auto",
  maxSeconds = 300,
  seed = "web-ui",
  referenceTimeMs,
  strategyOptions = {},
  nextMoveGoal = "target",
  refineBoard = false,
  redrawInSeconds = null,
  redrawContext = null,
  pendingQGoal,
  routeIds = [],
  hiddenSketchIds = [],
  observedOutcome = null,
  traceSeconds = 60,
  interactiveDiagnostics = false,
  includeRedrawFarmPlan = true,
  includeArtistOdds = true,
  profileStages = false,
  identifyInputs = false,
  expectedSaveHash,
  expectedCatalogHash,
  expectedModelVersion,
  catalogRevision,
} = {}, onPrimary, onBoard, forecastWinRate, compareQ = compareBoardQ) {
  const strategy = normalizeStrategyOptions(strategyOptions);
  let replayIdentity;
  if (identifyInputs) {
    const { json: canonicalSave, saveHash } = verifyReplaySave({ save, expectedModelVersion, expectedSaveHash, expectedCatalogHash });
    const bundle = { sketches, dataMetadata, shopUpgrades, ...(skillTree && { skillTree }) };
    const catalogHash = catalogFingerprint(bundle);
    if (expectedCatalogHash && !matchesCatalogFingerprint(bundle, expectedCatalogHash, catalogHash)) {
      throw Object.assign(new Error("The catalog has changed and the matching revision is unavailable. Run a new analysis instead."), { status: 409 });
    }
    save = JSON.parse(canonicalSave);
    replayIdentity = { saveHash, catalogHash, ...(catalogRevision && { catalogRevision }), modelVersion: ANALYSIS_MODEL_VERSION,
      ...(redrawContext && { redrawContext }) };
  }
  const hidden = new Set([...normalizeIds(save.state.hiddenSketches), ...normalizeIds(hiddenSketchIds)]);
  const boardDefaultTargetId = autoTarget ? defaultBoardTargetId(save, sketches, hidden) : null;
  const resolvedTargetId = boardDefaultTargetId ?? resolveTargetId(targetId, sketches) ?? "duct_taped_banana";
  const combatAssumptions = combatAssumptionsFromSave(save);
  if (!Object.hasOwn(sketches, resolvedTargetId)) throw Object.assign(new Error(`Unknown target sketch: ${resolvedTargetId}`), { status: 400 });
  const target = sketchForEncounter(sketches[resolvedTargetId], combatAssumptions);

  const state = { ...projectionStateFromSave(save), hiddenSketches: [...hidden] };
  if (save.meta?.profile) state.saveProfile = save.meta.profile;
  if (shopUpgrades) state[STEAM_SHOP_CATALOG] = shopUpgrades;
  if (skillTree) state[STEAM_SKILL_CATALOG] = skillTree;
  const analysis = analyzeSave({ save: { ...save, state: { ...save.state, hiddenSketches: [...hidden] } }, sketches, targetId: resolvedTargetId, dataMetadata });
  const statSource = analysis.stats.recommendedSource;
  const baseStats = analysis.stats.sources[statSource] ?? {};
  const requestedVictoryPlan = normalizeAssumedVictories({
    assumedVictories,
    assumedVictoryIds,
    sketches,
    state: save.state,
  });
  const { stats: finalStats, state: rewardState, appliedIds: assumedRouteIds, skippedUnavailableIds }
    = projectVictories({ baseStats, sketches, state, ids: expandAssumedVictories(requestedVictoryPlan) });
  const assumedVictoryPlan = {};
  for (const id of assumedRouteIds) assumedVictoryPlan[id] = (assumedVictoryPlan[id] ?? 0) + 1;
  if (skippedUnavailableIds.length) {
    const names = [...new Set(skippedUnavailableIds)].map((id) => sketches[id].name ?? id);
    analysis.warnings.push({ code: "assumed_victory_unavailable",
      message: `Skipped assumed victories for sketches removed earlier in the projected run (${names.join(", ")}).` });
  }
  const trialsSetting = parseTrialsSetting(trials, {
    defaultTrials: 200,
    initialTrials: 200,
    maxTrials: 4000,
    targetHalfWidth: 0.025,
  });
  const auxiliaryTrials = fixedStrategyTrials(trialsSetting);
  const auxiliaryTrialsSetting = parseTrialsSetting(auxiliaryTrials);
  const currentTarget = analysis.run.active.target;
  const targetBoardStatus = describeBoardStatus(currentTarget, state.availableSketches);
  const currentTargetVisible = currentTarget && !currentTarget.hidden && !currentTarget.unrevealed && !currentTarget.defeatedThisRun;
  const boardGoal = nextMoveGoal !== "target";
  const configuredLimit = normalizeMaxSeconds(maxSeconds);
  const forecastOptions = { target, player: finalStats, trialsSetting, maxSeconds: configuredLimit,
    seed: `${seed}:${resolvedTargetId}`, assumptions: combatAssumptions, includeSamples: interactiveDiagnostics };
  const boardTrialsSetting = nextMoveGoal !== "pending_q" && boardGoal && refineBoard && trialsSetting.mode === "fixed"
    ? trialsSetting : auxiliaryTrialsSetting;
  const earlyForecast = boardGoal ? null : simulateTargetWithAdaptiveLimit(forecastOptions);
  const currentSimulation = earlyForecast && assumedRouteIds.length
    ? simulateTargetWithAdaptiveLimit({ ...forecastOptions, player: baseStats }) : earlyForecast;
  const boardLimit = currentTargetVisible && currentSimulation ? currentSimulation.effectiveMaxSeconds : configuredLimit;
  // When the board and detailed forecast use the identical sample, run its configured window once.
  const sharedBaseline = boardGoal && currentTargetVisible && !assumedRouteIds.length &&
    trialsSetting.mode === "fixed" && trialsSetting.trials === boardTrialsSetting.trials ? simulateTarget(forecastOptions) : null;
  const activeSketches = createActiveSketchRows({
    state, active: analysis.run.active, sketches, baseStats, trialsSetting: boardTrialsSetting, maxSeconds: boardLimit,
    seed, assumptions: combatAssumptions, targetId: resolvedTargetId,
    currentTargetResult: currentSimulation?.result ?? null,
    configuredTargetBaseline: sharedBaseline,
  });
  const runOptions = { currentRun: { targets: activeSketches }, rewardContext: { state, baseStats, sketches } };
  // Planning for the Artist can take a second or two, so show the fight odds first.
  if (nextMoveGoal === "artist") onBoard?.(activeSketches);
  const artistGoal = nextMoveGoal === "artist" && isFullSteamSave(state)
    ? planArtistGoal({ state, baseStats, sketches, seed }) : null;
  // A goal to beat the Artist follows the board plan while this run cannot get there.
  const planGoal = nextMoveGoal !== "artist" ? nextMoveGoal : leadsToArtist(artistGoal) ? "artist" : "board";
  const comparesQ = planGoal === "pending_q" || (planGoal === "board" && (isFullSteamSave(state) || pendingQGoal != null));
  const { horizonSeconds: qHorizonSeconds, redrawTiming } = resolveBoardQHorizon(state, redrawInSeconds, planGoal, redrawContext,
    activeSketches.some(row => !row.hidden && row.remainingToMax > 0 && row.winRate >= 0.5), sketches);
  // Comparing Q routes and fighting the Artist can take seconds, so show the fight odds first.
  if (comparesQ && nextMoveGoal !== "artist") onBoard?.(activeSketches);
  const readArtistOdds = () => includeArtistOdds && isFullSteamSave(state) ? currentArtistOdds({ state, baseStats }) : null;
  const artistDecides = nextMoveGoal === "artist" || (nextMoveGoal === "board" && pendingQGoal == null);
  const earlyArtistOdds = artistGoal?.odds ?? (artistDecides ? readArtistOdds() : null);
  // A redraw resets the stats that make this fight winnable, so it comes before any board plan.
  const artistRecommendation = planGoal === "artist" ? recommendForArtist(artistGoal, () => createRunRecommendation(runOptions))
    : earlyArtistOdds?.ready ? { action: "fight_artist", targetId: null, reason: "artist_ready", artist: earlyArtistOdds } : null;
  const unrevealedCount = analysis.run.active.unrevealed.length;
  const planBoard = () => {
    const rawQPlan = comparesQ && compareQ({
      state, sketches, baseStats, rows: activeSketches, assumptions: combatAssumptions, farmSeconds: qHorizonSeconds, pendingQGoal,
      trials: auxiliaryTrials, maxSeconds: normalizeMaxSeconds(maxSeconds), seed,
      // Beating the rate of redrawing now says little while the run is early, so compare the boards at its horizon.
      redrawTiming: redrawTiming?.early?.board ? null : redrawTiming,
    });
    // In board mode, fall back smoothly to reward farming when Q synthesis is unsupported or produces no Q,
    // unless the user explicitly requested a pending Q goal.
    const qPlan = rawQPlan && (planGoal === "pending_q" || pendingQGoal != null || hasProductiveQ(rawQPlan))
      ? rawQPlan : null;
    // The horizon is then the best moment to redraw, not a window the player or a default chose, or the 24 h limit.
    if (qPlan && redrawTiming?.status === "wait" && !redrawTiming.early && redrawTiming.best.seconds <= qHorizonSeconds) qPlan.redrawDue = true;
    // The start of a run pays through the wins that follow, which the Q forecast leaves out. Farm rewards until then.
    const buildsRun = planGoal === "board" && pendingQGoal == null && redrawTiming?.early && qPlan?.improvesRedrawRate !== true
      && !qPlan?.bestId;
    const qRecommendation = qPlan && !buildsRun
      ? (qPlan.improvesRedrawRate === false
        ? {
          action: "redraw", targetId: null, reason: "redraw_rate_peaked", qPlanComplete: qPlan.complete,
          ...(qPlan.unevaluatedUnrevealedCount && { unevaluatedUnrevealedCount: qPlan.unevaluatedUnrevealedCount }),
          ...(qPlan.routesComplete === false && { qPlanRoutesComplete: false }),
          // The current rate already counts the ready charges, so show what the run earns without spending them.
          ...(redrawTiming?.readyTimeSkips > 0 && { timeSkips: { ready: redrawTiming.readyTimeSkips,
            perHour: redrawTiming.current.perHour, without: planRedrawTiming(state, { overheadSeconds: redrawTiming.overheadSeconds, timeSkips: false }) } }),
          ...(redrawTiming?.saveTimeSkips > 0 && { saveTimeSkips: redrawTiming.saveTimeSkips }),
          ...(redrawTiming?.skillUpgrades && { skillUpgrades: redrawTiming.skillUpgrades }),
        }
        : {
          action: qPlan.status !== "ok" || qPlan.goalDecisionAvailable === false ? "q_forecast_unavailable" : qPlan.bestId ? "farm_for_q" : "synthesis_only",
          targetId: qPlan.routes?.find(route => route.id === qPlan.bestId)?.steps[0].id ?? qPlan.bestId, qPlan,
        })
      : null;
    return { qPlan, recommendation: qRecommendation ?? (planGoal === "pending_q" || planGoal === "target" ? null : createRunRecommendation(runOptions)) };
  };
  // The board tools still need the board plan when the Artist comes first. It then waits until the decision is on screen.
  let boardPlan = artistRecommendation ? null : planBoard();
  const boardRecommendation = planGoal === "board" || planGoal === "artist" ? artistRecommendation ?? boardPlan.recommendation : null;
  // A redraw can still become a wait-for-softcap decision in the completed plan.
  const boardDecision = boardRecommendation && boardRecommendation.action !== "redraw" ? {
    nextMoveGoal, recommendation: boardRecommendation, nextAction: withArtistGoal(describeNextAction(boardRecommendation, activeSketches, target), artistGoal),
  } : undefined;
  onBoard?.(activeSketches, boardDecision);
  const targetRecommendationOptions = {
    ...runOptions, targetId: resolvedTargetId,
    targetFarmOptions: { forecastWinRate, trials: trialsSetting.trials ?? trialsSetting.initialTrials,
      currentTargetResult: currentSimulation?.result,
      maxSeconds: currentSimulation?.effectiveMaxSeconds, helperMaxSeconds: boardLimit,
      seed: `${seed}:${resolvedTargetId}`, boardSeed: seed, assumptions: combatAssumptions },
  };
  let recommendation = artistRecommendation ?? boardPlan.recommendation ?? createRunRecommendation({ ...targetRecommendationOptions, deferFavorableTargetFarm: true });
  const targetSimulation = earlyForecast ?? simulateTargetWithAdaptiveLimit(forecastOptions, sharedBaseline);
  const result = targetSimulation.result;
  const targetMaxSeconds = targetSimulation.effectiveMaxSeconds;
  const report = createCombatReport({ target, player: finalStats, simulation: result });
  const recommendationBoardStatus = planGoal === "board" || planGoal === "artist" ? null : targetBoardStatus;
  onPrimary?.({
    nextMoveGoal,
    activeSketches, unrevealedCount, recommendation,
    // A redraw decision can still change once the planner evaluates the softcap.
    nextAction: recommendation.targetId || recommendation.action !== "redraw"
      ? withArtistGoal(describeNextAction(recommendation, activeSketches, target, recommendationBoardStatus), artistGoal) : null,
    target: targetSummary(target), targetBoardStatus, statSource, baseStats, finalStats, result, report, assumedVictoryIds: assumedRouteIds,
    bundle: summarizeGameBundle({ sketches, dataMetadata }), warnings: analysis.warnings,
  });
  const stagesMs = {};
  let stageStart = profileStages ? performance.now() : 0;
  function finishStage(name) {
    if (!profileStages) return;
    const now = performance.now();
    stagesMs[name] = Math.round((now - stageStart) * 10) / 10;
    stageStart = now;
  }
  boardPlan ??= planBoard();
  finishStage("board_plan");
  // The primary result already shows the fight decision. Add the farm details to the full result.
  if (recommendation.farmDeferred) {
    recommendation = createRunRecommendation(targetRecommendationOptions);
    finishStage("target_farm");
  }
  // What to do on the board itself, which the board tools build on even when the Artist comes first.
  const boardAdvice = artistRecommendation ? boardPlan.recommendation : recommendation;
  const { qPlan } = boardPlan;
  const assumptionComparisons = createModelAssumptionComparisons({
    target,
    player: finalStats,
    trials: auxiliaryTrials,
    maxSeconds: targetMaxSeconds,
    seed: `${seed}:assumptions`,
    assumptions: combatAssumptions,
  });
  const diagnostics = createDiagnosticReport({
    assumptions: combatAssumptions,
    target,
    player: finalStats,
    simulation: result,
    report,
    dataMetadata,
    compatibilityWarnings: analysis.warnings,
    observedOutcome,
    assumptionComparisons,
  });
  appendTimeLimitDiagnostics(diagnostics, result);
  // The dashboard filters each seeded trace locally as the display window changes.
  const traceFight = (traceSeed) => createFightTrace({
    player: finalStats,
    enemy: enemyFromSketch(target),
    maxSeconds: targetMaxSeconds,
    traceSeconds: Math.min(interactiveDiagnostics ? 120 : Math.max(5, toNumber(traceSeconds, 60)), Math.max(5, targetMaxSeconds)),
    maxEvents: interactiveDiagnostics ? 24 : undefined,
    includeHp: interactiveDiagnostics,
    seed: traceSeed,
    assumptions: combatAssumptions,
  });
  // Replay fights from the forecast's own sample, so what they show is typical for these odds.
  const fightTraces = result.sampleTrials?.map(({ kind, trial }) => ({ kind, trial, ...traceFight(`${seed}:${resolvedTargetId}:${trial}`) }));
  const fightTrace = fightTraces?.[0] ?? traceFight(`${seed}:${resolvedTargetId}:trace`);
  if (interactiveDiagnostics) {
    diagnostics.observations = Object.fromEntries(["", "win", "loss", "timeout"].map((outcome) => [
      outcome, compareObservedOutcome({ observedOutcome: outcome, simulation: result, diagnostics }),
    ]));
  }
  finishStage("diagnostics");
  const projectedLimit = assumedRouteIds.length && !boardGoal ? targetMaxSeconds : boardLimit;
  const projectedOptions = {
    state: rewardState, active: analyzeActiveSketches({ state: rewardState, sketches, targetId: resolvedTargetId }),
    sketches, baseStats: finalStats, trialsSetting: auxiliaryTrialsSetting, seed, assumptions: combatAssumptions, targetId: resolvedTargetId,
  };
  const projectedActive = assumedRouteIds.length ? createActiveSketchRows({
    ...projectedOptions, maxSeconds: projectedLimit, currentTargetResult: boardGoal ? null : result,
  }) : activeSketches;
  const hasExtendedBoardRow = projectedActive.some((row) => Number.isFinite(row.extendedMaxSeconds) && row.extendedMaxSeconds > configuredLimit);
  const comparisonActive = projectedLimit === configuredLimit && !hasExtendedBoardRow ? projectedActive : createActiveSketchRows({
    ...projectedOptions, maxSeconds: configuredLimit, currentTargetResult: targetSimulation.baseline, allowExtended: false,
  });
  const targetComparisons = createTargetComparisons({
    state: rewardState,
    analyzedId: resolvedTargetId,
    analyzedResult: targetSimulation.baseline,
    sketches,
    activeSketches: comparisonActive,
    finalStats,
    trialsSetting: auxiliaryTrialsSetting,
    maxSeconds: configuredLimit,
    seed,
    assumptions: combatAssumptions,
  });
  const pairedOptions = {
    target, trialsSetting: auxiliaryTrialsSetting, maxSeconds: targetMaxSeconds,
    seed: `${seed}:reward-impact`, assumptions: combatAssumptions,
  };
  const projectionWarnings = new Set();
  function optionalProjection(label, calculate) {
    try {
      return calculate();
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      projectionWarnings.add(`${label}: ${error.message}`);
      return null;
    }
  }
  const rewardComparison = compareSketchRewards({ state: rewardState, stats: finalStats, sketches, pairedOptions, optionalProjection });
  const route = normalizeIds(routeIds);
  const projection = optionalProjection("Route", () => createRoutePreview({
    sketches,
    state: rewardState,
    baseStats: finalStats,
    routeIds,
    targetId: resolvedTargetId,
    trialsSetting: auxiliaryTrialsSetting,
    maxSeconds: targetMaxSeconds,
    seed,
    assumptions: combatAssumptions,
  }));
  const { projectedState = rewardState, projectedStats = finalStats, ...preview } = projection ?? {};
  const routePreview = projection ? preview : null;
  const routeComparison = route.length && projection ? compareSketchRewards({
    state: projectedState, sketches, pairedOptions, stats: projectedStats, optionalProjection,
  }) : rewardComparison;
  const activeDeltas = projection ? createActiveDeltas({ activeSketches, state: projectedState, ...routeComparison }) : {};
  const rollWishlist = createRollWishlist({
    sketches,
    state: rewardState,
    target,
    currentResult: rewardComparison.rewardBaseline,
    simulateAfterReward: rewardComparison.simulateAfterReward,
    finalStats,
    trialsSetting: auxiliaryTrialsSetting,
    maxSeconds: targetMaxSeconds,
    seed,
    assumptions: combatAssumptions,
  });
  const farmChoice = boardGoal && nextMoveGoal !== "pending_q" && !assumedRouteIds.length ? boardAdvice : createRunRecommendation({
    targetId: null, currentRun: { targets: comparisonActive }, rewardContext: { state: rewardState, baseStats: finalStats, sketches },
  });
  const farmTarget = comparisonActive.find(row => row.id === farmChoice.targetId);
  const buildComparison = createBuildComparison({ targetComparisons, farmTarget });
  finishStage("comparisons");
  const strategicPlan = optionalProjection("Strategy plan", () => createStrategyPlan({
    referenceTimeMs,
    sketches,
    state: rewardState,
    assumptions: combatAssumptions,
    targetId: resolvedTargetId,
    baseStats: finalStats,
    targetSimulation: result,
    currentRun: { targets: projectedActive },
    framedQBoard: { state, baseStats, rows: activeSketches },
    targetComparisons: targetMaxSeconds === configuredLimit ? targetComparisons : [],
    ...strategy,
    trials: auxiliaryTrials,
    maxSeconds: targetMaxSeconds,
    seed,
  }));
  finishStage("strategy");
  const farmWinGoal = strategicPlan?.assumptions.targetWinRate ?? resolveTargetWinRate(
    strategy.strategyProfile, strategy.targetWinRate);
  const redrawFarmPlan = includeRedrawFarmPlan ? optionalProjection("Redraw farm plans", () => planRedrawFarm({
    sketches, state, baseStats, targetId: resolvedTargetId,
    targetWinRate: farmWinGoal,
    trials: trialsSetting.mode === "fixed" ? trialsSetting.trials : trialsSetting.initialTrials,
    maxSeconds: targetMaxSeconds, seed,
  })) : null;
  finishStage("redraw");
  const meditationTargetId = nextMoveGoal !== "target"
    && boardAdvice?.targetId
    && Object.hasOwn(sketches, boardAdvice.targetId)
    ? boardAdvice.targetId
    : resolvedTargetId;
  const boardToolsMeditation = optionalProjection("Meditation guidance", () => createWebMeditationPlan({
    save,
    sketches,
    shopUpgrades,
    targetId: meditationTargetId,
    hiddenSketchIds: [...hidden],
    seed: `${seed}:board-tools`,
    maxSeconds: meditationTargetId === resolvedTargetId ? targetMaxSeconds : Math.min(boardLimit, 300),
    trials: Math.min(128, Math.max(48, auxiliaryTrials)),
    maxTotalFights: 1600,
  })) ?? {
    status: "unavailable",
    reason: "incomplete",
    targetId: meditationTargetId,
    targetName: sketches[meditationTargetId]?.name ?? meditationTargetId,
  };
  const pivotFarmOutlook = createPivotFarmOutlook({
    state, baseStats, sketches, rows: activeSketches, maxSeconds: boardLimit,
    seed: `${seed}:board-tools`, assumptions: combatAssumptions,
  });
  const boardToolsPivot = planCreativePivot({
    save: { ...save, state: { ...save.state, hiddenSketches: [...hidden] } },
    sketches,
    targetId: resolvedTargetId,
    nextMoveGoal: nextMoveGoal === "artist" ? "board" : nextMoveGoal,
    activeSketches,
    activeDeltas,
    rollWishlist,
    recommendation: boardAdvice,
    meditationPlan: boardToolsMeditation,
    farmOutlook: pivotFarmOutlook,
    ...(qPlan && qPlan.status === "ok" && { qOutlook: createPivotQOutlook({
      state, sketches, baseStats, assumptions: combatAssumptions, qPlan,
      maxSeconds: normalizeMaxSeconds(maxSeconds), seed,
    }) }),
  });
  const boardTools = {
    meditation: boardToolsMeditation,
    creativePivot: boardToolsPivot,
  };
  finishStage("board_tools");
  const artistOdds = artistDecides ? earlyArtistOdds : readArtistOdds();
  finishStage("artist");
  const universe = describeUniverse(save, state, sketches, artistOdds, nextMoveGoal === "board" && pendingQGoal != null);

  return {
    ...(replayIdentity && { replayIdentity }),
    saveVersion: save.version ?? null,
    target: targetSummary(target),
    targetBoardStatus,
    statSource,
    statsReason: analysis.stats.reason,
    warnings: [...analysis.warnings, ...Array.from(projectionWarnings, (message) => ({ code: "reward_projection_unavailable", message }))],
    assumedVictories: assumedVictoryPlan,
    assumedVictoryIds: assumedRouteIds,
    baseStats,
    finalStats,
    result,
    report,
    diagnostics,
    assumptionComparisons,
    fightTrace,
    ...(fightTraces && { fightTraces }),
    activeSketches,
    unrevealedCount,
    recommendation,
    nextMoveGoal,
    nextAction: withArtistGoal(
      describeNextAction(recommendation, activeSketches, target, recommendationBoardStatus, strategicPlan?.softcap), artistGoal),
    ...(artistGoal && { artistGoal }),
    boardTools,
    universe,
    brushHints: createBrushHints(state, { rows: activeSketches, sketches, toolCurrency: universe?.unlock?.currency }),
    strategicPlan,
    targetComparisons,
    comparisonMaxSeconds: configuredLimit,
    activeDeltas,
    routePreview,
    rollWishlist,
    redrawFarmPlan,
    farmWinGoal,
    longFarmBoosters: isFullSteamSave(save) ? getLongFarmBoosterOptions(state, sketches, resolvedTargetId) : null,
    startBuffLimits: startBuffLimits(combatAssumptions.steam?.buffStackCapBonuses),
    buildComparison,
    bundle: summarizeGameBundle({ sketches, dataMetadata }),
    performance: {
      primaryTrials: result.trials,
      auxiliaryTrials,
      auxiliaryTrialCap: WEB_AUXILIARY_TRIAL_CAP,
      ...(profileStages && { stagesMs }),
    },
  };
}

export function createCompanionAnalysis({
  saveText,
  save = decodeSaveText(saveText),
  sketches = {},
  dataMetadata = null,
  targetId = null,
  trials = 100,
  maxSeconds = 120,
  seed = "game-companion",
} = {}) {
  const resolvedTargetId = inferCompanionTargetId({ save, sketches, targetId });
  const analysis = createWebAnalysis({
    save,
    sketches,
    dataMetadata,
    targetId: resolvedTargetId,
    trials,
    maxSeconds,
    seed,
    traceSeconds: 30,
    includeRedrawFarmPlan: false,
    includeArtistOdds: false,
    strategyOptions: {
      strategyProfile: "farm-q",
      strategyMode: "safe-farm",
    },
  });

  return {
    saveVersion: analysis.saveVersion,
    bundle: analysis.bundle,
    summary: {
      targetId: analysis.target.id,
      targetName: analysis.target.name,
      winRate: analysis.result.winRate,
      timeoutRate: analysis.result.timeoutRate ?? 0,
      p90Seconds: analysis.result.p90Seconds ?? 0,
      p90Censored: analysis.result.p90Censored,
      trials: analysis.result.trials,
      decision: analysis.recommendation?.action ?? "unknown",
      nextAction: analysis.nextAction,
      statSource: analysis.statSource,
    },
    activeSketches: (analysis.activeSketches ?? []).slice(0, 5).map((item) => ({
      id: item.id,
      name: item.name,
      rarity: item.rarity,
      winRate: item.winRate,
      timeoutRate: item.timeoutRate,
      p90Seconds: item.p90Seconds,
      p90Censored: item.p90Censored,
      problem: item.topFailure ?? item.topVictory ?? "none",
    })),
    warnings: [
      ...(analysis.warnings ?? []).map((item) => ({
        title: item.code ?? "save warning",
        detail: item.message ?? item.detail ?? String(item),
      })),
      ...(analysis.diagnostics?.warnings ?? []).map((item) => ({
        title: item.title ?? item.code ?? "model warning",
        detail: item.detail ?? item.severity ?? "Check model confidence.",
      })),
    ].slice(0, 5),
  };
}

export function summarizeGameBundle({ sketches = {}, dataMetadata = null } = {}) {
  const countsByRarity = {};
  for (const sketch of Object.values(sketches)) {
    countsByRarity[sketch.rarity ?? "unknown"] = (countsByRarity[sketch.rarity ?? "unknown"] ?? 0) + 1;
  }

  return {
    gameVersion: dataMetadata?.gameVersion ?? null,
    platform: dataMetadata?.platform ?? null,
    buildId: dataMetadata?.buildId ?? null,
    saveVersion: dataMetadata?.saveVersion ?? null,
    asset: dataMetadata?.asset ?? null,
    capturedAt: dataMetadata?.capturedAt ?? null,
    totalSketches: Object.keys(sketches).length,
    countsByRarity,
    importantTargets: IMPORTANT_TARGET_IDS
      .filter((id) => sketches[id])
      .map((id) => targetSummary(sketches[id])),
  };
}

export function createTargetOptions({ sketches = {} } = {}) {
  const important = IMPORTANT_TARGET_IDS
    .filter((id) => sketches[id])
    .map((id) => ({ ...targetSummary(sketches[id]), ...targetRewardsSummary(sketches[id]), group: "key" }));
  const rest = Object.values(sketches)
    .filter((sketch) => !IMPORTANT_TARGET_IDS.includes(sketch.id))
    .map((sketch) => ({ ...targetSummary(sketch), ...targetRewardsSummary(sketch), group: sketch.rarity }))
    .sort((a, b) => a.rarity.localeCompare(b.rarity) || a.name.localeCompare(b.name));
  return [...important, ...rest];
}

export function createBoardRoster({ state, sketches, hiddenSketchIds }) {
  const hidden = [...normalizeIds(state.hiddenSketches), ...normalizeIds(hiddenSketchIds)];
  const active = analyzeActiveSketches({ state: { ...state, hiddenSketches: hidden }, sketches });
  return availableBoardItems(active, sketches).map(({ id, name }) => ({ id, name }));
}

function availableBoardItems(active, sketches) {
  const remaining = [
    ...active.remaining,
    active.target,
  ].filter(Boolean);
  const seen = new Set();
  return remaining.filter(item => {
    if (seen.has(item.id) || item.hidden || item.unrevealed || item.defeatedThisRun || !sketches[item.id]?.stats) return false;
    seen.add(item.id);
    return true;
  });
}

function simulateBoardRow(options, allowExtended, configuredBaseline = null) {
  const baseline = configuredBaseline ?? simulateTarget(options);
  if (!allowExtended) return baseline;
  const configuredMaxSeconds = normalizeMaxSeconds(options.maxSeconds);
  if (!shouldProbeLongFight(baseline, configuredMaxSeconds, configuredMaxSeconds)) return baseline;
  const targetTrials = options.trialsSetting.trials ?? options.trialsSetting.initialTrials ?? WEB_BOARD_LONG_FIGHT_PROBE_TRIALS;
  const probeTrials = Math.min(WEB_BOARD_LONG_FIGHT_PROBE_TRIALS, targetTrials);
  const probeTrialsSetting = parseTrialsSetting(probeTrials);
  let probe = baseline;
  let checkedMaxSeconds = configuredMaxSeconds;
  let bestMaxSeconds = null;
  let bestProbe = null;
  while (shouldProbeLongFight(probe, checkedMaxSeconds, configuredMaxSeconds)) {
    checkedMaxSeconds = nextLongFightWindow(checkedMaxSeconds);
    probe = simulateTarget({ ...options, trialsSetting: probeTrialsSetting, maxSeconds: checkedMaxSeconds });
    if (isBetterLongFightResult({ baseline, probe })
        && (!bestProbe || toNumber(probe.winRate) > toNumber(bestProbe.winRate)
          || (toNumber(probe.winRate) === toNumber(bestProbe.winRate)
            && toNumber(probe.timeoutRate) < toNumber(bestProbe.timeoutRate)))) {
      bestMaxSeconds = checkedMaxSeconds;
      bestProbe = probe;
    }
    if (bestProbe && !shouldProbeLongFight(probe, checkedMaxSeconds, configuredMaxSeconds)) break;
  }
  if (bestMaxSeconds == null) return baseline;
  const extended = probeTrials === targetTrials && options.trialsSetting.mode === "fixed"
    ? bestProbe : simulateTarget({ ...options, maxSeconds: bestMaxSeconds });
  if (!isBetterLongFightResult({ baseline, probe: extended })) return baseline;
  return { ...extended, extendedMaxSeconds: bestMaxSeconds };
}

const BUFFED_BOARD_TRIALS = 32;
const BUFFED_BOARD_MIN_GAIN = 0.15;

function buffedBoardOdds({ state, row, remaining, hidden, baseStats, enemy, maxSeconds, seed, assumptions, maxBuffs }) {
  if (hidden || !(remaining > 0) || !(row?.winRate < 0.5) || !maxBuffs || !Object.keys(maxBuffs).length) return null;
  if (!isFullSteamSave({ state }) || state?.autoChallengeUnlocked !== true) return null;
  const won = createWinTrial({ player: baseStats, enemy, seed: `${seed}:buffed`, maxSeconds, assumptions, startStatuses: maxBuffs });
  let wins = 0;
  for (let trial = 0; trial < BUFFED_BOARD_TRIALS; trial += 1) {
    if (won(trial)) wins += 1;
  }
  const winRate = wins / BUFFED_BOARD_TRIALS;
  if (winRate - row.winRate < BUFFED_BOARD_MIN_GAIN) return null;
  return { winRate, trials: BUFFED_BOARD_TRIALS, startBuffs: maxBuffs };
}

function createActiveSketchRows({
  state, active, sketches, baseStats, trialsSetting, maxSeconds, seed, assumptions, targetId,
  currentTargetResult, configuredTargetBaseline = null, allowExtended = true,
}) {
  const maxBuffs = isFullSteamSave({ state }) && state?.autoChallengeUnlocked === true
    ? buildMaxCappedBuffs(baseStats, startBuffLimits(assumptions.steam?.buffStackCapBonuses))
    : null;
  const rows = [];
  for (const item of availableBoardItems(active, sketches)) {
    const sketch = sketches[item.id];
    const options = { target: sketch, player: baseStats, trialsSetting, maxSeconds, seed: `${seed}:${item.id}`, assumptions };
    const result = (item.id === targetId && currentTargetResult)
      || simulateBoardRow(options, allowExtended, item.id === targetId ? configuredTargetBaseline : null);
    const extendedMaxSeconds = result.extendedMaxSeconds
      ?? (result.timeLimit?.extended ? result.timeLimit.effectiveMaxSeconds : null);
    const enemy = enemyFromSketch(sketch);
    const chained = chainedFightOdds({ state, row: result, remaining: item.rewardProgress?.remainingToMax, player: baseStats,
      enemy, maxSeconds: extendedMaxSeconds ?? maxSeconds, seed: `${seed}:${item.id}`, assumptions });
    const buffed = buffedBoardOdds({
      state, row: result, remaining: item.rewardProgress?.remainingToMax, hidden: item.hidden, baseStats,
      enemy, maxSeconds: extendedMaxSeconds ?? maxSeconds, seed: `${seed}:${item.id}`, assumptions, maxBuffs,
    });
    rows.push({
      id: item.id,
      name: sketch.name ?? item.name ?? item.id,
      rarity: sketch.rarity ?? item.rarity ?? "unknown",
      hidden: item.hidden,
      remainingToMax: item.rewardProgress?.remainingToMax ?? 0,
      runVictories: item.rewardProgress?.runVictories ?? 0,
      totalVictories: item.rewardProgress?.totalVictories ?? 0,
      maxVictories: item.rewardProgress?.maxVictories ?? 0,
      winRate: result.winRate,
      winRateCi95: result.winRateCi95,
      avgSeconds: result.avgSeconds,
      ...(chained && { chained }),
      ...(buffed && { buffed }),
      ...(result.battleSpeedup && { battleSpeedup: result.battleSpeedup }),
      ...(result.timeoutSeconds && { timeoutSeconds: result.timeoutSeconds }),
      wins: result.wins,
      timeToWin: timeToWin(result, state),
      ...(result.enemyHpLeft && { enemyHpLeft: result.enemyHpLeft }),
      ...(result.winCreditCounts && { winCreditCounts: result.winCreditCounts }),
      ...(extendedMaxSeconds != null && { extendedMaxSeconds }),
      ci95HalfWidth: round(result.winRateCi95?.halfWidth ?? 0),
      trials: result.trials,
      timeoutRate: round(result.timeoutRate ?? 0),
      medianSeconds: round(result.medianSeconds ?? 0),
      medianCensored: result.medianCensored,
      p90Seconds: round(result.p90Seconds ?? 0),
      p90Censored: result.p90Censored,
      topFailure: topKey(result.defeatCauses) ?? topKey(result.timeoutDiagnoses),
      topVictory: topKey(result.victoryCauses),
    });
  }

  return rows.sort((a, b) => b.winRate - a.winRate || rarityRank(b.rarity) - rarityRank(a.rarity) || a.id.localeCompare(b.id));
}

function defaultBoardTargetId(save, sketches, hidden = new Set()) {
  if (!isFullSteamSave(save)) return null;
  const state = save?.state;
  const board = normalizeIds(state?.availableSketches).filter((id) => Object.hasOwn(sketches, id));
  if (!board.length) return null;
  const unrevealed = unrevealedSketchIds(state, sketches);
  const visible = board.filter((id) => !hidden.has(id) && !unrevealed.has(id));
  const pool = visible.length ? visible : board;
  const unfinished = pool.filter((id) => remainingSketchVictories(state, id) > 0);
  const candidates = unfinished.length ? unfinished : pool;
  const lastEnemy = typeof state?.lastEnemyId === "string" ? state.lastEnemyId : null;
  return candidates.reduce((best, id) => {
    if (!best) return id;
    const rankDiff = rarityRank(sketches[id]?.rarity) - rarityRank(sketches[best]?.rarity);
    if (rankDiff !== 0) return rankDiff > 0 ? id : best;
    if (id === lastEnemy) return id;
    return best;
  }, null);
}

function isMasterpieceLocked(state) {
  if (!isFullSteamSave(state)) return false;
  if (!isRedrawRarityEnabled(state, "masterpiece")) return true;
  const effective = state?.rarityChances?.masterpiece;
  const fundamental = state?.fundamentals?.masterpieceRarity;
  if (effective == null && fundamental == null) return false;
  const chance = toNumber(effective, NaN);
  const value = Number.isFinite(chance) ? chance : toNumber(fundamental, NaN);
  return Number.isFinite(value) && value <= 0;
}

function createBuildComparison({ targetComparisons, farmTarget }) {
  const rows = [];
  rows.push({
    label: "Farm",
    targetId: farmTarget?.id ?? null,
    targetName: farmTarget?.name ?? "No active farm target",
    winRate: farmTarget?.winRate ?? null,
    winRateCi95: farmTarget?.winRateCi95 ?? null,
    ci95HalfWidth: farmTarget?.ci95HalfWidth ?? null,
    trials: farmTarget?.trials ?? null,
    p90Seconds: farmTarget?.p90Seconds ?? null,
    p90Censored: farmTarget?.p90Censored ?? false,
    problem: farmTarget?.topFailure ?? farmTarget?.topVictory ?? "none",
  });

  let addedKey = false;
  for (const [label, id] of [["Duct", "duct_taped_banana"], ["Rose", "rose_window"]]) {
    const target = targetComparisons.find((row) => row.id === id);
    if (target) {
      rows.push({ ...target, label, targetId: id, targetName: target.name });
      addedKey = true;
    }
  }
  if (!addedKey) {
    const boardRows = targetComparisons.filter((row) => row.source === "active_run");
    const fallbackRows = boardRows.length ? boardRows : targetComparisons;
    for (const target of fallbackRows.slice(0, 2)) {
      rows.push({ ...target, label: target.rarity === "opus" ? "Opus" : "Target", targetId: target.id, targetName: target.name });
    }
  }

  return rows;
}

function createTargetComparisons({ state, sketches, activeSketches, finalStats, trialsSetting, maxSeconds, seed, assumptions = {}, analyzedId, analyzedResult }) {
  const rows = [];
  const seen = new Set();
  const masterpieceLocked = isMasterpieceLocked(state);
  const activeIds = new Set(activeSketches.map((item) => item.id));
  const addTarget = ({ id, source }) => {
    if (seen.has(id)) return;
    const target = sketches[id];
    if (!target?.stats) return;
    seen.add(id);
    const result = id === analyzedId ? analyzedResult : simulateTarget({
      target,
      player: finalStats,
      trialsSetting,
      maxSeconds,
      seed: `${seed}:${id}`,
      assumptions,
    });
    rows.push(comparisonRow({ target, result, source }));
  };

  for (const id of IMPORTANT_TARGET_IDS) {
    if (masterpieceLocked && sketches[id]?.rarity === "masterpiece" && !activeIds.has(id) && id !== analyzedId) continue;
    addTarget({ id, source: "key_target" });
  }

  for (const item of activeSketches) {
    if (item.rarity !== "opus") continue;
    if (seen.has(item.id)) continue;
    if (item.id === analyzedId) {
      addTarget({ id: analyzedId, source: "active_run" });
      continue;
    }
    rows.push({
      id: item.id,
      name: item.name,
      rarity: item.rarity,
      source: "active_run",
      winRate: item.winRate,
      winRateCi95: item.winRateCi95,
      ci95HalfWidth: item.ci95HalfWidth,
      trials: item.trials,
      p90Seconds: item.p90Seconds,
      p90Censored: item.p90Censored,
      problem: item.topFailure ?? item.topVictory ?? "none",
    });
    seen.add(item.id);
  }

  return rows.sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || b.winRate - a.winRate || a.name.localeCompare(b.name));
}

function comparisonRow({ target, result, source }) {
  return {
    id: target.id,
    name: target.name ?? target.id,
    rarity: target.rarity ?? "unknown",
    source,
    winRate: round(result.winRate),
    winRateCi95: result.winRateCi95,
    ci95HalfWidth: round(result.winRateCi95?.halfWidth ?? 0),
    trials: result.trials,
    p90Seconds: round(result.p90Seconds ?? 0),
    p90Censored: result.p90Censored,
    problem: topKey(result.defeatCauses) ?? topKey(result.timeoutDiagnoses) ?? topKey(result.victoryCauses) ?? "none",
  };
}

function sourceRank(source) {
  return source === "key_target" ? 0 : 1;
}

function compareSketchRewards({ state, stats, sketches, pairedOptions, optionalProjection }) {
  const rewardBaseline = simulateTarget({ ...pairedOptions, player: stats });
  // Rewards with identical resulting stats use the same opponent, seed and trial settings.
  const simulations = new Map();
  const results = new Map();
  function simulateAfterReward(id, afterRedraw = false) {
    const key = afterRedraw ? `redraw:${id}` : id;
    if (!results.has(key)) {
      results.set(key, optionalProjection(id, () => {
        const { stats: next, lastReward } = projectVictories({ baseStats: stats, sketches, state, ids: [id], afterRedraw });
        if (lastReward?.status !== "defeated") return null;
        const changed = lastReward.statRewards?.some(({ statName }) => toNumber(next[statName]) !== toNumber(stats[statName]));
        if (!changed) return { simulation: rewardBaseline, reward: lastReward };
        const build = JSON.stringify(next, sortedJsonKeys);
        if (!simulations.has(build)) simulations.set(build, simulateTarget({ ...pairedOptions, player: next }));
        return { simulation: simulations.get(build), reward: lastReward };
      }));
    }
    return results.get(key);
  }
  return { rewardBaseline, simulateAfterReward };
}

function createActiveDeltas({ activeSketches, state, rewardBaseline, simulateAfterReward }) {
  const result = {};
  for (const item of activeSketches) {
    if (remainingSketchVictories(state, item.id) <= 0) continue;
    const projection = simulateAfterReward(item.id);
    if (!projection) continue;
    const { simulation: nextResult, reward } = projection;
    result[item.id] = {
      id: item.id,
      name: item.name,
      winRate: round(nextResult.winRate),
      winRateDelta: round(nextResult.winRate - rewardBaseline.winRate),
      trials: nextResult.trials,
      p90Seconds: round(nextResult.p90Seconds ?? 0),
      p90Censored: nextResult.p90Censored,
      p90Delta: nextResult.p90Censored || rewardBaseline.p90Censored ? null : round(nextResult.p90Seconds - rewardBaseline.p90Seconds),
      statRewards: reward.statRewards,
      currencyRewards: reward.currencyRewards,
    };
  }
  return result;
}

function createRollWishlist({
  sketches,
  state,
  target,
  currentResult,
  simulateAfterReward,
  finalStats,
  trialsSetting,
  maxSeconds,
  seed,
  assumptions = {},
}) {
  const board = isFullSteamSave(state) && createRedrawBoardSampler(sketches, state);
  const guaranteed = board ? board.savedGuarantees : new Set(guaranteedIdsFromState(state));
  const hidden = new Set(normalizeIds(state.hiddenSketches));
  const available = new Set(normalizeIds(state.availableSketches));
  const excluded = {
    guaranteed: [],
    hidden: [],
    target: [],
    maxed: [],
    invalid: [],
    universeRarityDisabled: [],
    outsideDrawPool: [],
  };

  const candidates = [];
  for (const sketch of Object.values(sketches)) {
    const id = sketch?.id;
    if (!id || id === target.id) {
      if (id === target.id) excluded.target.push(id);
      continue;
    }
    if (!sketch?.stats || !ROLL_WISHLIST_RARITIES.has(sketch.rarity)) {
      if (id) excluded.invalid.push(id);
      continue;
    }
    if (!isRedrawRarityEnabled(state, sketch.rarity)) {
      excluded.universeRarityDisabled.push(id);
      continue;
    }
    if (board && !available.has(id) && !board.canAppear(id)) {
      excluded.outsideDrawPool.push(id);
      continue;
    }
    if (guaranteed.has(id)) {
      excluded.guaranteed.push(id);
      continue;
    }
    if (hidden.has(id)) {
      excluded.hidden.push(id);
      continue;
    }
    if (remainingSketchVictories(state, id) <= 0) {
      excluded.maxed.push(id);
      continue;
    }
    const rewardScore = estimateRewardHint(sketch);
    if (rewardScore <= 0 && !available.has(id)) continue;
    candidates.push({
      sketch,
      rewardScore,
      source: available.has(id) ? "active_run" : "roll_pool",
    });
  }

  const baselineWinRate = round(currentResult.winRate ?? 0);
  const preselected = candidates
    .sort((a, b) => b.rewardScore - a.rewardScore || rarityRank(b.sketch.rarity) - rarityRank(a.sketch.rarity) || a.sketch.id.localeCompare(b.sketch.id))
    .slice(0, ROLL_WISHLIST_SCAN_LIMIT);
  const rarityPoolSizes = countCandidateRarityPool(candidates);
  const rows = [];

  for (const candidate of preselected) {
    const sketch = candidate.sketch;
    // A redraw-only candidate must improve the sampled win rate to appear.
    if (candidate.source === "roll_pool" && currentResult.winRate === 1) continue;
    const projection = simulateAfterReward(sketch.id, candidate.source === "roll_pool");
    if (!projection) continue;
    const { simulation: targetResult, reward } = projection;
    const targetDelta = round((targetResult.winRate ?? 0) - (currentResult.winRate ?? 0));
    if (targetDelta <= 0 && candidate.source !== "active_run") continue;

    const candidateResult = simulateTarget({
      target: sketch,
      player: finalStats,
      trialsSetting,
      maxSeconds,
      seed: `${seed}:wishlist:candidate:${sketch.id}`,
      assumptions,
    });
    const candidateWinRate = round(candidateResult.winRate ?? 0);
    const feasibility = candidateWinRate >= 0.75 ? "safe" : candidateWinRate >= 0.35 ? "uncertain" : "risky";
    const rarityPoolSize = rarityPoolSizes[sketch.rarity] ?? 0;
    const priorityScore = round(Math.max(0, targetDelta) * (0.15 + candidateWinRate * 0.85) * (1 + Math.min(1, candidate.rewardScore / 100)));

    rows.push({
      id: sketch.id,
      name: sketch.name ?? sketch.id,
      rarity: sketch.rarity,
      source: candidate.source,
      feasibility,
      priorityScore,
      targetWinRate: round(targetResult.winRate ?? 0),
      targetWinRateDelta: targetDelta,
      candidateWinRate,
      candidateP90Seconds: round(candidateResult.p90Seconds ?? 0),
      candidateP90Censored: candidateResult.p90Censored,
      p90Seconds: round(targetResult.p90Seconds ?? 0),
      p90Censored: targetResult.p90Censored,
      p90Delta: targetResult.p90Censored || currentResult.p90Censored ? null : round((targetResult.p90Seconds ?? 0) - (currentResult.p90Seconds ?? 0)),
      rarityPoolSize,
      statRewards: summarizeRewardList(reward.statRewards, "statName"),
      currencyRewards: summarizeRewardList(reward.currencyRewards, "name"),
    });
  }

  rows.sort((a, b) => b.priorityScore - a.priorityScore
    || b.targetWinRateDelta - a.targetWinRateDelta
    || b.candidateWinRate - a.candidateWinRate
    || a.name.localeCompare(b.name));

  const items = rows.slice(0, ROLL_WISHLIST_RESULT_LIMIT);
  if (items.length) {
    const odds = estimateRedrawOdds({ sketches, state, minimums: parseMinimums(state.targetedRedrawMins),
      targetIds: items.map(({ id }) => id), seed: `${seed}:wishlist:redraw`, trials: 500 });
    const limits = odds.targetedRedraw;
    const hasMinimums = Object.values(odds.minimums).some((value) => value > 0);
    const feasible = odds.totalSlots > 0 && !limits.infeasibleReasons.length && (!hasMinimums || limits.validMinimumChance);
    for (const item of items) item.rollShare = feasible ? odds.targetRates[item.id] : null;
  }
  return {
    baselineWinRate,
    scanned: preselected.length,
    candidateCount: candidates.length,
    resultLimit: ROLL_WISHLIST_RESULT_LIMIT,
    items,
    excluded,
  };
}

function createRoutePreview({ sketches, state, baseStats, routeIds, targetId, trialsSetting, maxSeconds, seed, assumptions }) {
  const ids = normalizeIds(routeIds);
  if (ids.length === 0) {
    return { routeIds: [], steps: [], finalStats: null, currencies: null };
  }

  const route = simulateRoute({ sketches, state, assumptions, baseStats, routeIds: ids, targetId,
    trials: fixedStrategyTrials(trialsSetting), maxSeconds, seed: `${seed}:route-preview`, includeStepForecasts: true, includeProjectedState: true });
  const steps = route.steps.map((step, index) => ({
    index: index + 1,
    id: step.id,
    name: step.name ?? step.id,
    status: step.status,
    availabilityReason: step.availabilityReason,
    victoryCredits: step.victoryCredits, victoryCreditOptions: step.victoryCreditOptions, targetMayBeRemoved: step.targetMayBeRemoved,
    ...(step.availabilityChanges && { availabilityChanges: step.availabilityChanges }),
    targetWinRate: round(step.forecast.winRate ?? 0),
    p90Seconds: round(step.forecast.p90Seconds ?? 0),
    p90Censored: step.forecast.p90Censored,
    finalStats: summarizeStats(step.forecast.finalStats),
    currencies: summarizeCurrencies(step.forecast.currencies),
  }));

  return {
    routeIds: ids,
    projectedState: route.projectedState, projectedStats: route.projectedStats,
    payoutForecast: route.target.payoutForecast,
    routeForecast: route.target.routeForecast,
    targetAvailabilityUncertain: route.target.availabilityUncertain,
    targetAvailableNow: route.target.availableNow,
    targetAvailableAfterRoute: route.target.availableAfterRoute,
    targetAvailabilityReasonAfterRoute: route.target.availabilityReasonAfterRoute,
    steps,
    finalStats: steps.at(-1).finalStats,
    currencies: steps.at(-1).currencies,
  };
}

function summarizeStats(stats = {}) {
  const keys = ["maxHp", "attack", "attackSpeed", "accuracy", "armor", "armorPen", "regen", "burnChance", "bleedChance", "freezeChance"];
  return Object.fromEntries(keys.filter((key) => stats[key] != null).map((key) => [key, round(toNumber(stats[key]))]));
}

function summarizeCurrencies(currencies = {}) {
  return Object.fromEntries(Object.entries(currencies)
    .map(([key, value]) => [key, readAmount(value)])
    .filter(([, amount]) => amount?.m > 0)
    .sort((a, b) => b[1].compare(a[1]))
    .slice(0, 6)
    .map(([key, value]) => [key, reportAmount(value, round)]));
}

function inferCompanionTargetId({ save, sketches, targetId }) {
  const requested = resolveTargetId(targetId, sketches);
  if (requested) return requested;

  const state = save?.state ?? {};
  const hidden = new Set(normalizeIds(state.hiddenSketches));
  const candidates = [
    state.lastEnemyId,
    ...normalizeIds(state.availableSketches),
    ...IMPORTANT_TARGET_IDS,
    ...Object.keys(sketches),
  ];

  for (const candidate of candidates) {
    const resolved = resolveTargetId(candidate) ?? candidate;
    if (!resolved || hidden.has(resolved)) continue;
    if (sketches[resolved]?.stats) return resolved;
  }

  throw new Error("No available sketch target found in save or bundle.");
}

function describeBoardStatus(target, board) {
  if (!board || typeof board !== "object") return "unknown";
  if (!target) return "absent";
  if (target.defeatedThisRun) return "completed";
  if (target.hidden) return "hidden";
  if (target.unrevealed) return "unrevealed";
  return "available";
}

function hasProductiveQ(qPlan) {
  if (!qPlan || qPlan.status !== "ok") return false;
  if (qPlan.bestId) return true;
  if (readAmount(qPlan.baseline)?.m) return true;
  return [...(qPlan.rows ?? []), ...(qPlan.routes ?? [])].some(item => readAmount(item.pendingQ)?.m);
}

function resolveBoardQHorizon(state, redrawInSeconds, nextMoveGoal, redrawContext, canWin, sketches = null) {
  if (redrawInSeconds != null) return { horizonSeconds: redrawInSeconds, redrawTiming: null };
  if (nextMoveGoal === "board" && isFullSteamSave(state)) {
    const timing = planRedrawTiming(state, { ...(redrawContext ?? {}), sketches });
    // Without a winnable fight the wins of an early run will not come, so its best moment counts.
    if (!canWin) delete timing.early;
    // An early run pays through its wins, so plan the board to the moment its own forecast names.
    if (timing.early?.board) {
      return { horizonSeconds: Math.min(86400, Math.max(60, Math.round(timing.early.board.seconds - timing.elapsedSeconds))), redrawTiming: timing };
    }
    if ((timing.status === "wait" || timing.status === "rising") && timing.best?.seconds > 0) {
      return { horizonSeconds: Math.min(86400, Math.max(60, Math.round(timing.best.seconds))), redrawTiming: timing };
    }
    if (timing.status === "now") return { horizonSeconds: 3600, redrawTiming: timing };
  }
  return { horizonSeconds: 3600, redrawTiming: null };
}

function describeUniverse(save, state, sketches, artistOdds, pendingQFirst) {
  const progress = isFullSteamSave(save) ? universeProgress(state, sketches) : null;
  return progress && artistOdds ? { ...progress, artistOdds, ...(pendingQFirst && artistOdds.ready && { pendingQFirst }) } : progress;
}

/** Whether the goal to beat the Artist sets the next move itself. @param {ReturnType<typeof planArtistGoal>} plan */
const leadsToArtist = plan => plan?.status === "fight" || plan?.status === "farm" || (plan?.status === "locked" && Number(plan.unlock?.share) >= 1);

/** @param {any} plan @param {() => any} farmRewards */
function recommendForArtist(plan, farmRewards) {
  if (plan.status === "fight") return { action: "fight_artist", targetId: null, reason: "artist_likely", artist: plan.odds, secondsPerWin: plan.secondsPerWin };
  if (plan.status === "locked") return { action: "unlock_artist", targetId: null, reason: "artist_locked", unlock: plan.unlock };
  if (plan.farm) return { action: "finish_first", targetId: plan.farm.id, reason: "artist_closer", artistFarm: plan.farm };
  // No single opponent stands out. Any win still pays for upgrades.
  const rewards = farmRewards();
  return rewards.targetId ? rewards : { action: "keep_for_artist", targetId: null, reason: "artist_needs_time" };
}

/** Adds how this run stands against the Artist. @param {any} action @param {ReturnType<typeof planArtistGoal>} plan */
function withArtistGoal(action, plan) {
  const note = artistGoalNote(plan);
  return note ? { ...action, goalNote: note } : action;
}

function describeNextAction(recommendation, activeSketches, planningTarget, boardStatus, softcap) {
  if (recommendation.action === "fight_artist") {
    const { artist, secondsPerWin } = recommendation;
    return { type: "fight_artist", title: "Fight the Artist",
      detail: `Win chance ${percentLabel(artist.winRate)} in ${artist.trials} simulated fights. Half of them end within ${
        secondsLabel(artist.medianSeconds, artist.medianCensored)}. ${artist.ready || secondsPerWin == null ? ""
        : `Keep trying: expect a win after ${secondsPerWin < 60 ? "under 1 min" : `about ${formatDuration(secondsPerWin)}`}, and a loss costs only the wait after it. `}Fight before you redraw, because a redraw resets your stats.` };
  }
  if (recommendation.action === "unlock_artist") {
    return { type: "unlock_artist", title: "Buy the tool that unlocks the Artist",
      detail: `It costs ${formatQ(recommendation.unlock.price)} ${recommendation.unlock.currency}, and you have enough.` };
  }
  if (recommendation.action === "keep_for_artist") {
    return { type: "keep_for_artist", title: "Keep this run going",
      detail: "No visible opponent is worth farming now. The generators keep paying for stat upgrades." };
  }
  if (recommendation.qPlan) return describeBoardQ(recommendation.qPlan);
  if (recommendation.action === "redraw" && recommendation.reason === "redraw_rate_peaked") {
    const unrevealedNote = describeUnevaluatedUnrevealed(recommendation.unevaluatedUnrevealedCount);
    const evidence = [
      ...(unrevealedNote ? [unrevealedNote] : []),
      ...(recommendation.qPlanComplete === false && (!unrevealedNote || recommendation.qPlanRoutesComplete === false) ? [ROUTES_INCOMPLETE] : []),
    ];
    const { timeSkips, saveTimeSkips = 0, skillUpgrades = null } = recommendation;
    const saveNote = saveTimeSkips > 0
      ? ` Save your ${saveTimeSkips === 1 ? "ready Temporal Skip" : `${saveTimeSkips} ready Temporal Skips`} for the next run.`
      : "";
    const detail = skillUpgrades
      ? `Redrawing buys ${skillUpgrades.levels} skill ${skillUpgrades.levels === 1 ? "level" : "levels"} across ${
        skillUpgrades.skills} ${skillUpgrades.skills === 1 ? "skill" : "skills"}, raising the next run to about ${
        formatQ(skillUpgrades.nextRun.perHour)} Q per hour in ${formatDuration(skillUpgrades.nextRun.seconds)} (same board).${saveNote} No evaluated fight on this board beats that rate.`
      : timeSkips
        ? `Using ${timeSkips.ready === 1 ? "it" : "them"} now brings this run to ${formatQ(timeSkips.perHour)} Q per hour, and no evaluated fight on this board improves Q per hour.`
        : `Q per hour has already peaked and no evaluated fight on this board improves Q per hour.${saveNote}`;
    return {
      type: "redraw",
      title: timeSkips ? readySkipHeadline(timeSkips.ready) : "Redraw now",
      detail,
      ...(timeSkips && { assumptions: describeTimingWithoutSkips(timeSkips.without) }),
      ...(evidence.length && { evidence }),
    };
  }
  if (recommendation.action === "target_complete") {
    const limit = recommendation.victoryLimit;
    return { type: "target_complete", title: `${planningTarget.name ?? planningTarget.id} reached the victory limit`,
      detail: `Reward progress is ${limit}/${limit}. Choose another target or change your farming goal.` };
  }
  const row = activeSketches.find((item) => item.id === recommendation.targetId);
  const farm = recommendation.farm && describeTargetFarm(recommendation);
  if (recommendation.action === "no_target_farm" || recommendation.action === "buy_upgrades") {
    return { type: recommendation.action, title: recommendation.action === "buy_upgrades"
      ? `Buy upgrades for ${recommendation.farm.targetName}` : "No gain found in short farms",
      detail: describeDecisionReason(recommendation.reason), ...farm };
  }
  if (row && recommendation.action === "increase_trials") return {
    type: "uncertain", targetId: row.id, trials: row.trials, title: `Run more trials for ${row.name}`,
    detail: "The 95% win-rate interval crosses the 50% fight threshold.",
  };
  if (row) {
    const target = recommendation.action === "fight_target";
    const reveals = recommendation.reason === "reveals_target";
    const singleFight = target || reveals || recommendation.batch?.reason === "board_progress";
    const rematch = singleFight && row.runVictories > 0;
    const optionalRematch = rematch && recommendation.batch?.reason === "board_progress";
    const meditation = recommendation.action === "finish_first" && recommendation.farm?.best?.opening?.meditation;
    const showFarm = farm && (!target || recommendation.farm.best || recommendation.farm.baseline.purchases.length);
    return {
      type: target ? "target" : "farm",
      batch: optionalRematch ? undefined : recommendation.batch,
      title: meditation ? `Meditate on ${meditation.name}` : `${rematch ? "Rematch" : singleFight ? "Fight" : "Farm"} ${row.name}`,
      detail: showFarm ? farm.detail + (target ? ` Fight time (p90) is ${secondsLabel(row.p90Seconds, row.p90Censored)}.` : "")
        : `Win chance ${percentLabel(row.winRate)} · p90 ${secondsLabel(row.p90Seconds, row.p90Censored)}.`
        + (optionalRematch ? " Further farming has no projected net gain." : "")
        + (recommendation.artistFarm ? ` ${describeArtistFarm(recommendation.artistFarm)}` : "")
        + (reveals || recommendation.reason === "best_board_reward_rate" ? " " + describeDecisionReason(recommendation.reason) : ""),
      ...(showFarm && { notes: farm.notes }),
    };
  }
  if (softcap?.decision === "wait_softcap") {
    return {
      type: "softcap", title: "Wait for softcap",
      detail: [softcap.secondsToSoftcap == null ? null : secondsLabel(softcap.secondsToSoftcap),
        describeDecisionReason(softcap.reason)].filter(Boolean).join(" · "),
    };
  }
  const name = planningTarget.name ?? planningTarget.id;
  if (boardStatus === "hidden") {
    return { type: "unavailable", title: `${name} is hidden`,
      detail: "This opponent is on the analyzed board and hidden from available fights." };
  }
  if (boardStatus === "unrevealed") {
    return { type: "unavailable", title: `${name} is not revealed yet`,
      detail: "It was drawn for this board, but the game shows it only after you beat opponents closer to it in the list." };
  }
  if (boardStatus === "absent") {
    return { type: "redraw", title: `Redraw for ${name}`, detail: `${name} is outside the analyzed board.` };
  }
  let detail = describeDecisionReason(recommendation.reason);
  if (recommendation.reason === "all_visible_sketches_have_low_odds" && activeSketches.length) {
    const best = activeSketches[0]; // Active rows are ranked by win rate.
    const sample = best.winRate === 0 && best.trials > 0 ? `0 wins in ${best.trials} trials` : percentLabel(best.winRate);
    detail += ` Best chance: ${best.name} (${sample}).`;
  }
  return { type: "redraw", title: "Consider redraw", detail };
}

function percentLabel(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${(number * 100).toFixed(1)}%` : "--";
}

function secondsLabel(value, censored = false) {
  const number = Number(value);
  return Number.isFinite(number) ? `${censored ? "≥" : ""}${number.toFixed(1)}s` : "--";
}

function normalizeAssumedVictories({ assumedVictories, assumedVictoryIds, sketches, state }) {
  const requested = new Map();
  const add = (id, count = 1) => {
    const normalizedId = String(id ?? "").trim();
    const normalizedCount = Math.floor(Number(count));
    if (!normalizedId || !Number.isFinite(normalizedCount) || normalizedCount <= 0) return;
    requested.set(normalizedId, (requested.get(normalizedId) ?? 0) + normalizedCount);
  };

  if (assumedVictories && typeof assumedVictories === "object") {
    if (Array.isArray(assumedVictories)) {
      for (const item of assumedVictories) {
        if (typeof item === "string") add(item, 1);
        else add(item?.id, item?.count ?? item?.victories ?? 1);
      }
    } else {
      for (const [id, count] of Object.entries(assumedVictories)) add(id, count);
    }
  } else {
    for (const id of normalizeIds(assumedVictoryIds)) add(id, 1);
  }

  const plan = {};
  for (const [id, requestedCount] of requested) {
    if (!sketches[id]) continue;
    const remaining = remainingSketchVictories(state, id);
    const count = Math.min(requestedCount, remaining);
    if (count > 0) plan[id] = count;
  }
  return plan;
}

function expandAssumedVictories(plan) {
  const ids = [];
  for (const [id, count] of Object.entries(plan)) {
    for (let index = 0; index < count; index += 1) ids.push(id);
  }
  return ids;
}

function simulateTargetWithAdaptiveLimit({ target, player, trialsSetting, maxSeconds, seed, assumptions = {}, includeSamples = false }, configuredSample) {
  const configuredMaxSeconds = normalizeMaxSeconds(maxSeconds);
  const baseline = configuredSample ?? simulateTarget({
    target,
    player,
    trialsSetting,
    maxSeconds: configuredMaxSeconds,
    seed,
    assumptions,
    includeSamples,
  });
  let probe = baseline;
  let checkedMaxSeconds = configuredMaxSeconds;
  let bestExtended = null;
  while (shouldProbeLongFight(probe, checkedMaxSeconds, configuredMaxSeconds)) {
    checkedMaxSeconds = nextLongFightWindow(checkedMaxSeconds);
    probe = simulateTarget({
      target, player, trialsSetting, maxSeconds: checkedMaxSeconds, seed, assumptions, includeSamples,
    });
    if (isBetterLongFightResult({ baseline, probe })
        && (!bestExtended || toNumber(probe.winRate) > toNumber(bestExtended.probe.winRate)
          || (toNumber(probe.winRate) === toNumber(bestExtended.probe.winRate)
            && toNumber(probe.timeoutRate) < toNumber(bestExtended.probe.timeoutRate)))) {
      bestExtended = { maxSeconds: checkedMaxSeconds, probe };
    }
    if (bestExtended && !shouldProbeLongFight(probe, checkedMaxSeconds, configuredMaxSeconds)) {
      break;
    }
  }
  if (bestExtended) {
    return {
      baseline,
      effectiveMaxSeconds: bestExtended.maxSeconds,
      result: { ...bestExtended.probe, timeLimit: {
        extended: true, configuredMaxSeconds, effectiveMaxSeconds: bestExtended.maxSeconds,
        baseline: summarizeTimeLimitResult(baseline),
      } },
    };
  }
  return {
    baseline,
    effectiveMaxSeconds: configuredMaxSeconds,
    result: { ...baseline, timeLimit: {
      extended: false, configuredMaxSeconds, effectiveMaxSeconds: configuredMaxSeconds, checkedMaxSeconds,
      ...(checkedMaxSeconds > configuredMaxSeconds && { probe: summarizeTimeLimitResult(probe) }),
    } },
  };
}

function simulateTarget({ target, player, trialsSetting, maxSeconds, seed, assumptions = {}, includeSamples = false }) {
  return runCombatSimulation({
    player,
    enemy: enemyFromSketch(target),
    trialsSetting,
    maxSeconds,
    seed,
    assumptions,
    includeSamples,
  });
}

function normalizeMaxSeconds(value) {
  return Math.max(5, toNumber(value, 300));
}

function shouldProbeLongFight(result, effectiveMaxSeconds, configuredMaxSeconds) {
  if (effectiveMaxSeconds >= WEB_LONG_FIGHT_MAX_SECONDS) return false;
  if (configuredMaxSeconds >= WEB_LONG_FIGHT_MAX_SECONDS) return false;
  if (configuredMaxSeconds < WEB_LONG_FIGHT_MIN_CONFIGURED_SECONDS) return false;
  return toNumber(result.timeoutRate) >= WEB_LONG_FIGHT_TIMEOUT_RATE;
}

function nextLongFightWindow(currentMaxSeconds) {
  return Math.min(
    WEB_LONG_FIGHT_MAX_SECONDS,
    Math.max(WEB_LONG_FIGHT_MIN_SECONDS, currentMaxSeconds * 2),
  );
}

function isBetterLongFightResult({ baseline, probe }) {
  const winDelta = toNumber(probe.winRate) - toNumber(baseline.winRate);
  const timeoutDelta = toNumber(baseline.timeoutRate) - toNumber(probe.timeoutRate);
  return winDelta >= WEB_LONG_FIGHT_WIN_DELTA || timeoutDelta >= WEB_LONG_FIGHT_TIMEOUT_DELTA && toNumber(probe.winRate) > 0;
}

function summarizeTimeLimitResult(result = {}) {
  return {
    trials: toNumber(result.trials),
    winRate: round(toNumber(result.winRate)),
    timeoutRate: round(toNumber(result.timeoutRate)),
    medianSeconds: round(toNumber(result.medianSeconds)),
    medianCensored: result.medianCensored,
    p90Seconds: round(toNumber(result.p90Seconds)),
    p90Censored: result.p90Censored,
  };
}

function appendTimeLimitDiagnostics(diagnostics, result) {
  if (!result?.timeLimit?.extended) return;
  const configured = result.timeLimit.configuredMaxSeconds;
  const effective = result.timeLimit.effectiveMaxSeconds;
  const baseline = result.timeLimit.baseline ?? {};
  const item = {
    code: "fight_window_extended",
    status: "info",
    title: "Fight window extended",
    detail: `The fight window was extended: the configured ${secondsLabel(configured)} window looked like ${percentLabel(baseline.winRate)} with ${percentLabel(baseline.timeoutRate)} timeout, so the target was re-simulated at ${secondsLabel(effective)}.`,
  };
  diagnostics.sanityChecks = [item, ...(diagnostics.sanityChecks ?? [])];
  diagnostics.why = [
    {
      code: "long_fight",
      title: "Long fight",
      detail: `This target can look impossible if the simulation window is too short. Current p90 is ${secondsLabel(result.p90Seconds, result.p90Censored)} after extending the window.`,
      severity: 0.95,
    },
    ...(diagnostics.why ?? []),
  ].slice(0, 8);
}

function normalizeStrategyOptions(options = {}) {
  let strategy;
  try {
    strategy = validateStrategyInputs(options);
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }
  return {
    ...strategy,
    riskTolerance: blankToNull(options.riskTolerance) == null ? undefined : Number(options.riskTolerance),
    maxSoftcapWaitSeconds: toNumber(options.maxSoftcapWaitSeconds, 1800),
    farmSeconds: toNumber(options.farmSeconds, 3600),
    boosterCandidates: parseRouteSpecs(options.boosterCandidates),
    masterpieceTargetIds: normalizeIds(options.masterpieceTargetIds ?? options.masterpieceTargets),
  };
}

function blankToNull(value) {
  if (value == null || value === true) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function fixedStrategyTrials(trialsSetting) {
  if (!trialsSetting || trialsSetting.mode === "fixed") {
    return Math.min(toNumber(trialsSetting?.trials, 200), WEB_AUXILIARY_TRIAL_CAP);
  }
  return Math.min(toNumber(trialsSetting.initialTrials, 200), WEB_AUXILIARY_TRIAL_CAP);
}

function targetSummary(target) {
  return {
    id: target.id,
    name: target.name ?? target.id,
    rarity: target.rarity ?? "unknown",
  };
}

function targetRewardsSummary(target) {
  const rewardStats = (target.rewards ?? []).map((item) => item.statName).filter(Boolean);
  const rewardCurrencies = (target.currencyRewards ?? []).map((item) => item.name).filter(Boolean);
  return {
    rewardStats,
    rewardCurrencies,
    // Every stat a roll can hold once both meditation upgrades are owned. The comparison checks the saved unlocks.
    meditationStats: meditationStatPool(Object.keys(target.stats ?? {}), { meditationDefenseUnlocked: 1, meditationOffenseUnlocked: 1 }).sort(),
    searchText: [
      target.id,
      target.name,
      target.rarity,
      rewardStats.length > 0 ? "stat" : null,
      rewardCurrencies.length > 0 ? "currency" : null,
      ...rewardStats,
      ...rewardCurrencies,
    ].filter(Boolean).join(" ").toLowerCase(),
  };
}

function guaranteedIdsFromState(state = {}) {
  return [
    ...normalizeIds(state.guaranteedSketchIds),
    ...["rough", "framed", "opus", "masterpiece"].flatMap((rarity) => normalizeIds(state.guaranteedSketchSelections?.[rarity])),
  ];
}

function estimateRewardHint(sketch = {}) {
  let score = 0;
  const rarityWeight = {
    rough: 0.25,
    framed: 0.75,
    opus: 1.25,
    masterpiece: 1,
  }[sketch.rarity] ?? 0.5;
  for (const reward of sketch.rewards ?? []) {
    const amount = Math.abs(toNumber(reward.amount));
    if (amount <= 0) continue;
    score += rarityWeight * (1 + Math.log10(1 + amount));
  }
  for (const reward of sketch.currencyRewards ?? []) {
    const amount = Math.abs(toNumber(reward.amount));
    if (amount <= 0) continue;
    score += 0.25 * (1 + Math.log10(1 + amount));
  }
  return round(score);
}

function countCandidateRarityPool(candidates = []) {
  const counts = {};
  for (const candidate of candidates) {
    const rarity = candidate.sketch?.rarity ?? "unknown";
    counts[rarity] = (counts[rarity] ?? 0) + 1;
  }
  return counts;
}

function summarizeRewardList(rewards = [], key) {
  return [...rewards]
    .filter((item) => item?.[key] && toNumber(item.amount) !== 0)
    .sort((a, b) => Math.abs(toNumber(b.amount)) - Math.abs(toNumber(a.amount)))
    .slice(0, 4)
    .map((item) => ({
      name: item[key],
      amount: round(toNumber(item.amount)),
    }));
}

function normalizeIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (value instanceof Set) return [...value].map(String).filter(Boolean);
  if (typeof value === "object") return Object.values(value).map(String).filter(Boolean);
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function topKey(counts = {}) {
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function rarityRank(rarity) {
  return {
    rough: 1,
    framed: 2,
    opus: 3,
    masterpiece: 4,
  }[rarity] ?? 0;
}

function round(value) {
  if (!Number.isFinite(value)) return 0;
  if (Number.isInteger(value)) return value;
  return Math.round(value * 1e6) / 1e6;
}
