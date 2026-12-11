export function formatDecisionMarkdown(analysis) {
  if (!analysis) return "";
  const target = analysis.target?.name ?? analysis.targetId ?? "unknown";
  const rate = analysis.simulation?.winRate != null ? `${(analysis.simulation.winRate * 100).toFixed(1)}%` : "—";
  const p90 = analysis.simulation?.p90Seconds != null ? `${analysis.simulation.p90Seconds.toFixed(1)}s` : "—";
  const action = analysis.recommendation?.action ?? analysis.strategicPlan?.decision?.action ?? "—";
  const headline = analysis.recommendation?.headline ?? analysis.recommendation?.reason ?? "—";
  const lines = [
    `# Rejected Draft Simulator — Decision report`,
    "",
    `- **Model version:** ${analysis.modelVersion ?? "unknown"}`,
    `- **Selected target:** ${target}`,
    `- **Target win chance:** ${rate} (p90: ${p90})`,
    `- **Recommended next move:** **${action}** — ${headline}`,
  ];
  if (analysis.currentRun?.targets?.length) {
    lines.push("", "## Current board", "", "| Opponent | Rarity | Win chance | p90 |", "| --- | --- | --- | --- |");
    for (const row of analysis.currentRun.targets.slice(0, 25)) {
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
