import { initAutoRedraw } from "./auto-redraw.js";

const POLL_MS = 4000;
const PREF = "rd-sim-redraw-watch";

export function initRedrawWatch({ storage, api, planInSteamSlot, reloadSteamSlot, loadedRun }) {
  const enabled = document.querySelector("#watchEnabled");
  const picker = document.querySelector("#watchTarget");
  const add = document.querySelector("#watchAdd");
  const list = document.querySelector("#watchTargets");
  const status = document.querySelector("#watchStatus");
  const result = document.querySelector("#watchMessage");
  const matches = document.querySelector("#watchMatches");
  const meta = document.querySelector("#watchBoardMeta");
  const stale = document.querySelector("#watchStale");
  const reload = document.querySelector("#watchReload");
  const count = document.querySelector("#watchCount");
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
  let watchedBoard;
  const updateAuto = initAutoRedraw({ api, getTargets: () => [...ids].filter(id => catalog.has(id)),
    nameFor: id => catalog.get(id) ?? id });

  function updateStale() {
    const loaded = loadedRun();
    const changed = watchedBoard && loaded.slotName && (loaded.slotName !== watchedBoard.slotName
      || (watchedBoard.runKey && loaded.runKey !== watchedBoard.runKey));
    stale.toggleAttribute("hidden", !changed);
  }

  function renderStatus(text, snapshot) {
    watchedBoard = snapshot;
    let hasMatch = false;
    for (const row of matches.children) {
      const id = row.dataset.targetId;
      const present = snapshot?.board.includes(id) ?? false;
      row.toggleAttribute("hidden", !present);
      if (present) {
        hasMatch = true;
        const detail = snapshot.beatenThisRun?.includes(id) ? "On board · Beaten this run" : "On board";
        const note = row.querySelector("small");
        if (note.textContent !== detail) note.textContent = detail;
      }
    }
    const message = snapshot && !hasMatch ? "No watched targets on this board" : text;
    if (result.textContent !== message) result.textContent = message;
    matches.toggleAttribute("hidden", !hasMatch);
    const { slotName, redrawCount, framed } = snapshot ?? {};
    const boardInfo = [redrawCount != null && `Redraw #${redrawCount}`, slotName,
      framed && `Selected Framed ${framed.present}/${framed.selected}`].filter(Boolean).join(" · ");
    if (meta.textContent !== boardInfo) meta.textContent = boardInfo;
    status.toggleAttribute("hidden", !snapshot && !text);
    updateStale();
  }

  async function poll(signal) {
    if (document.hidden || signal.aborted) return;
    try {
      const snapshot = await api("/api/steam-board", { signal });
      if (signal.aborted) return;
      renderStatus("", snapshot);
    } catch (error) {
      if (signal.aborted) return;
      renderStatus(`Waiting for the Steam save. ${error.message}`);
    }
    if (!signal.aborted && !document.hidden) timer = window.setTimeout(() => poll(signal), POLL_MS);
  }

  function restart() {
    window.clearTimeout(timer);
    controller?.abort();
    if (!enabled.checked) return renderStatus("");
    if (!ids.size) return renderStatus("Add a target to start watching.");
    if (!catalog.size) return renderStatus("Waiting for the Steam target catalog.");
    if ([...ids].every(id => !catalog.has(id))) return renderStatus("Remove unavailable sketches from your watched targets.");
    if (document.hidden) return;
    controller = new AbortController();
    renderStatus("Reading the active Steam slot…");
    void poll(controller.signal);
  }

  function planButton(id, name) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "watch-action watch-plan";
    button.textContent = "Plan";
    button.setAttribute("aria-label", `Plan for ${name} in Steam slot`);
    button.disabled = planningBusy;
    button.addEventListener("click", () => planInSteamSlot(id));
    return button;
  }

  function renderTargets() {
    const options = [new Option("Choose a sketch", "")];
    for (const [id, name] of catalog) {
      if (!ids.has(id)) options.push(new Option(name, id));
    }
    picker.replaceChildren(...options);
    updateAuto();
    picker.disabled = options.length === 1;
    add.disabled = true;
    count.textContent = ids.size;
    list.replaceChildren();
    matches.replaceChildren();
    for (const id of ids) {
      const name = catalog.get(id) ?? id;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "watch-action watch-remove";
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
        item.append(planButton(id, name));
        const hit = document.createElement("li");
        hit.dataset.targetId = id;
        hit.hidden = true;
        const title = document.createElement("strong");
        title.textContent = name;
        const description = document.createElement("div");
        description.append(title, document.createElement("small"));
        hit.append(description, planButton(id, name));
        matches.append(hit);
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
  reload.addEventListener("click", reloadSteamSlot);
  document.addEventListener("visibilitychange", restart);
  renderTargets();
  restart();

  return {
    applyAutoRedrawMinimums(minimumsText, options) {
      updateAuto.applyMinimums?.(minimumsText, options);
    },
    watches(id) { return enabled.checked && ids.has(id) && catalog.has(id); },
    soleWatchedTarget() {
      const available = [...ids].filter(id => catalog.has(id));
      return enabled.checked && available.length === 1 ? available[0] : null;
    },
    setPlanningBusy(busy) {
      planningBusy = busy;
      reload.disabled = busy;
      for (const button of document.querySelectorAll(".watch-plan")) button.disabled = busy;
      updateStale();
    },
    setCatalog(targets) {
      catalog = new Map(targets.filter(({ id, rarity }) => rarity !== "custom" && !id.startsWith("training_dummy_"))
        .sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => [id, name]));
      renderTargets();
      restart();
    },
  };
}
