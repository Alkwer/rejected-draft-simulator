// @ts-check
/** Text for the Artist check, shared by the dashboard and the CLI. */
import { boardWinLabel } from "./board-odds.js";
import { formatQ } from "./run-journal-text.js";

const percent = (/** @type {number} */ value) => `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`;
const factor = (/** @type {number} */ value) => `${value.toFixed(value < 10 ? 2 : 0)}x`;

/** The verdict first, then the numbers behind it. @param {any} plan @returns {string[]} */
export function artistSummary(plan) {
  if (plan?.status === "defeated") return ["You have beaten this universe's Artist. Reincarnate to meet the next one."];
  if (plan?.status !== "ok") return ["This save has no Artist data. Load a full Steam save."];
  const { boosts, unlock, level } = plan;
  const goal = percent(plan.goal);
  const lines = [boosts ? `Not ready: ${boardWinLabel(plan)}` : `Ready: ${boardWinLabel(plan)}`];
  if (boosts) {
    const options = [boosts.both && `${factor(boosts.both)} your attack and max HP`, boosts.attack && `${factor(boosts.attack)} attack alone`,
      boosts.maxHp && `${factor(boosts.maxHp)} max HP alone`].filter(Boolean);
    lines.push(options.length ? `For a ${goal} win chance you need about ${options.join(", or ")}.`
      : `More attack or max HP alone does not reach a ${goal} win chance within ${Math.round(plan.maxSeconds / 60)} minutes. Look at your other stats.`);
  }
  if (unlock) {
    lines.push(unlock.share >= 1 ? `You can afford the tool that unlocks the fight: ${formatQ(unlock.price)} ${unlock.currency}.`
      : `The tool that unlocks the fight costs ${formatQ(unlock.price)} ${unlock.currency}. You have ${unlock.share < 0.001 ? "under 0.1%" : percent(unlock.share)} of it.`);
  }
  lines.push(`The Artist has ${formatQ(plan.enemy.maxHp.toExponential())} HP and ${formatQ(plan.enemy.attack.toExponential())} attack, hitting every ${(plan.enemy.attackSpeed / 1000).toFixed(2)} s${
    level > 0 ? `, scaled for ${level} earlier ${level === 1 ? "win" : "wins"}` : ""}.`);
  return lines;
}

/** Skills whose levels stay after the first clear, with their level now. @param {any} plan @returns {string[]} */
export function artistKeeps(plan) {
  return (plan?.keeps ?? []).map((/** @type {any} */ skill) => `${skill.name}: ${skill.level > 0 ? `level ${skill.level}` : "not bought"}`);
}
