// @ts-check
/** What a new player sees: the example result on the start screen and the tips that point at each part of the page. */
import { isEditableTarget } from "./shortcuts.js";
import { sketchArt } from "./sketch-art.js";

/** Holds "hidden" once the player turned tips off, or the names of the tips already seen. */
const TIPS_PREF = "rd-sim-tips";
/** Below this width a tip sits at the bottom of the screen. Matches the width in styles.css. */
const DOCKED = "(max-width: 720px)";
const GAP = 16;
const RING = 6;

/**
 * Where a card fits beside an anchor, or the bottom right corner when no side has room.
 * @param {{ left: number, top: number, right: number, bottom: number }} anchor
 * @param {{ width: number, height: number }} card
 * @param {{ width: number, height: number }} viewport
 * @param {string[]} sides in order of preference
 */
export function tipPosition(anchor, card, viewport, sides) {
  const maxLeft = viewport.width - card.width - GAP;
  const maxTop = viewport.height - card.height - GAP;
  const within = (/** @type {number} */ value, /** @type {number} */ max) => Math.max(GAP, Math.min(value, max));
  for (const side of sides) {
    const beside = side === "left" || side === "right";
    const left = side === "right" ? anchor.right + GAP : side === "left" ? anchor.left - GAP - card.width : within(anchor.left, maxLeft);
    const top = beside ? within(anchor.top, maxTop) : side === "bottom" ? anchor.bottom + GAP : anchor.top - GAP - card.height;
    if (left >= GAP && left <= maxLeft && top >= GAP && top <= maxTop) return { left, top };
  }
  return { left: Math.max(GAP, maxLeft), top: Math.max(GAP, maxTop) };
}

/** @param {{ storage: Pick<Storage, "getItem" | "setItem">, showNow: () => void }} options */
export function initFirstRun({ storage, showNow }) {
  const find = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
  const layer = find("#tipLayer");
  const ring = find("#tipRing");
  const card = find("#tipCard");
  const count = find("#tipCount");
  const back = find("#tipBack");
  const forward = find("#tipNext");
  const follow = /** @type {HTMLInputElement} */ (find("#slotFollowEnabled"));
  const allSteps = /** @type {HTMLElement[]} */ ([...card.querySelectorAll("[data-tip]")]);
  const saved = storage.getItem(TIPS_PREF) ?? "";
  let off = saved === "hidden";
  const seen = new Set(saved.split(","));
  /** @type {{ name: string, view: string | undefined, steps: HTMLElement[], at: number, before: Element | null } | null} */
  let open = null;

  const anchorOf = (/** @type {HTMLElement} */ step) => find(step.dataset.anchor ?? "");
  const currentView = () => /** @type {HTMLElement | null} */ (document.querySelector("[data-view]:not([hidden])"))?.dataset.view;
  const observer = new ResizeObserver(() => place());

  /** Keeps the ring and the card on the anchor. Both wait while an update hides it. */
  function place() {
    if (!open) return;
    const step = open.steps[open.at];
    const anchor = anchorOf(step);
    layer.hidden = !anchor.checkVisibility();
    if (layer.hidden) return;
    const box = anchor.getBoundingClientRect();
    const ringBox = { left: box.left - RING, top: box.top - RING, right: box.right + RING, bottom: box.bottom + RING };
    Object.assign(ring.style, { left: `${ringBox.left}px`, top: `${ringBox.top}px`,
      width: `${ringBox.right - ringBox.left}px`, height: `${ringBox.bottom - ringBox.top}px` });
    if (matchMedia(DOCKED).matches) {
      card.style.left = card.style.top = "";
      return;
    }
    const viewport = { width: layer.clientWidth, height: layer.clientHeight };
    const { left, top } = tipPosition(ringBox, { width: card.offsetWidth, height: card.offsetHeight }, viewport, step.dataset.sides?.split(" ") ?? []);
    Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
  }

  /** Scrolls the anchor into view. A docked card covers the bottom of the screen, so there the anchor goes to the top. */
  function reveal() {
    if (!open) return;
    const anchor = anchorOf(open.steps[open.at]);
    const box = anchor.getBoundingClientRect();
    if (matchMedia(DOCKED).matches) window.scrollBy(0, box.top - GAP);
    else if (box.top < 0 || box.bottom > window.innerHeight) anchor.scrollIntoView({ block: "nearest" });
    place();
  }

  function show() {
    if (!open) return;
    const { steps, at } = open;
    const step = steps[at];
    for (const other of allSteps) other.hidden = other !== step;
    card.setAttribute("aria-labelledby", step.querySelector("h2")?.id ?? "");
    count.textContent = steps.length > 1 ? `${at + 1} of ${steps.length}` : "";
    back.hidden = at === 0;
    forward.textContent = at === steps.length - 1 ? "Got it" : "Next";
    const anchor = anchorOf(step);
    observer.disconnect();
    for (const element of [anchor, card, document.body]) observer.observe(element);
    layer.hidden = false;
    reveal();
    if (!isEditableTarget(document.activeElement)) forward.focus({ preventScroll: true });
  }

  function save() { storage.setItem(TIPS_PREF, off ? "hidden" : [...seen].filter(Boolean).join(",")); }

  function close({ done = true } = {}) {
    if (!open) return;
    const { name, before } = open;
    const focused = card.contains(document.activeElement);
    open = null;
    observer.disconnect();
    layer.hidden = true;
    if (done) {
      seen.add(name);
      save();
    }
    if (focused && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
  }

  /** Opens the next unseen tip for what is on screen. */
  function next() {
    const loaded = document.body.matches(".has-analysis:not(.board-preview, .primary-result-only)");
    if (open || off || !loaded) return;
    const view = currentView();
    const names = view === "now" ? ["now", ...(follow.checked ? [] : ["follow"])] : [view];
    for (const name of names) {
      if (!name || seen.has(name)) continue;
      const steps = allSteps.filter(step => step.dataset.tip === name && anchorOf(step).checkVisibility());
      if (!steps.length) continue;
      open = { name, view, steps, at: 0, before: document.activeElement };
      show();
      return;
    }
  }

  function move(/** @type {number} */ by) {
    if (!open || open.at + by < 0) return;
    if (open.at + by < open.steps.length) {
      open.at += by;
      show();
      return;
    }
    close();
    next();
  }

  back.addEventListener("click", () => move(-1));
  forward.addEventListener("click", () => move(1));
  find("#tipSkip").addEventListener("click", () => {
    off = true;
    close();
  });
  find("#tipsShow").addEventListener("click", () => {
    off = false;
    seen.clear();
    save();
    showNow();
    next();
  });
  document.addEventListener("keydown", event => {
    if (!open || layer.hidden || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target) || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") close();
    else if (event.key === "ArrowRight") move(1);
    else if (event.key === "ArrowLeft") move(-1);
    else return;
    event.preventDefault();
  });
  document.addEventListener("viewchange", () => {
    // Leaving before the last step shows the tip again on the next visit.
    if (open && open.view !== currentView()) close({ done: open.at === open.steps.length - 1 });
    // The view scrolls to its top after this event.
    queueMicrotask(next);
  });
  window.addEventListener("scroll", place, { passive: true });
  // A new width moves the anchor. A new height alone is often just the keyboard of a phone.
  let width = window.innerWidth;
  window.addEventListener("resize", () => {
    if (width === window.innerWidth) return place();
    width = window.innerWidth;
    reveal();
  });

  return {
    /** Call when an analysis ends. */
    update: next,
    /** Repaints the example once the installed game's drawings are known. */
    refreshArt() {
      for (const card of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("#startPreview [data-art]"))) {
        card.replaceChildren(sketchArt({ id: card.dataset.art ?? "", name: card.dataset.name }, { eager: true }));
      }
    },
  };
}
