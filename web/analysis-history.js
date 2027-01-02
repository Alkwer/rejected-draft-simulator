export function createAnalysisHistory({ storage, state, list, analyze, openTargetForecast, escapeHtml, percent }) {
  function pushHistory(analysis, replay) {
    const history = readHistory();
    history.unshift({
      at: new Date().toLocaleString("en-US"),
      edition: analysis.bundle.platform === "steam" ? `Steam ${analysis.bundle.gameVersion}` : "Legacy web",
      target: analysis.target.name,
      winRate: analysis.result.winRate,
      decision: analysis.recommendation.action,
      assumedCount: analysis.assumedVictoryIds.length,
      replay,
    });
    try {
      storage.setItem("rd-sim-history", JSON.stringify(history.slice(0, 12)));
    } catch { /* Storage can be unavailable or full. */ }
  }

  function renderHistory(currentReplay) {
    const history = readHistory();
    list.innerHTML = "";
    if (history.length === 0) {
      list.className = "history-list empty-state";
      list.textContent = "No history";
      return;
    }
    list.className = "history-list";
    for (const item of history) {
      const row = document.createElement("div");
      row.className = "history-item";
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(item.target)}</strong>
          <span>${escapeHtml(item.edition ?? "Legacy web")} | ${escapeHtml(item.at)} | ${escapeHtml(item.decision)} | kills ${escapeHtml(item.assumedCount)}</span>
        </div>
        <strong>${percent(item.winRate)}</strong>
      `;
      if (item.replay?.settings && item.replay.saveHash && item.replay.catalogHash) {
        const { settings } = item.replay;
        const details = document.createElement("span");
        const version = item.replay.modelVersion;
        details.textContent = `Seed ${settings.seed} · trials ${settings.trials} · limit ${settings.maxSeconds} s · ${version ? "model " + version : "model version unknown"}`;
        if (typeof item.replay.catalogRevision === "string") details.textContent += ` · catalog ${item.replay.catalogRevision.slice(0, 8)}`;
        if (version && state.modelVersion && version !== state.modelVersion) {
          details.textContent += ` · replay unavailable with model ${state.modelVersion}`;
        }
        row.firstElementChild.append(details);
        if (version && (!state.modelVersion || version === state.modelVersion)) {
          const repeat = document.createElement("button");
          repeat.type = "button";
          repeat.className = "mini-button";
          repeat.textContent = "Repeat analysis";
          repeat.disabled = state.isBusy;
          repeat.addEventListener("click", async () => {
            if (await analyze({ replay: item.replay }) && document.activeElement === document.body) {
              list.querySelector(".history-forecast")?.focus({ preventScroll: true });
            }
          });
          row.append(repeat);
          if (currentReplay && JSON.stringify(item.replay) === JSON.stringify(currentReplay)) {
            const view = document.createElement("button");
            view.type = "button";
            view.className = "forecast-link history-forecast";
            view.textContent = "View target forecast";
            view.addEventListener("click", openTargetForecast);
            row.append(view);
          }
        }
      }
      list.append(row);
    }
  }

  function readHistory() {
    try {
      const stored = JSON.parse(storage.getItem("rd-sim-history") ?? "[]");
      return Array.isArray(stored) ? stored.filter((item) => item && typeof item === "object") : [];
    } catch {
      return [];
    }
  }
  return { renderHistory, pushHistory };
}
