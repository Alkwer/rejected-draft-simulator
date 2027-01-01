// @ts-check
/** Text for the Artist check, shared by the dashboard and the CLI. */
import { boardWinChance, boardWinLabel } from "./board-odds.js";
import { formatDuration, formatQ } from "./run-journal-text.js";

const percent = (/** @type {number} */ value) => `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`;
const factor = (/** @type {number} */ value) => `${value.toFixed(value < 10 ? 2 : 0)}x`;

const ownedShare = (/** @type {{ share: number }} */ { share }) => (share < 0.001 ? "under 0.1%" : percent(share));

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
      : `The tool that unlocks the fight costs ${formatQ(unlock.price)} ${unlock.currency}. You have ${ownedShare(unlock)} of it.`);
  }
  lines.push(`The Artist has ${formatQ(plan.enemy.maxHp.toExponential())} HP and ${formatQ(plan.enemy.attack.toExponential())} attack, hitting every ${(plan.enemy.attackSpeed / 1000).toFixed(2)} s${
    level > 0 ? `, scaled for ${level} earlier ${level === 1 ? "win" : "wins"}` : ""}.`);
  return lines;
}

/**
 * What brings the Artist closest, as table rows, or null when there is nothing to rank.
 * @param {any} plan @returns {{ intro: string, rows: { action: string, needed: string, time: string }[], notes: string[] } | null}
 */
export function artistGains(plan) {
  const gains = plan?.gains;
  if (!gains) return null;
  const { options, board } = gains;
  const rows = options.map((/** @type {any} */ option) => ({
    action: option.kind === "farm" ? `Beat ${option.name}, ${option.wins} ${option.wins === 1 ? "victory" : "victories"} left` : `Gold Meditation on ${option.name}`,
    needed: factor(option.needed),
    time: option.kind === "farm" ? duration(option.seconds) : option.cooldownSeconds > 0 ? `ready in ${duration(option.cooldownSeconds)}` : "ready now",
  }));
  if (board) rows.push({ action: `Beat all ${board.count} opponents you win against at least half the time`, needed: factor(board.needed), time: duration(board.seconds) });
  if (!rows.length) return { intro: "Nothing on this board brings the Artist noticeably closer. Spend on upgrades or redraw.", rows, notes: [] };
  const enough = board ? board.needed <= 1 : options.some((/** @type {any} */ option) => option.needed <= 1);
  return {
    intro: "What brings the Artist closest on this board, by the attack and max HP boost you would still need:",
    rows,
    notes: [
      ...(enough ? [] : ["This board alone is not enough. The rest has to come from upgrades, permanent skills or a better board."]),
      "Counts stat rewards up to the victory limit, without upgrades bought from the currency you earn. Times use your current win chances.",
    ],
  };
}

/** What one farm does for the Artist. @param {{ from: number, needed: number, seconds: number }} farm */
export const describeArtistFarm = ({ from, needed, seconds }) =>
  `It cuts the attack and max HP you still need for the Artist from ${factor(from)} to ${factor(needed)} in ${seconds < 60 ? "" : "about "}${duration(seconds)}.`;

/** How this run stands against the Artist, for the goal to beat them. Empty when the next move already says it. @param {any} plan */
export function artistGoalNote(plan) {
  if (plan?.status === "beaten") return "You have beaten this universe's Artist, so this plays for Q. Reincarnate when you are ready.";
  if (plan?.status === "locked") {
    return !plan.unlock || plan.unlock.share >= 1 ? "" : `The Artist is still locked. The tool costs ${formatQ(plan.unlock.price)} ${plan.unlock.currency}, and you have ${ownedShare(plan.unlock)} of it.`;
  }
  if (plan?.status === "farm") {
    const first = plan.outlook.find((/** @type {any} */ point) => point.worthwhile);
    return `Do not redraw: if this run goes on for ${formatDuration(first.seconds)}, you would win about ${percent(first.winRate)} of fights against the Artist. Now: ${percent(plan.odds.winRate)}.`;
  }
  if (plan?.status === "build") {
    const last = plan.outlook.at(-1);
    return `${!(last?.winRate > 0) ? `This run is not expected to beat the Artist${last ? `, even after ${formatDuration(last.seconds)} more` : ""}`
      : `Even ${formatDuration(last.seconds)} more would win only ${percent(last.winRate)} of fights against the Artist`}. Play for Q and buy permanent upgrades first. Rank skills under Skill Tree shows which ones bring the Artist closest.`;
  }
  return "";
}

const duration = (/** @type {number} */ seconds) => (seconds < 60 ? "under 1 min" : formatDuration(seconds));

/**
 * The universe checklist in the Now view. The hint names the next step, so the closed row is enough while playing.
 * @param {any} universe @returns {{ title: string, hint: string, steps: { done: boolean, text: string, detail: string }[] } | null}
 */
export function universeChecklist(universe) {
  if (!universe) return null;
  const { easy, beaten, unlocked, unlock, skills, artistOdds, pendingQFirst } = universe;
  const odds = !artistOdds ? "" : artistOdds.winRate > 0 ? `${boardWinChance(artistOdds)} win chance now`
    : `no win in ${artistOdds.trials} simulated fights yet`;
  const steps = [
    { done: unlocked, text: unlocked ? "Artist unlocked" : "Unlock the Artist",
      detail: !unlock ? "" : unlock.share >= 1 ? `You can afford the tool: ${formatQ(unlock.price)} ${unlock.currency}.`
        : `The tool costs ${formatQ(unlock.price)} ${unlock.currency}. You have ${ownedShare(unlock)} of it.` },
    { done: beaten, text: beaten ? "Artist beaten" : "Beat the Artist", detail: odds && `With your saved stats: ${odds}.${pendingQFirst ? " Next move follows your pending Q goal first." : ""}` },
  ];
  const buyable = skills?.cheapest?.next.affordable;
  if (skills) {
    const { total, maxed, cheapest } = skills;
    const done = maxed === total;
    steps.push({ done, text: done ? "Kept skills at their highest levels" : "Level up the skills you keep",
      detail: done ? "" : `${maxed} of ${total} at the highest level. ${cheapest
        ? `Cheapest: ${cheapest.name}, ${cheapest.level > 0 ? `level ${cheapest.level}` : "not bought"}${nextRank(cheapest.next)}.` : "The rest is still locked."}` });
  }
  const next = !unlocked ? unlock.share >= 1 ? "Next: buy the tool that unlocks the Artist" : `Next: unlock the Artist, ${ownedShare(unlock)} of the ${unlock.currency}`
    : !beaten ? `Next: beat the Artist${odds && `, ${odds}`}`
      : easy ? "You can fight the Artist again"
        : buyable ? "Next: buy kept skill levels before you reincarnate" : "Reincarnate when you are ready";
  return { title: `Universe ${universe.typeCode}`, hint: `${steps.filter(step => step.done).length} of ${steps.length} done. ${next}`, steps };
}

/** Skills whose levels stay after the first clear, with their level and next price. @param {any} plan @returns {string[]} */
export function artistKeeps(plan) {
  return (plan?.keeps ?? []).map((/** @type {any} */ skill) =>
    `${skill.name}: ${skill.level > 0 ? `level ${skill.level}` : "not bought"}${nextRank(skill.next)}`);
}

/** @param {any} next */
function nextRank(next) {
  if (!next) return "";
  if (next.maxed) return ", the highest level";
  const { lock, affordable } = next;
  const need = lock?.skill ? `needs ${lock.skill} first` : lock?.rarity ? `needs ${lock.count} ${lock.rarity[0].toUpperCase()}${lock.rarity.slice(1)} sketches in the Glossary`
    : lock?.sketch ? `needs ${lock.sketch} in the Glossary` : affordable === "now" ? "you can buy it now" : affordable === "redraw" ? "you can buy it after a redraw" : "not affordable yet";
  return `. Next level: ${formatQ(next.cost)} Q, ${need}`;
}
