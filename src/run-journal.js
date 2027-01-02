// @ts-check
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonFileAtomic } from "./atomic-file.js";
import { planBrushes, planBrushesToSoftcap } from "./brush-plan.js";
import { planClosedGame, planRedrawTiming, DEFAULT_REDRAW_OVERHEAD_SECONDS } from "./redraw-timing.js";
import { amountLog10, presetFightPriorities, presetLoadout } from "./redraw-q-presets.js";
import { findActiveSteamSave, isFullSteamSave, projectionStateFromSave, readSaveFile, sketchIds, toNumber } from "./save.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { redrawCollectedQuintessence } from "./steam-skill-tree.js";
import { Amount } from "./steam-quintessence.js";

const RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];
const POLL_MS = 15_000;
// A shorter run is a rejected board of a redraw search, not a farm.
const MIN_VICTORIES = 10;
// Lifetime Q keeps about 15 digits. A run far below it would be lost in the difference.
const LIFETIME_DIGITS = 12;
// A forecast needs the state right after the redraw. Later saves already include run upgrades.
const FRESH_BOARD_SECONDS = 600;
const TIMING_MS = 5 * 60_000;
const QUIET_MS = 10 * 60_000;
const FORECAST_ATTEMPTS = 3;
const MAX_LABEL = 60;

/** @typedef {{ seconds: number, log10Q: number | null }} ForecastPoint */
/** @typedef {{ redraws: number, seconds: number, since?: { at: number, redraw: number } }} Search */
/** @typedef {NonNullable<ReturnType<typeof observeRun>>} Observation */
/** @typedef {ReturnType<typeof finishRun>} Run */
/** @typedef {{ first: Observation, last: Observation, activeAt: number, forecast: ForecastPoint[] | null, search: Search | null, notified: boolean }} CurrentRun */

const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
// Runs written by an older version can lack their Q. They keep their row without an amount.
const log10Q = value => {
  if (value == null) return null;
  const log = amountLog10(value);
  return Number.isFinite(log) ? log : null;
};

function loadoutSummary(loadout, minimums) {
  const count = value => (Array.isArray(value) ? value.length : value && typeof value === "object"
    ? Object.values(value).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0) : 0);
  const parts = [["guaranteedSketchSelections", "guaranteed"], ["banishedSketchSelections", "banished"],
    ["autoBoosterSketches", "boosted"], ["autoEraserSketches", "erased"]]
    .map(([field, label]) => [count(loadout[field]), label]).filter(([n]) => n).map(([n, label]) => `${n} ${label}`);
  return `${RARITIES.slice(1).map(rarity => minimums[rarity] ?? 0).join("/")}${parts.length ? ` · ${parts.join(", ")}` : ""}`;
}

/**
 * Attaches optional Steam shop/skill catalogs to a projected state without mutating the input.
 * @param {Record<string, any>} state
 * @param {{ shopUpgrades?: Record<string, any> | null, skillTree?: Record<string, any> | null }} [catalogs]
 */
function withSteamCatalogs(state, { shopUpgrades = null, skillTree = null } = {}) {
  if (!shopUpgrades && !skillTree) return state;
  /** @type {any} */
  const next = { ...state };
  if (shopUpgrades) next[STEAM_SHOP_CATALOG] = shopUpgrades;
  if (skillTree) next[STEAM_SKILL_CATALOG] = skillTree;
  return next;
}

/**
 * The journal's view of one save, or null when it is not a complete Steam run.
 * @param {Record<string, any>} save
 * @param {Record<string, any>} [sketches]
 * @param {{ shopUpgrades?: Record<string, any> | null, skillTree?: Record<string, any> | null }} [catalogs]
 */
export function observeRun(save, sketches = {}, catalogs = {}) {
  const state = save?.state;
  if (!isFullSteamSave(save) || !Number.isSafeInteger(state.redrawCount) || !Number.isSafeInteger(state.lastRedrawTime)
    || !Number.isSafeInteger(save.meta?.savedAt)) return null;
  const minimums = Object.fromEntries(RARITIES.map(rarity => [rarity, toNumber(state.targetedRedrawMins?.[rarity])]));
  const loadout = presetLoadout(state);
  const priorities = presetFightPriorities(state.sketchPriorities ?? {}, sketches);
  const payoutState = withSteamCatalogs(projectionStateFromSave(save), catalogs);
  return {
    scope: JSON.stringify([save.meta.slot ?? null, state.multiverse?.currentUniverseId ?? null, state.multiverse?.currentUniverseStartedAt ?? null]),
    slot: save.meta.slot ?? null, redraw: state.redrawCount, startedAt: state.lastRedrawTime, savedAt: save.meta.savedAt,
    gameVersion: save.meta.gameVersion ?? null,
    pendingQ: String(state.pendingQuintessence ?? "0"), payoutQ: redrawCollectedQuintessence(payoutState).collectedQuintessence.toString(), lifetimeQ: String(state.totalQuintessenceGained ?? "0"),
    victories: toNumber(state.redrawVictories), maxed: toNumber(state.maxedSketchesThisRedraw),
    board: Object.fromEntries(RARITIES.map(rarity => [rarity, toNumber(state.runTotalSketchCountsByRarity?.[rarity])])),
    loadout: createHash("sha256").update(JSON.stringify([loadout, minimums, priorities])).digest("hex").slice(0, 16),
    setup: loadoutSummary(loadout, minimums),
  };
}

const isFarm = observation => observation.victories >= MIN_VICTORIES && log10Q(observation.pendingQ) != null;

/**
 * The finished run, given its first and last read and the first read of a later board.
 * @param {{ first: Observation, last: Observation, forecast?: ForecastPoint[] | null, search?: Search | null }} current
 * @param {Observation} next
 */
export function finishRun({ first, last, forecast = null, search = null }, next) {
  const consecutive = next.redraw === last.redraw + 1;
  const endedAt = consecutive ? Math.max(next.startedAt, last.savedAt) : last.savedAt;
  // Skipped redraws pay into the same lifetime total, so only the very next one proves the amount.
  const gained = Amount.from(next.lifetimeQ).minus(Amount.from(last.lifetimeQ));
  const exact = consecutive && gained.m > 0 && Amount.from(next.lifetimeQ).e - gained.e < LIFETIME_DIGITS;
  const quintessence = exact ? gained.toString() : last.payoutQ ?? last.pendingQ;
  const { scope, slot, redraw, startedAt, gameVersion, board } = last;
  return { scope, slot, redraw, startedAt, endedAt, seconds: Math.max(1, (endedAt - startedAt) / 1000), quintessence, exact,
    victories: last.victories, maxed: last.maxed, board, gameVersion, loadout: first.loadout, setup: first.setup,
    search: search && { redraws: search.redraws, seconds: search.seconds }, forecast };
}

/**
 * Forecast Q at a run's real length, interpolated on log scales, as log10.
 * @param {ForecastPoint[] | null} forecast
 * @param {number} seconds
 * @returns {number | null}
 */
export function forecastAt(forecast, seconds) {
  const points = (forecast ?? []).flatMap(({ seconds: at, log10Q: value }) => (at > 0 && value != null && Number.isFinite(value) ? [{ seconds: at, log10Q: value }] : []));
  const after = points.findIndex(point => point.seconds >= seconds);
  // Outside the simulated horizons there is nothing to compare with.
  if (after < 0 || (after === 0 && points[0].seconds !== seconds)) return null;
  if (points[after].seconds === seconds) return points[after].log10Q;
  const [a, b] = [points[after - 1], points[after]];
  return a.log10Q + (b.log10Q - a.log10Q) * Math.log(seconds / a.seconds) / Math.log(b.seconds / a.seconds);
}

/**
 * Per-run rates and one row per loadout, best median Q per hour first.
 * @param {Run[]} records
 * @param {Record<string, string>} [labels]
 */
export function summarizeRuns(records, labels = {}) {
  const unique = new Map(records.map(run => [`${run.scope}/${run.redraw}/${run.startedAt}`, run]));
  const runs = [...unique.values()].sort((a, b) => b.startedAt - a.startedAt).map(({ forecast, ...run }) => {
    const logQ = log10Q(run.quintessence);
    const predicted = forecastAt(forecast, run.seconds);
    return { ...run, label: labels[run.loadout] ?? "", log10Q: logQ,
      log10PerHour: logQ == null ? null : logQ - Math.log10((run.seconds + (run.search?.seconds ?? 0)) / 3600),
      log10Forecast: predicted, log10ForecastRatio: predicted == null || logQ == null ? null : logQ - predicted };
  });
  const groups = Map.groupBy(runs, run => run.loadout);
  const loadouts = [...groups].map(([loadout, items]) => ({
    loadout, label: labels[loadout] ?? "", setup: items[0].setup, runs: items.length, lastRunAt: items[0].endedAt,
    medianLog10Q: median(items.map(run => run.log10Q)), medianLog10PerHour: median(items.map(run => run.log10PerHour)),
    medianSeconds: median(items.map(run => run.seconds)), medianLog10ForecastRatio: median(items.map(run => run.log10ForecastRatio)),
  })).sort((a, b) => (b.medianLog10PerHour ?? -Infinity) - (a.medianLog10PerHour ?? -Infinity));
  return { runs, loadouts, medianSearchSeconds: median(runs.map(run => run.search?.seconds)) };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidCurrentRun(value) {
  return isPlainObject(value) && isPlainObject(value.first) && isPlainObject(value.last);
}

/** @param {string} file @param {any} fallback @param {((value: any) => boolean) | null} [validate] */
function readJson(file, fallback, validate = null) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed == null) return fallback;
    if (validate && !validate(parsed)) return fallback;
    return parsed;
  } catch (/** @type {any} */ error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

function cleanupOrphanTempFiles(dir) {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".tmp")) {
        try { fs.rmSync(path.join(dir, entry.name), { force: true }); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore missing or unreadable directory */ }
}

export function writeJsonFile(file, value) {
  writeJsonFileAtomic(file, value);
}

/**
 * Records finished runs of the active slot while the simulator is open. It only reads the
 * game's save. `forecast(save)` may return the predicted Q at several run lengths.
 * `onEvent` returns or resolves to false when an alert was not delivered, so it is sent again later.
 * @param {{ root: string, steamSaveDir?: string, getSketches?: () => Record<string, any>,
 *   getShopUpgrades?: () => Record<string, any> | null, getSkillTree?: () => Record<string, any> | null,
 *   forecast?: ((save: Record<string, any>, options: { signal: AbortSignal }) => Promise<ForecastPoint[]>) | null,
 *   planTiming?: ((state: Record<string, any>, options: Record<string, any>, control: { signal: AbortSignal }) => Promise<ReturnType<typeof planRedrawTiming>>) | null,
 *   redrawAlerts?: () => boolean, onEvent?: (event: Record<string, any>) => unknown, onError?: (error: any) => void, now?: () => number,
 *   readSave?: () => Record<string, any> | null, changed?: () => boolean }} options
 */
export function createRunJournal({ root, steamSaveDir, getSketches = () => ({}), getShopUpgrades = () => null, getSkillTree = () => null, forecast = null, planTiming = null, redrawAlerts = () => true, onEvent, onError = () => {},
  now = Date.now, readSave = () => { const file = findActiveSteamSave(steamSaveDir); return file ? readSaveFile(file) : null; },
  changed = saveChangeCheck(steamSaveDir) }) {
  const catalogs = () => ({ shopUpgrades: getShopUpgrades(), skillTree: getSkillTree() });
  const files = { runs: path.join(root, "runs.jsonl"), current: path.join(root, "current.json"), labels: path.join(root, "labels.json") };
  /** @type {CurrentRun | null | undefined} */
  let current;
  /** @type {Record<string, any> | null} */
  let freshSave = null;
  let forecastAttempts = 0;
  /** @type {{ key: string, timing: ReturnType<typeof planRedrawTiming> } | null} */
  let cachedTiming = null;
  /** @type {string | null} */
  let pendingTimingKey = null;
  /** @type {NodeJS.Timeout | null} */
  let timer = null;
  let checkedTimingAt = 0;
  // A changed save stays unread until one read and observe() succeed.
  let unread = false;
  let sendingAlert = false;
  let alertFailed = false;
  let controller = new AbortController();

  /** @returns {Run[]} */
  function records() {
    let text;
    try { text = fs.readFileSync(files.runs, "utf8"); }
    catch (/** @type {any} */ error) { if (error.code === "ENOENT") return []; throw error; }
    // A crash can cut the last line short. It loses that run, not the journal.
    return text.split("\n").flatMap(line => {
      try { const run = JSON.parse(line); return run?.startedAt && run.loadout ? [run] : []; } catch { return []; }
    });
  }
  const labels = () => readJson(files.labels, {}, isPlainObject);
  const readCurrent = () => readJson(files.current, null, isValidCurrentRun);
  const save = () => writeJsonFile(files.current, current);

  function append(run) {
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(files.runs, `\n${JSON.stringify(run)}`);
  }

  function begin(observation, saveFile, search) {
    current = { first: observation, last: observation, activeAt: observation.savedAt, forecast: null, search, notified: false };
    freshSave = observation.savedAt - observation.startedAt <= FRESH_BOARD_SECONDS * 1000 ? saveFile : null;
    forecastAttempts = 0;
  }

  function requestForecast() {
    if (!forecast || !freshSave || !current || current.forecast) return;
    const run = current;
    const source = freshSave;
    freshSave = null;
    forecastAttempts += 1;
    const { signal } = controller;
    // One forecast per kept board. Rejected search boards never reach this point.
    Promise.resolve().then(() => forecast(source, { signal })).then(points => {
      if (signal.aborted || current !== run || !Array.isArray(points)) return;
      run.forecast = points;
      save();
    }).catch(error => {
      if (signal.aborted) return;
      // The next save of this run tries again.
      if (current === run && forecastAttempts < FORECAST_ATTEMPTS) freshSave = source;
      onError(error);
    });
  }

  /**
   * Feed one read of the active save. Returns the run it finished, if any.
   * @param {Record<string, any>} saveFile
   * @returns {Run | null}
   */
  function observe(saveFile) {
    const observation = observeRun(saveFile, getSketches(), catalogs());
    if (!observation) return null;
    if (current === undefined) current = readCurrent();
    const last = current?.last;
    /** @type {Run | null} */
    let finished = null;
    if (current && last && last.scope === observation.scope && last.redraw === observation.redraw && last.startedAt === observation.startedAt) {
      if (observation.savedAt <= last.savedAt) return null;
      if (observation.victories !== last.victories || observation.maxed !== last.maxed) current.activeAt = observation.savedAt;
      current.last = observation;
    } else if (current && last && last.scope === observation.scope && observation.redraw > last.redraw && observation.startedAt > last.startedAt) {
      // The time from the last farm's end to this board's redraw is the search for it.
      const gap = observation.savedAt - last.savedAt > QUIET_MS && observation.redraw !== last.redraw + 1;
      let since;
      if (isFarm(last)) {
        const run = finishRun(current, observation);
        append(run);
        onEvent?.({ type: "run-finished", run });
        since = { at: run.endedAt, redraw: run.redraw };
        finished = run;
      } else since = current.search?.since ?? null;
      const search = since && !gap ? { since, redraws: observation.redraw - since.redraw,
        seconds: Math.max(0, (observation.startedAt - since.at) / 1000) } : null;
      begin(observation, saveFile, search);
    } else {
      // Another slot, a new universe or a restored save. The unfinished run has no known result.
      begin(observation, saveFile, null);
    }
    if (current && isFarm(current.last)) requestForecast();
    save();
    return finished;
  }

  function overhead() {
    return summarizeRuns(records()).medianSearchSeconds ?? DEFAULT_REDRAW_OVERHEAD_SECONDS;
  }

  /**
   * The recorded forecast of the board in this save, for a run in progress or a finished one.
   * @param {Pick<Observation, "scope" | "redraw" | "startedAt">} observation @param {Run[]} finished
   */
  function forecastFor(observation, finished) {
    if (current === undefined) current = readCurrent();
    const same = run => run.scope === observation.scope && run.redraw === observation.redraw && run.startedAt === observation.startedAt;
    return current && same(current.last) ? current.forecast : finished.find(same)?.forecast ?? null;
  }

  /** @param {CurrentRun} run @param {Record<string, any>} event */
  async function sendAlert(run, event) {
    sendingAlert = true;
    let delivered = false;
    try {
      delivered = await onEvent?.(event) !== false;
      if (delivered) {
        run.notified = true;
        if (current === run) save();
      }
    } catch (error) { onError(error); }
    alertFailed = !delivered;
    sendingAlert = false;
  }

  /**
   * @param {string} key
   * @param {Record<string, any>} projection
   * @param {Record<string, any>} options
   * @param {((result: ReturnType<typeof planRedrawTiming>) => void) | null} [onResult]
   */
  function requestTiming(key, projection, options, onResult = null) {
    if (!planTiming || pendingTimingKey === key) return;
    pendingTimingKey = key;
    const { signal } = controller;
    Promise.resolve().then(() => planTiming(projection, options, { signal })).then(result => {
      if (pendingTimingKey === key) pendingTimingKey = null;
      if (signal.aborted || !result) return;
      cachedTiming = { key, timing: result };
      onResult?.(result);
    }).catch(error => {
      if (pendingTimingKey === key) pendingTimingKey = null;
      if (!signal.aborted) onError(error);
    });
  }

  function checkTiming(saveFile) {
    if (!onEvent || !redrawAlerts() || !current || current.notified || sendingAlert || !isFarm(current.last) || now() - checkedTimingAt < TIMING_MS) return;
    // Recent wins mean the run still grows in ways the timing forecast leaves out.
    if (current.last.savedAt - current.activeAt < QUIET_MS) return;
    checkedTimingAt = now();
    const run = current;
    const overheadSeconds = overhead();
    const projection = projectionStateFromSave(saveFile);
    if (planTiming) {
      const key = `${run.last.scope}/${run.last.redraw}/${run.last.savedAt}/${overheadSeconds}/alert`;
      if (cachedTiming?.key === key) {
        if (cachedTiming.timing.status === "now") void sendAlert(run, { type: "redraw-due", number: run.last.redraw, timing: cachedTiming.timing });
        return;
      }
      requestTiming(key, projection, { overheadSeconds }, result => {
        if (current === run && !run.notified && !sendingAlert && result.status === "now") {
          void sendAlert(run, { type: "redraw-due", number: run.last.redraw, timing: result });
        }
      });
      return;
    }
    const timing = planRedrawTiming(withSteamCatalogs(projection, catalogs()), { overheadSeconds });
    if (timing.status !== "now") return;
    void sendAlert(run, { type: "redraw-due", number: run.last.redraw, timing });
  }

  function poll() {
    try {
      // The game may be closed by now, so a failed alert does not wait for another save.
      const retryAlert = alertFailed && now() - checkedTimingAt >= TIMING_MS;
      if (!changed() && !unread && !retryAlert) return;
      unread = true;
      const saveFile = readSave();
      if (saveFile) observe(saveFile);
      unread = false;
      if (retryAlert) alertFailed = false;
      if (saveFile) checkTiming(saveFile);
    } catch (error) { onError(error); }
  }

  return {
    observe, poll,
    start() {
      if (timer) return;
      cleanupOrphanTempFiles(root);
      controller = new AbortController();
      timer = setInterval(poll, POLL_MS);
      timer.unref();
      poll();
    },
    stop() { clearInterval(timer ?? undefined); timer = null; controller.abort(); },
    get watching() { return timer != null; },
    setLabel(loadout, label) {
      const text = String(label ?? "").trim().slice(0, MAX_LABEL);
      const next = labels();
      if (text) next[loadout] = text; else delete next[loadout];
      writeJsonFile(files.labels, next);
    },
    known(loadout) { return typeof loadout === "string" && (records().some(run => run.loadout === loadout) || current?.first.loadout === loadout); },
    /** What the journal knows for the redraw timing of a save. @param {Record<string, any>} saveFile */
    timingContext(saveFile) {
      const observation = observeRun(saveFile, getSketches(), catalogs());
      if (!observation) return null;
      const finished = records();
      return { overheadSeconds: summarizeRuns(finished).medianSearchSeconds ?? DEFAULT_REDRAW_OVERHEAD_SECONDS, boardForecast: forecastFor(observation, finished) };
    },
    /** @param {{ limit?: number, closedHours?: number, brushMinutes?: number, brushSoftcaps?: number }} [options] Brush plans are only made on request. */
    overview({ limit = 50, closedHours, brushMinutes, brushSoftcaps } = {}) {
      const finished = records();
      const summary = summarizeRuns(finished, labels());
      /** @type {ReturnType<typeof planRedrawTiming> | null} */
      let timing = null;
      /** @type {ReturnType<typeof planClosedGame> | null} */
      let closed = null;
      /** @type {ReturnType<typeof planBrushes> | null} */
      let brushPlan = null;
      /** @type {ReturnType<typeof planBrushesToSoftcap> | null} */
      let softcapPlan = null;
      /** @type {Observation | null} */
      let state = null;
      try {
        const saveFile = readSave();
        if (saveFile && isFullSteamSave(saveFile)) {
          const activeCatalogs = catalogs();
          state = observeRun(saveFile, getSketches(), activeCatalogs);
          const rawProjection = projectionStateFromSave(saveFile);
          const projection = withSteamCatalogs(rawProjection, activeCatalogs);
          closed = planClosedGame(projection, { hours: closedHours });
          const overheadSeconds = summary.medianSearchSeconds ?? undefined;
          const boardForecast = state && forecastFor(state, finished);
          const timingKey = state ? `${state.scope}/${state.redraw}/${state.savedAt}/${overheadSeconds ?? DEFAULT_REDRAW_OVERHEAD_SECONDS}/${boardForecast?.length ?? 0}` : null;
          if (planTiming && timingKey && cachedTiming?.key === timingKey) {
            timing = cachedTiming.timing;
          } else {
            timing = planRedrawTiming(projection, { overheadSeconds, boardForecast });
            if (planTiming && timingKey) requestTiming(timingKey, rawProjection, { overheadSeconds, boardForecast });
          }
          if (brushMinutes) brushPlan = planBrushes(projection, { minutes: brushMinutes });
          if (brushSoftcaps) softcapPlan = planBrushesToSoftcap(projection, { softcaps: brushSoftcaps });
        }
      } catch (error) { onError(error); }
      return { watching: timer != null, total: summary.runs.length, ...summary, runs: summary.runs.slice(0, limit), timing, closed, brushPlan, softcapPlan,
        current: state && { redraw: state.redraw, startedAt: state.startedAt, savedAt: state.savedAt, quintessence: state.pendingQ,
          victories: state.victories, maxed: state.maxed, loadout: state.loadout, setup: state.setup, label: labels()[state.loadout] ?? "" } };
    },
  };
}

/** True when the active slot's file changed since the last call that returned true. */
export function saveChangeCheck(steamSaveDir) {
  let seen = "";
  return () => {
    const file = findActiveSteamSave(steamSaveDir);
    if (!file) return false;
    const { mtimeMs, size } = fs.statSync(file);
    const key = `${file}/${mtimeMs}/${size}`;
    if (key === seen) return false;
    seen = key;
    return true;
  };
}

/** The rolled board of a save: sketches still open, already beaten or removed by a first win. */
export function rolledBoard(state) {
  const beaten = Object.keys(state.sketchRunVictories ?? {}).filter(id => state.sketchRunVictories[id] > 0);
  return [...new Set([...sketchIds(state.availableSketches) ?? [], ...beaten, ...sketchIds(state.sketchesRemovedByFirstVictory) ?? []])];
}
