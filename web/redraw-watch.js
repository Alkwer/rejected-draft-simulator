const POLL_MS = 4000;
const PREF = "rd-sim-redraw-watch";

export function initRedrawWatch({ storage, api }) {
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

  function message(text, verdict = "") {
    status.hidden = !text;
    status.dataset.verdict = verdict;
    if (status.textContent !== text) status.textContent = text;
  }

  async function poll(signal) {
    try {
      const { board, slotName, redrawCount, framed } = await api("/api/steam-board", { signal });
      if (signal.aborted) return;
      const hits = [...ids].filter(id => board.includes(id)).map(id => catalog.get(id));
      const run = redrawCount == null ? slotName : `${slotName} · #${redrawCount}`;
      const verdict = hits.length ? `Keep · ${hits.join(", ")}` : "Redraw · No selected targets on this board";
      const count = framed ? ` · Selected Framed ${framed.present}/${framed.selected}` : "";
      message(`${run} · ${verdict}${count}`, hits.length ? "keep" : "redraw");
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
    if ([...ids].some(id => !catalog.has(id))) return message("Remove unavailable sketches from your watched targets.");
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
      remove.textContent = `${name} ×`;
      remove.setAttribute("aria-label", `Remove ${name}`);
      remove.addEventListener("click", () => {
        ids.delete(id);
        saveTargets();
        picker.focus();
      });
      const item = document.createElement("li");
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
    setCatalog(targets) {
      catalog = new Map(targets.filter(({ id, rarity }) => rarity !== "custom" && !id.startsWith("training_dummy_"))
        .sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => [id, name]));
      renderTargets();
      restart();
    },
  };
}
