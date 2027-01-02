// @ts-check
import { shareChart } from "./charts.js";
import { CURVE_STATS } from "./curve-stats.js";
import { startBuffLimits } from "./start-buffs.js";
import { formatAmount, statLabel, statLabelInline } from "./stat-format.js";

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
  const wrap = valueTable("Win chance by stat value", ["Multiple", "Value", "Win chance", "95% range"],
    points.map(({ factor, value, winRate, lower, upper }) => [times(factor), formatAmount(value), percent(winRate), `${percent(lower)} to ${percent(upper)}`]));
  details.append(Object.assign(document.createElement("summary"), { textContent: "Show values" }), wrap);
  const note = Object.assign(document.createElement("small"), {
    textContent: `${trials} fights per point with a ${maxSeconds} s limit. Only this stat changes. Assumed victories are not included.` });
  return [chart, note, details];
}

/** @typedef {{ change: number, lower: number, upper: number }} Change */
/** @typedef {{ status: string, reason?: string, targetName: string, trials: number, maxSeconds: number, winRate: number, enemyHpLeft: number,
 *   measure: "win" | "enemyHp", rows: { stat: string, value: number, win: Change, enemyHp: Change, clear: boolean }[] }} StatRanking */

const points = (/** @type {number} */ value) => {
  const rounded = Number((value * 100).toFixed(1));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}`;
};

/** The stats that clearly help, or why none stands out. @param {StatRanking} ranking */
export function rankingSummary({ rows, measure, winRate, enemyHpLeft, trials }) {
  if (winRate === 1) return `You won all ${trials} sampled fights, so more stats cannot raise the win chance.`;
  const best = rows.filter(({ clear }) => clear).slice(0, 3).map(({ stat }) => statLabel(stat));
  const now = winRate > 0 ? `You win ${percent(winRate)} now.` : `No sampled win yet. The opponent keeps ${percent(enemyHpLeft)} of its health on average.`;
  if (!best.length) return `${now} No single stat makes a clear difference with 10% more.`;
  const names = best.length > 1 ? `${best.slice(0, -1).join(", ")} and ${best[best.length - 1]}` : best[0];
  return `${now} ${measure === "win" ? "The win chance rises most" : "The opponent loses the most extra health"} with ${names}.`;
}

/** @param {string} label @param {string[]} headings @param {string[][]} rows */
function valueTable(label, headings, rows) {
  const wrap = Object.assign(document.createElement("div"), { className: "table-wrap", tabIndex: 0 });
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", label);
  const table = Object.assign(document.createElement("table"), { className: "chart-table" });
  const head = table.createTHead().insertRow();
  for (const text of headings) head.append(Object.assign(document.createElement("th"), { scope: "col", textContent: text }));
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const text of cells) row.insertCell().textContent = text;
  }
  wrap.append(table);
  return wrap;
}

/** @param {StatRanking} ranking */
function renderRanking(ranking) {
  const { rows, trials, maxSeconds, winRate } = ranking;
  const summary = Object.assign(document.createElement("p"), { className: "stat-ranking-summary", textContent: rankingSummary(ranking) });
  if (winRate === 1) return [summary];
  const range = (/** @type {Change} */ { change, lower, upper }) => `${points(change)} (${points(lower)} to ${points(upper)})`;
  const table = (/** @type {StatRanking["rows"]} */ shown) => valueTable("Effect of 10% more of each stat",
    ["Stat", "Now", "Win chance, points", "Opponent health left, points"],
    shown.map(({ stat, value, win, enemyHp }) => [statLabel(stat), formatAmount(value), range(win), range(enemyHp)]));
  const clear = rows.filter(row => row.clear);
  const rest = rows.filter(row => !row.clear);
  const note = Object.assign(document.createElement("small"), {
    textContent: `${trials} fights per stat with a ${maxSeconds} s limit. The ranges allow for comparing every stat at once. Attack speed and stats at 0 are left out. Assumed victories are not included.` });
  if (!rest.length) return [summary, table(clear), note];
  const details = document.createElement("details");
  details.append(Object.assign(document.createElement("summary"), { textContent: `${rest.length} ${rest.length === 1 ? "stat" : "stats"} without a clear gain` }), table(rest));
  return [summary, ...(clear.length ? [table(clear)] : []), note, details];
}

/** @typedef {{ winRate: number, lower: number, upper: number }} Odds */
/** @typedef {{ stats: string[], status: string, factor?: number, exact?: boolean, values?: { stat: string, now: number, needed: number }[] } & Partial<Odds>} NeededGroup */
/** @typedef {{ status: string, reason?: string, targetName: string, goal: number, reached: boolean, trials: number, maxSeconds: number, now: Odds, fresh?: Odds, startBuffs?: Record<string, number>, groups: NeededGroup[] }} NeededStats */

/** "1,000 Haste and 100 Inspiration", or "none". @param {Record<string, number>} buffs */
export function buffSummary(buffs) {
  const parts = Object.entries(buffs).filter(([, stacks]) => stacks > 0).map(([name, stacks]) => `${formatAmount(stacks)} ${statLabel(name)}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] ?? "none";
}

/** The odds now and the smallest raise that reaches the goal. @param {NeededStats} needed */
export function neededSummary({ goal, reached, now, fresh, groups }) {
  const won = percent(now.winRate);
  const odds = fresh ? `With these buffs you win ${won}` : `You win ${won} now`;
  const after = fresh ? ` From a fresh start you win ${percent(fresh.winRate)}.` : "";
  const share = `${goal * 100}%`;
  if (reached) return `${odds}, which already meets the ${share} goal.${after}`;
  const both = groups.find(({ stats, status }) => stats.length > 1 && status === "ok");
  if (both?.exact === false) return `${odds}. ${times(both.factor ?? 1)} both attack and max HP is enough for ${share}, but the search ran out of time, so less may do.${after}`;
  if (both) return `${odds}. For ${share} you need about ${times(both.factor ?? 1)} both attack and max HP.${after}`;
  if (groups.some(({ status }) => status === "out_of_time")) return `${odds}. The fights were too slow to finish the search. Try a lower goal.${after}`;
  return `${odds}. More attack and max HP alone do not reach ${share}.${after}`;
}

const missedGoal = /** @type {Record<string, string>} */ ({ zero: "This stat is 0 now", unreachable: "Not enough on its own", out_of_time: "Ran out of time" });

/** @param {NeededStats} needed */
function renderNeeded(needed) {
  const { groups, trials, maxSeconds } = needed;
  const summary = Object.assign(document.createElement("p"), { className: "stat-ranking-summary", textContent: neededSummary(needed) });
  const note = Object.assign(document.createElement("small"), {
    textContent: `${trials} fights per win chance with a ${maxSeconds} s limit. Other stats stay as saved. Assumed victories are not included.` });
  if (!groups.length) return [summary, note];
  return [summary, valueTable("Raises that reach the goal", ["Raise", "By", "To", "Win chance"], groups.map(({ stats, status, factor, exact, values, winRate, lower, upper }) => {
    const name = stats.map((stat, index) => (index ? statLabelInline(stat) : statLabel(stat))).join(" and ");
    if (status !== "ok" || !values) return [name, missedGoal[status] ?? "Not reached", "", ""];
    return [name, `${exact === false ? "At most " : ""}${times(factor ?? 1)}`, values.map(value => formatAmount(value.needed)).join(" and "), `${percent(winRate ?? 0)} (${percent(lower ?? 0)} to ${percent(upper ?? 0)})`];
  })), note];
}

/** @param {{ api: (path: string, options: object) => Promise<{ curve: StatCurve, ranking: StatRanking, needed: NeededStats }>, requestSettings: () => Record<string, any> }} options */
export function initStatCurve({ api, requestSettings }) {
  const panel = /** @type {HTMLElement} */ (document.querySelector("#statCurvePanel"));
  const select = /** @type {HTMLSelectElement} */ (document.querySelector("#statCurveStat"));
  const button = /** @type {HTMLButtonElement} */ (document.querySelector("#drawStatCurve"));
  const status = /** @type {HTMLElement} */ (document.querySelector("#statCurveStatus"));
  const output = /** @type {HTMLElement} */ (document.querySelector("#statCurveResult"));
  const rankButton = /** @type {HTMLButtonElement} */ (document.querySelector("#rankStats"));
  const rankStatus = /** @type {HTMLElement} */ (document.querySelector("#statRankingStatus"));
  const rankOutput = /** @type {HTMLElement} */ (document.querySelector("#statRankingResult"));
  const buffFields = /** @type {HTMLElement} */ (document.querySelector("#startBuffFields"));
  const buffsNow = /** @type {HTMLElement} */ (document.querySelector("#startBuffsNow"));
  const goal = /** @type {HTMLSelectElement} */ (document.querySelector("#neededGoal"));
  const neededButton = /** @type {HTMLButtonElement} */ (document.querySelector("#findNeededStats"));
  const neededStatus = /** @type {HTMLElement} */ (document.querySelector("#neededStatsStatus"));
  const neededOutput = /** @type {HTMLElement} */ (document.querySelector("#neededStatsResult"));
  const buffInputs = Object.keys(startBuffLimits()).map(name => {
    const input = Object.assign(document.createElement("input"), { type: "number", min: "0", step: "1", value: "0", name });
    const label = document.createElement("label");
    label.append(document.createElement("span"), input);
    buffFields.append(label);
    return input;
  });
  /** @param {Record<string, number>} [limits] */
  function setLimits(limits = startBuffLimits()) {
    for (const input of buffInputs) {
      input.max = String(limits[input.name]);
      const text = input.previousElementSibling;
      if (text) text.textContent = `${statLabel(input.name)} (max ${formatAmount(limits[input.name])})`;
    }
    showBuffs();
  }
  /** @type {AbortController | null} */
  let neededController = null;
  /** @type {AbortController | null} */
  let rankController = null;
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

  function resetRanking() {
    rankController?.abort();
    rankController = null;
    rankOutput.replaceChildren();
    rankStatus.textContent = "";
    rankButton.disabled = !target;
  }

  function resetNeeded() {
    neededController?.abort();
    neededController = null;
    neededOutput.replaceChildren();
    neededStatus.textContent = "";
    neededButton.disabled = !target;
  }

  /** @returns {Record<string, number>} */
  const readBuffs = () => Object.fromEntries(buffInputs.filter(input => input.value !== "" && input.validity.valid && input.valueAsNumber > 0)
    .map(input => [input.name, input.valueAsNumber]));

  function showBuffs() {
    const invalid = buffInputs.find(input => !input.validity.valid);
    buffsNow.textContent = invalid ? "check the values" : buffSummary(readBuffs());
  }

  /** Results so far used the old buffs. */
  function buffsChanged() {
    showBuffs();
    reset();
    resetRanking();
    resetNeeded();
  }

  /** The settings every request here shares, or null after pointing at a buff the game does not allow. */
  function fightSettings() {
    const invalid = buffInputs.find(input => !input.validity.valid);
    if (invalid) {
      const details = invalid.closest("details");
      if (details) details.open = true;
      invalid.reportValidity();
      return null;
    }
    const startBuffs = readBuffs();
    return { ...requestSettings(), targetId: target?.id, ...(Object.keys(startBuffs).length && { startBuffs }) };
  }

  /** @param {(input: HTMLInputElement) => string} value */
  const setBuffs = value => {
    for (const input of buffInputs) input.value = value(input);
    buffsChanged();
  };

  /** Offers the stats this build has. @param {{ id: string, name: string } | null} next @param {Record<string, any>} [stats] @param {Record<string, number>} [limits] */
  function setTarget(next, stats = {}, limits) {
    target = next;
    if (next) setLimits(limits);
    const chosen = select.value;
    const available = next ? CURVE_STATS.filter(stat => Number(stats[stat]) > 0) : [];
    select.replaceChildren(...available.map(stat => Object.assign(document.createElement("option"), { value: stat, textContent: statLabel(stat) })));
    if (available.includes(chosen)) select.value = chosen;
    panel.hidden = !available.length;
    resetRanking();
    resetNeeded();
    reset();
  }

  setLimits();
  for (const input of buffInputs) input.addEventListener("input", buffsChanged);
  document.querySelector("#maxStartBuffs")?.addEventListener("click", () => setBuffs(input => (["Haste", "Inspiration"].includes(input.name) ? input.max : input.value)));
  document.querySelector("#clearStartBuffs")?.addEventListener("click", () => setBuffs(() => "0"));
  goal.addEventListener("change", resetNeeded);
  neededButton.addEventListener("click", async () => {
    if (!target || neededButton.disabled) return;
    const settings = fightSettings();
    if (!settings) return;
    const current = new AbortController();
    neededController = current;
    neededButton.disabled = true;
    neededOutput.replaceChildren();
    neededStatus.textContent = `Simulating ${target.name} with more attack and max HP…`;
    try {
      const { needed } = await api("/api/needed-stats", { method: "POST", signal: current.signal, body: JSON.stringify({ ...settings, goal: Number(goal.value) }) });
      if (current.signal.aborted) return;
      neededStatus.textContent = needed.status === "ok" ? "" : needed.reason ?? "The search is unavailable.";
      if (needed.status === "ok") neededOutput.replaceChildren(...renderNeeded(needed));
    } catch (error) {
      if (!current.signal.aborted) neededStatus.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (!current.signal.aborted) neededButton.disabled = false;
    }
  });
  select.addEventListener("change", reset);
  button.addEventListener("click", async () => {
    if (!target || button.disabled) return;
    const settings = fightSettings();
    if (!settings) return;
    const current = new AbortController();
    controller = current;
    button.disabled = true;
    output.replaceChildren();
    status.textContent = `Simulating ${target.name} with more and less ${statLabel(select.value)}…`;
    try {
      const { curve } = await api("/api/stat-curve", { method: "POST", signal: current.signal,
        body: JSON.stringify({ ...settings, stat: select.value }) });
      if (current.signal.aborted) return;
      status.textContent = curve.status === "ok" ? "" : curve.reason ?? "The curve is unavailable.";
      if (curve.status === "ok") output.replaceChildren(...renderCurve(curve));
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (!current.signal.aborted) button.disabled = false;
    }
  });
  rankButton.addEventListener("click", async () => {
    if (!target || rankButton.disabled) return;
    const settings = fightSettings();
    if (!settings) return;
    const current = new AbortController();
    rankController = current;
    rankButton.disabled = true;
    rankOutput.replaceChildren();
    rankStatus.textContent = `Simulating ${target.name} with 10% more of each stat…`;
    try {
      const { ranking } = await api("/api/stat-ranking", { method: "POST", signal: current.signal,
        body: JSON.stringify(settings) });
      if (current.signal.aborted) return;
      rankStatus.textContent = ranking.status === "ok" ? "" : ranking.reason ?? "The comparison is unavailable.";
      if (ranking.status === "ok") rankOutput.replaceChildren(...renderRanking(ranking));
    } catch (error) {
      if (!current.signal.aborted) rankStatus.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (!current.signal.aborted) rankButton.disabled = false;
    }
  });
  return { setTarget };
}
