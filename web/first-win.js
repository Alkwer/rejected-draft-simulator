const names = { direct: "Fight now", shop: "Buy upgrades, then fight", farm: "Farm one win, then fight" };
const unavailable = { no_purchases: "No affordable upgrades", no_helper: "No helper on this board",
  helper_unavailable: "Helper unavailable on this board", reward_range: "Projection exceeds the supported range",
  shop_data_missing: "Save lacks balances or shop levels", payout_budget: "Victory payouts exceed the simulation budget" };

function describeSample({ kind, credits, wins, trials }) {
  const counts = `${wins}/${trials} independent`;
  if (kind === "helper") return `${counts} helper fights won`;
  if (credits == null) return `${counts} fights won`;
  return `${counts} target fights won after ${credits} victory ${credits === 1 ? "credit" : "credits"}`;
}

export function initFirstWin({ api, requestSettings }) {
  const form = document.querySelector("#firstWinForm");
  const helper = document.querySelector("#firstWinHelper");
  const minutes = document.querySelector("#firstWinMinutes");
  const status = document.querySelector("#firstWinStatus");
  const output = document.querySelector("#firstWinResult");
  const submit = form.querySelector("button");
  let controller;
  let shortlist = [];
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
        ...requestSettings(), sessionSeconds: minutes.valueAsNumber * 60, ...(helper.value === "" ? { helperIds: shortlist } : { helperId: helper.value }),
      }) });
      if (signal.aborted) return;
      if (plan.status !== "ok") {
        status.textContent = "This board lacks the target or the saved stats and victory counts needed to compare routes.";
        return;
      }
      const bestHelper = plan.rows.find(row => row.helperId && row.helperId === plan.bestHelperId);
      const choice = bestHelper ? "Farm " + bestHelper.helperName + " once, then fight" : names[plan.bestId];
      status.textContent = plan.bestId ? choice + " for the best sampled result." : "No sampled session beat the target before the deadline.";
      if (plan.recommendationUncertain) {
        status.textContent += plan.bestId ? " Treat this choice as tentative because some fight samples had too few wins." :
          " The chance is uncertain because some fight samples had too few wins.";
      }
      const list = document.createElement("ul");
      for (const row of plan.rows) {
        const item = document.createElement("li");
        const label = row.helperName ? "Win once against " + row.helperName + ", then fight" : names[row.id];
        list.append(item);
        if (row.reason) {
          item.textContent = label + " · " + unavailable[row.reason];
          continue;
        }
        const chance = row.uncertain && row.wins === 0 ? "No wins sampled by the deadline" :
          (row.chance * 100).toFixed(1) + "% by the deadline";
        item.textContent = label + " · " + chance;
        if (row.medianSeconds != null) item.append(` · median ${row.medianSeconds.toFixed(1)} s`);
        if (row.uncertain) item.append(" · Uncertain estimate");
        if (row.purchases?.length) item.append(document.createTextNode(" · " + row.purchases.map(p => p.id + " to level " + p.to).join(", ")));
        const samples = row.fightSamples.map(describeSample);
        if (samples.length > 2) {
          const details = document.createElement("details");
          const summary = document.createElement("summary");
          summary.textContent = "Independent fight samples";
          details.append(summary, ...samples.map(sample => {
            const paragraph = document.createElement("p");
            paragraph.textContent = sample;
            return paragraph;
          }));
          item.append(details);
        } else if (samples.length) {
          item.append(" · " + samples.join(" · "));
        }
      }
      const note = document.createElement("p");
      note.textContent = `${plan.sessions} sessions per route resample the listed fights and include recovery between attempts. ` +
        "Each route starts fresh with saved stats and permanent combat speed.";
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
      status.textContent = next?.targetBoardStatus === "unrevealed" ? "The game has not revealed this target yet."
        : "Load a Steam save and choose a target on its board.";
      return;
    }
    const helpers = next.activeSketches.filter(row => row.id !== next.target.id && !row.hidden && row.remainingToMax > 0);
    const quickWins = helpers.filter(row => row.winRate > 0).sort((a, b) => a.avgSeconds / a.winRate - b.avgSeconds / b.winRate);
    const ranked = next.recommendation?.farm?.rankedHelperIds ?? [];
    shortlist = [...new Set([...ranked, ...quickWins.map(row => row.id), ...helpers.map(row => row.id)])].slice(0, 3);
    const autoLabel = shortlist.length ? "Compare top helpers (" + shortlist.length + " of " + helpers.length + ")" : "No available helpers";
    helper.replaceChildren(new Option(autoLabel, ""), ...helpers.map(row => new Option(row.name, row.id)));
    helper.disabled = !helpers.length;
  };
}
