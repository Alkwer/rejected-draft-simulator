// @ts-check
/** Text for redraw timing and the run journal, shared by the dashboard, CLI and phone alerts. */

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  if (seconds > 0 && Math.round(seconds) < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return `${(minutes / 1440).toFixed(1)} days`;
}

export function formatQ(value) {
  const match = String(value ?? "").match(/^(\d+(?:\.\d+)?)e([+-]?\d+)$/i);
  if (!match) return value == null ? "—" : String(value);
  let mantissa = Number(match[1]).toFixed(2);
  let exponent = Number(match[2]);
  if (mantissa === "10.00") { mantissa = "1.00"; exponent += 1; }
  return exponent >= 0 && exponent < 6 ? String(Math.round(Number(value))) : `${mantissa}e${exponent}`;
}

const times = ratio => (ratio == null || ratio >= 1000 ? "over 1000x" : ratio >= 10 ? `${ratio.toFixed(0)}x` : `${ratio.toFixed(2)}x`);

const ROMAN = ["I", "II", "III", "IV", "V", "VI"];
const brushEffects = effects => Object.entries(effects).sort(([a], [b]) => Number(b === "qe") - Number(a === "qe"))
  .map(([key, value]) => `${key === "qe" ? "Q" : key.startsWith("reward:") ? `${key.slice(7)} rewards` : `${key.replace("concept:", "")} Concepts`} ${times(value)}`).join(", ");
const brushNames = brushes => brushes.map(({ tier, effects }) => `Tier ${ROMAN[tier - 1] ?? tier} Brush (${brushEffects(effects)})`).join(" and ");

/** @param {{ brushes: { effects: Record<string, number> }[], preset: number | null }} choice */
const brushChoice = ({ brushes, preset }) => {
  const effects = brushes.map(brush => brushEffects(brush.effects)).join(" + ");
  return preset == null ? `Equip the ${brushes.length === 1 ? "Brush" : "Brushes"} with ${effects}` : `Load Brush preset ${preset} (${effects})`;
};

/** One line on the Brush to wear now and the preset a redraw loads, or nothing when both are fine. */
export function describeBrushHints(hints) {
  const { now, redraw } = hints ?? {};
  const lines = [];
  if (now?.type === "wear") lines.push(`${brushChoice(now)}: about ${times(now.gain)} the Q in ${now.minutes} min.`);
  if (now?.type === "milestone") {
    lines.push(`${brushChoice(now)} until ${formatQ(now.amount)} ${now.currency} (about ${formatDuration(now.seconds)}), buy ${
      now.currency} Concept milestone ${now.level}, then switch back: about ${times(now.gain)} the Q in ${now.minutes} min.`);
  }
  if (redraw && redraw.preset != null && now?.type === "wear" && redraw.preset === now.preset) {
    lines.push(`Set it for redraws too, because a redraw loads preset ${redraw.loads}.`);
  } else if (redraw) {
    const loads = `A redraw loads Brush preset ${redraw.loads} (${redraw.loaded.map(brush => brushEffects(brush.effects)).join(" + ")}).`;
    const better = redraw.brushes.map(brush => brushEffects(brush.effects)).join(" + ");
    lines.push(`${loads} ${redraw.preset == null ? `Save ${better} in it` : `Set preset ${redraw.preset} (${better}) for redraws`}: about ${times(redraw.gain)} the Q in the first ${redraw.minutes} min.`);
  }
  return lines.join(" ");
}

/** What the redraw forecast assumes about Brushes. Nothing to say when no other Brush could change Q. */
function brushNote(brushes) {
  if (!brushes) return [];
  const worn = brushEffects(brushes.equippedEffects);
  return [`Assumes ${worn ? `the equipped Brush effects stay on: ${worn}` : "no Brush that raises Q or Concepts is equipped"}. ${brushes.automatic
    ? "Your presets switch by themselves, so the real Q will differ." : "Switching a preset, by hand or by timer, changes this forecast."}`];
}

export const readySkipHeadline = count => (count === 1 ? "Use Temporal Skip, then redraw" : `Use ${count} Temporal Skips, then redraw`);

const saveSkipsSentence = count => (count > 0
  ? ` Save your ${count === 1 ? "ready Temporal Skip" : `${count} ready Temporal Skips`} for the next run.`
  : "");

const skillJumpSentence = ({ levels, skills, nextRun }) => `Redrawing buys ${levels} skill ${
  levels === 1 ? "level" : "levels"} across ${skills} ${skills === 1 ? "skill" : "skills"}, raising the next run to about ${
  formatQ(nextRun.perHour)} Q per hour in ${formatDuration(nextRun.seconds)} (same board).`;

/** When to redraw if the ready Temporal Skips stay unused, or nothing when that forecast is missing. */
export function describeTimingWithoutSkips(timing) {
  if (!timing?.best) return "";
  const { status, current, best } = timing;
  const now = `Without Temporal Skips: ${formatQ(current.perHour)} Q per hour`;
  if (status === "now") return `${now}, and waiting does not raise it.`;
  return `${now} now, ${status === "rising" ? "still rising" : "peaking"} at ${formatQ(best.perHour)} in about ${formatDuration(best.seconds)}.`;
}

/** What the redraw forecast counts and leaves out. */
export const timingAssumptions = ({ overheadSeconds, brushes, readyTimeSkips = 0, holdTimeSkips = false, saveTimeSkips = 0 }) => [
  `Counts ${formatDuration(overheadSeconds)} to find the next board. Assumes no further wins, upgrades or manual Concept milestones in this run.`,
  ...(readyTimeSkips > 0 ? [`Includes ${readyTimeSkips === 1 ? "1 ready Temporal Skip" : `${readyTimeSkips} ready Temporal Skips`}${holdTimeSkips ? ", kept until the redraw" : ""}.`] : []),
  ...(saveTimeSkips > 0 ? [`Keeps ${saveTimeSkips === 1 ? "1 ready Temporal Skip" : `${saveTimeSkips} ready Temporal Skips`} for the next run.`] : []),
  ...brushNote(brushes),
];

/** Why the best moment of an early run is no advice yet. */
const earlyReason = ({ early, best }) => early.board
  ? `It has no ${early.missing} Concept yet. With the wins still to come, the forecast for this board is ${formatQ(early.board.quintessence)} Q after ${
    formatDuration(early.board.seconds)}, or ${formatQ(early.board.perHour)} Q per hour, against ${formatQ(best.perHour)} at its best without them. Redraw only if you can no longer win here.`
  : `It has no ${early.missing} Concept yet and would pay ${formatQ(best.quintessence)} Q, against ${
  formatQ(early.averageQuintessence)} Q for your average redraw. The forecast leaves out the wins still to come. Redraw only if you can no longer win here.`;

/** The game saves more often than this while it runs. An older save no longer tells how the run is doing now. */
const LIVE_SAVE_MS = 10 * 60_000;

/**
 * The dashboard's headline and the sentence under it. The forecast starts at the save, so the countdown does too.
 * An old save gets the plain estimate, because the game may have been closed since.
 */
export function redrawVerdict(timing, savedAt, now) {
  if (!timing?.best) return { headline: "When to redraw", lead: timingSummary(timing)[0] };
  if (timing.early) return { headline: "Keep playing this run", lead: earlyReason(timing) };
  const { status, current, best, gain, readyTimeSkips = 0, holdTimeSkips = false, saveTimeSkips = 0, skillUpgrades = null } = timing;
  const rate = `${formatQ(current.perHour)} to ${formatQ(best.perHour)} Q per hour, ${times(gain)} the current rate`;
  if (status === "now") {
    if (skillUpgrades) {
      return {
        headline: readyTimeSkips > 0 ? readySkipHeadline(readyTimeSkips) : "Redraw now",
        lead: `${skillJumpSentence(skillUpgrades)}${saveSkipsSentence(saveTimeSkips)}`,
      };
    }
    return readyTimeSkips > 0
      ? { headline: readySkipHeadline(readyTimeSkips),
        lead: `Waiting after using ${readyTimeSkips === 1 ? "it" : "them"} no longer raises Q per hour. This run earns ${formatQ(current.perHour)} Q per hour.` }
      : { headline: "Redraw now", lead: `Waiting no longer raises Q per hour. This run earns ${formatQ(current.perHour)} Q per hour.${saveSkipsSentence(saveTimeSkips)}` };
  }
  if (status === "rising") return { headline: "Keep this run", lead: `Q per hour still rises ${formatDuration(best.seconds)} from now, from ${rate}.` };
  const age = now - savedAt;
  const lead = `Waiting raises this run from ${rate}. After that, the rate falls.${holdTimeSkips ? " Keep your ready Temporal Skips until then." : ""}`;
  if (!(age >= 0 && age < Math.max(LIVE_SAVE_MS, best.seconds * 1000))) return { headline: `Redraw in about ${formatDuration(best.seconds)}`, lead: `${lead} Counted from the last save.` };
  const left = Math.ceil(best.seconds - age / 1000);
  if (left <= 0) return { headline: readyTimeSkips > 0 ? readySkipHeadline(readyTimeSkips) : "Redraw now", lead: "The best moment forecast from the last save has come." };
  return { headline: left < 3600 ? `Redraw in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : `Redraw in about ${formatDuration(left)}`, lead };
}

/** The verdict first, then the numbers behind it. */
export function timingSummary(timing) {
  if (!timing) return ["Open the game once so its active Steam slot can be read."];
  if (timing.status === "unsupported") return ["Redraw timing is not available for this save."];
  if (timing.status === "no_q") return ["This run has no Quintessence yet, so keep playing it."];
  const { current, best, elapsedSeconds, readyTimeSkips = 0, saveTimeSkips = 0, skillUpgrades = null } = timing;
  const headline = timing.early ? `Keep playing this run. ${earlyReason(timing)}` : {
    now: skillUpgrades
      ? `${readyTimeSkips > 0 ? readySkipHeadline(readyTimeSkips) : "Redraw now"}. ${skillJumpSentence(skillUpgrades)}${saveSkipsSentence(saveTimeSkips)}`
      : readyTimeSkips > 0
        ? `${readySkipHeadline(readyTimeSkips)}. Waiting no longer raises Q per hour.`
        : `Redraw now. Waiting no longer raises Q per hour.${saveSkipsSentence(saveTimeSkips)}`,
    wait: `Redraw in about ${formatDuration(best.seconds)}.`,
    rising: `Keep this run. Q per hour still rises ${formatDuration(best.seconds)} from now.`,
  }[timing.status];
  return [
    headline,
    `Now: ${formatQ(current.quintessence)} Q after ${formatDuration(elapsedSeconds)}, ${formatQ(current.perHour)} Q per hour.`,
    ...(timing.status === "now" ? [] : [`Then: ${formatQ(best.quintessence)} Q, ${formatQ(best.perHour)} Q per hour (${times(timing.gain)} the current rate).`]),
    ...timingAssumptions(timing),
  ];
}

/** Q after a closed stretch, then what the game would have bought while running. */
export function closedGameSummary(closed) {
  if (!closed) return ["Open the game once so its active Steam slot can be read."];
  if (closed.status === "unsupported") return ["This forecast is not available for this save."];
  if (closed.status === "no_q") return ["This save gains no Q, with the game closed or running."];
  const { seconds, quintessence, runningQuintessence, gain, missed } = closed;
  const levels = missed.map(({ currency, level, seconds: at }) => `${currency} ${level} (${at < 60 ? "now" : `in ${formatDuration(at)}`})`);
  return [
    `Closed for ${formatDuration(seconds)}: ${formatQ(quintessence)} Q.`,
    ...(levels.length ? [`Left running: ${formatQ(runningQuintessence)} Q (${times(gain)}). It would buy ${levels.join(", ")}. A closed game buys no Concept milestones.`]
      : ["Leaving the game running adds nothing: no automatic Concept milestone falls in this time."]),
    "Counted from the last save. Assumes no wins, upgrades, manual Concept milestones or Temporal Skips.",
  ];
}

const brushStatus = {
  unsupported: "This forecast is not available for this save.",
  locked: "This universe does not allow Brush changes.",
  no_brushes: "No Brush in your inventory raises Q or Concepts yet. Claim one after beating an Artist.",
};
const swapLines = swaps => swaps.map(({ minute, brushes }) => `${minute === 0 ? "Now" : `After ${minute} min`}: ${brushNames(brushes)}.`);
const swapHelp = timers => (timers ? "Save each choice as a Brush preset and enter its minutes under Equip in X minutes. Start all timers together."
  : "Switch by hand at these times. Preset timers unlock with Advanced Brush Settings.");

/** Brush swaps until the redraw: the gain, one line per swap, then what the forecast leaves out. */
export function brushPlanSummary(plan) {
  if (!plan) return ["Open the game once so its active Steam slot can be read."];
  if (brushStatus[plan.status]) return [brushStatus[plan.status]];
  const { minutes, current, planned, single, swaps, timers } = plan;
  const time = formatDuration(minutes * 60);
  if (swaps.length === 1) return [`Wear one choice for all ${time}: ${formatQ(planned)} Q.`, `${brushNames(swaps[0].brushes)}.`,
    `With the Brushes equipped now: ${formatQ(current)} Q.`, BRUSH_LIMITS];
  return [
    `${swaps.length - 1} ${swaps.length === 2 ? "swap" : "swaps"} in ${time}: ${formatQ(planned)} Q.`,
    ...swapLines(swaps),
    `Without swaps: ${formatQ(single)} Q with the best single choice, ${formatQ(current)} Q with the Brushes equipped now.`,
    swapHelp(timers),
    BRUSH_LIMITS,
  ];
}

/** The fastest way through the next softcaps, with the wait each simpler choice would take. */
export function softcapPlanSummary(plan) {
  if (!plan) return ["Open the game once so its active Steam slot can be read."];
  if (brushStatus[plan.status]) return [brushStatus[plan.status]];
  const { tier, currentTier, goal, seconds, swaps, singleSeconds, currentSeconds, timers } = plan;
  const target = `Softcap ${tier} (${formatQ(goal)} Q, now at softcap ${currentTier})`;
  if (plan.status === "out_of_reach") return [`${target} is more than 3 days away with any of your Brushes.`, BRUSH_LIMITS];
  const wait = value => (value == null ? "more than 3 days" : value < 60 ? "under a minute" : formatDuration(value));
  const current = `With the Brushes equipped now: ${wait(currentSeconds)}.`;
  if (swaps.length === 1) return [`${target} in ${wait(seconds)} without a swap.`, `Wear ${brushNames(swaps[0].brushes)}.`, current, BRUSH_LIMITS];
  return [`${target} in ${wait(seconds)} with ${swaps.length - 1} ${swaps.length === 2 ? "swap" : "swaps"}.`, ...swapLines(swaps),
    `Without swaps: ${wait(singleSeconds)} with the best single choice.`, current, swapHelp(timers), BRUSH_LIMITS];
}
const BRUSH_LIMITS = "Counted from the last save. Assumes no wins, upgrades, manual Concept milestones or Temporal Skips, and ignores currency rewards on Brushes.";
