// @ts-check
/** One sentence on how far the sampled boards support the first row, or an empty string. */
export function qLeaderNote({ leader, boardsPerSetting }) {
  if (leader?.status === "clear") return "Clear leader at 95% confidence across all compared settings.";
  if (leader?.status === "tied") {
    const others = leader.tied === 1 ? "1 other setting is" : `${leader.tied} other settings are`;
    return `No clear leader: ${others} within sampling error after ${boardsPerSetting} boards. Compare more boards to separate them.`;
  }
  if (leader?.status === "unresolved") return "The lead could not be tested. Some boards end without Q, or one board per setting is too few.";
  return "";
}

/** The 95% range of a setting's Q relative to the leader, such as "82%–104%". */
export function qRatioRange(row) {
  const interval = row?.qRatioInterval;
  if (!interval) return "";
  const percent = value => (value >= 100 ? `${value.toPrecision(3)}x` : value < 0.0005 ? "<0.1%" : `${(100 * value).toFixed(value < 0.1 ? 1 : 0)}%`);
  return `${percent(interval.lower)}–${percent(interval.upper)}`;
}

const percentChange = ratio => (ratio >= 10 ? `${ratio.toPrecision(3)}x` : `${ratio >= 1 ? "+" : "−"}${Math.abs(100 * (ratio - 1)).toFixed(1)}%`);
const minimumsLabel = minimums => (minimums ? ["rough", "framed", "opus", "masterpiece"].map(key => minimums[key] ?? 0).join("/") : "none");

/** The current step of a preset search. */
export function optimizerProgress(progress) {
  const { stage, round, total, completed, accepted = 0, elapsedMs, budgetMs } = progress;
  const time = budgetMs ? ` · ${Math.round(elapsedMs / 1000)} of ${Math.round(budgetMs / 1000)} s` : "";
  const kept = accepted ? ` · ${accepted} kept` : "";
  const step = {
    minimums: `Choosing minimums from ${total} allowed settings`,
    screening: `Round ${round}: tried ${completed} of ${total} changes`,
    narrowing: `Round ${round}: comparing ${total} promising changes`,
    confirming: `Round ${round}: confirming ${total} on new boards`,
    accepted: `Round ${round}: kept ${progress.label}`,
    verifying: "Comparing the result with the starting preset",
  }[stage] ?? stage;
  return `${step}${kept}${time}`;
}

/** Verdict first, then the kept changes and how much was searched. */
export function optimizerSummary(result) {
  if (result.status === "steam_only") return ["Load a full Steam save to search presets."];
  if (result.status === "no_allowed_setting") return ["No Targeted Redraw setting is allowed for this loadout."];
  const { verification: check, coverage, accepted, stopped } = result;
  const range = check ? `${percentChange(check.lower)} to ${percentChange(check.upper)}` : "";
  const ended = {
    no_better_change: "No further single change held up.",
    time_budget: "The search time ran out. A longer search may find more.",
    no_changes_available: "This save has no loadout slots to change.",
    no_q_forecast: "Some boards end without Q, so changes cannot be compared.",
    round_limit: "The search reached its round limit.",
  }[stopped];
  const headline = result.status === "improved"
    ? `Q ${percentChange(check.ratio)} against the starting preset on ${check.boards} new boards (95% range ${range}).`
    : result.status === "unconfirmed"
      ? `Changes found, but the final check on new boards could not confirm a gain${range ? ` (95% range ${range})` : ""}. Keep the starting preset or search longer.`
      : "Keep the starting preset. No change showed a confirmed gain.";
  return [
    headline,
    ...accepted.map(item => item.label),
    `Minimums: ${minimumsLabel(result.minimums)}${minimumsLabel(result.minimums) !== minimumsLabel(result.originalMinimums) ? ` (started at ${minimumsLabel(result.originalMinimums)})` : ""}`,
    `Tried ${coverage.screened} of ${coverage.proposed} proposed changes on ${coverage.boardsFarmed} boards. ${ended}`,
  ];
}
