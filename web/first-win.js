const names = { direct: "Fight now", shop: "Buy upgrades, then fight", farm: "Farm one win, then fight" };
const unavailable = { no_purchases: "No affordable upgrades", no_helper: "No helper on this board",
  helper_unavailable: "Helper unavailable on this board", reward_range: "Projection exceeds the supported range",
  shop_data_missing: "Save lacks balances or shop levels", payout_budget: "Victory payouts exceed the simulation budget" };

export function initFirstWin({ api, requestSettings }) {
  const form = document.querySelector("#firstWinForm");
  const helper = document.querySelector("#firstWinHelper");
  const minutes = document.querySelector("#firstWinMinutes");
  const status = document.querySelector("#firstWinStatus");
  const output = document.querySelector("#firstWinResult");
  const submit = form.querySelector("button");
  let controller;
  function clear() {
    controller?.abort();
    submit.disabled = false;
    output.replaceChildren();
    status.textContent = "Compare your chance of beating the target before the session ends.";
  }
  form.addEventListener("input", clear);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (form.hidden || submit.disabled || !form.reportValidity()) return;
    clear();
    controller = new AbortController();
    const { signal } = controller;
    submit.disabled = true;
    status.textContent = "Sampling fights and retries…";
    try {
      const { plan } = await api("/api/first-win", { method: "POST", signal, body: JSON.stringify({
        ...requestSettings(), sessionSeconds: minutes.valueAsNumber * 60, helperId: helper.value || undefined,
      }) });
      if (signal.aborted) return;
      if (plan.status !== "ok") {
        status.textContent = "This board lacks the target or the saved stats and victory counts needed to compare routes.";
        return;
      }
      status.textContent = plan.bestId ? names[plan.bestId] + " for the best sampled result." : "No sampled session beat the target before the deadline.";
      const list = document.createElement("ul");
      for (const row of plan.rows) {
        const item = document.createElement("li");
        const label = row.helperName ? "Win once against " + row.helperName + ", then fight" : names[row.id];
        item.textContent = label + " · " + (row.reason ? unavailable[row.reason] :
          (row.chance * 100).toFixed(1) + "% by the deadline" + (row.medianSeconds == null ? "" : " · median " + row.medianSeconds.toFixed(1) + " s"));
        if (row.purchases?.length) item.append(document.createTextNode(" · " + row.purchases.map(p => p.id + " to level " + p.to).join(", ")));
        list.append(item);
      }
      const note = document.createElement("p");
      note.textContent = plan.sessions + " sessions resampled from " + plan.fights +
        " fights per build. Retries include recovery. Each route starts fresh with saved stats and permanent combat speed.";
      output.append(list, note);
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) submit.disabled = false;
    }
  });
  return next => {
    clear();
    document.querySelector("#firstWinTarget").textContent = next?.target?.name ?? "";
    form.hidden = !Array.isArray(next?.longFarmBoosters) || next.targetBoardStatus !== "available";
    if (form.hidden) {
      status.textContent = "Load a Steam save and choose a target on its board.";
      return;
    }
    const helpers = next.activeSketches.filter(row => row.id !== next.target.id && !row.hidden && row.remainingToMax > 0);
    const suggested = next.recommendation?.farm?.best?.id;
    helper.replaceChildren(...helpers.map(row => new Option(row.name, row.id)));
    if (helpers.some(row => row.id === suggested)) helper.value = suggested;
    if (!helpers.length) helper.add(new Option("No available helpers", ""));
    helper.disabled = !helpers.length;
  };
}
