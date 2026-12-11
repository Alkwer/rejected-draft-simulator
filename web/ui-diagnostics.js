function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function collectUiDiagnostics() {
  const diagnostics = [];
  const requiredIds = [
    "resourceStrip",
    "farmPlanner",
    "saveInput",
    "saveFile",
    "targetSelect",
    "trialsSelect",
    "densityModeSelect",
    "activeSketches",
    "strategyPresetButtons",
    "uiDiagnosticsPanel",
    "uiDiagnosticsBadge",
    "uiDiagnosticsList",
    "advancedTools",
  ];
  for (const id of requiredIds) {
    if (!document.getElementById(id)) {
      diagnostics.push({
        severity: "error",
        title: `Missing #${id}`,
        detail: "A required UI surface is missing from the page.",
      });
    }
  }

  const namelessControls = [...document.querySelectorAll("button,input,select,textarea")]
    .filter((control) => !control.closest("[hidden]"))
    .filter((control) => {
      if (control.getAttribute("aria-labelledby")?.split(/\s+/).some(id => document.getElementById(id)?.textContent.trim())) return false;
      if ([...(control.labels ?? [])].some(label => label.textContent.trim())) return false;
      const aria = control.getAttribute("aria-label")?.trim();
      const title = control.getAttribute("title")?.trim();
      const text = control.matches("button") && control.textContent.trim();
      return !aria && !title && !text;
    });
  if (namelessControls.length > 0) {
    diagnostics.push({
      severity: "warning",
      title: "Missing accessible labels",
      detail: `${namelessControls.length} controls need an accessible name.`,
    });
  }

  const tooltipGaps = [...document.querySelectorAll(".icon-only, .protocol-card, [data-strategy-preset], #clearRouteButton")]
    .filter((control) => !control.dataset.tooltip);
  if (tooltipGaps.length > 0) {
    diagnostics.push({
      severity: "warning",
      title: "Missing tooltips",
      detail: `${tooltipGaps.length} icon/planner controls need sketchbook tooltips.`,
    });
  }

  const bodyColor = window.getComputedStyle(document.body).backgroundColor;
  if (bodyColor === "rgb(255, 255, 255)" || bodyColor === "rgb(251, 249, 246)") {
    diagnostics.push({
      severity: "error",
      title: "Light page background",
      detail: `Body background is ${bodyColor}; expected the dark paper token.`,
    });
  }

  const viewportWidth = document.documentElement.clientWidth;
  const overflowItems = [...document.body.querySelectorAll("*")]
    .filter((element) => !element.closest(".table-wrap"))
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && (rect.right > viewportWidth + 2 || rect.left < -2));
  if (overflowItems.length > 0) {
    const worst = overflowItems
      .map(({ element, rect }) => ({
        name: element.id ? `#${element.id}` : element.className ? `.${String(element.className).split(/\s+/)[0]}` : element.tagName.toLowerCase(),
        overflow: Math.max(rect.right - viewportWidth, -rect.left),
      }))
      .sort((a, b) => b.overflow - a.overflow)[0];
    diagnostics.push({
      severity: "warning",
      title: "Horizontal overflow",
      detail: `${Math.ceil(worst.overflow)}px overflow near ${worst.name}. Check fixed widths or long labels.`,
    });
  }

  const density = document.body.dataset.density;
  if (!["comfortable", "compact", "dense"].includes(density)) {
    diagnostics.push({
      severity: "warning",
      title: "Density mode missing",
      detail: "Set comfortable, compact or dense density so large run lists remain usable.",
    });
  }

  return diagnostics;
}

export function renderUiDiagnostics({ uiDiagnosticsBadge, uiDiagnosticsList }) {
  if (!document.querySelector("#advancedTools")?.open || !document.querySelector("#diagnosticsDetails")?.open) return;
  const diagnostics = collectUiDiagnostics();
  const warnings = diagnostics.filter((item) => item.severity !== "ok");
  uiDiagnosticsBadge.textContent = warnings.length === 0 ? "OK" : `${warnings.length} warnings`;
  uiDiagnosticsBadge.className = `counter confidence-badge ${warnings.length === 0 ? "high" : "medium"}`;

  const rows = diagnostics.length === 0
    ? [{ title: "No UI gaps detected", detail: "Dark theme, labels, tooltips and layout checks passed.", severity: "ok" }]
    : diagnostics;
  uiDiagnosticsList.innerHTML = "";
  uiDiagnosticsList.className = "breakdown-list";
  for (const item of rows) {
    const row = document.createElement("div");
    row.className = "breakdown-item";
    row.dataset.severity = item.severity ?? "ok";
    row.innerHTML = `<strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span>`;
    uiDiagnosticsList.append(row);
  }
}
