// @ts-check
import { axisTicks, endedBy, shareChart, valueAt } from "./charts.js";

const percent = (/** @type {number} */ value) => `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`;
const time = (/** @type {number} */ value) => `${Number(value.toFixed(value < 10 ? 1 : 0))} s`;

/** @param {number} max @returns {[number, string][]} */
const timeTicks = max => axisTicks(max).map(value => [value, `${value} s`]);

/**
 * When the simulated fights ended, won and lost separately. Null without finished fights.
 * @param {{ trials: number, wins: number, losses: number, timeouts: number, winSeconds?: number[], lossSeconds?: number[], timeoutSeconds?: number }} result
 */
export function fightTimeChart({ trials, wins, losses, timeouts, winSeconds, lossSeconds, timeoutSeconds }) {
  const longest = Math.max(0, winSeconds?.at(-1) ?? 0, lossSeconds?.at(-1) ?? 0);
  if (!(trials > 0) || !(longest > 0)) return null;
  const max = Math.max(longest, timeouts ? timeoutSeconds ?? 0 : 0);
  const won = endedBy(winSeconds, wins / trials, max);
  const lost = endedBy(lossSeconds, losses / trials, max);
  const unfinished = timeouts ? ` ${percent(timeouts / trials)} reached the ${time(max)} limit.` : "";
  return shareChart({
    summary: `Of ${trials} fights, ${percent(wins / trials)} were won and ${percent(losses / trials)} lost.${unfinished}`,
    x: { max, title: "Fight time", ticks: timeTicks(max) }, y: "Share of fights ended by this time",
    lines: [{ label: "Won", tone: "good", points: won, step: true }, { label: "Lost", tone: "bad", points: lost, step: true }],
    readout: at => `By ${time(at)}: ${percent(valueAt(won, at))} won, ${percent(valueAt(lost, at))} lost.`,
  });
}

/**
 * Health of both sides in the traced fight.
 * @param {{ hp?: [number, number, number][], result?: { winner?: string, seconds: number } } | null | undefined} trace @param {number} windowSeconds
 */
export function fightHealthChart(trace, windowSeconds) {
  const rows = trace?.hp?.filter(([at]) => at <= windowSeconds) ?? [];
  if (rows.length < 2) return null;
  const max = rows[rows.length - 1][0];
  if (!(max > 0)) return null;
  const player = rows.map(([at, share]) => /** @type {[number, number]} */ ([at, share]));
  const enemy = rows.map(([at, , share]) => /** @type {[number, number]} */ ([at, share]));
  const seconds = trace?.result?.seconds ?? Infinity;
  const winner = trace?.result?.winner;
  const ending = seconds > windowSeconds ? `The fight goes on after ${time(max)}.`
    : winner === "player" ? `You win after ${time(seconds)}.` : winner === "enemy" ? `You lose after ${time(seconds)}.` : `No winner after ${time(seconds)}.`;
  const left = (/** @type {number} */ at) => `you ${percent(valueAt(player, at))}, opponent ${percent(valueAt(enemy, at))}`;
  return shareChart({
    summary: `${ending} Health at the end: ${left(max)}.`,
    x: { max, title: "Fight time", ticks: timeTicks(max) }, y: "Health left in this one fight",
    lines: [{ label: "You", tone: "good", points: player, step: true }, { label: "Opponent", tone: "bad", points: enemy, step: true }],
    readout: at => `At ${time(at)}: ${left(at)}.`,
  });
}
