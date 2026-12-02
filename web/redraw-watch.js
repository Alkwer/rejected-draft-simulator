const POLL_MS = 4000;
const PREF = "rd-sim-redraw-watch";

export function initRedrawWatch({ storage, api, planInSteamSlot, loadedRun }) {
  const enabled = document.querySelector("#watchEnabled");
  const picker = document.querySelector("#watchTarget");
  const add = document.querySelector("#watchAdd");
  const list = document.querySelector("#watchTargets");
  const status = document.querySelector("#watchStatus");
  let settings;
  try {
    settings = JSON.parse(storage.getItem(PREF));
  } catch {
    // Invalid saved preferences leave the watch off.
  }
  const ids = new Set(Array.isArray(settings?.targets) ? settings.targets.filter(id => typeof id === "string" && id) : []);
  enabled.checked = settings?.enabled === true;
  let catalog = new Map();
  let timer;
  let controller;
  let planningBusy = false;

  function message(text) {
    status.hidden = !text;
    if (status.textContent !== text) status.textContent = text;
  }

  async function poll(signal) {
    try {
      const { board, slotName, redrawCount, runKey, framed, beatenThisRun = [] } = await api("/api/steam-board", { signal });
      if (signal.aborted) return;
      const hits = [...ids].filter(id => catalog.has(id) && board.includes(id)).map(id =>
        beatenThisRun.includes(id) ? `${catalog.get(id)} (beaten this run)` : catalog.get(id));
      const run = redrawCount == null ? slotName : `${slotName} · #${redrawCount}`;
      const presence = hits.length ? `On board · ${hits.join(", ")}` : "No watched targets on this board";
      const count = framed ? ` · Selected Framed ${framed.present}/${framed.selected}` : "";
      const loaded = loadedRun();
      const changed = loaded.slotName && (loaded.slotName !== slotName || (runKey && loaded.runKey !== runKey));
      message(`${run} · ${presence}${count}` + (changed ? " · Reload Steam slot to evaluate this board." : ""));
    } catch (error) {
      if (signal.aborted) return;
      message(`Waiting for the Steam save. ${error.message}`);
    }
    if (!signal.aborted) timer = window.setTimeout(() => poll(signal), POLL_MS);
  }

  function restart() {
    window.clearTimeout(timer);
    controller?.abort();
    if (!enabled.checked) return message("");
    if (!ids.size) return message("Add a target to start watching.");
    if (!catalog.size) return message("Waiting for the Steam target catalog.");
    if ([...ids].every(id => !catalog.has(id))) return message("Remove unavailable sketches from your watched targets.");
    controller = new AbortController();
    message("Reading the active Steam slot…");
    void poll(controller.signal);
  }

  function renderTargets() {
    const options = [new Option("Choose a sketch", "")];
    for (const [id, name] of catalog) {
      if (!ids.has(id)) options.push(new Option(name, id));
    }
    picker.replaceChildren(...options);
    picker.disabled = options.length === 1;
    add.disabled = true;
    list.replaceChildren();
    for (const id of ids) {
      const name = catalog.get(id) ?? id;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mini-button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${name}`);
      remove.addEventListener("click", () => {
        ids.delete(id);
        saveTargets();
        picker.focus();
      });
      const item = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = catalog.has(id) ? name : name + " · Unavailable in this catalog";
      item.append(label);
      if (catalog.has(id)) {
        const plan = document.createElement("button");
        plan.type = "button";
        plan.className = "mini-button watch-plan";
        plan.textContent = "Plan in Steam slot";
        plan.setAttribute("aria-label", `Plan in Steam slot for ${name}`);
        plan.disabled = planningBusy;
        plan.addEventListener("click", () => planInSteamSlot(id));
        item.append(plan);
      }
      item.append(remove);
      list.append(item);
    }
  }

  function saveTargets() {
    storage.setItem(PREF, JSON.stringify({ enabled: enabled.checked, targets: [...ids] }));
    renderTargets();
    restart();
  }

  picker.addEventListener("change", () => { add.disabled = !picker.value; });
  add.addEventListener("click", () => {
    if (!picker.value) return;
    ids.add(picker.value);
    saveTargets();
    picker.focus();
  });
  enabled.addEventListener("change", saveTargets);
  renderTargets();
  restart();

  return {
    watches(id) { return enabled.checked && ids.has(id) && catalog.has(id); },
    soleWatchedTarget() {
      const available = [...ids].filter(id => catalog.has(id));
      return enabled.checked && available.length === 1 ? available[0] : null;
    },
    setPlanningBusy(busy) {
      planningBusy = busy;
      for (const button of list.querySelectorAll(".watch-plan")) button.disabled = busy;
    },
    setCatalog(targets) {
      catalog = new Map(targets.filter(({ id, rarity }) => rarity !== "custom" && !id.startsWith("training_dummy_"))
        .sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => [id, name]));
      renderTargets();
      restart();
    },
  };
}
