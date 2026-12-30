// @ts-check
// Small line charts for shares from 0 to 100%. The drawing stretches with the page while the labels stay HTML text,
// so they keep their size on a phone.

const SVG = "http://www.w3.org/2000/svg";
const SIZE = 1000;

/** @typedef {"good" | "bad" | "plain"} Tone */
/** @typedef {[number, number]} Point */
/** @typedef {{ label: string, tone: Tone, points: Point[], step?: boolean, band?: [number, number, number][], dots?: boolean, bars?: boolean }} Line */

/** @param {string} tag @param {Record<string, string | number>} attributes */
function shape(tag, attributes) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

/** @param {string} tag @param {string} className @param {string} [text] */
function element(tag, className, text = "") {
  return Object.assign(document.createElement(tag), { className, textContent: text });
}

/** Round axis steps, about four across. @param {number} max @returns {number[]} */
export function axisTicks(max) {
  if (!(max > 0) || !Number.isFinite(max)) return [0];
  const rough = max / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(factor => factor * unit).find(value => value >= rough) ?? rough;
  return Array.from({ length: Math.floor(max / step + 1e-9) + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

/** The last value at or before x, as a step line reads. @param {Point[]} points @param {number} x */
export function valueAt(points, x) {
  let value = points[0]?.[1] ?? 0;
  for (const [at, y] of points) { if (at > x) break; value = y; }
  return value;
}

/**
 * Share of all fights that ended one way by each moment. `seconds` are evenly spaced samples of the finished fights.
 * @param {number[] | undefined} seconds @param {number} share @param {number} end @returns {Point[]}
 */
export function endedBy(seconds, share, end) {
  const times = seconds ?? [];
  return [[0, 0], ...times.map((time, index) => /** @type {Point} */ ([time, share * (index + 1) / times.length])), [end, times.length ? share : 0]];
}

/**
 * The plot and its axes, without a title or a readout.
 * @param {{ summary: string, x: { min?: number, max: number, log?: boolean, ticks: [number, string][] }, lines: Line[], marker?: { x: number, label: string } }} options
 */
export function linePlot({ summary, x, lines, marker }) {
  const min = x.min ?? 0;
  const scale = (/** @type {number} */ value) => (x.log ? Math.log(value) : value);
  const [from, to] = [scale(min), scale(x.max)];
  const left = (/** @type {number} */ value) => (to > from ? (scale(value) - from) / (to - from) : 0);
  const px = (/** @type {number} */ value) => (left(value) * SIZE).toFixed(1);
  const py = (/** @type {number} */ value) => ((1 - value) * SIZE).toFixed(1);

  const frame = element("div", "chart-frame");
  const plot = element("div", "chart-plot");
  const svg = shape("svg", { viewBox: `0 0 ${SIZE} ${SIZE}`, preserveAspectRatio: "none", role: "img", "aria-label": summary });
  for (const share of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(shape("path", { class: "chart-grid", d: `M0 ${py(share)}H${SIZE}` }));
    if (share % 0.5) continue;
    const label = element("span", "chart-y", `${share * 100}%`);
    label.style.top = `${(1 - share) * 100}%`;
    plot.append(label);
  }
  if (marker) {
    svg.append(shape("path", { class: "chart-marker", d: `M${px(marker.x)} 0V${SIZE}` }));
    const label = element("span", "chart-marker-label", marker.label);
    label.style.left = `${left(marker.x) * 100}%`;
    plot.append(label);
  }
  for (const { points, tone, step, band, dots, bars } of lines) {
    if (band?.length) {
      const top = band.map(([at, , high]) => `${px(at)} ${py(high)}`);
      const bottom = band.map(([at, low]) => `${px(at)} ${py(low)}`).reverse();
      svg.append(bars ? shape("path", { class: "chart-line", "data-tone": tone, d: band.map(([at, low, high]) => `M${px(at)} ${py(low)}V${py(high)}`).join("") })
        : shape("path", { class: "chart-band", "data-tone": tone, d: `M${[...top, ...bottom].join("L")}Z` }));
    }
    if (!bars && points.length) {
      const [first, ...rest] = points;
      svg.append(shape("path", { class: "chart-line", "data-tone": tone,
        d: `M${px(first[0])} ${py(first[1])}${rest.map(([at, value]) => (step ? `H${px(at)}V${py(value)}` : `L${px(at)} ${py(value)}`)).join("")}` }));
    }
    // A line of no length with round caps stays a circle however the drawing stretches.
    if (dots) svg.append(shape("path", { class: "chart-dot", "data-tone": tone, d: points.map(([at, value]) => `M${px(at)} ${py(value)}h0`).join("") }));
  }
  plot.prepend(svg);
  const axis = element("div", "chart-x");
  for (const [value, text] of x.ticks) {
    const label = element("span", "", text);
    label.style.left = `${left(value) * 100}%`;
    axis.append(label);
  }
  frame.append(plot, axis);
  /** Where the pointer is across the plot, from 0 to 1. @param {PointerEvent} event */
  const shareAt = event => {
    const box = plot.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
  };
  /** @param {PointerEvent} event */
  const valueAt = event => {
    const value = from + shareAt(event) * (to - from);
    return x.log ? Math.exp(value) : value;
  };
  return { frame, plot, svg, position: left, shareAt, valueAt };
}

/**
 * @param {{ summary: string, x: { min?: number, max: number, log?: boolean, title: string, ticks: [number, string][] }, y: string, lines: Line[],
 *   marker?: { x: number, label: string }, readout?: (x: number) => string }} options
 */
export function shareChart({ summary, x, y, lines, marker, readout }) {
  const { frame, plot, svg, shareAt, valueAt } = linePlot({ summary, x, lines, marker });
  const figure = element("figure", "chart");
  const legend = element("ul", "chart-legend");
  for (const { label, tone } of lines) {
    const item = element("li", "", label);
    item.dataset.tone = tone;
    legend.append(item);
  }
  figure.append(element("p", "chart-title", y), legend, frame, element("p", "chart-x-title", x.title));
  if (readout) {
    const cursor = shape("path", { class: "chart-cursor", d: "" });
    svg.append(cursor);
    const output = element("p", "chart-readout", summary);
    const show = (/** @type {PointerEvent} */ event) => {
      cursor.setAttribute("d", `M${(shareAt(event) * SIZE).toFixed(1)} 0V${SIZE}`);
      output.textContent = readout(valueAt(event));
    };
    plot.addEventListener("pointermove", show);
    plot.addEventListener("pointerdown", show);
    plot.addEventListener("pointerleave", () => { cursor.setAttribute("d", ""); output.textContent = summary; });
    figure.append(output);
  } else figure.append(element("p", "chart-readout", summary));
  return figure;
}
