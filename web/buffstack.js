// @ts-check
import { duration } from "./framed-q-summary.js";
import { formatAmount, statLabel } from "./stat-format.js";

/** @typedef {{ winRate: number, wins: number, trials: number, startBuffs?: Record<string, number> }} OddsSummary */
/** @typedef {{ trials: number, winRate: number, wins: number, rampSeconds: number, rampFights: number, brokeRate: number, carriedBuffs: Record<string, number>, victoryLapActive: boolean }} ChainSummary */
/** @typedef {{ id: string, name: string, role: "clear_first" | "ramp" | "target" | "skip", priority: number | null, saved: number | null, settable: boolean, remaining: number, winRate: number, avgSeconds: number, inflictsDebuffs: boolean, avgBuffs?: Record<string, number> }} BuffstackRow */
/** @typedef {{ status: string, reason?: string, target?: { id: string, name: string }, levels?: number, buffSources?: { available: string[], missingCore: string[] }, freshTarget?: OddsSummary, maxBuffedTarget?: OddsSummary, recommended?: ChainSummary | null, withVictoryLap?: ChainSummary | null, rampCount?: number, clearFirstCount?: number, rows?: BuffstackRow[], preset?: Record<string, number>, warnings?: string[], maxSeconds?: number }} BuffstackPlan */

const unavailable = /** @type {Record<string, string>} */ ({
  priorities_locked: "Buy Portfolio Prioritization in the Skill Tree to set sketch priorities.",
  need_two_priorities: "Unlock at least two priority levels to place safe ramps before your target.",
  target_missing: "Choose an active sketch on this board.",
  target_finished: "This target is already maxed on this board.",
  board_missing: "Load a save with an active board.",
});

const roleLabel = /** @type {Record<string, string>} */ ({
  clear_first: "Clear first",
  ramp: "Safe ramp",
  target: "Target",
  skip: "Skip",
});

const percent = (/** @type {number} */ value) => `${(value * 100).toFixed(1)}%`;
const numberText = (/** @type {number | null} */ value) => (value === 0 ? "Skip" : value === null ? "None" : String(value));

/** @param {Record<string, number> | null | undefined} buffs */
export function formatCarriedBuffs(buffs) {
  const entries = Object.entries(buffs ?? {}).filter(([, stacks]) => stacks > 0);
  if (!entries.length) return "no buffs";
  return entries.map(([name, stacks]) => `${formatAmount(stacks)} ${statLabel(name)}`).join(", ");
}

/** Headline and supporting notes for a buffstacking plan. @param {BuffstackPlan} plan */
export function buffstackSummary(plan) {
  if (plan.status !== "ok") {
    return [unavailable[plan.reason ?? ""] ?? "This save lacks the stats or board state needed to plan buff stacking."];
  }
  const targetName = plan.target?.name ?? "the target";
  const fresh = plan.freshTarget ? percent(plan.freshTarget.winRate) : "—";
  const lines = [];
  if (plan.recommended) {
    const rec = plan.recommended;
    const stacks = formatCarriedBuffs(rec.carriedBuffs);
    lines.push(
      `Stacking through ${plan.rampCount} safe ${plan.rampCount === 1 ? "sketch" : "sketches"} (Victory Lap off) gives ${percent(rec.winRate)} against ${targetName}, up from ${fresh} fresh.`,
    );
    lines.push(
      `Carries ${stacks} into the fight after about ${duration(rec.rampSeconds)} (${formatAmount(rec.rampFights)} ${rec.rampFights === 1 ? "fight" : "fights"}).`,
    );
    if (plan.withVictoryLap) {
      const on = plan.withVictoryLap;
      lines.push(
        `With Victory Lap left on: ${percent(on.winRate)} (${formatCarriedBuffs(on.carriedBuffs)} in ${duration(on.rampSeconds)}).`,
      );
    }
  } else if (plan.maxBuffedTarget) {
    lines.push(
      `Fresh win chance against ${targetName} is ${fresh}. With capped buffs (${formatCarriedBuffs(plan.maxBuffedTarget.startBuffs)}) it reaches ${percent(plan.maxBuffedTarget.winRate)}, but no safe ramps remain on this board.`,
    );
  } else {
    lines.push(`Fresh win chance against ${targetName} is ${fresh}.`);
  }
  for (const warning of plan.warnings ?? []) lines.push(warning);
  return lines;
}

/** Table rows for the planned priority preset. @param {BuffstackPlan} plan */
export function buffstackRows(plan) {
  return (plan.rows ?? []).map(row => ({
    name: row.name,
    role: roleLabel[row.role] ?? row.role,
    now: numberText(row.saved),
    next: row.settable ? numberText(row.priority) : "Set after first win",
    changed: row.settable && row.priority !== row.saved,
    remaining: formatAmount(row.remaining),
  }));
}

/**
 * Panel for planning a buff-stacking priority chain for the currently selected target.
 * @param {{ api: (url: string, options?: any) => Promise<any>, requestSettings: () => any, trackPlan?: (operation: () => Promise<any>) => Promise<any> }} options
 */
export function initBuffstack({ api, requestSettings, trackPlan = operation => operation() }) {
  const panel = /** @type {HTMLElement} */ (document.querySelector("#buffstackPanel"));
  const button = /** @type {HTMLButtonElement} */ (document.querySelector("#planBuffstack"));
  const status = /** @type {HTMLElement} */ (document.querySelector("#buffstackStatus"));
  const output = /** @type {HTMLElement} */ (document.querySelector("#buffstackResult"));
  /** @type {{ id: string, name: string } | null} */
  let target = null;
  /** @type {AbortController | null} */
  let controller = null;
  const element = (/** @type {string} */ tag, /** @type {string} */ text) => Object.assign(document.createElement(tag), { textContent: text });

  function reset() {
    controller?.abort();
    controller = null;
    output.replaceChildren();
    status.textContent = "";
    button.disabled = !target;
  }

  /** @param {{ id: string, name: string } | null} next */
  function setTarget(next) {
    target = next;
    panel.hidden = !next;
    reset();
  }

  /** @param {BuffstackPlan} plan */
  function show(plan) {
    const [headline, ...notes] = buffstackSummary(plan);
    output.replaceChildren(element("strong", headline), ...notes.map(text => element("p", text)));
    if (plan.status !== "ok") return;
    const rows = buffstackRows(plan);
    if (plan.preset && Object.keys(plan.preset).length) {
      const save = Object.assign(element("button", "Download priorities.json"), { type: "button", className: "mini-button" });
      save.addEventListener("click", () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(plan.preset, null, 2)], { type: "application/json" }));
        Object.assign(document.createElement("a"), { href: url, download: "priorities.json" }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      const actions = Object.assign(document.createElement("div"), { className: "tool-actions" });
      actions.append(save);
      output.append(actions, element("p", "Import this file as a priority preset in the game’s glossary, then let Portfolio Review carry your buffs into the target fight."));
    }
    if (!rows.length) return;
    const wrap = Object.assign(document.createElement("div"), { className: "table-wrap" });
    const table = document.createElement("table");
    table.append(Object.assign(element("caption", "Buff-stacking priority order"), { className: "visually-hidden" }));
    const head = table.createTHead().insertRow();
    head.append(...["Sketch", "Role", "Now", "New", "Left"].map(text => Object.assign(element("th", text), { scope: "col" })));
    const body = table.createTBody();
    for (const row of rows) {
      body.insertRow().append(
        Object.assign(element("th", row.name), { scope: "row" }),
        element("td", row.role),
        element("td", row.now),
        Object.assign(element("td", row.next), { className: row.changed ? "order-changed" : "" }),
        element("td", row.remaining),
      );
    }
    wrap.append(table);
    output.append(wrap);
  }

  button.addEventListener("click", async () => {
    if (!target || button.disabled) return;
    reset();
    const current = new AbortController();
    controller = current;
    button.disabled = true;
    status.textContent = `Simulating buff-stacking chain for ${target.name}…`;
    try {
      const data = await trackPlan(async () => api("/api/buffstack", {
        method: "POST",
        signal: current.signal,
        body: JSON.stringify({ ...requestSettings(), targetId: target?.id }),
      }));
      if (current.signal.aborted) return;
      status.textContent = "";
      show(data.plan);
    } catch (/** @type {any} */ error) {
      if (!current.signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (!current.signal.aborted) button.disabled = false;
    }
  });

  return { setTarget, reset };
}
