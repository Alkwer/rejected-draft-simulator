// @ts-check
import { universeChecklist } from "./artist-text.js";
import { initGameBuild } from "./game-build.js";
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

/** The desktop app shows the goals in its tray menu. @type {{ showGoals: (goals: any) => void, onGoal: (choose: (goal: any) => void) => void } | undefined} */
const desktop = /** @type {any} */ (window).desktop;

/** @param {string} url @param {RequestInit} [options] */
async function api(url, options) {
  const response = await fetch(url, { headers: { "content-type": "application/json" }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The simulator could not do this.");
  return data;
}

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
    const extraEvidence = move.evidence.map(line =>
      move.reasoning.endsWith("Rare wins make the projected advantage uncertain.")
        ? line.replace(/\s*Rare wins make the projected advantage uncertain\.$/, "")
        : line);
    write("reasoning", [move.reasoning, ...extraEvidence, move.assumptions].filter(Boolean).join(" "));
    element("art").replaceChildren(...(move.subject?.id ? [sketchArt(move.subject, { eager: true })] : []));
    element("stats").replaceChildren(...move.stats.map(([label, value]) => {
      const pair = document.createElement("div");
      pair.append(Object.assign(document.createElement("dt"), { textContent: label }), Object.assign(document.createElement("dd"), { textContent: value }));
      return pair;
    }));
  }
  const goal = analysis.nextMoveGoal;
  element("goal").hidden = goal === "board" && Boolean(move);
  write("goal", !move ? "No move for this board. Open the dashboard for details."
    : goal === "target" ? `Goal: beat ${analysis.target.name}` : "");
  desktop?.showGoals({ goal, targetId: analysis.target.id,
    // The target can be off this board and still be the goal.
    targets: [...new Map([...analysis.activeSketches, ...(goal === "target" ? [analysis.target] : [])].map(({ id, name }) => [id, { id, name }])).values()]
      .sort((a, b) => a.name.localeCompare(b.name)) });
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

/** Reads the data of the installed game. The server then analyzes the save again. */
async function refreshGameData() {
  const button = /** @type {HTMLButtonElement} */ (element("gameBuildRefresh"));
  button.disabled = true;
  write("gameBuildMessage", "Reading the installed game…");
  let problem = "";
  try {
    const { update } = await api("/api/import-bundle", { method: "POST" });
    if (update.offline) problem = "The installed game could not be read. Try again when Steam has finished updating.";
    else await loadSketchArt();
  } catch (error) {
    problem = `The data was not refreshed: ${error instanceof Error ? error.message : error}`;
  }
  button.disabled = false;
  await checkGameBuild();
  if (problem) write("gameBuildMessage", problem);
}

const checkGameBuild = initGameBuild({ api, refresh: refreshGameData, checked() {} });
desktop?.onGoal(goal => {
  api("/api/slot-goal", { method: "POST", body: JSON.stringify(goal) })
    .catch(error => say(`The goal was not changed: ${error.message}`, true));
});
document.addEventListener("visibilitychange", connect);
await loadSketchArt();
void connect();
