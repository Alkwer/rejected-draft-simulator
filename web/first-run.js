// @ts-check
/** What a new player sees: the example result on the start screen and the tips beside the first analysis. */
import { sketchArt } from "./sketch-art.js";

const TIPS_PREF = "rd-sim-tips";

/** @param {{ storage: Pick<Storage, "getItem" | "setItem">, openGlossary: () => void, showNow: () => void }} options */
export function initFirstRun({ storage, openGlossary, showNow }) {
  const find = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
  const tips = find("#firstTips");
  const follow = /** @type {HTMLInputElement} */ (find("#slotFollowEnabled"));
  const turnOn = find("#tipsFollow");
  tips.hidden = storage.getItem(TIPS_PREF) === "hidden";

  /** The button repeats the switch in the header, which exists only for a Steam slot. */
  const update = () => { turnOn.hidden = follow.checked || find("#slotFollow").hidden; };
  turnOn.addEventListener("click", () => {
    follow.click();
    follow.focus();
    update();
  });
  follow.addEventListener("change", update);
  find("#tipsGlossary").addEventListener("click", openGlossary);
  find("#tipsHide").addEventListener("click", () => {
    storage.setItem(TIPS_PREF, "hidden");
    tips.hidden = true;
    find("#boardTitle").focus({ preventScroll: true });
  });
  find("#tipsShow").addEventListener("click", () => {
    storage.setItem(TIPS_PREF, "shown");
    tips.hidden = false;
    showNow();
    if (tips.getClientRects().length) {
      find("#firstTipsTitle").focus({ preventScroll: true });
      tips.scrollIntoView({ block: "nearest" });
    }
  });
  update();
  return {
    /** Call when a save is loaded or left. */
    update,
    /** Repaints the example once the installed game's drawings are known. */
    refreshArt() {
      for (const card of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("#startPreview [data-art]"))) {
        card.replaceChildren(sketchArt({ id: card.dataset.art ?? "", name: card.dataset.name }, { eager: true }));
      }
    },
  };
}
