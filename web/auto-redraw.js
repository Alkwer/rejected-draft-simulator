// The server owns the search. Reloading or opening another tab only reads its state.
export function initAutoRedraw({ api, getTargets, nameFor }) {
  const mode = document.querySelector("#autoRedrawMode");
  const start = document.querySelector("#autoRedrawStart");
  const stop = document.querySelector("#autoRedrawStop");
  const message = document.querySelector("#autoRedrawStatus");
  const criteria = document.querySelector("#autoRedrawMinimums");
  const panel = document.querySelector("#autoRedrawSettings");
  if (new URLSearchParams(location.search).get("redraw") === "q") {
    mode.value = "q";
    panel.open = true;
  }
  let state, busy = false, timer, generation = 0, actionError = "", stopping = false;
  const targets = () => mode.value === "q" ? ["art_istotle", "marie_blur_ie"] : getTargets();
  function render() {
    const active = state?.phase === "running";
    mode.disabled = active || busy;
    start.disabled = !state?.supported || active || busy || !targets().length;
    stop.hidden = !active;
    stop.disabled = busy;
    // Keep keyboard focus in the panel when the Stop button it was on disappears.
    if (stopping && !active && !busy) {
      stopping = false;
      if (document.activeElement === stop || document.activeElement === document.body) {
        (start.disabled ? panel.querySelector("summary") : start).focus();
      }
    }
    const labels = ["Scrap", "Rough", "Framed", "Opus", "Masterpiece"];
    const activeMins = active ? state.minimums.map((n, i) => n && `${n} ${labels[i]}`).filter(Boolean).join(", ") : "";
    criteria.textContent = active ? `Minimums: ${activeMins || "none"}.` : mode.value === "q"
      ? "Requires 23 Rough, 12 Framed and 1 Opus. Set Scrap and Masterpiece to zero." : "Uses the rarity minimums set in the game.";
    let text = actionError || state?.message || "";
    if (active) text = [text, state.targets.map(nameFor).join(" or "), activeMins].filter(Boolean).join(" · ");
    if (!actionError && state?.phase === "matched") text += " " + state.hits.map(nameFor).join(", ");
    if (!text && panel.open) {
      if (state?.supported === false) text = "Automatic redraw requires the Windows Steam game.";
      else if (!targets().length) text = "Add a watched sketch or choose the Q targets.";
    }
    if (message.textContent !== text) message.textContent = text;
  }
  async function refresh(action) {
    const current = ++generation;
    window.clearTimeout(timer);
    if (action) { busy = true; actionError = ""; render(); }
    try {
      const options = action ? { method: "POST", headers: { "content-type": "application/json", "x-redraw-control": "1" },
        body: JSON.stringify(action === "stop" ? { action } : { action, targets: targets(),
          ...(mode.value === "q" && { minimums: [0, 23, 12, 1, 0] }) }) } : {};
      const next = await api("/api/auto-redraw", options);
      if (current === generation) {
        state = next;
        if (state.phase === "running") actionError = "";
      }
    } catch (error) {
      if (current === generation) {
        if (action === "stop") stopping = false;
        if (action) actionError = error.message;
        else state = { ...state, message: error.message };
      }
    } finally {
      if (current === generation) {
        busy = false; render();
        if (state?.phase === "running" || panel.open) timer = window.setTimeout(() => refresh(), 2500);
      }
    }
  }
  mode.addEventListener("change", () => { actionError = ""; render(); });
  panel.addEventListener("toggle", () => { if (!busy) void refresh(); });
  start.addEventListener("click", () => refresh("start"));
  stop.addEventListener("click", () => { stopping = true; void refresh("stop"); });
  void refresh();
  // The watch list calls this when its targets change, which makes an earlier start error obsolete.
  return () => { actionError = ""; render(); };
}
