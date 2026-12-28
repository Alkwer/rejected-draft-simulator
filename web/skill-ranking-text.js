// @ts-check
/** Text for the Skill Tree ranking, shared by the dashboard and the CLI. */
import { formatQ } from "./run-journal-text.js";

const GOALS = /** @type {const} */ ([
  ["forQ", "q", "More Quintessence", "Q per run"],
  ["forArtist", "artist", "Closer to the Artist", "ATK and HP still needed"],
]);
const SHOWN = 8;

/** @param {number} value */
const percent = value => `${(value * 100).toFixed(value < 0.001 ? 3 : value < 0.1 ? 2 : value < 1 ? 1 : 0)}%`;

/** @param {string} goal @param {number} gain change in log10 */
function change(goal, gain) {
  if (goal === "artist") return `-${percent(1 - 10 ** -gain)}`;
  return gain >= 1 ? `×${gain < 6 ? (10 ** gain).toFixed(0) : `1e${Math.floor(gain)}`}` : `+${percent(10 ** gain - 1)}`;
}

/** @param {any} row */
function price({ cost, costShare, affordable }) {
  const share = affordable ? `${costShare < 0.001 ? "under 0.1%" : percent(costShare)} of your Q`
    : costShare < 1e6 ? `${costShare < 10 ? costShare.toFixed(1) : costShare.toFixed(0)}× your Q` : "far beyond your Q";
  return `${formatQ(cost)} Q, ${share}`;
}

/**
 * One table per goal, best value first, then what the numbers mean.
 * @param {any} plan
 * @returns {{ message: string } | { intro: string, tables: { title: string, column: string, rows: { skill: string, price: string, gain: string }[], empty: string }[], notes: string[] }}
 */
export function skillRankingText(plan) {
  if (plan.message) return { message: plan.message };
  if (plan.status === "empty") return { message: "No skill is unlocked and below its highest level." };
  const byId = new Map(plan.rows.map((/** @type {any} */ row) => [row.id, row]));
  const hours = plan.qHorizonSeconds / 3600;
  const tables = GOALS.filter(([, goal]) => (goal === "q" ? plan.hasQ : plan.artistBoost != null)).map(([list, goal, title, column]) => ({
    title, column,
    rows: plan[list].slice(0, SHOWN).map((/** @type {string} */ id) => {
      const row = byId.get(id);
      return { skill: `${row.name}, level ${row.level + 1}`, price: price(row), gain: change(goal, row[goal].gain) };
    }),
    empty: "No single level makes a clear difference on these boards.",
  }));
  const unclear = plan.rows.length - new Set([...plan.forQ, ...plan.forArtist]).size;
  return {
    intro: `${formatQ(plan.budgetQ)} Q to spend after a redraw now. Each gain is for one more level, bought alone, over ${plan.boards} simulated runs of ${hours} ${hours === 1 ? "hour" : "hours"}.`,
    tables,
    notes: [
      ...(plan.hasQ ? [] : ["Q is missing because this save or game version has no Quintessence forecast."]),
      ...(plan.artistBoost == null ? [] : [plan.artistBoost > 1
        ? `At the end of such a run you would need about ${plan.artistBoost < 1e4 ? plan.artistBoost.toFixed(plan.artistBoost < 10 ? 1 : 0) : plan.artistBoost.toExponential(1).replace("+", "")}× your ATK and max HP for an even fight with the Artist.`
        : "At the end of such a run the Artist is already an even fight or better."]),
      "Lists start with the most gain for the share of your Q. A price under 1% counts as 1%.",
      ...(unclear ? [`${unclear} other ${unclear === 1 ? "skill shows" : "skills show"} no clear gain. That includes conveniences and skills that only unlock others, which this forecast cannot value.`] : []),
    ],
  };
}
