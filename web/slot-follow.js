// @ts-check
// Repeats the analysis after Steam writes a new save, without taking over what the player is doing.

const POLL_MS = 4000;
/** Steam can save every few seconds. A slower pace keeps the numbers readable. */
export const FOLLOW_GAP_MS = 15_000;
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

/**
 * @param {{ storage: Pick<Storage, "getItem" | "setItem">, api: (path: string, options?: object) => Promise<{ slotName: string, savedAt?: number }>,
 *   loaded: () => { slotName: string | null, savedAt: number | null }, situation: () => Parameters<typeof followPause>[0], refresh: () => Promise<unknown> }} options
 */
export function initSlotFollow({ storage, api, loaded, situation, refresh }) {
  const panel = /** @type {HTMLElement} */ (document.querySelector("#slotFollow"));
  const toggle = /** @type {HTMLInputElement} */ (document.querySelector("#slotFollowEnabled"));
  const status = /** @type {HTMLElement} */ (document.querySelector("#slotFollowStatus"));
  toggle.checked = storage.getItem(PREF) === "on";
  /** @type {number | undefined} */
  let timer;
  let generation = 0;
  let lastRefresh = -Infinity;
  /** The save already tried, so a save that cannot be analyzed is not retried every few seconds. */
  let tried = 0;

  const say = (/** @type {string} */ text) => { if (status.textContent !== text) status.textContent = text; };
  const active = () => toggle.checked && loaded().slotName != null;

  async function check() {
    const current = ++generation;
    window.clearTimeout(timer);
    if (!active()) return;
    try {
      if (!document.hidden) {
        const { slotName, savedAt } = await api("/api/steam-board");
        if (current !== generation || !active()) return;
        const seen = loaded();
        const fresh = slotName !== seen.slotName || (savedAt != null && savedAt > (seen.savedAt ?? 0));
        const pause = followPause(situation());
        if (savedAt == null) say("Restart the simulator to follow the slot.");
        else if (pause && (fresh || !pause.startsWith("Waiting"))) say(pause);
        else if (!fresh) say("Up to date with the last save.");
        else if (savedAt !== tried && performance.now() - lastRefresh >= FOLLOW_GAP_MS) {
          tried = savedAt;
          say("Updating…");
          const done = await refresh();
          lastRefresh = performance.now();
          if (current !== generation) return;
          say(done ? "Up to date with the last save." : "The last save could not be analyzed. Waiting for the next one.");
        }
      }
    } catch (error) {
      if (current === generation) say(`Waiting for the Steam save. ${error instanceof Error ? error.message : error}`);
    }
    if (current === generation) timer = window.setTimeout(check, POLL_MS);
  }

  toggle.addEventListener("change", () => {
    storage.setItem(PREF, toggle.checked ? "on" : "off");
    say("");
    void check();
  });
  return {
    /** Call when another save is loaded or the slot is left. */
    update() {
      const wasHidden = panel.hidden;
      panel.hidden = loaded().slotName == null;
      if (panel.hidden || wasHidden) { say(""); void check(); }
    },
  };
}
