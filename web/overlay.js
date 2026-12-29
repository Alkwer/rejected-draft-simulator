// @ts-check
import { universeChecklist } from "./artist-text.js";
import { describeNextMove } from "./next-move.js";
import { loadSketchArt, sketchArt } from "./sketch-art.js";
import { followStatus, listenToSlot } from "./slot-follow.js";

const RETRY_MS = 4000;
const element = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
/** Sets text only when it differs, so screen readers do not repeat it. @param {string} id @param {string} text */
const write = (id, text) => { if (element(id).textContent !== text) element(id).textContent = text; };

/** @type {{ slotName: string, savedAt: number } | null} */
let shown = null;
/** @type {AbortController | null} */
let connection = null;
/** @type {number | undefined} */
let retry;

/** @param {string} text @param {boolean} [problem] */
function say(text, problem = false) {
  write("status", text);
  element("status").toggleAttribute("data-problem", problem);
}

/** @param {any} data */
function show({ analysis, slotName, savedAt }) {
  shown = { slotName, savedAt };
  element("intro").hidden = true;
  const move = describeNextMove(analysis);
  element("move").hidden = !move;
  if (move) {
    write("title", move.title);
    element("title").dataset.tone = move.tone;
    write("batch", move.batch);
    write("reasoning", move.reasoning);
    element("art").replaceChildren(...(move.subject?.id ? [sketchArt(move.subject, { eager: true })] : []));
    element("stats").replaceChildren(...move.stats.map(([label, value]) => {
      const pair = document.createElement("div");
      pair.append(Object.assign(document.createElement("dt"), { textContent: label }), Object.assign(document.createElement("dd"), { textContent: value }));
      return pair;
    }));
  }
  element("goal").hidden = analysis.nextMoveGoal !== "target" && Boolean(move);
  write("goal", move ? `Goal: beat ${analysis.target.name}` : "No move for this board. Open the dashboard for details.");
  const universe = universeChecklist(analysis.universe);
  element("universe").hidden = !universe;
  write("universe", universe ? `${universe.title}: ${universe.hint}` : "");
}

/** @param {any} message */
function receive(message) {
  if (message.state === "result") {
    show(message.data);
    message = { state: "current" };
  }
  if (message.state === "current" && shown) {
    const time = new Date(shown.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return say(`Slot ${/\d+/.exec(shown.slotName)?.[0] ?? shown.slotName} · saved at ${time}`);
  }
  say(message.state === "updating" && !shown ? "Calculating the next move…" : followStatus(message), ["waiting", "failed"].includes(message.state));
}

async function connect() {
  window.clearTimeout(retry);
  connection?.abort();
  connection = null;
  if (document.hidden) return;
  const mine = connection = new AbortController();
  try {
    // Without settings the server uses those of the dashboard that followed the slot last.
    await listenToSlot({}, mine.signal, message => { if (connection === mine) receive(message); });
    if (connection === mine) say("The simulator stopped. Waiting for it to start again.", true);
  } catch (error) {
    // A failed connection reports a TypeError with a different text in every browser.
    if (connection === mine) say(error instanceof Error && !(error instanceof TypeError) ? error.message : "The simulator is not running. Start it to continue.", true);
  }
  if (connection === mine) retry = window.setTimeout(connect, RETRY_MS);
}

document.addEventListener("visibilitychange", connect);
await loadSketchArt();
void connect();
