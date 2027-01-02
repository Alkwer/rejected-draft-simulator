import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { formatDurationMs } from "./dev-server-runtime.js";
import { DEFAULT_LIBRARY, indexedLibraryOverview, libraryExclusions, libraryTrend, readObservation, readSnapshot, snapshotDecisionMarkdown, storeSnapshot, updateSnapshotAnnotation } from "./research-library.js";
import { createObservationImporter } from "./research-library-import-worker.js";
import { checkpointInfo, readFarmCheckpoint, writeFarmCheckpoint } from "./farm-checkpoint.js";
import { serializeSave, createBoardRoster, createTargetOptions, summarizeGameBundle } from "./web-core.js";
import { createAnalysisRunner } from "./analysis-worker.js";
import { loadBatchCandidates, runBatchLoadouts } from "./batch-loadouts.js";
import { diffSteamCombatMechanics } from "./combat-mechanics-snapshot.js";
import { ANALYSIS_MODEL_VERSION, LAST_NATIVE_VALIDATED_BUILD, LAST_NATIVE_VALIDATED_MODEL } from "./model-version.js";
import { optimizePresetParallel, planRedrawQPresetsParallel, rankSkillsParallel } from "./q-presets-worker.js";
import { createNotifier } from "./notifications.js";
import { parseCandidateSettings } from "./redraw-planner.js";
import { validatePresetLoadout } from "./redraw-q-presets.js";
import { createFightJournal } from "./fight-journal.js";
import { createHeavyJobLimiter } from "./heavy-job-limiter.js";
import { createRunJournal, rolledBoard } from "./run-journal.js";
import { handleRunRequest } from "./run-routes.js";
import { runSimulationJob } from "./simulation-job-worker.js";
import { createSketchArt } from "./sketch-art.js";
import { DATA_DIR } from "./data-dir.js";
import { createSlotFeed } from "./slot-feed.js";
import { readSlotSettings, withGoal, writeSlotSettings } from "./slot-goal.js";
import { hasSteamFightNotifications } from "./steam-fight-notifications.js";
import { createAutoRedraw, readRedrawSlot, windowsRedrawInput } from "./steam-auto-redraw.js";
import { DEFAULT_DATA_PATH, STEAM_CACHE_PATH, runtimeSteamCatalog, LEGACY_DATA_PATH, updateGameData } from "./game-data-update.js";
import { catalogRevisions, resolveCatalogFile, diffCatalogs } from "./catalog-history.js";
import { TARGET_ALIASES } from "./cli-convenience.js";
import { targetProfile, catalogCountermeasures } from "./target-profile.js";
import { readOnlyGameBundle as readGameBundle } from "./sketch-data.js";
import { createReleaseCheck } from "./app-update.js";
import { checkInstalledProduction } from "./game-check.js";
import { isVerifiedSteamVersion } from "./steam-versions.js";
import { decodeSaveText, findActiveSteamSave, isFullSteamSave, isSteamSave, normalizeStats, projectionStateFromSave, readSaveFile, sketchIds, toNumber } from "./save.js";
import { installedSteamBuild } from "./steam-catalog.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { VALID_SKILL_BUY_STRATEGIES } from "./steam-skill-tree.js";
import { validateSteamFightForecastInput } from "./steam-fight-forecast.js";
import { createSteamFightMonitor, handleSteamFightRequest, prepareSteamArchive, previewSteamArchive } from "./steam-fight-log.js";
import {
  DEFAULT_REQUEST_LIMITS, MAX_Q_PRESET_CANDIDATES, MAX_Q_PRESET_CANDIDATE_CHARS, requestError,
  validateAnalysisSettings, validateFightSettings, validateIdList, validateRequestIdentity, validateTrials,
} from "./web-request-limits.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
// Run lengths the journal forecasts, in hours.
const JOURNAL_HORIZONS = [0.25, 0.5, 0.75, 1, 2, 4, 8, 12, 24, 48, 72].map(hours => hours * 3600);
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8")).version;

/** Looks for a newer simulator on GitHub. SIMULATOR_UPDATE_CHECK=off turns it off. */
export const defaultReleaseCheck = (env = process.env) =>
  env.SIMULATOR_UPDATE_CHECK === "off" ? null : createReleaseCheck({ current: APP_VERSION });

export function createWebServer({
  publicDir = path.join(PROJECT_ROOT, "web"),
  gameUrl,
  dataPath = gameUrl ? LEGACY_DATA_PATH : runtimeSteamCatalog(),
  legacyDataPath = [STEAM_CACHE_PATH, DEFAULT_DATA_PATH].includes(dataPath) ? LEGACY_DATA_PATH : dataPath,
  steamSaveDir,
  steamDir,
  fightLogDir = path.join(DATA_DIR, "steam-fights"),
  checkpointPath = path.join(DATA_DIR, "farm-checkpoint.json"),
  libraryDir = DEFAULT_LIBRARY,
  watchSteamFightsOnStart = false,
  journalDir = path.join(DATA_DIR, "run-journal"),
  fightJournalDir = path.join(DATA_DIR, "fight-journal"),
  notificationsPath = path.join(DATA_DIR, "notifications.json"),
  watchRunsOnStart = false,
  updateDataOnImport = true,
  updateGameDataImpl = updateGameData,
  requestLimits,
  maxQueuedAnalyses,
  maxQueuedHeavyJobs = maxQueuedAnalyses,
  autoRedraw,
  releaseCheck = null,
  slotFeedTiming = {},
  slotSettingsPath = null,
  checkProductionImpl = checkInstalledProduction,
  logger = null,
} = {}) {
  const limits = { ...DEFAULT_REQUEST_LIMITS, ...requestLimits };
  if (Object.values(limits).some(limit => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new RangeError("Invalid HTTP request limits.");
  }
  // Scores a board read just after its redraw. The farm simulation runs on a worker thread
  // so redraw polling, Stop and every other request keep working while it runs.
  const evaluateBoardQ = (board, { signal = null, audit = null } = {}) => {
    if (!board?.save || !isFullSteamSave(board.save)) return null;
    const { sketches, shopUpgrades, skillTree } = readGameBundle(dataPath);
    return runSimulationJob("board-q", {
      sketches, shopUpgrades: shopUpgrades ?? null, skillTree: skillTree ?? null, save: board.save, board: [...board.board],
      seed: `auto-redraw:${board.number}`, audit,
    }, { signal });
  };
  const sketchArt = createSketchArt({ steamDir });
  const notifier = createNotifier({
    file: notificationsPath,
    nameFor: id => readGameBundle(dataPath).sketches[id]?.name ?? id,
    onError: error => logger?.warn(`Webhook alert failed: ${error.message}`),
  });
  // Resolves to false only when an alert was due and did not get through.
  const notify = async event => {
    try { return (await notifier.notify(event))?.ok ?? true; }
    catch (error) { logger?.warn(`Webhook alert failed: ${error.message}`); return false; }
  };
  /** The goal of the followed slot. @type {unknown} */
  let slotGoal = null;
  const journal = createRunJournal({
    root: journalDir, steamSaveDir,
    getSketches: () => readGameBundle(dataPath).sketches,
    getShopUpgrades: () => readGameBundle(dataPath).shopUpgrades ?? null,
    getSkillTree: () => readGameBundle(dataPath).skillTree ?? null,
    forecast: (save, { signal }) => {
      const { sketches, shopUpgrades, skillTree } = readGameBundle(dataPath);
      return runSimulationJob("board-curve", { sketches, shopUpgrades: shopUpgrades ?? null, skillTree: skillTree ?? null, save, board: rolledBoard(save.state),
        seed: `run-journal:${save.state.redrawCount}`, horizons: JOURNAL_HORIZONS }, { signal });
    },
    planTiming: (state, options, { signal }) => {
      const { sketches, shopUpgrades, skillTree } = readGameBundle(dataPath);
      return runSimulationJob("redraw-timing", { state, sketches, shopUpgrades: shopUpgrades ?? null, skillTree: skillTree ?? null, ...options }, { signal });
    },
    // A run played for the Artist goes on past its best moment for Q.
    redrawAlerts: () => slotGoal !== "artist",
    onEvent: event => {
      if (event.type !== "run-finished") return notify(event);
      logger?.info(`Run journal recorded redraw #${event.run.redraw}.`);
    },
    onError: error => logger?.warn(`Run journal: ${error.message}`),
  });
  const fightJournal = createFightJournal({
    root: fightJournalDir, steamSaveDir,
    getSketches: () => readGameBundle(dataPath).sketches,
    judge: (input, { signal }) => runSimulationJob("judge-fights", input, { signal }),
    onError: error => logger?.warn(`Fight journal: ${error.message}`),
  });
  const autoRedrawController = autoRedraw ?? createAutoRedraw({
    read: () => readRedrawSlot(steamSaveDir),
    getSketches: () => readGameBundle(dataPath).sketches,
    input: windowsRedrawInput(steamDir),
    evaluateBoardQ,
    onEvent: event => {
      if (logger) logAutoRedrawEvent(logger, event);
      void notify(event);
    },
  });
  const warnSteamArchive = (error) => {
    if (logger) logger.warn(`Steam archive: ${error.message}`);
    else console.warn("Steam archive:", error.message);
  };
  const monitor = createSteamFightMonitor({ root: fightLogDir, steamSaveDir, logger });
  let monitorReady;
  let closed = false;
  function startMonitor() {
    monitorReady ??= prepareSteamArchive(fightLogDir).then(() => { if (!closed) monitor.start(); })
      .catch(error => { monitorReady = undefined; throw error; });
    return monitorReady;
  }
  const analysisRunner = createAnalysisRunner({
    maxQueued: maxQueuedAnalyses,
    onWorkerError: logger ? (error) => logger.error(`Analysis worker failed: ${error.message ?? String(error)}`, error) : undefined,
  });
  const forecastRunner = createAnalysisRunner({
    maxQueued: maxQueuedAnalyses,
    onWorkerError: logger ? (error) => logger.error(`Forecast worker failed: ${error.message ?? String(error)}`, error) : undefined,
  });
  const heavyJobs = createHeavyJobLimiter({ maxConcurrent: 1, maxQueued: maxQueuedHeavyJobs });
  const steamSlotFile = () => {
    const file = findActiveSteamSave(steamSaveDir);
    if (!file) return null;
    // Read the time first: a save written before its content is read then looks newer and is picked up by the next check.
    try {
      return { file, slotName: path.basename(file), savedAt: fs.statSync(file).mtimeMs };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  };
  // The journal is a help here. An analysis works without it. A replay brings the context it was made with, or null.
  const redrawContext = save => {
    try { return journal.timingContext(save); }
    catch (/** @type {any} */ error) { logger?.warn(`Run journal: ${error.message}`); return null; }
  };
  /** @param {Record<string, any>} body @param {Record<string, any>} save @param {{ resetScenario: boolean, signal: AbortSignal, onPrimary?: any, onStart?: any, onBoard?: any }} options */
  const analyzeDashboard = (body, save, { resetScenario, signal, onPrimary, onStart, onBoard }) =>
    analysisRunner.run(isSteamSave(save) ? dataPath : legacyDataPath, {
      identifyInputs: true,
      expectedSaveHash: body.expectedSaveHash,
      expectedCatalogHash: body.expectedCatalogHash,
      expectedCatalogRevision: body.expectedCatalogRevision,
      expectedModelVersion: body.expectedModelVersion,
      save,
      targetId: body.targetId,
      autoTarget: body.autoTarget === true,
      assumedVictoryIds: resetScenario ? [] : body.assumedVictoryIds,
      assumedVictories: resetScenario ? {} : body.assumedVictories,
      trials: body.trials ?? "auto",
      maxSeconds: body.maxSeconds ?? 300,
      seed: body.seed ?? "web-ui",
      referenceTimeMs: body.referenceTimeMs,
      strategyOptions: body.strategyOptions,
      nextMoveGoal: body.nextMoveGoal,
      refineBoard: body.refineBoard === true,
      redrawInSeconds: body.redrawInSeconds, redrawContext: body.redrawContext === undefined ? redrawContext(save) : body.redrawContext, pendingQGoal: body.pendingQGoal || null,
      routeIds: resetScenario ? [] : body.routeIds,
      hiddenSketchIds: resetScenario ? [] : body.hiddenSketchIds,
      observedOutcome: body.observedOutcome,
      traceSeconds: body.traceSeconds,
      interactiveDiagnostics: body.interactiveDiagnostics === true,
      profileStages: body.profileStages === true,
    }, false, onPrimary, signal, { onStart, onBoard });
  /** @param {any} settings */
  const validateSlotSettings = settings => {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw requestError("The analysis settings must be an object.");
    if (typeof settings.targetId !== "string" || !settings.targetId) throw requestError("Missing targetId");
    validateFightSettings(settings, { minSeconds: 5, step: 5 });
    validateRequestIdentity(settings);
    validateIdList(settings.hiddenSketchIds, "hiddenSketchIds");
    validateAnalysisSettings(settings, limits);
  };
  const savedSlotSettings = slotSettingsPath ? readSlotSettings(slotSettingsPath, validateSlotSettings) : null;
  slotGoal = savedSlotSettings?.nextMoveGoal;
  const slotFeed = createSlotFeed({
    latest: steamSlotFile,
    read: () => {
      const slot = steamSlotFile();
      return slot && { ...slot, save: readSaveFile(slot.file) };
    },
    async analyze(settings, { save, slotName, savedAt }, { signal }) {
      const startedAt = performance.now();
      const { source, resetScenario } = scenarioSource(settings, { save, slotName, savedAt });
      // Expected fingerprints belong to one save, and this one is new.
      const analysis = await analyzeDashboard({ ...settings, referenceTimeMs: Date.now(), expectedSaveHash: undefined,
        expectedCatalogHash: undefined, expectedCatalogRevision: undefined, expectedModelVersion: undefined }, save, { resetScenario, signal });
      logger?.info(`Followed ${slotName} target=${settings.targetId} ok ${formatDurationMs(performance.now() - startedAt)}`);
      return { ok: true, analysis, ...source };
    },
    onSettings: settings => {
      slotGoal = settings.nextMoveGoal;
      if (!slotSettingsPath) return;
      try { writeSlotSettings(slotSettingsPath, settings); }
      catch (error) { logger?.warn(`Could not save the goal of the small window: ${error.message}`); }
    },
    // Until a dashboard follows the slot, plan the current board like a dashboard opened for the first time.
    defaults: savedSlotSettings ?? { targetId: "duct_taped_banana", autoTarget: true, nextMoveGoal: "board", interactiveDiagnostics: true },
    onError: error => logger?.warn(`Following the Steam slot: ${error.message}`),
    ...slotFeedTiming,
  });
  let optimizing = false;
  /** @type {Promise<boolean> | null} */
  let productionCheck = null;
  const serverShutdown = new AbortController();
  const analysisSignal = res => createAnalysisSignal(res, serverShutdown.signal);
  const pendingCaptures = new Map();
  const importObservations = createObservationImporter(libraryDir);
  const server = http.createServer(async (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    const startedAt = logger ? performance.now() : 0;
    let requestLogged = false;
    let url;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return sendJson(res, { ok: false, error: "Invalid request URL." }, 400);
    }
    if (logger?.verbose) {
      res.once("finish", () => {
        if (requestLogged) return;
        if (url.pathname.startsWith("/api/") || res.statusCode >= 400) {
          logger.debug(`${req.method} ${url.pathname} ${res.statusCode} ${formatDurationMs(performance.now() - startedAt)}`);
        }
      });
    }
    const logInfo = (message) => {
      if (!logger) return;
      requestLogged = true;
      logger.info(message);
    };
    try {
      if (url.pathname.startsWith("/api/") && !isTrustedApiRequest(req, url.pathname)) {
        return sendJson(res, { ok: false, error: "Open the simulator at its local address to use the API." }, 403);
      }
      if (url.pathname.startsWith("/api/companion/") && req.method === "OPTIONS") {
        res.writeHead(204, companionCorsHeaders(req));
        res.end();
        return;
      }
      if (url.pathname === "/api/health") {
        return sendJson(res, {
          ok: true, service: "rejected-draft-simulator", protocol: 1,
          modelVersion: ANALYSIS_MODEL_VERSION,
          lastNativeValidatedModel: LAST_NATIVE_VALIDATED_MODEL,
          lastNativeValidatedBuild: LAST_NATIVE_VALIDATED_BUILD,
          appVersion: APP_VERSION,
          loadoutCache: analysisRunner.comparisonCacheStats(),
          runtime: process.platform + " / Node " + process.versions.node,
        });
      }
      if (url.pathname === "/api/library" || url.pathname.startsWith("/api/library/")) {
        if (!isLocalRequest(req)) throw requestError("Open the library on localhost.", 403);
        res.setHeader("cache-control", "no-store");
        if (req.method === "GET") {
          const query = Object.fromEntries(url.searchParams);
          if (url.pathname === "/api/library") return sendJson(res, { ok: true, ...await indexedLibraryOverview(libraryDir, query) });
          if (url.pathname === "/api/library/trend") return sendJson(res, { ok: true, ...await libraryTrend(libraryDir, query) });
          if (url.pathname === "/api/library/exclusions") return sendJson(res, { ok: true, ...await libraryExclusions(libraryDir, query.page) });
          if (url.pathname === "/api/library/observation") return sendJson(res, { ok: true, ...readObservation(libraryDir, query.id) });
          if (url.pathname === "/api/library/decision-report") {
            const markdown = snapshotDecisionMarkdown(libraryDir, query.id);
            res.writeHead(200, {
              "content-type": "text/markdown; charset=utf-8",
              "content-disposition": 'attachment; filename="snapshot-decision.md"',
            });
            return res.end(markdown);
          }
        }
        if (req.method !== "POST") throw requestError("Unsupported library operation.", 405);
        const body = await readJsonBody(req, limits.fixtureJsonBytes);
        if (url.pathname === "/api/library/snapshots") return sendJson(res, { ok: true, ...storeSnapshot(libraryDir, body) });
        if (url.pathname === "/api/library/observations") return sendJson(res, { ok: true, ...await importObservations(body, { signal: analysisSignal(res) }) });
        if (url.pathname === "/api/library/annotation") return sendJson(res, { ok: true, ...updateSnapshotAnnotation(libraryDir, body) });
        if (url.pathname !== "/api/library/compare") throw requestError("Unknown library operation.", 404);
        const left = readSnapshot(libraryDir, body.left), right = readSnapshot(libraryDir, body.right);
        validateRequestIdentity(body);
        const comparison = await analysisRunner.compareSnapshots(isSteamSave(left) ? dataPath : legacyDataPath,
          { left, right, targetId: body.targetId }, analysisSignal(res));
        return sendJson(res, { ok: true, comparison });
      }
      if (url.pathname === "/api/auto-redraw") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) throw requestError("Open the simulator on localhost to control redraws.", 403);
        if (req.method === "GET") return sendJson(res, autoRedrawController.get());
        if (req.method !== "POST") throw requestError("Unsupported redraw operation.", 405);
        if (req.headers["x-redraw-control"] !== "1" || req.headers["content-type"]?.split(";")[0] !== "application/json")
          throw requestError("Start or stop redraws in the local simulator.", 403);
        const body = await readJsonBody(req, 32768);
        if (body.action === "stop") return sendJson(res, autoRedrawController.stop());
        if (body.action !== "start" && body.action !== "audit") throw requestError("Unknown redraw operation.");
        const { sketches } = readGameBundle(dataPath);
        return sendJson(res, await autoRedrawController.start(body, id => Object.hasOwn(sketches, id)
          && ["scrap", "rough", "framed", "opus", "masterpiece"].includes(sketches[id].rarity) && !id.startsWith("training_dummy_")));
      }
      if (url.pathname === "/api/run-journal" || url.pathname === "/api/notifications") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) throw requestError("Open the simulator on localhost to use the run journal and alerts.", 403);
        return sendJson(res, await handleRunRequest({ journal, notifier, pathname: url.pathname, searchParams: url.searchParams, method: req.method,
          headers: req.headers, readBody: () => readJsonBody(req, 8192) }));
      }
      if (url.pathname === "/api/fight-journal" && req.method === "GET") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) throw requestError("Open the simulator on localhost to see recorded fights.", 403);
        return sendJson(res, { ok: true, ...fightJournal.overview() });
      }
      if (url.pathname === "/api/steam-board" && req.method === "GET") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to watch the active slot." }, 403);
        const file = findActiveSteamSave(steamSaveDir);
        if (!file) return sendJson(res, { ok: false, error: "No active Steam save found." }, 404);
        const savedAt = fs.statSync(file).mtimeMs;
        const save = readSaveFile(file);
        const board = sketchIds(save.state.availableSketches);
        if (!isSteamSave(save) || board === null) {
          return sendJson(res, { ok: false, error: "The active save has no readable Steam board." }, 422);
        }
        const framed = sketchIds(save.state.guaranteedSketchSelections?.framed);
        return sendJson(res, {
          ok: true, slotName: path.basename(file), savedAt, redrawCount: save.state.redrawCount ?? null, runKey: steamRunKey(save.state), board,
          beatenThisRun: board.filter(id => toNumber(save.state.sketchRunVictories?.[id]) > 0),
          framed: framed && { selected: framed.length, present: framed.filter(id => board.includes(id)).length },
        });
      }
      if (url.pathname === "/api/slot-goal" && req.method === "POST") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to change the goal." }, 403);
        const wanted = await readJsonBody(req, limits.jsonBytes);
        slotFeed.change(settings => {
          const changed = withGoal(settings, wanted ?? {}, readGameBundle(dataPath).sketches);
          validateSlotSettings(changed);
          return changed;
        });
        return sendJson(res, { ok: true });
      }
      if (url.pathname === "/api/slot-feed" && req.method === "POST") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to follow the active slot." }, 403);
        const { settings, seen } = await readJsonBody(req, limits.jsonBytes);
        if (seen != null && (typeof seen.slotName !== "string" || !Number.isFinite(seen.savedAt))) throw requestError("Invalid save time.");
        if (settings !== undefined) validateSlotSettings(settings);
        if (res.destroyed) return;
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", connection: "close" });
        const unsubscribe = slotFeed.subscribe({ settings, seen,
          send: message => { if (!res.destroyed) res.write(JSON.stringify(message) + "\n"); },
          end: () => res.end() });
        res.once("close", unsubscribe);
        return;
      }
      if (url.pathname === "/api/steam-fights" || url.pathname.startsWith("/api/steam-fights/")) {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the Steam fight log on localhost." }, 403);
        let archivePage;
        if (req.method === "GET" && url.pathname === "/api/steam-fights") {
          const query = url.searchParams.get("q") ?? "";
          const offset = Number(url.searchParams.get("offset") ?? 0);
          if (!Number.isSafeInteger(offset) || offset < 0 || query.length > 150) throw requestError("Invalid archive page.");
          archivePage = { query, offset };
        }
        const ready = startMonitor();
        if (req.method === "GET" && url.pathname === "/api/steam-fights" && url.searchParams.has("preview")) {
          // Deliver whichever saved fights the cold scan verified first.
          void ready.catch(warnSteamArchive);
          return sendJson(res, { ok: true, ...await previewSteamArchive(fightLogDir, archivePage) });
        }
        if (req.method === "GET" && ["/api/steam-fights", "/api/steam-fights/comparisons"].includes(url.pathname)) await ready;
        else void ready.catch(warnSteamArchive);
        const body = ["POST", "PUT"].includes(req.method) ? await readJsonBody(req, limits.jsonBytes) : {};
        const result = await handleSteamFightRequest({
          root: fightLogDir, dataPath, steamSaveDir, pathname: url.pathname, method: req.method, body, archivePage,
          calculateForecast: forecastRunner.runSteamForecast, pendingCaptures, onCapture: () => { void ready.then(() => { if (!closed) monitor.captured(); }).catch(warnSteamArchive); },
        });
        if (result.download) {
          res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${result.filename}"` });
          res.end(result.download);
          return;
        }
        if (result.fight) {
          if (req.method === "POST") {
            await ready.then(() => monitor.captured());
            logInfo(`POST /api/steam-fights captured ${result.fight.id} (${result.fight.target?.id ?? "unknown"}) ${formatDurationMs(performance.now() - startedAt)}`);
          } else if (req.method === "PUT" && result.fight.observation) {
            logInfo(`PUT ${url.pathname} recorded ${result.fight.observation.outcome} ${formatDurationMs(performance.now() - startedAt)}`);
          }
          if (result.fight.observation) monitor.recorded(result.fight.id);
          result.monitorStatus = monitor.status(result.fight.id);
        }
        return sendJson(res, { ok: true, ...result });
      }
      if (url.pathname === "/api/farm-checkpoint" || url.pathname === "/api/farm-checkpoint/compare") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) throw requestError("Open the simulator on localhost to use a Steam checkpoint.", 403);
        if (req.method === "GET" && url.pathname === "/api/farm-checkpoint") {
          return sendJson(res, { ok: true, checkpoint: checkpointInfo(readFarmCheckpoint(checkpointPath)) });
        }
        if (req.method !== "POST") throw requestError("Method not supported.", 405);
        const body = await readJsonBody(req, limits.jsonBytes);
        const pinned = readFarmCheckpoint(checkpointPath);
        if ((body.checkpointId ?? null) !== (pinned?.id ?? null)) throw requestError("The pinned save changed. Reload the checkpoint to refresh.", 409);
        const compare = url.pathname.endsWith("/compare");
        if (compare && pinned?.damaged) throw requestError("Replace the damaged checkpoint before comparing.", 422);
        if (compare && !pinned) throw requestError("Pin a save before comparing.", 404);
        const file = findActiveSteamSave(steamSaveDir);
        if (!file) throw requestError("No active Steam slot found.", 404);
        const slotName = path.basename(file);
        if (slotName !== (compare ? pinned.slotName : body.scenarioSlot)) throw requestError("Switch back to the original Steam slot.", 409);
        const save = readSaveFile(file);
        if (!isFullSteamSave(save)) throw requestError("Choose a full Steam slot.");
        if (compare) {
          const comparison = await analysisRunner.compareCheckpoint(dataPath, { checkpoint: pinned, currentSave: save }, analysisSignal(res));
          logInfo(`POST /api/farm-checkpoint/compare slot=${slotName} ok ${formatDurationMs(performance.now() - startedAt)}`);
          return sendJson(res, { ok: true, comparison });
        }
        validateTrials(body.trials, 4000);
        validateRequestIdentity(body);
        if (!Number.isInteger(body.maxSeconds) || body.maxSeconds < 1 || body.maxSeconds > 1800 || !body.seed?.trim()) {
          throw requestError("Invalid checkpoint forecast settings.");
        }
        if (body.scenarioRunKey !== steamRunKey(save.state)) throw requestError("The board changed. Reload the Steam slot before pinning.", 409);
        const { sketches, dataMetadata } = readGameBundle(dataPath);
        if (!Object.hasOwn(sketches, body.targetId)) throw requestError("Choose a target in the current Steam catalog.");
        try {
          validateSteamFightForecastInput({ save, sketches, dataMetadata, targetId: body.targetId, seed: body.seed,
            maxSeconds: body.maxSeconds, trials: body.trials });
        } catch (error) {
          throw requestError(error.message, 422);
        }
        const sameSnapshot = body.saveHash === serializeSave(save).saveHash;
        const projection = sameSnapshot && Number.isFinite(body.projectedWinRate) &&
          body.projectedWinRate >= 0 && body.projectedWinRate <= 1 ? body.projectedWinRate : null;
        const settings = { seed: body.seed, targetId: body.targetId, maxSeconds: body.maxSeconds, trials: body.trials, freshManual: body.freshManual === true };
        const checkpoint = writeFarmCheckpoint(checkpointPath, { slotName, save, settings, projection,
          modelVersion: ANALYSIS_MODEL_VERSION, targetName: sketches[body.targetId].name ?? body.targetId }, pinned);
        logInfo(`POST /api/farm-checkpoint pinned slot=${slotName} target=${body.targetId} ${formatDurationMs(performance.now() - startedAt)}`);
        return sendJson(res, { ok: true, checkpoint });
      }
      if (url.pathname === "/api/import-bundle" && req.method === "POST") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to refresh the catalog." }, 403);
        const update = updateDataOnImport
          ? await updateGameDataImpl({ dataPath, gameUrl, steamDir, offlineFallback: true })
          : { updated: false, offline: false };
        if (update.updated) slotFeed.refresh();
        const currentBundle = readGameBundle(dataPath);
        const { sketches, dataMetadata } = currentBundle;
        const bundle = summarizeGameBundle({ sketches, dataMetadata });
        let patchDiff = null;
        try {
          const revisions = catalogRevisions(dataPath);
          const previous = revisions.find(rev => rev.gameVersion !== dataMetadata?.gameVersion || rev.buildId !== dataMetadata?.buildId) ?? revisions[0];
          if (previous?.id) {
            const prevBundle = readGameBundle(resolveCatalogFile(dataPath, previous.id));
            const catalogChanges = diffCatalogs(prevBundle, currentBundle);
            const mechanicsDiff = diffSteamCombatMechanics(prevBundle.combatMechanics, currentBundle.combatMechanics);
            patchDiff = {
              previousRevision: previous.id,
              previousVersion: prevBundle.dataMetadata?.gameVersion ?? previous.gameVersion ?? null,
              previousBuildId: prevBundle.dataMetadata?.buildId ?? previous.buildId ?? null,
              currentVersion: dataMetadata?.gameVersion ?? null,
              currentBuildId: dataMetadata?.buildId ?? null,
              catalogChanges,
              mechanicsDiff,
            };
          }
        } catch { /* Optional diff against catalog history. */ }
        const statusLabel = update.updated ? "updated" : update.offline ? "offline fallback" : "up-to-date";
        logInfo(`POST /api/import-bundle ${statusLabel} (${bundle.platform ?? "catalog"} ${bundle.gameVersion ?? "unknown"}, ${bundle.totalSketches} sketches) ${formatDurationMs(performance.now() - startedAt)}`);
        return sendJson(res, { ok: true, update, bundle, patchDiff });
      }
      if (url.pathname === "/api/game-build" && req.method === "GET") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to check the installed game." }, 403);
        const { dataMetadata } = readGameBundle(dataPath);
        const known = { ok: true, catalog: { gameVersion: dataMetadata?.gameVersion ?? null, buildId: dataMetadata?.buildId ?? null },
          forecastsQ: dataMetadata?.platform !== "steam" || isVerifiedSteamVersion(dataMetadata.gameVersion) };
        let found;
        // Steam may be replacing the files right now. The dashboard asks again later.
        try { found = installedSteamBuild({ metadata: dataMetadata, steamDir }); }
        catch (error) { return sendJson(res, { ...known, unreadable: error.message }); }
        return sendJson(res, { ...known, stale: found?.stale ?? false, installed: found?.installed ?? null });
      }
      if (url.pathname === "/api/game-check" && req.method === "POST") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to check the installed game." }, 403);
        const save = findActiveSteamSave(steamSaveDir);
        if (!save) throw requestError("The check needs a Steam save. Start the game once, then try again.", 404);
        productionCheck ??= checkProductionImpl({ dataPath, save, steamDir, signal: serverShutdown.signal }).finally(() => { productionCheck = null; });
        const matches = await productionCheck;
        if (matches) slotFeed.refresh();
        logInfo(`POST /api/game-check ${matches ? "matches" : "differs"} ${formatDurationMs(performance.now() - startedAt)}`);
        return sendJson(res, { ok: true, matches });
      }
      if (url.pathname === "/api/app-update" && req.method === "GET") {
        return sendJson(res, { ok: true, current: APP_VERSION, release: await releaseCheck?.() ?? null });
      }
      if (url.pathname === "/api/sketch-library" && req.method === "GET") {
        const legacy = url.searchParams.get("edition") === "web";
        const base = legacy ? legacyDataPath : dataPath;
        const id = url.searchParams.get("revision") ?? "current";
        const previousNames = Object.create(null);
        const warnings = [];
        const file = resolveCatalogFile(base, id);
        let catalog;
        try { catalog = readGameBundle(file); }
        catch (error) {
          if (id === "current") throw error;
          throw requestError("Catalog revision " + id + " is unreadable.", 422);
        }
        const revisions = legacy ? [] : catalogRevisions(base, { warnings, previousNames(key, name) {
          if (catalog.sketches[key] && catalog.sketches[key].name !== name) {
            const names = previousNames[key] ??= [];
            if (!names.includes(name)) names.push(name);
          }
        } });
        const sketches = Object.values(catalog.sketches).map(sketch => {
          const profile = targetProfile(sketch);
          const aliases = Object.keys(TARGET_ALIASES).filter(alias => TARGET_ALIASES[alias] === sketch.id);
          return { ...sketch, aliases, countermeasures: catalogCountermeasures(sketch), tags: profile.id === sketch.id ? profile.tags : [],
            advice: profile.id === sketch.id ? profile.strategy : null };
        });
        return sendJson(res, { ok: true, sketches, metadata: catalog.dataMetadata, revisions, previousNames, warnings,
          changes: id === "current" ? [] : diffCatalogs(catalog, readGameBundle(base)) });
      }
      if (url.pathname === "/api/sketch-art" && req.method === "GET") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to view sketch drawings." }, 403);
        const ids = [dataPath, legacyDataPath].flatMap(file => Object.keys(readGameBundle(file).sketches));
        return sendJson(res, { ok: true, ids: sketchArt.available(ids) });
      }
      if (url.pathname.startsWith("/api/sketch-art/") && req.method === "GET") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to view sketch drawings." }, 403);
        let id;
        try { id = decodeURIComponent(url.pathname.slice("/api/sketch-art/".length)); }
        catch { throw requestError("Invalid sketch ID."); }
        const drawing = sketchArt.read(id);
        if (!drawing) throw requestError("No drawing is available for this sketch.", 404);
        return res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" }).end(drawing);
      }
      if (url.pathname === "/api/targets") {
        const { sketches, dataMetadata } = readGameBundle(url.searchParams.get("edition") === "web" ? legacyDataPath : dataPath);
        return sendJson(res, {
          ok: true,
          bundle: summarizeGameBundle({ sketches, dataMetadata }),
          targets: createTargetOptions({ sketches }).map(target => dataMetadata?.platform === "steam"
            ? { ...target, automaticResult: hasSteamFightNotifications(target.id) } : target),
          modelVersion: ANALYSIS_MODEL_VERSION,
          lastNativeValidatedModel: LAST_NATIVE_VALIDATED_MODEL,
          lastNativeValidatedBuild: LAST_NATIVE_VALIDATED_BUILD,
          assumedWinLimit: limits.assumedWins,
          routeStepLimit: limits.routeSteps,
        });
      }
      if (["/api/artist", "/api/clear-order", "/api/buffstack", "/api/all-percent", "/api/skill-ranking", "/api/q-presets", "/api/optimize-preset", "/api/generate-preset", "/api/batch-loadouts"].includes(url.pathname) && req.method === "POST") {
        const body = await readJsonBody(req, limits.fixtureJsonBytes);
        let save;
        if (body.saveSource === "steam") {
          if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to read a Steam slot." }, 403);
          const file = findActiveSteamSave(steamSaveDir);
          if (!file) return sendJson(res, { ok: false, error: NO_SLOT_MESSAGE }, 404);
          save = readSaveFile(file);
        }
        save ??= decodeRequestSave(body.saveText);
        if (!isFullSteamSave(save)) throw requestError("This planner requires a full Steam save.", 422);
        const bundle = readGameBundle(dataPath);
        const state = projectionStateFromSave(save);
        if (bundle.shopUpgrades) state[STEAM_SHOP_CATALOG] = bundle.shopUpgrades;
        if (bundle.skillTree) state[STEAM_SKILL_CATALOG] = bundle.skillTree;
        const baseStats = normalizeStats(state.playerStats);
        const signal = analysisSignal(res);
        if (url.pathname === "/api/artist") {
          const plan = await heavyJobs.run(jobSignal => runSimulationJob("artist", { state, baseStats, sketches: bundle.sketches, skillTree: bundle.skillTree, shopUpgrades: bundle.shopUpgrades ?? null }, { signal: jobSignal }), { signal });
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/clear-order") {
          const { maxSeconds = 300 } = body;
          validateFightSettings({ ...body, maxSeconds }, { minSeconds: 5, step: 5 });
          const plan = await heavyJobs.run(jobSignal => runSimulationJob("clear-order", {
            state, baseStats, sketches: bundle.sketches, skillTree: bundle.skillTree, shopUpgrades: bundle.shopUpgrades ?? null, maxSeconds,
          }, { signal: jobSignal }), { signal });
          logInfo(`POST /api/clear-order ${plan.status} ${formatDurationMs(performance.now() - startedAt)}`);
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/buffstack") {
          const { targetId, maxSeconds = 300 } = body;
          if (typeof targetId !== "string" || !targetId.trim()) throw requestError("Choose a target sketch.");
          validateFightSettings({ ...body, maxSeconds }, { minSeconds: 5, step: 5 });
          const plan = await heavyJobs.run(jobSignal => runSimulationJob("buffstack", {
            state, baseStats, sketches: bundle.sketches, skillTree: bundle.skillTree, shopUpgrades: bundle.shopUpgrades ?? null, targetId: targetId.trim(), maxSeconds,
          }, { signal: jobSignal }), { signal });
          logInfo(`POST /api/buffstack target=${targetId.trim()} ${plan.status} ${formatDurationMs(performance.now() - startedAt)}`);
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/all-percent") {
          if (body.afterRedraw !== undefined && typeof body.afterRedraw !== "boolean") {
            throw requestError("afterRedraw must be a boolean.");
          }
          const plan = await heavyJobs.run(jobSignal => runSimulationJob("all-percent", {
            state, sketches: bundle.sketches, skillTree: bundle.skillTree, afterRedraw: body.afterRedraw,
          }, { signal: jobSignal }), { signal });
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/skill-ranking") {
          const qHorizonHours = body.qHorizonHours ?? 24;
          if (typeof qHorizonHours !== "number" || !(qHorizonHours >= 0.1 && qHorizonHours <= 168)) throw requestError("Choose a run length from 0.1 to 168 hours.");
          const plan = await heavyJobs.run(jobSignal => {
            if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
            return rankSkillsParallel({ state, sketches: bundle.sketches, qHorizonSeconds: qHorizonHours * 3600, signal: jobSignal,
              onProgress: progress => { if (!res.destroyed) res.write(JSON.stringify({ progress }) + "\n"); } });
          }, { signal });
          logInfo(`POST /api/skill-ranking ${plan?.status ?? "ok"} ${formatDurationMs(performance.now() - startedAt)}`);
          if (!res.destroyed) res.end(JSON.stringify({ ok: true, plan }) + "\n");
          return;
        }
        const skillStrategy = body.skillStrategy == null ? "cheapest" : String(body.skillStrategy).toLowerCase();
        if (!VALID_SKILL_BUY_STRATEGIES.includes(skillStrategy)) {
          throw requestError("Choose skillStrategy cheapest, buy-all-max, buy-all-percent or none.");
        }

        if (url.pathname === "/api/generate-preset") {
          const goal = body.goal == null ? "most_q" : body.goal;
          if (goal !== "most_q" && goal !== "target") {
            throw requestError('Choose goal "most_q" or "target".');
          }
          const targetId = goal === "target" && typeof body.targetId === "string" ? body.targetId : null;
          if (goal === "target" && (!targetId || !Object.hasOwn(bundle.sketches, targetId))) {
            throw requestError("Choose a valid target sketch for preset generation.");
          }
          const generated = await heavyJobs.run(jobSignal => runSimulationJob("generate-preset", {
            sketches: bundle.sketches, state, baseStats, goal, targetId,
            shopUpgrades: bundle.shopUpgrades ?? null, skillTree: bundle.skillTree ?? null,
            skillStrategy,
            seed: typeof body.seed === "string" && body.seed.trim() ? body.seed.trim().slice(0, 120) : "preset-gen",
          }, { signal: jobSignal }), { signal });
          logInfo(`POST /api/generate-preset goal=${goal} ok ${formatDurationMs(performance.now() - startedAt)}`);
          return sendJson(res, { ok: true, generated });
        }

        if (url.pathname === "/api/optimize-preset") {
          const minutes = Number(body.minutes ?? 5);
          const qHorizonHours = Number(body.qHorizonHours ?? 24);
          if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60) throw requestError("Choose a search time from 1 to 60 minutes.");
          if (!Number.isFinite(qHorizonHours) || qHorizonHours <= 0 || qHorizonHours > 168) throw requestError("Choose a Q horizon from 0.1 to 168 hours.");
          let warnings = [];
          if (body.preset != null) {
            try { ({ warnings } = validatePresetLoadout(body.preset, bundle.sketches, "preset")); }
            catch (error) { throw requestError(error.message, 400); }
          }
          const settings = typeof body.minimums === "string" && body.minimums.trim() ? parseCandidateSettings(body.minimums.trim()) : [];
          if (settings.length > 1) throw requestError("Choose one starting setting for the search.");
          if (optimizing) throw requestError("A preset search is already running. Cancel it first.", 409);
          optimizing = true;
          try {
            const result = await heavyJobs.run(jobSignal => {
              if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
              return optimizePresetParallel({
                sketches: bundle.sketches, state, baseStats, preset: body.preset ?? null, minimums: settings[0]?.minimums ?? null,
                budgetSeconds: minutes * 60, qHorizonSeconds: qHorizonHours * 3600, skillStrategy, signal: jobSignal,
                seed: typeof body.seed === "string" && body.seed.trim() ? body.seed.trim().slice(0, 120) : "preset-optimizer",
                onProgress: progress => { if (!res.destroyed) res.write(JSON.stringify({ progress }) + "\n"); },
              });
            }, { signal });
            logInfo(`POST /api/optimize-preset ${result.status} ${formatDurationMs(performance.now() - startedAt)}`);
            if (!res.destroyed) res.end(JSON.stringify({ ok: true, optimized: result, warnings }) + "\n");
          } catch (error) {
            // The response has started, so the error travels as the last record.
            if (res.headersSent) {
              if (!res.destroyed) res.end(JSON.stringify({ ok: false, error: error.message }) + "\n");
            } else {
              throw error;
            }
          } finally {
            optimizing = false;
          }
          return;
        }

        if (url.pathname === "/api/q-presets") {
          const boards = Number(body.boards ?? 8);
          const qHorizonHours = Number(body.qHorizonHours ?? 24);
          const maxSeconds = Number(body.maxSeconds ?? 300);
          const trials = Number(body.trials ?? 16);
          if (!Number.isSafeInteger(boards) || boards < 1 || boards > 64) throw requestError("Choose from 1 to 64 boards per setting.");
          if (!Number.isFinite(qHorizonHours) || qHorizonHours <= 0 || qHorizonHours > 168) throw requestError("Choose a Q horizon from 0.1 to 168 hours.");
          if (!Number.isInteger(maxSeconds) || maxSeconds < 5 || maxSeconds > 1800) throw requestError("Choose a fight limit from 5 to 1800 seconds.");
          if (!Number.isSafeInteger(trials) || trials < 1 || trials > 128) throw requestError("Choose from 1 to 128 trials per fight.");
          const rawPresets = Array.isArray(body.presets) && body.presets.length ? body.presets : [{ name: "save", loadout: {} }];
          if (rawPresets.length > 12) throw requestError("Compare up to 12 presets at once.");
          const warnings = [];
          const presets = rawPresets.map((item, idx) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) throw requestError("Each preset entry must be an object.");
            const name = String(item.name ?? `Preset ${idx + 1}`).trim().slice(0, 64) || `Preset ${idx + 1}`;
            const loadout = item.loadout ?? {};
            let check;
            try {
              check = validatePresetLoadout(loadout, bundle.sketches, name);
            } catch (error) {
              throw requestError(error.message, 400);
            }
            warnings.push(...check.warnings);
            return { name, loadout };
          });
          let candidates = null;
          if (body.candidates != null && body.candidates !== "") {
            if (typeof body.candidates !== "string" || body.candidates.length > MAX_Q_PRESET_CANDIDATE_CHARS) {
              throw requestError(`Candidate settings must be text of at most ${MAX_Q_PRESET_CANDIDATE_CHARS.toLocaleString("en-US")} characters.`);
            }
            const trimmed = body.candidates.trim();
            if (trimmed) {
              try {
                candidates = parseCandidateSettings(trimmed);
              } catch (error) {
                throw requestError(error.message, 400);
              }
              if (candidates.length > MAX_Q_PRESET_CANDIDATES) {
                throw requestError(`Choose up to ${MAX_Q_PRESET_CANDIDATES} candidate settings at once.`);
              }
            }
          }
          const streaming = req.headers.accept === "application/x-ndjson";
          const sendProgress = (record) => {
            if (res.destroyed) return;
            if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
            res.write(JSON.stringify(record) + "\n");
          };
          const plan = await heavyJobs.run(jobSignal => planRedrawQPresetsParallel({
            sketches: bundle.sketches, state, baseStats, presets, candidates, boards, trials, maxSeconds,
            qHorizonSeconds: qHorizonHours * 3600,
            skillStrategy,
            seed: typeof body.seed === "string" && body.seed.trim() ? body.seed.trim().slice(0, 120) : "redraw-q-presets",
            signal: jobSignal,
            onProgress: streaming ? (row, meta) => sendProgress({ progress: { ...meta, preset: row.preset, minimums: row.minimums } }) : null,
          }), { signal });
          if (res.destroyed) return;
          logInfo(`POST /api/q-presets presets=${presets.length} boards=${boards} ok ${formatDurationMs(performance.now() - startedAt)}`);
          const payload = { ok: true, plan, warnings };
          if (res.headersSent) return res.end(JSON.stringify(payload) + "\n");
          return sendJson(res, payload);
        }

        const targetId = body.targetId;
        if (!targetId || !Object.hasOwn(bundle.sketches, targetId)) throw requestError("Choose a valid target sketch for batch sweep.");
        const seconds = Number(body.seconds ?? 15);
        const replicates = Number(body.replicates ?? 2);
        const trials = Number(body.trials ?? 128);
        const redrawTrials = Number(body.redrawTrials ?? 300);
        const maxSeconds = Number(body.maxSeconds ?? 300);
        if (!Number.isFinite(seconds) || seconds < 1 || seconds > 120) throw requestError("Choose a time budget from 1 to 120 seconds.");
        if (!Number.isSafeInteger(replicates) || replicates < 2 || replicates > 10) throw requestError("Choose from 2 to 10 replicates.");
        if (!Number.isSafeInteger(trials) || trials < 1 || trials > 512) throw requestError("Choose from 1 to 512 fight trials.");
        if (!Number.isSafeInteger(redrawTrials) || redrawTrials < 1 || redrawTrials > 2000) throw requestError("Choose from 1 to 2000 redraw trials.");
        if (!Number.isInteger(maxSeconds) || maxSeconds < 5 || maxSeconds > 1800) throw requestError("Choose a fight limit from 5 to 1800 seconds.");
        try {
          loadBatchCandidates(body.config, 512);
        } catch (error) {
          throw requestError(error.message, 400);
        }
        const streaming = req.headers.accept === "application/x-ndjson";
        const sendProgress = (record) => {
          if (res.destroyed) return;
          if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
          res.write(JSON.stringify(record) + "\n");
        };
        const result = await heavyJobs.run(jobSignal => runBatchLoadouts({
          save, bundle, targetId, config: body.config, seconds, replicates, trials, redrawTrials, maxSeconds,
          maxCombinations: 512,
          seed: typeof body.seed === "string" && body.seed.trim() ? body.seed.trim().slice(0, 120) : "batch-loadouts",
          signal: jobSignal,
          onProgress: streaming ? (progress) => sendProgress({ progress }) : null,
        }), { signal });
        if (res.destroyed) return;
        logInfo(`POST /api/batch-loadouts target=${targetId} combos=${result.coverage.combinations} ok ${formatDurationMs(performance.now() - startedAt)}`);
        const payload = { ok: true, batch: result };
        if (res.headersSent) return res.end(JSON.stringify(payload) + "\n");
        return sendJson(res, payload);
      }

      if (["/api/analyze", "/api/what-if", "/api/long-farm", "/api/meditation", "/api/stat-curve", "/api/stat-ranking", "/api/needed-stats", "/api/first-win", "/api/farm-progress"].includes(url.pathname) && req.method === "POST") {
        const body = await readJsonBody(req, limits.jsonBytes);
        const { maxSeconds = 300 } = body;
        validateFightSettings(body, { minSeconds: 5, step: 5 });
        validateRequestIdentity(body);
        validateIdList(body.hiddenSketchIds, "hiddenSketchIds");
        if (url.pathname === "/api/analyze") validateAnalysisSettings(body, limits);
        let save;
        let slotName;
        let savedAt;
        if (body.saveSource === "steam") {
          if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to read a Steam slot." }, 403);
          const slot = steamSlotFile();
          if (!slot) return sendJson(res, { ok: false, error: NO_SLOT_MESSAGE }, 404);
          ({ slotName, savedAt } = slot);
          save = readSaveFile(slot.file);
        }
        if (!body.targetId) {
          return sendJson(res, { ok: false, error: "Missing targetId" }, 400);
        }
        save ??= decodeRequestSave(body.saveText);
        const { source, resetScenario } = scenarioSource(body, { save, slotName, savedAt });
        const { runKey } = source;
        const signal = analysisSignal(res);
        const catalogPath = isSteamSave(save) ? dataPath : legacyDataPath;
        const catalogIdentity = { expectedCatalogRevision: body.expectedCatalogRevision, expectedCatalogHash: body.expectedCatalogHash };
        if (body.expectedCatalogRevision != null) {
          if (typeof body.expectedCatalogRevision !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedCatalogRevision)) throw requestError("Unknown catalog revision.");
          if (!body.expectedCatalogHash) throw requestError("A catalog revision requires its fingerprint.");
        }
        if (url.pathname !== "/api/analyze" && resetScenario) {
          return sendJson(res, { ok: false, error: "The active Steam run changed. Reload the active slot to plan this board." }, 409);
        }
        const logAnalysisDone = (queueWaitMs) => {
          const parts = [`POST ${url.pathname}`, `target=${body.targetId}`];
          if (slotName) parts.push(`slot=${slotName}`);
          parts.push("ok", formatDurationMs(performance.now() - startedAt));
          if (queueWaitMs > 0) parts.push(`(queue ${queueWaitMs}ms)`);
          logInfo(parts.join(" "));
        };
        if (url.pathname === "/api/what-if") {
          validateTrials(body.trials ?? 100, 512);
          const comparison = await analysisRunner.runWhatIf(catalogPath, { ...body, save, maxSeconds, trials: body.trials ?? 100 }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, comparison });
        }
        if (url.pathname === "/api/meditation") {
          const plan = await analysisRunner.runMeditation(catalogPath, {
            ...catalogIdentity, save, targetId: body.targetId, hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "meditation", maxSeconds,
          }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/stat-curve") {
          const curve = await analysisRunner.runStatCurve(catalogPath, {
            ...catalogIdentity, save, targetId: body.targetId, stat: body.stat, seed: body.seed ?? "stat-curve", maxSeconds, startBuffs: body.startBuffs,
          }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, curve });
        }
        if (url.pathname === "/api/stat-ranking") {
          const ranking = await analysisRunner.runStatRanking(catalogPath, {
            ...catalogIdentity, save, targetId: body.targetId, seed: body.seed ?? "stat-ranking", maxSeconds, startBuffs: body.startBuffs,
          }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, ranking });
        }
        if (url.pathname === "/api/needed-stats") {
          const needed = await analysisRunner.runNeededStats(catalogPath, {
            ...catalogIdentity, save, targetId: body.targetId, goal: body.goal, seed: body.seed ?? "needed-stats", maxSeconds, startBuffs: body.startBuffs,
          }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, needed });
        }
        if (url.pathname === "/api/first-win") {
          if (!Number.isInteger(body.sessionSeconds) || body.sessionSeconds < 60 || body.sessionSeconds > 86400) {
            return sendJson(res, { ok: false, error: "Choose a session between 1 and 1,440 minutes." }, 400);
          }
          if (body.helperIds !== undefined && (!Array.isArray(body.helperIds) || body.helperId != null)) {
            throw requestError("Choose one helper or a shortlist of up to three.");
          }
          validateIdList(body.helperIds, "helperIds", 3);
          const plan = await analysisRunner.runFirstWin(catalogPath, { ...catalogIdentity, save, targetId: body.targetId, helperId: body.helperId, helperIds: body.helperIds,
            hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "session", sessionSeconds: body.sessionSeconds, maxSeconds }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/farm-progress") {
          validateTrials(body.trials, 512);
          if (!slotName || !body.scenarioSlot || !body.scenarioRunKey) {
            return sendJson(res, { ok: false, error: "Tracking requires the original Steam slot, board and forecast settings." }, 400);
          }
          const progress = await analysisRunner.runFarmProgress(catalogPath, { ...catalogIdentity, save, targetId: body.targetId, trials: body.trials,
            maxSeconds, hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "long-farm", forecastKey: body.forecastKey }, signal);
          logAnalysisDone();
          return sendJson(res, { ok: true, progress });
        }
        const streaming = req.headers.accept === "application/x-ndjson";
        let queueWaitMs;
        function sendProgress(record) {
          if (res.destroyed) return;
          if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
          res.write(JSON.stringify({ ...record, ...source, queueWaitMs }) + "\n");
        }
        if (url.pathname === "/api/long-farm") {
          const { targetWinRate = 0.5, waitSeconds = 3600 } = body;
          if (!Number.isFinite(targetWinRate) || targetWinRate <= 0 || targetWinRate > 1
              || !Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 86400) {
            return sendJson(res, { ok: false, error: "Invalid win goal or generator time." }, 400);
          }
          const plan = await analysisRunner.runLongFarm(catalogPath, {
            ...catalogIdentity, save, targetId: body.targetId, hiddenSketchIds: body.hiddenSketchIds, boosterId: body.boosterId,
            seed: body.seed ?? "long-farm", targetWinRate, waitSeconds, maxSeconds,
          }, signal, streaming ? primary => sendProgress({ primary }) : undefined);
          const result = { ok: true, plan, redrawCount: save.state.redrawCount ?? null, slotName, runKey,
            ...(slotName && { saveHash: serializeSave(save).saveHash }),
            targetCredits: toNumber(save.state.sketchVictories?.[body.targetId]) };
          if (res.destroyed) {
            logInfo(`POST /api/long-farm target=${body.targetId} canceled after ${formatDurationMs(performance.now() - startedAt)}`);
            return;
          }
          logAnalysisDone(queueWaitMs);
          if (res.headersSent) return res.end(JSON.stringify(result) + "\n");
          return sendJson(res, result);
        }
        const streamBoard = streaming && body.streamBoard === true;
        const hiddenSketchIds = resetScenario ? [] : body.hiddenSketchIds;
        const onPrimary = streaming ? primary => sendProgress({ primary }) : undefined;
        const analysis = await analyzeDashboard(body, save, {
          resetScenario, signal, onPrimary,
          onStart: ms => {
            queueWaitMs = ms;
            // A replay must verify its saved identity before showing any part of a different board.
            if (streamBoard && !body.expectedSaveHash && !body.expectedCatalogHash && !body.expectedModelVersion) {
              const { sketches } = readGameBundle(catalogPath);
              sendProgress({ roster: createBoardRoster({ state: save.state, sketches, hiddenSketchIds }) });
            }
          },
          onBoard: streamBoard ? (board, boardDecision) => sendProgress({ board, boardDecision }) : undefined,
        });
        const result = { ok: true, analysis, ...source, queueWaitMs };
        if (res.destroyed) {
          logInfo(`POST /api/analyze target=${body.targetId} canceled after ${formatDurationMs(performance.now() - startedAt)}`);
          return;
        }
        logAnalysisDone(queueWaitMs);
        if (res.headersSent) return res.end(JSON.stringify(result) + "\n");
        return sendJson(res, result);
      }
      if (url.pathname === "/api/companion/analyze" && req.method === "POST") {
        const body = await readJsonBody(req, limits.jsonBytes);
        validateTrials(body.trials ?? 100, 4000, { allowAuto: true, allowText: true });
        validateFightSettings(body);
        validateRequestIdentity(body);
        const companion = await analysisRunner.run(legacyDataPath, {
          save: decodeRequestSave(body.saveText),
          targetId: body.targetId,
          trials: body.trials ?? 100,
          maxSeconds: body.maxSeconds ?? 120,
          seed: body.seed ?? "game-companion",
        }, true, undefined, analysisSignal(res));
        logInfo(`POST /api/companion/analyze target=${body.targetId} ok ${formatDurationMs(performance.now() - startedAt)}`);
        return sendJson(res, { ok: true, companion }, 200, companionCorsHeaders(req));
      }
      if (url.pathname === "/api/companion/fight-fixture" && req.method === "POST") {
        const body = await readJsonBody(req, limits.fixtureJsonBytes);
        validateFightSettings(body);
        validateRequestIdentity(body);
        const save = decodeRequestSave(body.saveText);
        const fixtureCapture = await analysisRunner.runCompanionFixture(resolveCatalogFile(isSteamSave(save) ? dataPath : legacyDataPath, body.catalogRevision), {
          save,
          targetId: body.targetId,
          observed: body.observed,
          browserSnapshot: body.browserSnapshot,
          seed: body.seed ?? "companion-fixture",
          maxSeconds: body.maxSeconds ?? 300,
          traceSeconds: body.traceSeconds ?? 60,
        }, analysisSignal(res));
        logInfo(`POST /api/companion/fight-fixture target=${body.targetId} ok ${formatDurationMs(performance.now() - startedAt)}`);
        return sendJson(res, { ok: true, fixtureCapture }, 200, companionCorsHeaders(req));
      }

      await serveStatic({ res, publicDir, url });
    } catch (error) {
      if (res.destroyed) {
        if (logger && (error?.name === "AbortError" || url.pathname.startsWith("/api/"))) {
          requestLogged = true;
          logger.info(`${req.method} ${url.pathname} canceled after ${formatDurationMs(performance.now() - startedAt)}`);
        }
        return;
      }
      if (res.headersSent) {
        if (logger) {
          requestLogged = true;
          logger.error(`${req.method} ${url.pathname} stream failed: ${error.message ?? String(error)}`, error);
        }
        return res.end(JSON.stringify({ ok: false, error: error.message ?? String(error) }) + "\n");
      }
      const status = error.status ?? 500;
      if (logger) {
        requestLogged = true;
        if (status >= 500) {
          logger.error(`${req.method} ${url.pathname} failed (${status}): ${error.message ?? String(error)}`, error);
        } else if (status === 503) {
          logger.warn(`${req.method} ${url.pathname} rejected (503): ${error.message ?? String(error)}`);
        } else {
          logger.debug(`${req.method} ${url.pathname} ${status}: ${error.message ?? String(error)}`);
        }
      }
      const headers = url.pathname.startsWith("/api/companion/") ? companionCorsHeaders(req) : {};
      if (status === 413) headers.connection = "close";
      if (status === 503) headers["retry-after"] = "1";
      return sendJson(res, {
        ok: false,
        error: error.message ?? String(error),
      }, status, headers);
    }
  });
  if (watchSteamFightsOnStart) server.once("listening", () => { void startMonitor().catch(warnSteamArchive); });
  if (watchRunsOnStart) server.once("listening", () => { journal.start(); fightJournal.start(); });
  // An open feed or active background job would keep the server from closing.
  const closeServer = server.close.bind(server);
  let stopped = false;
  const stopBackground = () => {
    if (stopped) return;
    stopped = true;
    closed = true;
    slotFeed.close();
    heavyJobs.close();
    importObservations.close();
    serverShutdown.abort(new Error("Simulator server closed."));
    autoRedrawController.stop();
    monitor.stop();
    journal.stop();
    fightJournal.stop();
    analysisRunner.close();
    forecastRunner.close();
  };
  server.close = callback => {
    stopBackground();
    const result = closeServer(callback);
    server.closeIdleConnections?.();
    return result;
  };
  server.once("close", stopBackground);
  return server;
}

function logAutoRedrawEvent(logger, event) {
  if (event.type === "started") {
    logger.info(`Auto-redraw started at #${event.number} (targets: ${event.targets.join(", ")}).`);
  } else if (event.type === "matched") {
    logger.info(`Auto-redraw matched at #${event.number} after ${event.batches} batch(es): ${event.hits.join(", ")}.`);
  } else if (event.type === "audit-started") {
    logger.info(`Adaptive audit started at #${event.number}.`);
  } else if (event.type === "audit-complete") {
    logger.info(`Adaptive audit complete. ${event.message}`);
  } else if (event.type === "stopped" && event.auditing) {
    logger.info(`Adaptive audit stopped at #${event.number}.`);
  } else if (event.type === "stopped") {
    logger.info(`Auto-redraw stopped at #${event.number} after ${event.batches} batch(es).`);
  } else if (event.type === "error") {
    logger.warn(`${event.auditing ? "Adaptive audit" : "Auto-redraw"} stopped with error: ${event.message}`);
  }
}

const COMPANION_ALLOWED_ORIGINS = new Set([
  "https://kuzzigames.com",
  "https://www.kuzzigames.com",
]);

function steamRunKey(state) {
  const { redrawCount, lastRedrawTime, availableSketches, multiverse } = state;
  const fallback = redrawCount == null && lastRedrawTime == null
    ? Object.values(availableSketches ?? {}).sort() : null;
  return JSON.stringify([multiverse?.currentUniverseId ?? null, redrawCount ?? null, lastRedrawTime ?? null, fallback]);
}

/**
 * Which save an analysis used, and whether its slot or run differs from the one the assumed victories belong to.
 * @param {Record<string, any>} body @param {{ save: Record<string, any>, slotName?: string, savedAt?: number }} read
 */
function scenarioSource(body, { save, slotName, savedAt }) {
  const slotChanged = Boolean(slotName && body.scenarioSlot && slotName !== body.scenarioSlot);
  const runKey = slotName && steamRunKey(save.state);
  const runChanged = Boolean(slotName && !slotChanged && body.scenarioRunKey && body.scenarioRunKey !== runKey);
  return { resetScenario: slotChanged || runChanged,
    source: { slotName, runKey, savedAt, ...(slotChanged && { slotChanged }), ...(runChanged && { runChanged }) } };
}

function isLocalRequest(req) {
  const host = req.headers.host ?? "";
  const loopback = ["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  return loopback && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) &&
    (!req.headers.origin || req.headers.origin.toLowerCase() === `http://${host.toLowerCase()}`);
}

/** Names the folder without the account name, because players paste this text into bug reports. */
const NO_SLOT_MESSAGE = "No Steam save slot found. Start Rejected Draft once so it writes a save, then try again."
  + (process.platform === "win32" ? " The simulator looks in %APPDATA%\\Rejected Draft\\saves\\steam." : "")
  + " You can also choose a save file or paste an export.";

// Other websites must not start simulations here. A host name other than
// localhost or an IP literal points to DNS rebinding, and a foreign Origin to a
// cross-site request. The Companion API and its health discovery also accept the
// archived web game and the userscript manager, whose requests may carry an
// extension origin.
const LOCAL_HOST_HEADER = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\])(?::\d+)?$/i;
const EXTENSION_ORIGIN = /^(?:chrome-extension|moz-extension|safari-web-extension):\/\/[^/]+$/i;

function isTrustedApiRequest(req, pathname) {
  const host = req.headers.host ?? "";
  if (!LOCAL_HOST_HEADER.test(host)) return false;
  const origin = req.headers.origin;
  if (origin == null || origin.toLowerCase() === `http://${host.toLowerCase()}`) return true;
  const companionPath = pathname === "/api/health" || pathname.startsWith("/api/companion/");
  return companionPath && (COMPANION_ALLOWED_ORIGINS.has(origin) || EXTENSION_ORIGIN.test(origin));
}

function insideDirectory(root, file) {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function serveStatic({ res, publicDir, url }) {
  let pathname;
  try {
    pathname = decodeURIComponent(({ "/": "/index.html", "/overlay": "/overlay.html" })[url.pathname] ?? url.pathname);
  } catch {
    return sendJson(res, { ok: false, error: "Invalid URL encoding." }, 400);
  }
  if (pathname.includes("\0")) return sendJson(res, { ok: false, error: "Invalid file name." }, 400);
  const root = await fs.promises.realpath(publicDir);
  const file = path.resolve(root, `.${pathname}`);
  if (!insideDirectory(root, file)) return res.writeHead(403).end("Forbidden");
  try {
    const resolved = await fs.promises.realpath(file);
    if (!insideDirectory(root, resolved)) return res.writeHead(403).end("Forbidden");
    if (!(await fs.promises.stat(resolved)).isFile()) return res.writeHead(404).end("Not found");
    const contents = await fs.promises.readFile(resolved);
    const headers = { "content-type": mimeType(file) };
    if (path.extname(file).toLowerCase() === ".html") {
      headers["content-security-policy"] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";
    }
    res.writeHead(200, headers).end(contents);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return res.writeHead(404).end("Not found");
    throw error;
  }
}

function companionCorsHeaders(req) {
  const origin = req.headers.origin;
  if (!COMPANION_ALLOWED_ORIGINS.has(origin) && !EXTENSION_ORIGIN.test(origin ?? "")) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

function sendJson(res, payload, status = 200, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(payload));
}

function createAnalysisSignal(res, shutdownSignal = null) {
  const controller = new AbortController();
  if (res.destroyed) controller.abort();
  else res.once("close", () => { if (!res.writableFinished) controller.abort(); });
  return shutdownSignal ? AbortSignal.any([controller.signal, shutdownSignal]) : controller.signal;
}

function decodeRequestSave(saveText) {
  if (typeof saveText !== "string" || !saveText) throw requestError("Missing saveText. Choose a save file or paste an export.");
  try {
    return decodeSaveText(saveText);
  } catch (error) {
    throw requestError(error.message);
  }
}

async function readJsonBody(req, maxBytes) {
  const tooLarge = () => requestError(`Request is too large. Choose a smaller save or snapshot (limit: ${maxBytes.toLocaleString("en-US")} bytes).`, 413);
  if (Number(req.headers["content-length"]) > maxBytes) throw tooLarge();
  const chunks = [];
  let size = 0;
  // Keep the socket open long enough to send the 413 when rejecting a chunked request.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks, size).toString("utf8");
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw requestError("Invalid JSON request.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw requestError("Expected a JSON object.");
  }
  return body;
}

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
  }[ext] ?? "application/octet-stream";
}
