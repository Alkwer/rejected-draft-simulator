// @ts-check
import { qLeaderNote, qRatioRange } from "../web/q-leader.js";
import { formatNiceNumber } from "./cli-convenience.js";
import { ANALYSIS_MODEL_VERSION } from "./model-version.js";

function mdCell(value) {
  return String(value ?? "—").replaceAll("|", "\\|").replaceAll("\n", " ");
}

function mdTable(headers, rows) {
  const lines = [
    `| ${headers.map(mdCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) lines.push(`| ${row.map(mdCell).join(" | ")} |`);
  return lines.join("\n");
}

function pct(value, digits = 1) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—";
}

function compactAmount(value) {
  const match = String(value ?? "").match(/^(\d+(?:\.\d+)?)e([+-]?\d+)$/i);
  if (!match) return String(value ?? "0");
  return `${Number(match[1]).toFixed(2)}e${Number(match[2])}`;
}

export function renderTargetsMarkdown(targets) {
  const rows = targets.map(s => [s.id, s.rarity, s.name]);
  return `# Targets (${targets.length})\n\n${mdTable(["ID", "Rarity", "Name"], rows)}`;
}

function patchFailureDetails(failure) {
  if (failure.code === "stat_mismatch") {
    return `${failure.targetId}.${failure.stat}: expected ${failure.expected}, got ${failure.actual}`;
  }
  return failure.message ?? failure.targetId ?? failure.version ?? "unknown";
}

export function renderPatchSanityMarkdown(sanity) {
  const failures = sanity.failures ?? [];
  const lines = [
    `# Patch sanity (${sanity.ok ? "PASS" : "FAIL"})`,
    "",
    `- **Model version:** ${ANALYSIS_MODEL_VERSION}`,
    `- **Version:** ${sanity.version ?? "unknown"}`,
    ...(sanity.platform ? [`- **Platform:** ${sanity.platform}`] : []),
    `- **Checked targets:** ${sanity.checkedTargets ?? 0}`,
    `- **Failures:** ${failures.length || "none"}`,
  ];
  if (failures.length) {
    lines.push("", mdTable(
      ["Code", "Target", "Details"],
      failures.map(failure => [failure.code ?? "failure", failure.targetId ?? "—", patchFailureDetails(failure)]),
    ));
  }
  return lines.join("\n");
}

function inspectedSketch(item) {
  if (!item) return "none";
  const progress = item.rewardProgress;
  return progress ? `${item.id} [${item.rarity}] ${progress.totalVictories}/${progress.maxVictories}` : `${item.id} [${item.rarity}]`;
}

export function renderSaveInspectionMarkdown(analysis) {
  const active = analysis.run?.active ?? {};
  const remaining = active.remaining ?? [];
  const lines = [
    "# Save inspection",
    "",
    `- **Save version:** ${analysis.saveVersion ?? "unknown"}`,
    `- **Phase:** ${analysis.run?.phase ?? "unknown"}`,
    `- **Recommended stats source:** ${analysis.stats?.recommendedSource ?? "unknown"}`,
    `- **Target:** ${inspectedSketch(active.target)}`,
    `- **Defeated this run:** ${active.defeated?.length ?? 0}`,
    `- **Hidden:** ${active.hidden?.length ?? 0}`,
    ...(active.unrevealed?.length ? [`- **Not revealed yet:** ${active.unrevealed.length}`] : []),
    `- **Remaining unbeaten:** ${remaining.length}`,
  ];
  if (remaining.length) {
    lines.push("", mdTable(
      ["Sketch", "Rarity", "Victories"],
      remaining.map(item => [
        item.id, item.rarity,
        item.rewardProgress ? `${item.rewardProgress.totalVictories}/${item.rewardProgress.maxVictories}` : "—",
      ]),
    ));
  }
  if (analysis.warnings?.length) {
    lines.push("", "## Warnings", ...analysis.warnings.map(w => `- ${w.message ?? w}`));
  }
  return lines.join("\n");
}

export function renderQPresetsMarkdown(plan) {
  const horizonHours = (plan.qHorizonSeconds ?? 86_400) / 3600;
  const lines = [
    `# Most Q redraw settings (model ${ANALYSIS_MODEL_VERSION})`,
    "",
    `- **Status:** ${plan.status}`,
    `- **Boards per setting:** ${plan.boardsPerSetting ?? 0}`,
    `- **Basis:** ${plan.qBasis ?? "multipliers"}${plan.qBasis === "synthesis" ? ` (${Number.isInteger(horizonHours) ? horizonHours : horizonHours.toFixed(1)}h)` : ""}`,
    `- **Targeted Redraw threshold:** ${pct(plan.minimumChanceThreshold, 2)}`,
    ...(plan.skillPurchases?.applied ? [`- **Post-redraw Q purchases (${plan.skillPurchases.strategy}):** +${plan.skillPurchases.totalLevels} levels across ${plan.skillPurchases.skillsPurchased} skills (spent ${compactAmount(plan.skillPurchases.spentQuintessence)} Q)`] : []),
    ...(plan.workersUsed ? [`- **Workers used:** ${plan.workersUsed}`] : []),
    "",
  ];
  const headers = plan.qBasis === "synthesis"
    ? ["Preset", "Minimums", "Chance", "Maxed", "Geom. Q", "Mean Q", "Softcap", "Milestones", "vs Best", "95% range"]
    : ["Preset", "Minimums", "Chance", "Maxed", "vs Best", "95% range"];
  const rows = (plan.rows ?? []).map(row => {
    if (!row.allowed) {
      const blocked = `blocked (${(row.reasons ?? []).join(", ") || "threshold"})`;
      return plan.qBasis === "synthesis"
        ? [row.preset, row.minimums, pct(row.minimumChance, 2), blocked, "—", "—", "—", "—", "—", "—"]
        : [row.preset, row.minimums, pct(row.minimumChance, 2), blocked, "—", "—"];
    }
    const vsBest = row === plan.best ? "best"
      : row.qRatioToBest != null && row.qRatioToBest < 0.5
        ? `${row.qRatioToBest.toFixed(2)}x Q`
        : `${(100 * (row.qVersusBest ?? 0)).toFixed(1)}%${row.tiedWithBest ? " (tied)" : ""}`;
    const maxed = `${row.maxed?.toFixed(1) ?? "0"} / ${row.boardSize?.toFixed(1) ?? "0"}`;
    if (plan.qBasis === "synthesis") {
      const softcap = row.softcapSeconds == null ? "no softcap" : `${(row.softcapSeconds / 3600).toFixed(1)}h`;
      return [
        row.preset, row.minimums, pct(row.minimumChance, 2), maxed,
        compactAmount(row.geometricMeanQ), compactAmount(row.expectedQ),
        softcap, row.avgMilestones?.toFixed(1) ?? "—", vsBest, qRatioRange(row) || "—",
      ];
    }
    return [row.preset, row.minimums, pct(row.minimumChance, 2), maxed, vsBest, qRatioRange(row) || "—"];
  });
  lines.push(mdTable(headers, rows));
  if (plan.best) {
    lines.push("", `**Best:** \`${plan.best.preset}\` with \`${plan.best.minimums}\` (Rough/Framed/Opus/Masterpiece).`);
    const note = qLeaderNote(plan);
    if (note) lines.push("", note);
  }
  return lines.join("\n");
}

export function renderGeneratedPresetMarkdown(generated) {
  const { summary } = generated;
  const lines = [
    `# Generated Auto Preset (${generated.goal === "target" ? `Target: ${generated.targetName}` : "Most Q"})`,
    "",
    `- **Skipped (priority 0):** ${summary.skippedCount} sketches`,
    `- **Auto Boosters:** ${summary.boosters.join(", ") || "none"}`,
    `- **Auto Erasers:** ${summary.erasers.join(", ") || "none"}`,
    `- **Auto Swappers:** ${summary.swappers.join(", ") || "none"}`,
    "",
    "## Guarantees & Banishes",
    "",
    mdTable(
      ["Rarity", "Guaranteed", "Banished"],
      ["scrap", "rough", "framed", "opus", "masterpiece"].map(rarity => [
        rarity,
        (summary.guarantees[rarity] ?? []).join(", ") || "—",
        (summary.banished[rarity] ?? []).join(", ") || "—",
      ]),
    ),
  ];
  if (summary.recommendedMinimums?.length) {
    lines.push("", "## Allowed Targeted Redraw frontier", "", ...summary.recommendedMinimums.map(item => `- \`${item.label}\``));
  }
  return lines.join("\n");
}

export function renderCalibrationMarkdown({ statSource, calibration }) {
  const lines = [
    `# Calibration report (model ${ANALYSIS_MODEL_VERSION})`,
    "",
    `- **Stats source:** ${statSource}`,
    `- **Patch sanity:** ${calibration.patchSanity?.ok ? "PASS" : "FAIL"}`,
    `- **Observed logs analyzed:** ${calibration.samples?.length ?? 0}`,
  ];
  if (calibration.deviations?.length) {
    lines.push("", "## Deviations", ...calibration.deviations.map(d => `- **${d.code ?? "mismatch"}:** ${d.message ?? JSON.stringify(d)}`));
  }
  return lines.join("\n");
}

export function renderCurrentRunMarkdown({ currentRun, recommendation, statSource, targetId }) {
  const lines = [
    `# Current run report (model ${ANALYSIS_MODEL_VERSION})`,
    "",
    `- **Stats source:** ${statSource}`,
    ...(targetId ? [`- **Selected target:** \`${targetId}\``] : []),
    ...(recommendation ? [`- **Recommendation:** **${recommendation.action}** — ${recommendation.headline ?? recommendation.reason ?? ""}`] : []),
    "",
    mdTable(
      ["Sketch", "Rarity", "Win rate", "p90", "Main problem"],
      (currentRun.targets ?? []).map(row => [
        row.name ?? row.id,
        row.rarity ?? "—",
        pct(row.winRate),
        row.p90Seconds != null ? `${row.p90Seconds.toFixed(1)}s` : "—",
        row.topFailure ?? row.topVictory ?? "—",
      ]),
    ),
  ];
  return lines.join("\n");
}

export function renderRedrawPlanMarkdown({ target, redrawPlan }) {
  const lines = [
    `# Redraw plan${target ? ` — ${target.name}` : ""}`,
    "",
    `- **Mode:** ${redrawPlan.mode ?? "targeted_redraw"}`,
    ...(redrawPlan.currentRunDecision ? [`- **Current board decision:** **${redrawPlan.currentRunDecision.decision}**`] : []),
    ...(redrawPlan.odds?.targetChance != null ? [`- **Target odds per redraw:** ${pct(redrawPlan.odds.targetChance, 2)}`] : []),
  ];
  if (redrawPlan.recommendations?.length) {
    lines.push("", mdTable(
      ["Setting", "Target chance", "Opus avg", "Notes"],
      redrawPlan.recommendations.map(r => [
        r.label ?? r.name ?? "—",
        pct(r.targetChance, 2),
        r.expectedOpus?.toFixed(2) ?? "—",
        r.note ?? "—",
      ]),
    ));
  }
  return lines.join("\n");
}

export function renderExplainMarkdown({ target, statSource, explanation }) {
  const lines = [
    `# Target explanation — ${target.name} (\`${target.id}\`)`,
    "",
    `- **Stats source:** ${statSource}`,
    "",
    "## Interactions",
    ...((explanation.interactions ?? []).length
      ? explanation.interactions.map(item => `- **${item.title}** (\`${item.code}\`): ${item.detail}`)
      : ["- none"]),
  ];
  if (explanation.thresholds?.length) {
    lines.push("", "## Thresholds", "", mdTable(
      ["Stat", "Current", "Target", "Status"],
      explanation.thresholds.map(t => [t.label ?? t.stat, formatNiceNumber(t.current), formatNiceNumber(t.target), t.met ? "met" : "gap"]),
    ));
  }
  return lines.join("\n");
}

export function renderBuildAdviceMarkdown({ target, statSource, advice }) {
  const lines = [
    `# Build advice — ${target.name} (\`${target.id}\`)`,
    "",
    `- **Stats source:** ${statSource}`,
    `- **Strategy:** ${advice.targetPlan?.strategy ?? "—"}`,
    "",
    "## Priority stats",
    "",
    mdTable(
      ["Stat", "Weight", "Current"],
      (advice.targetPlan?.priorityStats ?? []).slice(0, 10).map(item => [item.stat, item.weight, formatNiceNumber(item.current)]),
    ),
  ];
  if (advice.biggestProblems?.length) {
    lines.push("", "## Biggest problems", ...advice.biggestProblems.map(p => `- **${p.stat}:** ${formatNiceNumber(p.current)} / ${formatNiceNumber(p.target)} (${pct(p.severity)})`));
  }
  return lines.join("\n");
}

export function renderStrategyPlanMarkdown({ target, statSource, strategicPlan }) {
  const approach = strategicPlan.approach ?? {};
  const lines = [
    `# Strategy plan — ${target.name} (\`${target.id}\`)`,
    "",
    `- **Stats source:** ${statSource}`,
    ...(strategicPlan.profile ? [`- **Profile:** ${strategicPlan.profile.label} (\`${strategicPlan.profile.id}\`) · Mode: ${strategicPlan.profile.mode?.label ?? "—"}`] : []),
    `- **Approach decision:** **${approach.decision ?? "—"}**${approach.winRate ? ` (${pct(approach.winRate.current)} / target ${pct(approach.winRate.target)})` : ""}`,
    ...(strategicPlan.softcap ? [`- **Softcap vs redraw:** **${strategicPlan.softcap.decision}** (${strategicPlan.softcap.reason ?? ""})`] : []),
    ...(strategicPlan.farmPlan ? [`- **Farm plan:** **${strategicPlan.farmPlan.decision ?? "—"}**`] : []),
  ];
  if (strategicPlan.opusValues?.length) {
    lines.push("", "## Top Opus value", "", mdTable(
      ["Sketch", "Score", "Currency score", "Best stats"],
      strategicPlan.opusValues.slice(0, 8).map(o => [
        o.name ?? o.id,
        o.score != null ? String(o.score) : "—",
        o.currencyScore != null ? String(o.currencyScore) : "—",
        (o.bestStats ?? []).map(r => `${r.statName} ${r.amount >= 0 ? "+" : ""}${r.amount}`).join(", ") || "none",
      ]),
    ));
  }
  return lines.join("\n");
}

export function renderRedrawFarmMarkdown({ target, goal, redrawFarmPlan }) {
  const lines = [
    `# Redraw farm plans — ${target.name} (${pct(goal)} goal)`,
    "",
    `- **Status:** ${redrawFarmPlan.status}`,
  ];
  if (redrawFarmPlan.plans?.length) {
    lines.push("", mdTable(
      ["Required sketches", "Board odds", "Route", "Target win chance"],
      redrawFarmPlan.plans.map(plan => [
        plan.required.map(s => s.name).join(" + "),
        `${pct(plan.boardOdds.rate, 3)} (${plan.boardOdds.hits}/${plan.boardOdds.draws})`,
        [...plan.stages.map(s => `${s.name} x${s.wins}`), `Fight ${target.name}`].join(" -> "),
        pct(plan.targetWinRate),
      ]),
    ));
  }
  return lines.join("\n");
}
