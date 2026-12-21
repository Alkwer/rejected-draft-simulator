// @ts-check
/** Text for redraw timing and the run journal, shared by the dashboard, CLI and phone alerts. */

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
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

/** The verdict first, then the numbers behind it. */
export function timingSummary(timing) {
  if (!timing) return ["Open the game once so its active Steam slot can be read."];
  if (timing.status === "unsupported") return ["Redraw timing is not available for this save."];
  if (timing.status === "no_q") return ["This run has no Quintessence yet, so keep playing it."];
  const { current, best, elapsedSeconds, overheadSeconds } = timing;
  const headline = {
    now: "Redraw now. Waiting no longer raises Q per hour.",
    wait: `Redraw in about ${formatDuration(best.seconds)}.`,
    rising: `Keep this run. Q per hour still rises ${formatDuration(best.seconds)} from now.`,
  }[timing.status];
  return [
    headline,
    `Now: ${formatQ(current.quintessence)} Q after ${formatDuration(elapsedSeconds)}, ${formatQ(current.perHour)} Q per hour.`,
    ...(timing.status === "now" ? [] : [`Then: ${formatQ(best.quintessence)} Q, ${formatQ(best.perHour)} Q per hour (${times(timing.gain)} the current rate).`]),
    `Counts ${formatDuration(overheadSeconds)} to find the next board. Assumes no further wins, upgrades or manual Concept milestones in this run.`,
  ];
}
