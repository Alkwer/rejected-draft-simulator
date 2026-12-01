import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkpointInfo, readFarmCheckpoint, writeFarmCheckpoint } from "./farm-checkpoint.js";
import { serializeSave, createBoardRoster, createTargetOptions, summarizeGameBundle } from "./web-core.js";
import { createAnalysisRunner } from "./analysis-worker.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { DEFAULT_DATA_PATH, LEGACY_DATA_PATH, updateGameData } from "./game-data-update.js";
import { catalogRevisions, resolveCatalogFile, diffCatalogs } from "./catalog-history.js";
import { TARGET_ALIASES } from "./cli-convenience.js";
import { targetProfile } from "./target-profile.js";
import { readOnlyGameBundle as readGameBundle } from "./sketch-data.js";
import { decodeSaveText, findActiveSteamSave, isFullSteamSave, isSteamSave, readSaveFile, sketchIds, toNumber } from "./save.js";
import { validateSteamFightForecastInput } from "./steam-fight-forecast.js";
import { createSteamFightMonitor, handleSteamFightRequest } from "./steam-fight-log.js";
import {
  DEFAULT_REQUEST_LIMITS, requestError, validateAnalysisSettings, validateFightSettings, validateIdList,
  validateRequestIdentity, validateTrials,
} from "./web-request-limits.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8")).version;

export function createWebServer({
  publicDir = path.join(PROJECT_ROOT, "web"),
  gameUrl,
  dataPath = gameUrl ? LEGACY_DATA_PATH : DEFAULT_DATA_PATH,
  legacyDataPath = dataPath === DEFAULT_DATA_PATH ? LEGACY_DATA_PATH : dataPath,
  steamSaveDir,
  steamDir,
  fightLogDir = path.join(PROJECT_ROOT, ".local", "steam-fights"),
  checkpointPath = path.join(PROJECT_ROOT, ".local", "farm-checkpoint.json"),
  watchSteamFightsOnStart = false,
  updateDataOnImport = true,
  updateGameDataImpl = updateGameData,
  requestLimits,
  maxQueuedAnalyses,
} = {}) {
  const limits = { ...DEFAULT_REQUEST_LIMITS, ...requestLimits };
  if (Object.values(limits).some(limit => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new RangeError("Invalid HTTP request limits.");
  }
  const monitor = createSteamFightMonitor({ root: fightLogDir, steamSaveDir });
  const analysisRunner = createAnalysisRunner({ maxQueued: maxQueuedAnalyses });
  const forecastRunner = createAnalysisRunner({ maxQueued: maxQueuedAnalyses });
  const pendingCaptures = new Map();
  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return sendJson(res, { ok: false, error: "Invalid request URL." }, 400);
    }
    try {
      if (url.pathname.startsWith("/api/companion/") && req.method === "OPTIONS") {
        res.writeHead(204, companionCorsHeaders(req));
        res.end();
        return;
      }
      if (url.pathname === "/api/health") {
        return sendJson(res, { ok: true, service: "rejected-draft-simulator", protocol: 1, modelVersion: ANALYSIS_MODEL_VERSION, appVersion: APP_VERSION, runtime: process.platform + " / Node " + process.versions.node });
      }
      if (url.pathname === "/api/steam-board" && req.method === "GET") {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to watch the active slot." }, 403);
        const file = findActiveSteamSave(steamSaveDir);
        if (!file) return sendJson(res, { ok: false, error: "No active Steam save found." }, 404);
        const save = readSaveFile(file);
        const board = sketchIds(save.state.availableSketches);
        if (!isSteamSave(save) || board === null) {
          return sendJson(res, { ok: false, error: "The active save has no readable Steam board." }, 422);
        }
        const framed = sketchIds(save.state.guaranteedSketchSelections?.framed);
        return sendJson(res, {
          ok: true, slotName: path.basename(file), redrawCount: save.state.redrawCount ?? null, board,
          beatenThisRun: board.filter(id => toNumber(save.state.sketchRunVictories?.[id]) > 0),
          framed: framed && { selected: framed.length, present: framed.filter(id => board.includes(id)).length },
        });
      }
      if (url.pathname === "/api/steam-fights" || url.pathname.startsWith("/api/steam-fights/")) {
        res.setHeader("cache-control", "no-store");
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the Steam fight log on localhost." }, 403);
        monitor.start();
        const body = ["POST", "PUT"].includes(req.method) ? await readJsonBody(req, limits.jsonBytes) : {};
        const result = await handleSteamFightRequest({
          root: fightLogDir, dataPath, steamSaveDir, pathname: url.pathname, method: req.method, body,
          calculateForecast: forecastRunner.runSteamForecast, pendingCaptures, onCapture: monitor.captured,
        });
        if (result.download) {
          res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${result.filename}"` });
          res.end(result.download);
          return;
        }
        if (result.fight) {
          if (req.method === "POST") monitor.captured();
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
        if ((body.checkpointId ?? null) !== (pinned?.id ?? null)) throw requestError("The pinned save changed. Reopen the checkpoint to refresh.", 409);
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
        return sendJson(res, { ok: true, checkpoint });
      }
      if (url.pathname === "/api/import-bundle" && req.method === "POST") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to refresh the catalog." }, 403);
        const update = updateDataOnImport
          ? await updateGameDataImpl({ dataPath, gameUrl, steamDir, offlineFallback: true })
          : { updated: false, offline: false };
        const { sketches, dataMetadata } = readGameBundle(dataPath);
        return sendJson(res, { ok: true, update, bundle: summarizeGameBundle({ sketches, dataMetadata }) });
      }
      if (url.pathname === "/api/sketch-library" && req.method === "GET") {
        const legacy = url.searchParams.get("edition") === "web";
        const base = legacy ? legacyDataPath : dataPath;
        const id = url.searchParams.get("revision") ?? "current";
        const catalog = readGameBundle(resolveCatalogFile(base, id));
        const revisions = legacy ? [] : catalogRevisions(base);
        const previousNames = Object.create(null);
        for (const version of revisions) {
          const old = readGameBundle(resolveCatalogFile(base, version.id));
          for (const [key, sketch] of Object.entries(old.sketches)) {
            if (catalog.sketches[key] && catalog.sketches[key].name !== sketch.name) {
              const names = previousNames[key] ??= [];
              if (!names.includes(sketch.name)) names.push(sketch.name);
            }
          }
        }
        const sketches = Object.values(catalog.sketches).map(sketch => {
          const profile = targetProfile(sketch);
          const aliases = Object.keys(TARGET_ALIASES).filter(alias => TARGET_ALIASES[alias] === sketch.id);
          return { ...sketch, aliases, tags: profile.id === sketch.id ? profile.tags : [],
            advice: profile.id === sketch.id ? profile.strategy : null };
        });
        return sendJson(res, { ok: true, sketches, metadata: catalog.dataMetadata, revisions, previousNames,
          changes: id === "current" ? [] : diffCatalogs(catalog, readGameBundle(base)) });
      }
      if (url.pathname === "/api/targets") {
        const { sketches, dataMetadata } = readGameBundle(url.searchParams.get("edition") === "web" ? legacyDataPath : dataPath);
        return sendJson(res, {
          ok: true,
          bundle: summarizeGameBundle({ sketches, dataMetadata }),
          targets: createTargetOptions({ sketches }),
          modelVersion: ANALYSIS_MODEL_VERSION,
          assumedWinLimit: limits.assumedWins,
          routeStepLimit: limits.routeSteps,
        });
      }
      if (["/api/analyze", "/api/what-if", "/api/long-farm", "/api/meditation", "/api/first-win", "/api/farm-progress"].includes(url.pathname) && req.method === "POST") {
        const body = await readJsonBody(req, limits.jsonBytes);
        const { maxSeconds = 300 } = body;
        validateFightSettings(body, { minSeconds: 5, step: 5 });
        validateRequestIdentity(body);
        validateIdList(body.hiddenSketchIds, "hiddenSketchIds");
        if (url.pathname === "/api/analyze") validateAnalysisSettings(body, limits);
        let save;
        let slotName;
        if (body.saveSource === "steam") {
          if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to read a Steam slot." }, 403);
          const file = findActiveSteamSave(steamSaveDir);
          if (!file) return sendJson(res, { ok: false, error: "No Steam save slot found. Choose a save file or paste an export." }, 404);
          save = readSaveFile(file);
          slotName = path.basename(file);
        }
        if (!body.targetId) {
          return sendJson(res, { ok: false, error: "Missing targetId" }, 400);
        }
        save ??= decodeRequestSave(body.saveText);
        const slotChanged = Boolean(slotName && body.scenarioSlot && slotName !== body.scenarioSlot);
        const runKey = slotName && steamRunKey(save.state);
        const runChanged = Boolean(slotName && !slotChanged && body.scenarioRunKey && body.scenarioRunKey !== runKey);
        const resetScenario = slotChanged || runChanged;
        const source = { slotName, runKey, ...(slotChanged && { slotChanged }), ...(runChanged && { runChanged }) };
        const signal = analysisSignal(res);
        const catalogPath = isSteamSave(save) ? dataPath : legacyDataPath;
        if (url.pathname !== "/api/analyze" && resetScenario) {
          return sendJson(res, { ok: false, error: "The active Steam run changed. Reload the active slot to plan this board." }, 409);
        }
        if (url.pathname === "/api/what-if") {
          validateTrials(body.trials ?? 100, 512);
          const comparison = await analysisRunner.runWhatIf(catalogPath, { ...body, save, maxSeconds, trials: body.trials ?? 100 }, signal);
          return sendJson(res, { ok: true, comparison });
        }
        if (url.pathname === "/api/meditation") {
          const plan = await analysisRunner.runMeditation(catalogPath, {
            save, targetId: body.targetId, hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "meditation", maxSeconds,
          }, signal);
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/first-win") {
          if (!Number.isInteger(body.sessionSeconds) || body.sessionSeconds < 60 || body.sessionSeconds > 86400) {
            return sendJson(res, { ok: false, error: "Choose a session between 1 and 1,440 minutes." }, 400);
          }
          if (body.helperIds !== undefined && (!Array.isArray(body.helperIds) || body.helperId != null)) {
            throw requestError("Choose one helper or a shortlist of up to three.");
          }
          validateIdList(body.helperIds, "helperIds", 3);
          const plan = await analysisRunner.runFirstWin(catalogPath, { save, targetId: body.targetId, helperId: body.helperId, helperIds: body.helperIds,
            hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "session", sessionSeconds: body.sessionSeconds, maxSeconds }, signal);
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/farm-progress") {
          validateTrials(body.trials, 512);
          if (!slotName || !body.scenarioSlot || !body.scenarioRunKey) {
            return sendJson(res, { ok: false, error: "Tracking requires the original Steam slot, board and forecast settings." }, 400);
          }
          const progress = await analysisRunner.runFarmProgress(catalogPath, { save, targetId: body.targetId, trials: body.trials,
            maxSeconds, hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "long-farm", forecastKey: body.forecastKey }, signal);
          return sendJson(res, { ok: true, progress });
        }
        if (url.pathname === "/api/long-farm") {
          const { targetWinRate = 0.5, waitSeconds = 3600 } = body;
          if (!Number.isFinite(targetWinRate) || targetWinRate <= 0 || targetWinRate > 1
              || !Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 86400) {
            return sendJson(res, { ok: false, error: "Invalid win goal or generator time." }, 400);
          }
          const plan = await analysisRunner.runLongFarm(dataPath, {
            save, targetId: body.targetId, hiddenSketchIds: body.hiddenSketchIds, boosterId: body.boosterId,
            seed: body.seed ?? "long-farm", targetWinRate, waitSeconds, maxSeconds,
          }, signal);
          return sendJson(res, { ok: true, plan, redrawCount: save.state.redrawCount ?? null, slotName, runKey,
            ...(slotName && { saveHash: serializeSave(save).saveHash }),
            targetCredits: toNumber(save.state.sketchVictories?.[body.targetId]) });
        }
        const streaming = req.headers.accept === "application/x-ndjson";
        const streamBoard = streaming && body.streamBoard === true;
        let queueWaitMs;
        function sendProgress(record) {
          if (res.destroyed) return;
          if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
          res.write(JSON.stringify({ ...record, ...source, queueWaitMs }) + "\n");
        }
        const hiddenSketchIds = resetScenario ? [] : body.hiddenSketchIds;
        const onPrimary = streaming ? primary => sendProgress({ primary }) : undefined;
        const analysis = await analysisRunner.run(catalogPath, {
          identifyInputs: true,
          expectedSaveHash: body.expectedSaveHash,
          expectedCatalogHash: body.expectedCatalogHash,
          expectedModelVersion: body.expectedModelVersion,
          save,
          targetId: body.targetId,
          assumedVictoryIds: resetScenario ? [] : body.assumedVictoryIds,
          assumedVictories: resetScenario ? {} : body.assumedVictories,
          trials: body.trials ?? "auto",
          maxSeconds,
          seed: body.seed ?? "web-ui",
          referenceTimeMs: body.referenceTimeMs,
          strategyOptions: body.strategyOptions,
          nextMoveGoal: body.nextMoveGoal,
          refineBoard: body.refineBoard === true,
          redrawInSeconds: body.redrawInSeconds, pendingQGoal: body.pendingQGoal || null,
          routeIds: resetScenario ? [] : body.routeIds,
          hiddenSketchIds,
          observedOutcome: body.observedOutcome,
          traceSeconds: body.traceSeconds,
          interactiveDiagnostics: body.interactiveDiagnostics === true,
          profileStages: body.profileStages === true,
        }, false, onPrimary, signal, {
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
        if (res.destroyed) return;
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
        return sendJson(res, { ok: true, fixtureCapture }, 200, companionCorsHeaders(req));
      }

      await serveStatic({ res, publicDir, url });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.end(JSON.stringify({ ok: false, error: error.message ?? String(error) }) + "\n");
      const status = error.status ?? 500;
      const headers = url.pathname.startsWith("/api/companion/") ? companionCorsHeaders(req) : {};
      if (status === 413) headers.connection = "close";
      if (status === 503) headers["retry-after"] = "1";
      return sendJson(res, {
        ok: false,
        error: error.message ?? String(error),
      }, status, headers);
    }
  });
  if (watchSteamFightsOnStart) server.once("listening", () => monitor.start());
  server.once("close", () => monitor.stop());
  server.once("close", () => analysisRunner.close());
  server.once("close", () => forecastRunner.close());
  return server;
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

function isLocalRequest(req) {
  const host = req.headers.host ?? "";
  const loopback = ["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  return loopback && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) &&
    (!req.headers.origin || req.headers.origin === `http://${host}`);
}

function insideDirectory(root, file) {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function serveStatic({ res, publicDir, url }) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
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
    res.writeHead(200, { "content-type": mimeType(file) }).end(contents);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return res.writeHead(404).end("Not found");
    throw error;
  }
}

function companionCorsHeaders(req) {
  const origin = req.headers.origin;
  if (!COMPANION_ALLOWED_ORIGINS.has(origin)) return {};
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

function analysisSignal(res) {
  const controller = new AbortController();
  if (res.destroyed) controller.abort();
  else res.once("close", () => { if (!res.writableFinished) controller.abort(); });
  return controller.signal;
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
