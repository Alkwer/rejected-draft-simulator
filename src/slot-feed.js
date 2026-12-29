// @ts-check
// Follows the active Steam slot for every open dashboard and analyzes each new save once.

const POLL_MS = 2000;
/** Steam can save every few seconds. A slower pace keeps the numbers readable and leaves the processor to the game. */
const GAP_MS = 15_000;

/** @typedef {{ slotName: string, savedAt: number }} SavePoint */
/** @typedef {{ state: "current" | "updating" | "failed" | "superseded" } | { state: "waiting", message: string } | { state: "result", data: SavePoint & Record<string, any> }} FeedMessage */
/** @typedef {{ passive: boolean, seen: SavePoint | null, said: string, send: (message: FeedMessage) => void, end: () => void }} Subscriber */

/** @param {SavePoint} save @param {SavePoint | null | undefined} seen */
const isNewer = (save, seen) => !seen || save.slotName !== seen.slotName || save.savedAt > seen.savedAt;

/**
 * The analysis time differs with every request and does not make the settings different.
 * An automatic target is chosen again for every board, so the previous choice does not either.
 * @param {Record<string, any>} settings
 */
const keyOf = ({ referenceTimeMs, targetId, ...settings }) => JSON.stringify(settings.autoTarget ? settings : { targetId, ...settings });

/**
 * Nothing runs without a subscriber, so a closed or hidden dashboard costs nothing. All subscribers share one analysis.
 * The latest settings win: a dashboard that asks for other ones takes over from those before it.
 * The overlay has no settings of its own and shows the results for whichever apply.
 * @param {{ latest: () => SavePoint | null, read: () => (SavePoint & { save: Record<string, any> }) | null,
 *   analyze: (settings: Record<string, any>, save: SavePoint & { save: Record<string, any> }, options: { signal: AbortSignal }) => Promise<SavePoint & Record<string, any>>,
 *   defaults?: Record<string, any>, onSettings?: (settings: Record<string, any>) => void, onError?: (error: Error) => void, pollMs?: number, gapMs?: number }} options
 */
export function createSlotFeed({ latest, read, analyze, defaults = {}, onSettings, onError, pollMs = POLL_MS, gapMs = GAP_MS }) {
  /** @type {Set<Subscriber>} */
  const subscribers = new Set();
  /** @type {Record<string, any>} */
  let settings = defaults;
  let key = keyOf(settings);
  /** @type {(SavePoint & Record<string, any>) | null} */
  let last = null;
  /** The save whose analysis failed. It is not tried again with the same settings. @type {SavePoint | null} */
  let failed = null;
  /** @type {AbortController | null} */
  let running = null;
  let finishedAt = -Infinity;
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  let closed = false;

  /** @param {Subscriber} subscriber @param {FeedMessage} message */
  function tell(subscriber, message) {
    const text = message.state === "result" ? "" : JSON.stringify(message);
    if (text && text === subscriber.said) return;
    subscriber.said = text;
    subscriber.send(message);
  }
  const tellAll = (/** @type {FeedMessage} */ message) => { for (const subscriber of [...subscribers]) tell(subscriber, message); };
  const problem = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));

  function deliver() {
    if (!last) return;
    for (const subscriber of [...subscribers]) {
      if (!isNewer(last, subscriber.seen)) continue;
      subscriber.seen = { slotName: last.slotName, savedAt: last.savedAt };
      tell(subscriber, { state: "result", data: last });
    }
  }

  function stop() {
    running?.abort();
    running = null;
  }

  /** Forgets the results, so the current save is analyzed again. */
  function forget() {
    stop();
    last = failed = null;
    finishedAt = -Infinity;
  }

  /** Takes over with other settings. Pages that asked for the previous ones are told and let go. @param {Record<string, any>} wanted */
  function lead(wanted) {
    if (keyOf(wanted) === key) return;
    for (const subscriber of [...subscribers]) {
      if (subscriber.passive) {
        subscriber.seen = null;
        continue;
      }
      subscribers.delete(subscriber);
      tell(subscriber, { state: "superseded" });
      subscriber.end();
    }
    forget();
    settings = wanted;
    key = keyOf(settings);
    onSettings?.(settings);
  }

  async function run() {
    const controller = running = new AbortController();
    /** @type {SavePoint | null} */
    let save = null;
    try {
      let snapshot;
      try {
        snapshot = read();
      } catch (error) {
        // Steam may still be writing the file.
        return tellAll({ state: "waiting", message: problem(error) });
      }
      if (!snapshot) return tellAll({ state: "waiting", message: "No active Steam save found." });
      save = { slotName: snapshot.slotName, savedAt: snapshot.savedAt };
      tellAll({ state: "updating" });
      const data = await analyze(settings, snapshot, { signal: controller.signal });
      if (controller.signal.aborted) return;
      last = data;
      if (data.slotChanged || data.runChanged) {
        // The next save belongs to this run too, and the page that shows it asks with these settings from now on.
        settings = { ...settings, assumedVictories: {}, routeIds: [], hiddenSketchIds: [], scenarioSlot: data.slotName, scenarioRunKey: data.runKey };
        key = keyOf(settings);
        onSettings?.(settings);
      }
      finishedAt = performance.now();
      deliver();
    } catch (error) {
      if (controller.signal.aborted) return;
      // A full queue empties on its own.
      if (/** @type {any} */ (error)?.status === 503) return tellAll({ state: "waiting", message: problem(error) });
      failed = save;
      finishedAt = performance.now();
      tellAll({ state: "failed" });
      onError?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      if (running === controller) running = null;
    }
  }

  function check() {
    clearTimeout(timer);
    if (closed || !subscribers.size) return;
    timer = setTimeout(check, pollMs);
    timer.unref();
    if (running) return;
    try {
      const save = latest();
      if (!save) return tellAll({ state: "waiting", message: "No active Steam save found." });
      if (last && !isNewer(save, last)) deliver();
      if (![...subscribers].some(({ seen }) => isNewer(save, seen))) return tellAll({ state: "current" });
      if (failed && !isNewer(save, failed)) return tellAll({ state: "failed" });
      if (performance.now() - finishedAt >= gapMs) void run();
    } catch (error) {
      tellAll({ state: "waiting", message: problem(error) });
    }
  }

  return {
    /**
     * Sends the state of the feed and every new analysis until the returned function is called.
     * `seen` is the save the subscriber already shows.
     * @param {{ settings?: Record<string, any>, seen?: SavePoint | null, send: Subscriber["send"], end: () => void }} request
     */
    subscribe({ settings: wanted, seen = null, send, end }) {
      if (wanted) lead(wanted);
      /** @type {Subscriber} */
      const subscriber = { passive: !wanted, seen, said: "", send, end };
      subscribers.add(subscriber);
      if (running) tell(subscriber, { state: "updating" });
      else check();
      return () => {
        if (!subscribers.delete(subscriber) || subscribers.size) return;
        clearTimeout(timer);
        stop();
      };
    },
    /** Changes the settings for every page that has none of its own. @param {(settings: Record<string, any>) => Record<string, any>} edit */
    change(edit) {
      lead(edit(settings));
      check();
    },
    /** The game data changed, so every page needs a new analysis of the same save. */
    refresh() {
      forget();
      for (const subscriber of subscribers) subscriber.seen = null;
      check();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      stop();
      for (const subscriber of subscribers) subscriber.end();
      subscribers.clear();
    },
  };
}
