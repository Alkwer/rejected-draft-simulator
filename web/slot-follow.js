// @ts-check
// Shows each new analysis of the followed Steam slot, without taking over what the player is doing.
// The server watches the save. This page listens only while it can show the result.
import { readJsonResponse } from "./http-json.js";

const TICK_MS = 1000;
const RETRY_MS = 4000;
const PREF = "rd-sim-follow-slot";

/**
 * Why a new save has to wait, or null when the analysis can run.
 * @param {{ busy: boolean, planning: boolean, scenario: boolean, otherView: boolean, editing: boolean }} now
 */
export function followPause({ busy, planning, scenario, otherView, editing }) {
  if (scenario) return "Paused while assumed victories or a route are set.";
  if (otherView) return "Paused while another view is open.";
  if (busy || planning) return "Waiting for the current calculation.";
  if (editing) return "Waiting until you leave the field.";
  return null;
}

/** What the switch says about a message from the server. @param {any} message @returns {string} */
export function followStatus(message) {
  if (message.state === "current") return "Up to date with the last save.";
  if (message.state === "updating") return "Updating…";
  if (message.state === "failed") return "The last save could not be analyzed. Waiting for the next one.";
  if (message.state === "superseded") return "Another window follows this slot with its own settings. Turn this off and on to follow it here.";
  return `Waiting for the Steam save. ${message.message ?? ""}`.trim();
}

/** Without settings, the server uses those of the page that followed the slot last. Calls `onMessage` for every line of a followed slot until the server ends it. @param {any} body @param {AbortSignal} signal @param {(message: any) => void} onMessage */
export async function listenToSlot(body, signal, onMessage) {
  const response = await fetch("/api/slot-feed", {
    method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.status === 404) throw new Error("Restart the simulator to follow the slot.");
  if (!response.ok) await readJsonResponse(response, "Could not follow the slot.");
  if (!response.body) throw new Error("Could not follow the slot.");
  let buffer = "";
  const parseLine = (/** @type {string} */ line) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error("Could not read update from the simulator.");
    }
  };
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      const trailing = buffer.trim();
      if (trailing) onMessage(parseLine(trailing));
      return;
    }
    const lines = (buffer + value).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) onMessage(parseLine(trimmed));
    }
  }
}

/**
 * @param {{ storage: Pick<Storage, "getItem" | "setItem">, loaded: () => { slotName: string | null, savedAt: number | null },
 *   situation: () => Parameters<typeof followPause>[0], settings: () => Record<string, any> | null,
 *   show: (data: Record<string, any>) => Promise<unknown> }} options
 */
export function initSlotFollow({ storage, loaded, situation, settings, show }) {
  const panel = /** @type {HTMLElement} */ (document.querySelector("#slotFollow"));
  const toggle = /** @type {HTMLInputElement} */ (document.querySelector("#slotFollowEnabled"));
  const status = /** @type {HTMLElement} */ (document.querySelector("#slotFollowStatus"));
  /** @type {string | null} */
  let savedPref = null;
  try { savedPref = storage.getItem(PREF); } catch { /* Storage can be unavailable. */ }
  toggle.checked = savedPref === "on";
  /** @type {number | undefined} */
  let timer;
  /** @type {{ key: string, controller: AbortController } | null} */
  let connection = null;
  /** Settings another window took over. @type {string | null} */
  let yielded = null;
  let retryAt = 0;
  let showing = false;
  /** Latest result received while a previous `show()` is still running. @type {{ data: Record<string, any>, key: string } | null} */
  let pendingResult = null;

  const say = (/** @type {string} */ text) => { if (status.textContent !== text) status.textContent = text; };
  const active = () => toggle.checked && loaded().slotName != null;

  function disconnect() {
    connection?.controller.abort();
    connection = null;
  }

  function presentResult(/** @type {Record<string, any>} */ data, /** @type {string} */ key) {
    showing = true;
    void Promise.resolve().then(() => show(data)).then(
      done => { if (yielded !== key) say(followStatus({ state: done ? "current" : "failed" })); },
      error => {
        if (yielded !== key) {
          say(error instanceof Error && error.message ? error.message : followStatus({ state: "failed" }));
        }
      },
    ).finally(() => {
      showing = false;
      const next = pendingResult;
      pendingResult = null;
      if (!next || !active() || yielded === next.key) return;
      if (followPause(situation()) || JSON.stringify(settings()) !== next.key) {
        disconnect();
        return;
      }
      presentResult(next.data, next.key);
    });
  }

  async function connect(/** @type {Record<string, any>} */ wanted, /** @type {string} */ key) {
    const mine = connection = { key, controller: new AbortController() };
    const { slotName, savedAt } = loaded();
    let ended = false;
    try {
      await listenToSlot({ settings: wanted, seen: savedAt == null ? null : { slotName, savedAt } }, mine.controller.signal, message => {
        if (connection !== mine) return;
        if (message.state !== "result") {
          if (message.state === "superseded") { yielded = key; ended = true; }
          return say(followStatus(message));
        }
        // The page changed after it asked. Listening again brings this analysis back when it still fits.
        if (followPause(situation()) || JSON.stringify(settings()) !== key) { disconnect(); return; }
        if (showing) {
          pendingResult = { data: message.data, key };
          return;
        }
        presentResult(message.data, key);
      });
    } catch (error) {
      // A failed connection reports a TypeError with a different text in every browser.
      if (connection === mine) say(error instanceof Error && !(error instanceof TypeError) ? error.message : "Waiting for the simulator to respond.");
    }
    if (connection !== mine) return;
    connection = null;
    if (!ended) retryAt = performance.now() + RETRY_MS;
  }

  function tick() {
    window.clearTimeout(timer);
    if (!active()) return disconnect();
    timer = window.setTimeout(tick, TICK_MS);
    if (showing) return;
    if (document.hidden) return disconnect();
    const now = situation();
    const pause = followPause(now);
    if (pause) {
      disconnect();
      // A short calculation is already announced beside its own controls.
      if (now.scenario || now.otherView || now.editing) say(pause);
      return;
    }
    const wanted = settings();
    if (!wanted) {
      disconnect();
      return say("Paused until the highlighted setting is fixed.");
    }
    const key = JSON.stringify(wanted);
    if (connection?.key === key || yielded === key || performance.now() < retryAt) return;
    disconnect();
    void connect(wanted, key);
  }

  toggle.addEventListener("change", () => {
    try { storage.setItem(PREF, toggle.checked ? "on" : "off"); } catch { /* Storage can be unavailable or full. */ }
    if (!toggle.checked) pendingResult = null;
    yielded = null;
    retryAt = 0;
    say("");
    tick();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) yielded = null;
    tick();
  });
  document.querySelector("#openOverlay")?.addEventListener("click", event => {
    // A blocked window falls back to the link, which opens a tab.
    if (window.open("/overlay", "rd-overlay", "popup,width=380,height=360")) event.preventDefault();
  });
  return {
    /** Call when another save is loaded or the slot is left. */
    update() {
      const wasHidden = panel.hidden;
      panel.hidden = loaded().slotName == null;
      if (panel.hidden || wasHidden) say("");
      tick();
    },
  };
}
