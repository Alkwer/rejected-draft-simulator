export function initFarmCheckpoint({ api, getPinSettings }) {
  const panel = document.querySelector("#farmCheckpoint");
  const retry = panel.querySelector("#retryCheckpoint");
  const pin = panel.querySelector("#pinCheckpoint");
  const compare = panel.querySelector("#compareCheckpoint");
  const summary = panel.querySelector("#checkpointSummary");
  const status = panel.querySelector("#checkpointStatus");
  const output = panel.querySelector("#checkpointResult");
  const endpoint = "/api/farm-checkpoint";
  let checkpoint = null;
  let loaded = false;
  let busy = false;

  function update() {
    pin.disabled = busy || !loaded || !getPinSettings();
    compare.disabled = busy || !checkpoint || checkpoint.damaged || !loaded;
    pin.textContent = checkpoint?.damaged ? "Back up and replace damaged checkpoint" : checkpoint ? "Replace pinned save" : "Pin active Steam save";
    summary.textContent = checkpoint?.damaged ? "The pinned file is unreadable. Replacing it keeps a backup of the damaged file." : checkpoint
      ? checkpoint.slotName + " · " + checkpoint.targetName + " · pinned " + new Date(checkpoint.pinnedAt).toLocaleString()
      : "Load an active Steam slot to keep a local copy before farming.";
  }
  const percent = value => (value * 100).toFixed(1) + "%";
  function renderComparison(result) {
    const change = (result.after - result.before) * 100;
    const headline = document.createElement("strong");
    headline.textContent = result.target.name + ": " + percent(result.before) + " → " + percent(result.after)
      + " (" + (change > 0 ? "+" : "") + change.toFixed(1) + " percentage points)";
    const settings = document.createElement("p");
    settings.textContent = "Both saves used model " + result.modelVersion + ", seed " + checkpoint.settings.seed + ", "
      + result.trials + " fights each and a " + result.maxSeconds + " s limit." + (checkpoint.settings.freshManual ? " Fresh manual fights." : " Saved combat effects applied.");
    output.append(headline, settings);
    if (checkpoint.projection != null) {
      const projection = document.createElement("p");
      projection.textContent = "Original farm projection: " + percent(checkpoint.projection) + " (model " + checkpoint.modelVersion + ").";
      output.append(projection);
    }
    const details = document.createElement("details");
    const label = document.createElement("summary");
    label.textContent = "Changed combat stats (" + result.changes.length + ")";
    details.append(label);
    for (const { stat, from, to } of result.changes) {
      const line = document.createElement("p");
      line.textContent = stat + ": " + from + " → " + to;
      details.append(line);
    }
    output.append(details);
    status.textContent = result.warnings.join(" ");
  }
  async function request(action) {
    if (busy) return;
    const settings = action === "pin" && getPinSettings();
    if (action === "pin" && !settings) return;
    busy = true;
    retry.hidden = true;
    update();
    output.replaceChildren();
    status.textContent = action === "compare" ? "Comparing both saves…" : "Reading checkpoint…";
    try {
      const options = action === "load" ? {} : { method: "POST",
        body: JSON.stringify({ ...settings, checkpointId: checkpoint?.id }) };
      const result = await api(endpoint + (action === "compare" ? "/compare" : ""), options);
      status.textContent = "";
      if (action === "compare") renderComparison(result.comparison);
      else {
        checkpoint = result.checkpoint;
        loaded = true;
        if (action === "pin") status.textContent = "Saved a local copy of the active slot.";
      }
    } catch (error) {
      status.textContent = error.message;
      if (error.status === 409 || action === "load") { loaded = false; retry.hidden = false; }
    } finally {
      busy = false;
      update();
    }
  }
  panel.addEventListener("toggle", () => { if (panel.open) void request("load"); });
  retry.addEventListener("click", () => request("load"));
  pin.addEventListener("click", () => request("pin"));
  compare.addEventListener("click", () => request("compare"));
  return { update };
}
