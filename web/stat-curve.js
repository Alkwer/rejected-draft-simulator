// @ts-check
import { shareChart } from "./charts.js";
import { CURVE_STATS } from "./curve-stats.js";
import { formatAmount, statLabel } from "./stat-format.js";

/** @typedef {{ factor: number, value: number, winRate: number, lower: number, upper: number }} CurvePoint */
/** @typedef {{ status: string, reason?: string, stat: string, targetName: string, trials: number, maxSeconds: number, points: CurvePoint[], goals: { goal: number, factor: number | null }[] }} StatCurve */

const percent = (/** @type {number} */ value) => `${(value * 100).toFixed(1)}%`;
const times = (/** @type {number} */ factor) => `×${Number(factor.toFixed(factor < 10 ? 2 : 1))}`;

/** What the curve says about the 50% and 90% goals. @param {StatCurve} curve */
export function curveSummary({ stat, points, goals }) {
  const name = statLabel(stat);
  const now = points.find(({ factor }) => factor === 1);
  const last = points[points.length - 1];
  const lines = goals.map(({ goal: share, factor }) => {
    const goal = `${share * 100}%`;
    if (factor === null) return `${goal} is out of reach up to ${times(last.factor)}.`;
    return factor <= 1 ? `Your build is already at ${goal} or better.` : `${goal} needs about ${times(factor)}.`;
  });
  return `${name} now: ${percent(now?.winRate ?? 0)}. ${[...new Set(lines)].join(" ")}`;
}

/** @param {StatCurve} curve */
function renderCurve(curve) {
  const { points, stat, trials, maxSeconds } = curve;
  const [first, last] = [points[0], points[points.length - 1]];
  const nearest = (/** @type {number} */ factor) => points.reduce((best, point) => (Math.abs(Math.log(point.factor / factor)) < Math.abs(Math.log(best.factor / factor)) ? point : best));
  const chart = shareChart({
    summary: curveSummary(curve),
    x: { min: first.factor, max: last.factor, log: true, title: `${statLabel(stat)} compared with the saved build`,
      ticks: points.filter((_, index) => index % 2 === 0).map(({ factor }) => [factor, times(factor)]) },
    y: "Win chance",
    lines: [{ label: "Win chance with its 95% range", tone: "good", dots: true,
      points: points.map(({ factor, winRate }) => [factor, winRate]), band: points.map(({ factor, lower, upper }) => [factor, lower, upper]) }],
    marker: { x: 1, label: "Now" },
    readout: factor => {
      const point = nearest(factor);
      return `${times(point.factor)} (${formatAmount(point.value)}): ${percent(point.winRate)}, 95% range ${percent(point.lower)} to ${percent(point.upper)}.`;
    },
  });
  const details = document.createElement("details");
  const wrap = Object.assign(document.createElement("div"), { className: "table-wrap", tabIndex: 0 });
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", "Win chance by stat value");
  const table = Object.assign(document.createElement("table"), { className: "chart-table" });
  const head = table.createTHead().insertRow();
  for (const text of ["Multiple", "Value", "Win chance", "95% range"]) head.append(Object.assign(document.createElement("th"), { scope: "col", textContent: text }));
  const body = table.createTBody();
  for (const { factor, value, winRate, lower, upper } of points) {
    const row = body.insertRow();
    for (const text of [times(factor), formatAmount(value), percent(winRate), `${percent(lower)} to ${percent(upper)}`]) row.insertCell().textContent = text;
  }
  wrap.append(table);
  details.append(Object.assign(document.createElement("summary"), { textContent: "Show values" }), wrap);
  const note = Object.assign(document.createElement("small"), {
    textContent: `${trials} fights per point with a ${maxSeconds} s limit. Only this stat changes. Assumed victories are not included.` });
  return [chart, note, details];
}

/** @param {{ api: (path: string, options: object) => Promise<{ curve: StatCurve }>, requestSettings: () => Record<string, any> }} options */
export function initStatCurve({ api, requestSettings }) {
  const panel = /** @type {HTMLElement} */ (document.querySelector("#statCurvePanel"));
  const select = /** @type {HTMLSelectElement} */ (document.querySelector("#statCurveStat"));
  const button = /** @type {HTMLButtonElement} */ (document.querySelector("#drawStatCurve"));
  const status = /** @type {HTMLElement} */ (document.querySelector("#statCurveStatus"));
  const output = /** @type {HTMLElement} */ (document.querySelector("#statCurveResult"));
  /** @type {{ id: string, name: string } | null} */
  let target = null;
  /** @type {AbortController | null} */
  let controller = null;

  function reset() {
    controller?.abort();
    controller = null;
    output.replaceChildren();
    status.textContent = "";
    button.disabled = !target || !select.value;
  }

  /** Offers the stats this build has. @param {{ id: string, name: string } | null} next @param {Record<string, any>} [stats] */
  function setTarget(next, stats = {}) {
    target = next;
    const chosen = select.value;
    const available = next ? CURVE_STATS.filter(stat => Number(stats[stat]) > 0) : [];
    select.replaceChildren(...available.map(stat => Object.assign(document.createElement("option"), { value: stat, textContent: statLabel(stat) })));
    if (available.includes(chosen)) select.value = chosen;
    panel.hidden = !available.length;
    reset();
  }

  select.addEventListener("change", reset);
  button.addEventListener("click", async () => {
    if (!target || button.disabled) return;
    const current = new AbortController();
    controller = current;
    button.disabled = true;
    output.replaceChildren();
    status.textContent = `Simulating ${target.name} with more and less ${statLabel(select.value)}…`;
    try {
      const { curve } = await api("/api/stat-curve", { method: "POST", signal: current.signal,
        body: JSON.stringify({ ...requestSettings(), targetId: target.id, stat: select.value }) });
      if (current.signal.aborted) return;
      status.textContent = curve.status === "ok" ? "" : curve.reason ?? "The curve is unavailable.";
      if (curve.status === "ok") output.replaceChildren(...renderCurve(curve));
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (!current.signal.aborted) button.disabled = false;
    }
  });
  return { setTarget };
}
