export function formatDecisionMarkdown(analysis) {
  if (!analysis) return "";
  const target = analysis.target?.name ?? analysis.target?.id ?? analysis.targetId ?? "unknown";
  const result = analysis.result ?? analysis.simulation ?? {};
  const rate = result.winRate != null ? `${(result.winRate * 100).toFixed(1)}%` : "—";
  const p90 = result.p90Seconds != null ? `${result.p90Seconds.toFixed(1)}s` : "—";
  const trials = result.trials != null ? ` (${result.wins ?? 0}/${result.trials} trials)` : "";
  const modelVersion = analysis.replayIdentity?.modelVersion ?? analysis.modelVersion ?? "unknown";
  const { nextAction } = analysis;
  const action = nextAction?.title ?? analysis.recommendation?.action ?? analysis.strategicPlan?.approach?.decision ?? "—";
  const detail = nextAction?.detail
    ?? analysis.recommendation?.headline
    ?? analysis.recommendation?.targetName
    ?? analysis.recommendation?.reason
    ?? "—";
  const lines = [
    "# Rejected Draft Simulator — Decision report",
    "",
    `- **Model version:** ${modelVersion}`,
    `- **Selected target:** ${target}`,
    `- **Target win chance:** ${rate}${trials} (p90: ${p90})`,
    `- **Recommended next move:** **${action}** — ${detail}`,
  ];
  const boardRows = analysis.activeSketches ?? analysis.currentRun?.targets ?? [];
  if (boardRows.length) {
    lines.push("", "## Current board", "", "| Opponent | Rarity | Win chance | p90 |", "| --- | --- | --- | --- |");
    for (const row of boardRows.slice(0, 25)) {
      const win = row.winRate != null ? `${(row.winRate * 100).toFixed(1)}%` : "—";
      const time = row.p90Seconds != null ? `${row.p90Seconds.toFixed(1)}s` : "—";
      lines.push(`| ${String(row.name ?? row.id).replaceAll("|", "\\|")} | ${row.rarity ?? "—"} | ${win} | ${time} |`);
    }
  }
  return lines.join("\n") + "\n";
}

function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function initDecisionExport({ getAnalysis, onStatus }) {
  const mdButton = document.querySelector("#exportDecisionMarkdown");
  const jsonButton = document.querySelector("#exportDecisionJson");
  if (!mdButton || !jsonButton) return () => {};

  const update = () => {
    const ready = Boolean(getAnalysis());
    mdButton.disabled = !ready;
    jsonButton.disabled = !ready;
  };
  mdButton.addEventListener("click", () => {
    const analysis = getAnalysis();
    if (!analysis) return;
    downloadText("decision-report.md", formatDecisionMarkdown(analysis), "text/markdown;charset=utf-8");
    onStatus?.("Exported decision-report.md.");
  });
  jsonButton.addEventListener("click", () => {
    const analysis = getAnalysis();
    if (!analysis) return;
    downloadText("decision-report.json", JSON.stringify(analysis, null, 2) + "\n", "application/json;charset=utf-8");
    onStatus?.("Exported decision-report.json.");
  });
  update();
  return update;
}
