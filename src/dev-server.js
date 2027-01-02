#!/usr/bin/env node
import path from "node:path";
import { createWebServer, defaultReleaseCheck } from "./web-server.js";
import {
  createConsoleLogger,
  formatDevServerUrl,
  formatStartupSummary,
  lowerProcessPriority,
  maybeOpenBrowser,
  parseDevServerArgs,
} from "./dev-server-runtime.js";
import { forecastThreads } from "./farm-forecast-worker.js";
import { DATA_DIR } from "./data-dir.js";
import { runtimeSteamCatalog } from "./game-data-update.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { findActiveSteamSave } from "./save.js";
import { readOnlyGameBundle } from "./sketch-data.js";
import { installedSteamBuild } from "./steam-catalog.js";

const host = process.env.HOST ?? "127.0.0.1";
const startPort = Number(process.env.PORT ?? 5173);
const options = parseDevServerArgs(process.argv.slice(2));
const logger = createConsoleLogger({ verbose: options.verbose });
const dataPath = runtimeSteamCatalog();
const releaseCheck = defaultReleaseCheck();
const { priority, error: priorityError } = lowerProcessPriority();

listen(startPort);

function logStartupContext() {
  let gameVersion = null;
  let sketchCount = null;
  let metadata = null;
  try {
    const { sketches, dataMetadata } = readOnlyGameBundle(dataPath);
    metadata = dataMetadata;
    gameVersion = dataMetadata?.gameVersion ?? null;
    sketchCount = Object.keys(sketches).length;
  } catch (error) {
    logger.warn(`Could not read catalog ${path.basename(dataPath)}: ${error.message}`);
  }
  try {
    if (installedSteamBuild({ metadata })?.stale) logger.warn("The installed game is a different build than the catalog. Use Refresh Steam data in the dashboard.");
  } catch (error) {
    logger.warn(`Could not check the installed game: ${error.message}`);
  }
  let steamSlot = null;
  try {
    const saveFile = findActiveSteamSave();
    steamSlot = saveFile ? path.basename(saveFile) : null;
  } catch (error) {
    logger.warn(`Could not inspect Steam saves: ${error.message}`);
  }
  logger.info(formatStartupSummary({
    catalogName: path.basename(dataPath),
    gameVersion,
    sketchCount,
    modelVersion: ANALYSIS_MODEL_VERSION,
    steamSlot,
    priority,
    simThreads: forecastThreads(),
    verbose: options.verbose,
  }));
}

function listen(port) {
  const server = createWebServer({ dataPath, watchSteamFightsOnStart: true, watchRunsOnStart: true, releaseCheck, logger,
    slotSettingsPath: path.join(DATA_DIR, "slot-settings.json") });
  server.once("error", (error) => {
    // Windows reserves whole port blocks (EACCES); past the nearby ports, let the OS pick a free one.
    if ((error.code === "EADDRINUSE" || error.code === "EACCES") && port !== 0) {
      server.close();
      listen(port < startPort + 20 && port < 65535 ? port + 1 : 0);
      return;
    }
    logger.error(`Server failed to start on ${host}:${port}: ${error.message}`, error);
    process.exit(1);
  });
  server.listen(port, host, () => {
    const actualPort = server.address().port;
    const url = formatDevServerUrl({ host, port: actualPort });
    console.log(`Rejected Draft Simulator UI: ${url}`);
    if (actualPort !== startPort) {
      logger.warn(`Port ${startPort} was busy; serving on port ${actualPort}.`);
    }
    if (priorityError) logger.warn(`Could not lower process priority: ${priorityError.message}`);
    logStartupContext();
    maybeOpenBrowser(url, options).catch((error) => {
      logger.warn(`Could not open browser automatically: ${error.message}`);
    });

    let shuttingDown = false;
    function shutdown(reason) {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`${reason}; stopping simulator server...`);
      server.close(() => process.exit(0));
      const forceTimer = setTimeout(() => process.exit(0), 3000);
      forceTimer.unref();
    }
    process.once("SIGINT", () => shutdown("Received SIGINT"));
    process.once("SIGTERM", () => shutdown("Received SIGTERM"));
    if (process.env.SIMULATOR_EXIT_ON_STDIN_EOF === "1") {
      process.stdin.resume();
      process.stdin.once("end", () => shutdown("The launcher closed"));
    }
    // The desktop window starts this server and stops it by closing the channel, also when the window itself crashes.
    if (process.send) {
      process.once("disconnect", () => shutdown("The desktop window closed"));
      process.send({ url });
    }
  });
}
