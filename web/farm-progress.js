export function initFarmProgress(api) {
  const button = document.querySelector("#trackFarmRoute");
  const status = document.querySelector("#farmProgress");
  let route, controller, timer, forecastKey, forecast;

  function stop(message = "") {
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    forecast = forecastKey = undefined;
    button.textContent = "Track route in Steam";
    status.textContent = message;
  }
  function finish(message) {
    stop(message);
    button.hidden = true;
  }
  async function poll(signal) {
    if (document.hidden || signal.aborted) return;
    try {
      const { progress } = await api("/api/farm-progress", { method: "POST", signal,
        body: JSON.stringify({ ...route.settings, forecastKey, trials: route.plan.forecast.trials }) });
      if (signal.aborted) return;
      const { plan } = route;
      if (Number(progress.counters?.[plan.targetId]) > route.targetCredits) return finish("Target beaten in the tracked Steam slot.");
      if (progress.reason) return finish("Tracking stopped. The target or its saved victory data is unavailable on this board.");
      forecastKey = progress.forecastKey;
      forecast = progress.forecast ?? forecast;
      const count = id => Number(progress.counters[id] ?? 0);
      const done = plan.stages.reduce((total, step) => total + Math.max(0, Math.min(step.to, count(step.id)) - step.from), 0);
      const next = plan.stages.find(step => count(step.id) < step.to);
      const summary = done + " of " + plan.totalWins + " planned credits · " + (forecast.winRate * 100).toFixed(1) + "% target win chance. ";
      if (forecast.lower >= plan.requestedTargetWinRate) status.textContent = summary + "Try the target now.";
      else if (next && !progress.availableIds.includes(next.id)) return finish(summary + next.name + " is unavailable. Find a new route.");
      else if (next) {
        const gold = next.opening?.meditation;
        const ready = gold?.stats.every(stat => progress.meditationBuffs?.some(buff => buff.stat === stat && Number(buff.multiplier) >= gold.multiplier));
        const meditate = gold && !ready ? "Hit gold on " + gold.name + ". " : "";
        status.textContent = summary + meditate + "Farm " + next.name + " for " + (next.to - count(next.id)) + " more credits.";
      }
      else status.textContent = summary + "Farm stages complete. Check planned purchases, booster and generator time before fighting.";
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 409) return finish("Tracking stopped. The Steam slot or board changed.");
      status.textContent = error.message + " Retrying in four seconds.";
    }
    if (!signal.aborted && !document.hidden) timer = setTimeout(() => poll(signal), 4000);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && controller && !controller.signal.aborted) {
      clearTimeout(timer);
      void poll(controller.signal);
    }
  });
  button.addEventListener("click", () => {
    if (controller) return stop("Tracking paused.");
    if (!route) return;
    controller = new AbortController();
    button.textContent = "Pause tracking";
    status.textContent = "Reading the active Steam slot…";
    void poll(controller.signal);
  });
  return next => {
    stop();
    route = next;
    button.hidden = !route;
  };
}
