// @ts-check
// The answer of the Redraw & Q view: when to redraw, and what each other moment would pay.
import { linePlot } from "./charts.js";
import { formatDuration, formatQ, redrawVerdict, timingAssumptions } from "./run-journal-text.js";

/** @typedef {{ seconds: number, quintessence: string, perHour: string }} RatePoint */
/** @typedef {{ status: string, elapsedSeconds: number, overheadSeconds: number, readyTimeSkips?: number, brushes: any, current: RatePoint, best: RatePoint, gain: number | null, points: RatePoint[] }} Timing */

const HOUR = 3600;
/** @type {{ seconds: number, ticks: [number, string][] }[]} */
const RANGES = [
  { seconds: HOUR, ticks: [[0, "now"], [900, "15 min"], [1800, "30 min"], [2700, "45 min"], [HOUR, "1 h"]] },
  { seconds: 8 * HOUR, ticks: [[0, "now"], [2 * HOUR, "2 h"], [4 * HOUR, "4 h"], [6 * HOUR, "6 h"], [8 * HOUR, "8 h"]] },
  { seconds: 72 * HOUR, ticks: [[0, "now"], [24 * HOUR, "1 day"], [48 * HOUR, "2 days"], [72 * HOUR, "3 days"]] },
];

/** Amounts can pass the largest JavaScript number, so they are compared by their logarithm. @param {string} value */
function log10(value) {
  const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
  return Number(mantissa) > 0 ? Math.log10(Number(mantissa)) + Number(exponent) : -Infinity;
}

/** Each sampled moment once, with its rate as a share of the best one. @param {RatePoint[]} points */
export function rateShares(points) {
  const unique = points.filter((point, index) => !index || point.seconds !== points[index - 1].seconds);
  const top = Math.max(...unique.map(({ perHour }) => log10(perHour)));
  return unique.map(point => ({ ...point, share: Number.isFinite(top) ? 10 ** (log10(point.perHour) - top) : 0 }));
}

/** The shortest range that shows the best moment and what follows it. @param {number} seconds */
export const rangeFor = seconds => (RANGES.find(range => seconds <= range.seconds * 0.75) ?? RANGES[RANGES.length - 1]).seconds;

/** @param {{ seconds: number }[]} points @param {number} seconds */
const nearest = (points, seconds) => points.reduce((best, _, index) =>
  (Math.abs(points[index].seconds - seconds) < Math.abs(points[best].seconds - seconds) ? index : best), 0);

const when = (/** @type {number} */ seconds) => (seconds ? `in ${formatDuration(seconds)}` : "now");

export function initRedrawTiming() {
  const find = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
  const headline = find("#redrawHeadline");
  const lead = find("#redrawTiming");
  const explorer = find("#redrawExplorer");
  const chart = find("#redrawChart");
  const slider = /** @type {HTMLInputElement} */ (find("#redrawMoment"));
  const assumptions = find("#redrawAssumptions");
  const buttons = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll("[data-redraw-range]")]);
  const readouts = ["#momentWhen", "#momentQ", "#momentRate", "#momentShare"].map(find);

  /** @type {Timing | null} */
  let timing = null;
  /** @type {number | undefined} */
  let savedAt;
  /** Set once the user picks one, so a refresh keeps the choice. @type {number | null} */
  let chosenRange = null;
  /** @type {number | null} */
  let chosenMoment = null;
  /** @type {(RatePoint & { share: number })[]} */
  let shown = [];
  let selected = 0;
  /** @type {(seconds: number, share: number) => void} */
  let mark = () => {};

  /** @param {string} text */
  function setHeadline(text) {
    if (headline.textContent === text) return;
    headline.replaceChildren(...text.split(/(\d[\d:.]*)/).filter(Boolean).map(part =>
      (/^\d/.test(part) ? Object.assign(document.createElement("span"), { textContent: part }) : part)));
  }

  /** The clock runs from the save the forecast was made from. */
  function tick() {
    if (!timing) return;
    const verdict = redrawVerdict(timing, savedAt, Date.now());
    setHeadline(verdict.headline);
    // The live region changes only when the advice does, not with each second.
    if (lead.textContent !== verdict.lead) lead.textContent = verdict.lead;
  }

  /** @param {number} index */
  function select(index) {
    selected = Math.max(0, Math.min(shown.length - 1, index));
    const point = shown[selected];
    const share = `${Math.round(point.share * 100)}%`;
    mark(point.seconds, point.share);
    slider.value = String(point.seconds);
    slider.setAttribute("aria-valuetext", `Redraw ${when(point.seconds)}: ${formatQ(point.quintessence)} Q, ${formatQ(point.perHour)} Q per hour, ${share} of the best rate`);
    [when(point.seconds), formatQ(point.quintessence), formatQ(point.perHour), share].forEach((text, at) => { readouts[at].textContent = text; });
  }
  /** @param {number} index */
  function choose(index) {
    select(index);
    chosenMoment = shown[selected].seconds;
  }

  function draw() {
    if (!timing) return;
    const { best, points } = timing;
    const seconds = chosenRange ?? rangeFor(best.seconds);
    const range = RANGES.find(item => item.seconds === seconds) ?? RANGES[0];
    for (const button of buttons) button.setAttribute("aria-pressed", String(Number(button.dataset.redrawRange) === seconds));
    // Shares count against the best of every moment, also when a short range leaves it out.
    shown = rateShares(points).filter(point => point.seconds <= seconds);
    const { frame, plot, position, valueAt } = linePlot({
      summary: `Q per hour by redraw time. The best moment is ${when(best.seconds)}, at ${formatQ(best.perHour)} Q per hour.`,
      x: { max: seconds, ticks: range.ticks },
      lines: [{ label: "Q per hour", tone: "good", dots: true, points: shown.map(point => [point.seconds, point.share]) }],
    });
    const peak = shown.find(point => point.seconds === best.seconds);
    if (peak) {
      const ring = Object.assign(document.createElement("span"), { className: "redraw-peak" });
      const label = Object.assign(document.createElement("span"), { className: "redraw-peak-label", textContent: `Best: ${when(best.seconds)}` });
      for (const node of [ring, label]) {
        node.style.left = `${position(peak.seconds) * 100}%`;
        node.style.top = `${(1 - peak.share) * 100}%`;
      }
      label.classList.toggle("before", position(peak.seconds) > 0.6);
      plot.append(ring, label);
    }
    const [stem, dot] = ["redraw-stem", "redraw-dot"].map(className => Object.assign(document.createElement("span"), { className }));
    plot.append(stem, dot);
    mark = (at, share) => {
      for (const node of [stem, dot]) {
        node.style.left = `${position(at) * 100}%`;
        node.style.top = `${(1 - share) * 100}%`;
      }
    };
    for (const type of /** @type {const} */ (["pointermove", "pointerdown"]))
      plot.addEventListener(type, event => choose(nearest(shown, valueAt(event))));
    chart.replaceChildren(frame);
    slider.max = String(seconds);
    select(nearest(shown, chosenMoment ?? best.seconds));
  }

  for (const button of buttons) button.addEventListener("click", () => {
    chosenRange = Number(button.dataset.redrawRange);
    draw();
  });
  slider.addEventListener("input", () => choose(nearest(shown, slider.valueAsNumber)));
  // The sampled moments are far apart, so an arrow key steps to the next one instead of the next second.
  slider.addEventListener("keydown", event => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    choose(selected + step);
  });
  window.setInterval(() => { if (!document.hidden && headline.checkVisibility()) tick(); }, 1000);

  return {
    /** @param {Timing | null} next @param {number} [saved] */
    show(next, saved) {
      timing = next;
      savedAt = saved;
      const known = Boolean(next?.points);
      explorer.hidden = !known;
      assumptions.textContent = next && known ? timingAssumptions(next).join(" ") : "";
      if (next && known) {
        tick();
        draw();
      } else {
        const verdict = redrawVerdict(next, saved, Date.now());
        setHeadline(verdict.headline);
        lead.textContent = verdict.lead;
      }
    },
    /** A failed refresh keeps no numbers that may be out of date. @param {string} message */
    fail(message) {
      timing = null;
      explorer.hidden = true;
      setHeadline("When to redraw");
      lead.textContent = message;
      assumptions.textContent = "";
    },
  };
}
