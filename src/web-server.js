import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createCompanionFightFixture } from "./companion-fight-fixture.js";
import { createBoardRoster, createTargetOptions, summarizeGameBundle } from "./web-core.js";
import { createAnalysisRunner } from "./analysis-worker.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { DEFAULT_DATA_PATH, LEGACY_DATA_PATH, updateGameData } from "./game-data-update.js";
import { readGameBundle } from "./sketch-data.js";
import { decodeSaveText, findActiveSteamSave, isSteamSave, readSaveFile, sketchIds, toNumber } from "./save.js";
import { createSteamFightMonitor, handleSteamFightRequest } from "./steam-fight-log.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

export function createWebServer({
  publicDir = path.join(PROJECT_ROOT, "web"),
  gameUrl,
  dataPath = gameUrl ? LEGACY_DATA_PATH : DEFAULT_DATA_PATH,
  legacyDataPath = dataPath === DEFAULT_DATA_PATH ? LEGACY_DATA_PATH : dataPath,
  steamSaveDir,
  steamDir,
  fightLogDir = path.join(PROJECT_ROOT, ".local", "steam-fights"),
  watchSteamFightsOnStart = false,
  updateDataOnImport = true,
  updateGameDataImpl = updateGameData,
} = {}) {
  const monitor = createSteamFightMonitor({ root: fightLogDir, steamSaveDir });
  const analysisRunner = createAnalysisRunner();
  const forecastRunner = createAnalysisRunner();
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
        return sendJson(res, { ok: true });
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
        const body = ["POST", "PUT"].includes(req.method) ? await readJsonBody(req) : {};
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
      if (url.pathname === "/api/import-bundle" && req.method === "POST") {
        if (!isLocalRequest(req)) return sendJson(res, { ok: false, error: "Open the simulator on localhost to refresh the catalog." }, 403);
        const update = updateDataOnImport
          ? await updateGameDataImpl({ dataPath, gameUrl, steamDir, offlineFallback: true })
          : { updated: false, offline: false };
        const { sketches, dataMetadata } = readGameBundle(dataPath);
        return sendJson(res, { ok: true, update, bundle: summarizeGameBundle({ sketches, dataMetadata }) });
      }
      if (url.pathname === "/api/targets") {
        const { sketches, dataMetadata } = readGameBundle(url.searchParams.get("edition") === "web" ? legacyDataPath : dataPath);
        return sendJson(res, {
          ok: true,
          bundle: summarizeGameBundle({ sketches, dataMetadata }),
          targets: createTargetOptions({ sketches }),
          modelVersion: ANALYSIS_MODEL_VERSION,
        });
      }
      if (["/api/analyze", "/api/long-farm", "/api/meditation", "/api/first-win", "/api/farm-progress"].includes(url.pathname) && req.method === "POST") {
        const body = await readJsonBody(req);
        const { maxSeconds = 300 } = body;
        if (!Number.isInteger(maxSeconds) || maxSeconds < 5 || maxSeconds > 600 || maxSeconds % 5 !== 0) {
          return sendJson(res, { ok: false, error: "Choose a fight limit from 5 to 600 seconds in steps of 5." }, 400);
        }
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
        if (!save) {
          try {
            save = decodeSaveText(body.saveText);
          } catch (error) {
            return sendJson(res, { ok: false, error: error.message }, 400);
          }
        }
        const slotChanged = Boolean(slotName && body.scenarioSlot && slotName !== body.scenarioSlot);
        const runKey = slotName && steamRunKey(save.state);
        const runChanged = Boolean(slotName && !slotChanged && body.scenarioRunKey && body.scenarioRunKey !== runKey);
        const resetScenario = slotChanged || runChanged;
        const source = { slotName, runKey, ...(slotChanged && { slotChanged }), ...(runChanged && { runChanged }) };
        const controller = new AbortController();
        res.once("close", () => { if (!res.writableFinished) controller.abort(); });
        const catalogPath = isSteamSave(save) ? dataPath : legacyDataPath;
        if (url.pathname !== "/api/analyze" && resetScenario) {
          return sendJson(res, { ok: false, error: "The active Steam run changed. Reload the active slot to plan this board." }, 409);
        }
        if (url.pathname === "/api/meditation") {
          const plan = await analysisRunner.runMeditation(catalogPath, {
            save, targetId: body.targetId, hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "meditation", maxSeconds,
          }, controller.signal);
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/first-win") {
          if (!Number.isInteger(body.sessionSeconds) || body.sessionSeconds < 60 || body.sessionSeconds > 86400) {
            return sendJson(res, { ok: false, error: "Choose a session between 1 and 1,440 minutes." }, 400);
          }
          const plan = await analysisRunner.runFirstWin(catalogPath, { save, targetId: body.targetId, helperId: body.helperId,
            hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "session", sessionSeconds: body.sessionSeconds, maxSeconds }, controller.signal);
          return sendJson(res, { ok: true, plan });
        }
        if (url.pathname === "/api/farm-progress") {
          if (!slotName || !body.scenarioSlot || !body.scenarioRunKey || !Number.isInteger(body.trials) || body.trials < 1 || body.trials > 512) {
            return sendJson(res, { ok: false, error: "Tracking requires the original Steam slot, board and forecast settings." }, 400);
          }
          const progress = await analysisRunner.runFarmProgress(catalogPath, { save, targetId: body.targetId, trials: body.trials,
            maxSeconds, hiddenSketchIds: body.hiddenSketchIds, seed: body.seed ?? "long-farm", forecastKey: body.forecastKey }, controller.signal);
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
          }, controller.signal);
          return sendJson(res, { ok: true, plan, redrawCount: save.state.redrawCount ?? null, slotName, runKey,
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
        // A replay must verify its saved identity before showing any part of a different board.
        if (streamBoard && !body.expectedSaveHash && !body.expectedCatalogHash && !body.expectedModelVersion) {
          const { sketches } = readGameBundle(catalogPath);
          sendProgress({ roster: createBoardRoster({ state: save.state, sketches, hiddenSketchIds }) });
        }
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
          redrawInSeconds: body.redrawInSeconds,
          routeIds: resetScenario ? [] : body.routeIds,
          hiddenSketchIds,
          observedOutcome: body.observedOutcome,
          traceSeconds: body.traceSeconds,
          interactiveDiagnostics: body.interactiveDiagnostics === true,
        }, false, onPrimary, controller.signal, {
          onStart: ms => { queueWaitMs = ms; },
          onBoard: streamBoard ? board => sendProgress({ board }) : undefined,
        });
        const result = { ok: true, analysis, ...source, queueWaitMs };
        if (res.destroyed) return;
        if (res.headersSent) return res.end(JSON.stringify(result) + "\n");
        return sendJson(res, result);
      }
      if (url.pathname === "/api/companion/analyze" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!body.saveText) {
          return sendJson(res, { ok: false, error: "Missing saveText" }, 400, companionCorsHeaders(req));
        }
        const companion = await analysisRunner.run(legacyDataPath, {
          saveText: body.saveText,
          targetId: body.targetId,
          trials: body.trials ?? 100,
          maxSeconds: body.maxSeconds ?? 120,
          seed: body.seed ?? "game-companion",
        }, true);
        return sendJson(res, { ok: true, companion }, 200, companionCorsHeaders(req));
      }
      if (url.pathname === "/api/companion/fight-fixture" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!body.saveText) {
          return sendJson(res, { ok: false, error: "Missing saveText" }, 400, companionCorsHeaders(req));
        }
        let save;
        try {
          save = decodeSaveText(body.saveText);
        } catch (error) {
          return sendJson(res, { ok: false, error: error.message }, 400, companionCorsHeaders(req));
        }
        const { sketches, dataMetadata } = readGameBundle(isSteamSave(save) ? dataPath : legacyDataPath);
        const fixtureCapture = createCompanionFightFixture({
          save,
          sketches,
          dataMetadata,
          targetId: body.targetId,
          observed: body.observed,
          browserSnapshot: body.browserSnapshot,
          seed: body.seed ?? "companion-fixture",
          maxSeconds: body.maxSeconds ?? 300,
          traceSeconds: body.traceSeconds ?? 60,
        });
        return sendJson(res, { ok: true, fixtureCapture }, 200, companionCorsHeaders(req));
      }

      await serveStatic({ res, publicDir, url });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.end(JSON.stringify({ ok: false, error: error.message ?? String(error) }) + "\n");
      return sendJson(res, {
        ok: false,
        error: error.message ?? String(error),
      }, error.status ?? 500, url.pathname.startsWith("/api/companion/") ? companionCorsHeaders(req) : {});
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

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw Object.assign(new Error("Invalid JSON request."), { status: 400 });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Expected a JSON object."), { status: 400 });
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
