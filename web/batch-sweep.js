import { readAnalysisResponse } from "./analysis-response.js";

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

export function initBatchSweep({ getSavePayload, getTargetId, trackPlan = fn => fn() }) {
  const root = document.querySelector("#batchSweepContent");
  if (!root) return () => {};
  const configInput = root.querySelector("#batchSweepConfig");
  const secondsInput = root.querySelector("#batchSweepSeconds");
  const replicatesInput = root.querySelector("#batchSweepReplicates");
  const trialsInput = root.querySelector("#batchSweepTrials");
  const runButton = root.querySelector("#runBatchSweepButton");
  const cancelButton = root.querySelector("#cancelBatchSweepButton");
  const exampleButton = root.querySelector("#fillBatchSweepExample");
  const statusEl = root.querySelector("#batchSweepStatus");
  const resultsEl = root.querySelector("#batchSweepResults");
  let controller = null;

  function resetControls() {
    const hadFocus = document.activeElement === cancelButton;
    runButton.disabled = false;
    cancelButton.hidden = true;
    if (hadFocus) runButton.focus();
  }

  function clear() {
    controller?.abort();
    controller = null;
    resetControls();
    statusEl.textContent = "";
    resultsEl.replaceChildren();
  }

  exampleButton?.addEventListener("click", () => {
    configInput.value = JSON.stringify({
      base: {},
      matrix: {
        boostedIds: [[], ["ominous_sphere"]],
        erasedIds: [[], ["ominous_sphere"]],
      },
    }, null, 2);
  });

  function renderResult(batch) {
    resultsEl.replaceChildren();
    const summary = document.createElement("p");
    summary.textContent = `Completed ${batch.coverage.completedSamples}/${batch.coverage.plannedSamples - (batch.coverage.skippedSamples ?? 0)} samples across ${batch.coverage.combinations} combination(s) in ${batch.coverage.elapsedSeconds.toFixed(1)}s (${batch.coverage.workersUsed} worker(s)).`
      + (batch.coverage.droppedLoadouts ? ` ${batch.coverage.droppedLoadouts} loadout(s) clearly behind the leader or invalid skipped the later replicates.` : "");
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    for (const label of ["Rank", "Loadout", "Mean win rate", "Rank range", "Samples"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      head.append(th);
    }
    const body = table.createTBody();
    batch.rankings.slice(0, 30).forEach((entry, index) => {
      const tr = body.insertRow();
      const cells = [
        String(index + 1),
        (entry.loadout?.name ?? `Loadout ${entry.id}`) + (entry.droppedAfter ? " · dropped early" : ""),
        entry.meanWinRate != null ? `${(entry.meanWinRate * 100).toFixed(1)}%` : "unranked",
        entry.rankRange ? `${entry.rankRange[0]}–${entry.rankRange[1]}` : "—",
        `${entry.rankedSamples}/${entry.completedSamples}`,
      ];
      for (const value of cells) {
        const td = tr.insertCell();
        td.textContent = value;
      }
    });
    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "mini-button";
    exportBtn.textContent = "Export batch JSON";
    exportBtn.addEventListener("click", () => downloadJson("batch-loadouts-report.json", batch));
    resultsEl.append(summary, table, exportBtn);
  }

  runButton?.addEventListener("click", async () => {
    const savePayload = getSavePayload();
    const targetId = getTargetId();
    if (!savePayload || !targetId) {
      statusEl.textContent = "Load a Steam save and select a target first.";
      return;
    }
    let config;
    try {
      config = JSON.parse(configInput.value);
    } catch (error) {
      statusEl.textContent = `Invalid JSON configuration: ${error.message}`;
      return;
    }
    controller?.abort();
    const active = controller = new AbortController();
    const { signal } = active;
    runButton.disabled = true;
    cancelButton.hidden = false;
    statusEl.textContent = "Running multi-worker batch sweep…";
    try {
      const result = await trackPlan(async () => {
        const response = await fetch("/api/batch-loadouts", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/x-ndjson" },
          signal,
          body: JSON.stringify({
            ...savePayload,
            targetId,
            config,
            seconds: Number(secondsInput.value || 15),
            replicates: Number(replicatesInput.value || 2),
            trials: Number(trialsInput.value || 128),
          }),
        });
        return readAnalysisResponse(response, (record) => {
          if (!signal.aborted && record.progress) {
            statusEl.textContent = `Completed ${record.progress.completed}/${record.progress.total} replicate samples…`;
          }
        }, undefined, "batch");
      });
      if (signal.aborted) return;
      if (!result?.ok) throw new Error(result?.error ?? "Batch sweep failed.");
      renderResult(result.batch);
      statusEl.textContent = result.batch.stability.stableLeaderId != null
        ? `Stable leader: #${result.batch.stability.stableLeaderId}.`
        : "Batch sweep finished.";
    } catch (error) {
      if (controller !== active) return;
      if (error.name === "AbortError") statusEl.textContent = "Batch sweep canceled.";
      else statusEl.textContent = error.message;
    } finally {
      if (controller === active) {
        controller = null;
        resetControls();
      }
    }
  });
  cancelButton?.addEventListener("click", () => controller?.abort());
  return clear;
}
