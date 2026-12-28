// @ts-check
import fs from "node:fs";
import path from "node:path";
import { battleSpeedupEnd, orderFights, summarizeCalibration, summarizeFights } from "./fight-journal-model.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { saveChangeCheck } from "./run-journal.js";
import { findActiveSteamSave, isFullSteamSave, readSaveFile } from "./save.js";
import { fightNotificationsEnabled, readFightResults } from "./steam-fight-notifications.js";

// Steam saves about every ten seconds and keeps ten notifications, so a slower check could miss short fights.
const POLL_MS = 5000;
const KEEP_FIGHTS = 20_000;
const TRIM_AT = 25_000;

/** @typedef {import("./fight-journal-model.js").JudgedFight} JudgedFight */
/** @typedef {JudgedFight & { model: string, game: string | null, universe: string | null }} FightRecord */
/** @typedef {Parameters<typeof import("./fight-journal-model.js").judgeFights>[0]} JudgeInput */
/** @typedef {ReturnType<typeof import("./fight-journal-model.js").judgeFights>} JudgeResult */

/**
 * Compares every fight Steam reports in the active slot with a forecast from the saves around it.
 * It only reads the game's save. `judge` runs the simulations, normally on a worker thread.
 * @param {{ root: string, steamSaveDir?: string, getSketches: () => Record<string, any>,
 *   judge: (input: JudgeInput, options: { signal: AbortSignal }) => Promise<JudgeResult> | JudgeResult, model?: string,
 *   onError?: (error: any) => void, readSave?: () => Record<string, any> | null, changed?: () => boolean }} options
 */
export function createFightJournal({ root, steamSaveDir, getSketches, judge, model = String(ANALYSIS_MODEL_VERSION), onError = () => {},
  readSave = () => { const file = findActiveSteamSave(steamSaveDir); return file ? readSaveFile(file) : null; },
  changed = saveChangeCheck(steamSaveDir) }) {
  const file = path.join(root, "fights.jsonl");
  /** @type {FightRecord[] | null} */
  let records = null;
  /** @type {Record<string, any> | null} */
  let before = null;
  let scope = "";
  /** @type {import("./fight-journal-model.js").LastFight | null} */
  let last = null;
  /** @type {JudgeResult["carried"]} */
  let carried = null;
  /** When the latest Battle Speedup seen so far was due to run out. */
  let speedupEnd = 0;
  /** @type {NodeJS.Timeout | null} */
  let timer = null;
  let busy = false;
  // A changed save stays unread until one read succeeds.
  let unread = false;
  let controller = new AbortController();
  /** The page asks every few seconds, while the summaries change only with a new fight or game version.
   * @type {{ key: string, value: ReturnType<typeof summarize> } | null} */
  let summary = null;

  /** @param {FightRecord[]} current */
  function summarize(current) {
    return { ...summarizeFights(current), calibration: summarizeCalibration(current),
      since: current.length ? current.reduce((first, { at }) => Math.min(first, at), Infinity) : null, count: current.length };
  }

  function load() {
    if (records) return records;
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); }
    catch (/** @type {any} */ error) { if (error.code !== "ENOENT") throw error; }
    // A crash can cut the last line short. It loses that fight, not the journal.
    records = text.split("\n").flatMap(line => {
      try { const entry = JSON.parse(line); return entry?.targetId && Number.isFinite(entry.low) && Number.isFinite(entry.high) ? [entry] : []; }
      catch { return []; }
    });
    return records;
  }

  /** @param {FightRecord[]} added */
  function append(added) {
    const all = load();
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(file, `\n${added.map(entry => JSON.stringify(entry)).join("\n")}`);
    all.push(...added);
    if (all.length < TRIM_AT) return;
    const kept = all.slice(-KEEP_FIGHTS);
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, kept.map(entry => JSON.stringify(entry)).join("\n"));
    fs.renameSync(temporary, file);
    records = kept;
  }

  /**
   * Feed one read of the active save. Resolves to the fights it added.
   * @param {Record<string, any>} save @returns {Promise<FightRecord[]>}
   */
  async function observe(save) {
    if (!isFullSteamSave(save) || !Number.isSafeInteger(save.meta?.savedAt)) return [];
    const { state, meta } = save;
    const universe = state.multiverse?.currentUniverseId ?? null;
    const game = meta.gameVersion ?? null;
    const nextScope = JSON.stringify([meta.slot ?? null, universe, state.redrawCount ?? null, state.lastRedrawTime ?? null, game]);
    if (before && nextScope === scope && meta.savedAt <= before.meta.savedAt) return [];
    const previous = nextScope === scope ? before : null;
    const { fights, last: latest } = orderFights(readFightResults(save), previous ? last : null);
    const starts = previous ? carried : null;
    const earlierEnd = speedupEnd;
    speedupEnd = battleSpeedupEnd(save) || speedupEnd;
    before = save;
    scope = nextScope;
    last = latest;
    // Fights older than the first save have no build to forecast them from.
    if (!previous || !fights.length) { if (!previous) carried = null; return []; }
    carried = null;
    const catalog = getSketches();
    const sketches = Object.fromEntries(fights.flatMap(({ targetId }) => (targetId !== null && Object.hasOwn(catalog, targetId) ? [[targetId, catalog[targetId]]] : [])));
    const { signal } = controller;
    const result = await judge({ before: previous, after: save, sketches, fights, carried: starts, speedupEnd: earlierEnd }, { signal });
    if (signal.aborted) return [];
    carried = result.carried;
    const added = result.judged.map(fight => ({ ...fight, model, game, universe }));
    if (added.length) append(added);
    return added;
  }

  async function poll() {
    if (busy) return;
    busy = true;
    const { signal } = controller;
    try {
      if (!changed() && !unread) return;
      unread = true;
      const save = readSave();
      unread = false;
      if (save) await observe(save);
    } catch (error) { if (!signal.aborted) onError(error); }
    finally { busy = false; }
  }

  return {
    observe, poll,
    start() {
      if (timer) return;
      controller = new AbortController();
      timer = setInterval(poll, POLL_MS);
      timer.unref();
      void poll();
    },
    stop() { clearInterval(timer ?? undefined); timer = null; controller.abort(); },
    /** Fights of the current model and the latest game version. Others stay on disk and are only counted. */
    overview() {
      const all = load();
      const game = before?.meta.gameVersion ?? all.at(-1)?.game ?? null;
      const key = JSON.stringify([all.length, all.at(-1)?.at, game]);
      if (summary?.key !== key) summary = { key, value: summarize(all.filter(entry => entry.model === model && entry.game === game)) };
      const { rows, total, calibration, since, count } = summary.value;
      const sketches = getSketches();
      return { watching: timer !== null, notifications: before ? fightNotificationsEnabled(/** @type {any} */ (before)) : null, model, game,
        since, other: all.length - count, total, calibration,
        rows: rows.map(row => ({ ...row, name: sketches[row.targetId]?.name ?? row.targetId })) };
    },
  };
}
