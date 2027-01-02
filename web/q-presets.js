import { readAnalysisResponse } from "./analysis-response.js";
import { readJsonResponse } from "./http-json.js";
import { optimizerProgress, optimizerSummary, qLeaderNote, qRatioRange } from "./q-leader.js";

function compactAmount(value) {
  const match = String(value ?? "").match(/^(\d+(?:\.\d+)?)e([+-]?\d+)$/i);
  if (!match) return String(value ?? "0");
  return `${Number(match[1]).toFixed(2)}e${Number(match[2])}`;
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function initAllPercent(getSavePayload, { trackPlan = fn => fn() } = {}) {
  const budget = document.querySelector("#allPercentBudget");
  const button = document.querySelector("#planAllPercent");
  const status = document.querySelector("#allPercentStatus");
  const result = document.querySelector("#allPercentResult");
  let controller;

  function clear() {
    controller?.abort();
    controller = null;
    button.disabled = false;
    status.textContent = "";
    result.replaceChildren();
  }

  function show(plan) {
    if (plan.message) {
      status.textContent = plan.message;
      return;
    }
    const balance = compactAmount(plan.budgetQ) + " Q";
    if (plan.status === "empty") {
      status.textContent = `No affordable levels for ${balance} with your current priorities.`;
      return;
    }
    const match = plan.status === "exact" ? "Exact match" : "Manual purchases needed";
    status.textContent = `${balance} · ${plan.bought} of ${plan.targetLevels} levels via ALL % · ${match}`;
    if (plan.status === "limited") result.append("Search limit reached. A better sequence may exist. ");
    if (plan.steps.length) {
      result.append("Set Budget and click ALL once per step, including repeated percentages.");
      const list = document.createElement("ol");
      for (const step of plan.steps) {
        const row = document.createElement("li");
        const click = document.createElement("strong");
        click.textContent = `ALL ${step.percent}%`;
        const detail = document.createElement("span");
        detail.textContent = `+${step.added} ${step.added === 1 ? "level" : "levels"} · ${compactAmount(step.remainingQ)} Q left`;
        row.append(click, detail);
        list.append(row);
      }
      result.append(list);
    }
    if (plan.manual.length) {
      result.append("Buy these levels manually to match cheapest-first purchases.");
      const list = document.createElement("ul");
      for (const item of plan.manual) {
        const row = document.createElement("li");
        row.textContent = `${item.name} +${item.levels} (to level ${item.afterLevel})`;
        list.append(row);
      }
      result.append(list);
    }
    if (plan.afterRedraw) result.append("Recheck your current wallet after redraw before buying.");
  }

  budget.addEventListener("change", clear);
  button.addEventListener("click", async () => {
    clear();
    const save = getSavePayload();
    if (!save) {
      status.textContent = "Load a full Steam save first.";
      return;
    }
    controller = new AbortController();
    const { signal } = controller;
    button.disabled = true;
    status.textContent = "Checking ALL % sequences…";
    try {
      const data = await trackPlan(async () => {
        const response = await fetch("/api/all-percent", {
          method: "POST", headers: { "content-type": "application/json" }, signal,
          body: JSON.stringify({ ...save, afterRedraw: budget.value === "redraw" }),
        });
        return readJsonResponse(response, "Could not plan purchases.");
      });
      if (!data.ok) throw new Error(data.error ?? "Could not plan purchases.");
      if (!signal.aborted) show(data.plan);
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) button.disabled = false;
    }
  });
  return clear;
}

export function initQPresets({ getSavePayload, getTargetId, onUseMinimums, trackPlan = fn => fn() }) {
  const root = document.querySelector("#qPresetsDetails");
  if (!root) return { refresh() {} };

  const filesInput = root.querySelector("#qPresetFiles");
  const boardsInput = root.querySelector("#qPresetBoards");
  const horizonInput = root.querySelector("#qPresetHorizonHours");
  const candidatesInput = root.querySelector("#qPresetCandidates");
  const runButton = root.querySelector("#runQPresetsButton");
  const cancelButton = root.querySelector("#cancelQPresetsButton");
  const statusEl = root.querySelector("#qPresetsStatus");
  const warningsEl = root.querySelector("#qPresetsWarnings");
  const tableWrap = root.querySelector("#qPresetsResults");
  const genGoalSelect = root.querySelector("#generatePresetGoal");
  const genButton = root.querySelector("#generatePresetButton");
  const genStatus = root.querySelector("#generatePresetStatus");
  const genOutput = root.querySelector("#generatePresetOutput");

  const optimizeSource = root.querySelector("#optimizeSource");
  const optimizeMinutes = root.querySelector("#optimizeMinutes");
  const optimizeMinimums = root.querySelector("#optimizeMinimums");
  const optimizeButton = root.querySelector("#optimizePresetButton");
  const cancelOptimize = root.querySelector("#cancelOptimizeButton");
  const optimizeStatus = root.querySelector("#optimizeStatus");
  const optimizeOutput = root.querySelector("#optimizeOutput");

  let uploadedPresets = [];
  let optimizeController = null;
  let generatedPreset = null;
  let controller = null;

  function listSources() {
    const options = [new Option("Save’s loadout and priorities", "save"),
      ...uploadedPresets.map((preset, index) => new Option(preset.name, String(index)))];
    if (generatedPreset) options.push(new Option("Generated preset", "generated"));
    const previous = optimizeSource.value;
    optimizeSource.replaceChildren(...options);
    if (options.some(option => option.value === previous)) optimizeSource.value = previous;
  }

  let filesGeneration = 0;
  filesInput?.addEventListener("change", async () => {
    const current = ++filesGeneration;
    uploadedPresets = [];
    optimizeSource.value = "save";
    listSources();
    const files = [...(filesInput.files ?? [])].slice(0, 12);
    const nextPresets = [];
    for (const file of files) {
      try {
        const loadout = JSON.parse(await file.text());
        if (current !== filesGeneration) return;
        nextPresets.push({ name: file.name.replace(/\.json$/i, ""), loadout });
      } catch (error) {
        if (current !== filesGeneration) return;
        statusEl.textContent = `Could not parse ${file.name}: ${error.message}`;
        return;
      }
    }
    if (current !== filesGeneration) return;
    uploadedPresets = nextPresets;
    listSources();
    statusEl.textContent = uploadedPresets.length
      ? `Loaded ${uploadedPresets.length} preset file(s): ${uploadedPresets.map(p => p.name).join(", ")}.`
      : "Using the active save's loadout.";
  });

  function renderPlan(plan) {
    tableWrap.replaceChildren();
    if (!plan?.rows?.length) {
      const p = document.createElement("p");
      p.textContent = plan?.status === "steam_only"
        ? "Load a full Steam save to compare Q redraw presets."
        : "No allowed Targeted Redraw settings found for this save.";
      tableWrap.append(p);
      return;
    }
    const table = document.createElement("table");
    const thead = table.createTHead();
    const headRow = thead.insertRow();
    const headers = plan.qBasis === "synthesis"
      ? ["Preset", "Minimums", "Chance", "Maxed", "Geom. Q", "Softcap", "Milestones", "vs Best", "95% range", "Action"]
      : ["Preset", "Minimums", "Chance", "Maxed", "vs Best", "95% range", "Action"];
    for (const label of headers) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      headRow.append(th);
    }
    const tbody = table.createTBody();
    for (const row of plan.rows) {
      const tr = tbody.insertRow();
      const cells = [
        row.preset,
        row.minimums,
        `${(100 * row.minimumChance).toFixed(2)}%`,
      ];
      if (!row.allowed) {
        cells.push(`blocked (${(row.reasons ?? []).join(", ") || "threshold"})`);
        if (plan.qBasis === "synthesis") cells.push("—", "—", "—", "—", "—");
        else cells.push("—", "—");
      } else {
        cells.push(`${row.maxed?.toFixed(1) ?? "0"} / ${row.boardSize?.toFixed(1) ?? "0"}`);
        if (plan.qBasis === "synthesis") {
          cells.push(
            compactAmount(row.geometricMeanQ),
            row.softcapSeconds == null ? "none" : `${(row.softcapSeconds / 3600).toFixed(1)}h`,
            row.avgMilestones != null ? row.avgMilestones.toFixed(1) : "—",
          );
        }
        // The response lists the best setting first; its copy in plan.best is a separate object here.
        const vsBest = plan.best && row === plan.rows[0] ? "best"
          : row.qRatioToBest != null && row.qRatioToBest < 0.5
            ? `${row.qRatioToBest.toFixed(2)}x`
            : `${(100 * (row.qVersusBest ?? 0)).toFixed(1)}%`;
        cells.push(row.tiedWithBest ? `${vsBest} (tied)` : vsBest, qRatioRange(row) || "—");
      }
      for (const value of cells) {
        const td = tr.insertCell();
        td.textContent = value;
      }
      const actionTd = tr.insertCell();
      if (row.allowed && onUseMinimums) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mini-button";
        btn.textContent = "Use in Auto-Redraw";
        btn.addEventListener("click", () => onUseMinimums(row.minimums));
        actionTd.append(btn);
      } else {
        actionTd.textContent = "—";
      }
    }
    tableWrap.append(table);
  }

  async function runComparison(extraPresets = null) {
    const savePayload = getSavePayload();
    if (!savePayload) {
      statusEl.textContent = "Load a Steam save first.";
      return;
    }
    controller?.abort();
    controller = new AbortController();
    runButton.disabled = true;
    cancelButton.hidden = false;
    warningsEl.replaceChildren();
    statusEl.textContent = "Running Q redraw preset simulations…";
    try {
      const presets = extraPresets ?? (uploadedPresets.length ? uploadedPresets : [{ name: "save", loadout: {} }]);
      const result = await trackPlan(async () => {
        const response = await fetch("/api/q-presets", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/x-ndjson" },
          signal: controller.signal,
          body: JSON.stringify({
            ...savePayload,
            presets,
            boards: Number(boardsInput.value || 8),
            qHorizonHours: Number(horizonInput.value || 24),
            candidates: candidatesInput.value.trim() || undefined,
          }),
        });
        return readAnalysisResponse(response, (record) => {
          if (record.progress) {
            const { completed, total, preset, minimums } = record.progress;
            statusEl.textContent = `Simulated ${completed}/${total}: ${preset} (${minimums})…`;
          }
        }, undefined, "plan");
      });
      if (!result?.ok) throw new Error(result?.error ?? "Preset comparison failed.");
      if (result.warnings?.length) {
        for (const warning of result.warnings) {
          const li = document.createElement("li");
          li.textContent = warning;
          warningsEl.append(li);
        }
      }
      renderPlan(result.plan);
      statusEl.textContent = result.plan?.best
        ? `${result.plan.leader?.status === "tied" ? "Highest" : "Best"}: ${result.plan.best.preset} with ${result.plan.best.minimums}. ${qLeaderNote(result.plan)}`.trim()
        : "Completed with no allowed settings.";
    } catch (error) {
      if (error.name === "AbortError") statusEl.textContent = "Q preset comparison canceled.";
      else statusEl.textContent = error.message;
    } finally {
      controller = null;
      runButton.disabled = false;
      cancelButton.hidden = true;
    }
  }

  runButton?.addEventListener("click", () => void runComparison());
  cancelButton?.addEventListener("click", () => controller?.abort());

  function showOptimized(result) {
    const [headline, ...lines] = optimizerSummary(result);
    optimizeStatus.textContent = headline;
    if (!result.preset) return;
    const list = document.createElement("ul");
    for (const line of lines) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    optimizeOutput.replaceChildren(list);
    if (!result.accepted.length) return;
    const actions = document.createElement("div");
    actions.className = "tool-actions";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "mini-button";
    save.textContent = "Download improved preset";
    save.addEventListener("click", () => downloadJson("Auto-Improved.json", result.preset));
    actions.append(save);
    if (onUseMinimums) {
      const use = document.createElement("button");
      use.type = "button";
      use.className = "mini-button";
      use.textContent = "Use minimums in Auto-Redraw";
      const { rough = 0, framed = 0, opus = 0, masterpiece = 0 } = result.minimums;
      use.addEventListener("click", () => onUseMinimums([rough, framed, opus, masterpiece].join("/")));
      actions.append(use);
    }
    optimizeOutput.append(actions);
  }

  optimizeButton.addEventListener("click", async () => {
    const savePayload = getSavePayload();
    if (!savePayload) {
      optimizeStatus.textContent = "Load a Steam save first.";
      return;
    }
    if (!optimizeMinutes.reportValidity()) return;
    const source = optimizeSource.value;
    const preset = source === "save" ? null : source === "generated" ? generatedPreset.preset : uploadedPresets[Number(source)].loadout;
    optimizeController = new AbortController();
    const { signal } = optimizeController;
    optimizeButton.disabled = true;
    cancelOptimize.hidden = false;
    optimizeOutput.replaceChildren();
    optimizeStatus.textContent = "Starting the preset search…";
    try {
      const data = await trackPlan(async () => {
        const response = await fetch("/api/optimize-preset", {
          method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson" }, signal,
          body: JSON.stringify({ ...savePayload, preset, minutes: optimizeMinutes.valueAsNumber,
            qHorizonHours: Number(horizonInput.value || 24), minimums: optimizeMinimums.value.trim() || undefined }),
        });
        return readAnalysisResponse(response, ({ progress }) => { optimizeStatus.textContent = optimizerProgress(progress); }, undefined, "optimized");
      });
      showOptimized(data.optimized);
    } catch (error) {
      optimizeStatus.textContent = signal.aborted ? "Preset search canceled." : error.message;
    } finally {
      const hadFocus = document.activeElement === cancelOptimize;
      optimizeButton.disabled = false;
      cancelOptimize.hidden = true;
      if (hadFocus) optimizeButton.focus();
    }
  });
  cancelOptimize.addEventListener("click", () => optimizeController?.abort());

  genButton?.addEventListener("click", async () => {
    const savePayload = getSavePayload();
    if (!savePayload) {
      genStatus.textContent = "Load a Steam save first.";
      return;
    }
    genButton.disabled = true;
    genStatus.textContent = "Generating Auto preset…";
    genOutput.replaceChildren();
    try {
      const goal = genGoalSelect?.value === "target" ? "target" : "most_q";
      const data = await trackPlan(async () => {
        const response = await fetch("/api/generate-preset", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...savePayload,
            goal,
            targetId: goal === "target" ? getTargetId() : null,
          }),
        });
        return readJsonResponse(response, "Preset generation failed.");
      });
      if (!data.ok) throw new Error(data.error ?? "Preset generation failed.");
      generatedPreset = data.generated;
      listSources();
      const { summary } = generatedPreset;
      const dl = document.createElement("dl");
      dl.className = "log-stats";
      const rows = [
        ["Boosters", summary.boosters.join(", ") || "none"],
        ["Erasers", summary.erasers.join(", ") || "none"],
        ["Swappers", summary.swappers.join(", ") || "none"],
        ["Skipped (priority 0)", String(summary.skippedCount)],
        ["Allowed frontier", summary.recommendedMinimums.map(item => item.label).join(" · ") || "none"],
      ];
      for (const [label, value] of rows) {
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        dd.textContent = value;
        dl.append(dt, dd);
      }
      const actions = document.createElement("div");
      actions.className = "tool-actions";
      const downloadBtn = document.createElement("button");
      downloadBtn.type = "button";
      downloadBtn.className = "mini-button";
      downloadBtn.textContent = "Download Auto-*.json";
      const filename = goal === "target" && generatedPreset.targetId
        ? `Auto-Generated-${generatedPreset.targetId}.json`
        : "Auto-Generated-Max-Q.json";
      downloadBtn.addEventListener("click", () => downloadJson(filename, generatedPreset.preset));

      const compareBtn = document.createElement("button");
      compareBtn.type = "button";
      compareBtn.className = "mini-button";
      compareBtn.textContent = "Compare against save";
      compareBtn.addEventListener("click", () => void runComparison([
        { name: "save", loadout: {} },
        { name: "generated", loadout: generatedPreset.preset },
      ]));
      actions.append(downloadBtn, compareBtn);
      genOutput.append(dl, actions);
      genStatus.textContent = `Generated ${goal === "target" ? `target preset for ${generatedPreset.targetName}` : "Most Q preset"}.`;
    } catch (error) {
      genStatus.textContent = error.message;
    } finally {
      genButton.disabled = false;
    }
  });

  return { refresh() {} };
}
