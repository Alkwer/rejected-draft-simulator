// The server owns the search. Reloading or opening another tab only reads its state.
function playChime(kind) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === "matched" ? "triangle" : "sawtooth";
    osc.frequency.setValueAtTime(kind === "matched" ? 660 : 280, ctx.currentTime);
    if (kind === "matched") osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
    osc.onended = () => ctx.close().catch(() => {});
  } catch { /* Audio notifications are optional. */ }
}

function sendBrowserNotice(title, body) {
  try {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "granted") new Notification(title, { body });
  } catch { /* Notifications are optional. */ }
}

function parseMinimumsInput(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[/,\s]+/).filter(Boolean).map(Number);
  if (parts.length === 4 && parts.every(n => Number.isSafeInteger(n) && n >= 0)) return [0, ...parts];
  if (parts.length === 5 && parts.every(n => Number.isSafeInteger(n) && n >= 0)) return parts;
  throw new Error("Enter minimums as Rough/Framed/Opus/Masterpiece (for example 23/12/1/0) or leave blank.");
}

export function initAutoRedraw({ api, getTargets, nameFor }) {
  const mode = document.querySelector("#autoRedrawMode");
  const start = document.querySelector("#autoRedrawStart");
  const stop = document.querySelector("#autoRedrawStop");
  const message = document.querySelector("#autoRedrawStatus");
  const criteria = document.querySelector("#autoRedrawMinimums");
  const panel = document.querySelector("#autoRedrawSettings");
  const customMinimumsInput = document.querySelector("#autoRedrawCustomMinimums");
  const minMatchesInput = document.querySelector("#autoRedrawMinMatches");
  const minQInput = document.querySelector("#autoRedrawMinQ");
  const notifyToggle = document.querySelector("#autoRedrawNotify");
  if (new URLSearchParams(location.search).get("redraw") === "q") {
    mode.value = "q";
    panel.open = true;
  }
  let state, busy = false, timer, generation = 0, actionError = "", stopping = false, lastPhase = null;
  const targets = () => mode.value === "q" ? ["art_istotle", "marie_blur_ie"] : getTargets();
  const hasMinQ = () => Boolean(minQInput?.value.trim());

  function notifyTransition(prevPhase, nextState) {
    if (!notifyToggle?.checked || prevPhase !== "running") return;
    if (nextState?.phase === "matched") {
      playChime("matched");
      const hitNames = (nextState.hits ?? []).map(nameFor).join(", ");
      sendBrowserNotice("Rejected Draft Simulator — Redraw matched", hitNames || nextState.message || "Board matched.");
    } else if (nextState?.phase === "error") {
      playChime("error");
      sendBrowserNotice("Rejected Draft Simulator — Redraw stopped", nextState.message || "Automatic redraw encountered an error.");
    }
  }

  function render() {
    const active = state?.phase === "running";
    mode.disabled = active || busy;
    for (const control of [customMinimumsInput, minMatchesInput, minQInput]) {
      if (control) control.disabled = active || busy;
    }
    start.disabled = !state?.supported || active || busy || (!targets().length && !hasMinQ());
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
    const activeMins = active ? (state.minimums ?? []).map((n, i) => n && `${n} ${labels[i]}`).filter(Boolean).join(", ") : "";
    const customText = customMinimumsInput?.value.trim();
    criteria.textContent = active
      ? `Minimums: ${activeMins || "none"}.`
      : customText
        ? `Requires minimums ${customText} set in the game.`
        : "Uses the rarity minimums currently set in the game.";
    let text = actionError || state?.message || "";
    if (active) {
      const parts = [text];
      if (state.targets?.length) {
        const prefix = state.minMatchCount > 1 ? `at least ${state.minMatchCount} of ` : "";
        parts.push(prefix + state.targets.map(nameFor).join(" or "));
      }
      if (state.minQ) parts.push(`Q >= ${state.minQ}`);
      if (activeMins) parts.push(activeMins);
      text = parts.filter(Boolean).join(" · ");
    }
    if (!actionError && state?.phase === "matched") {
      const detail = [...(state.hits ?? []).map(nameFor), ...(state.projectedQ ? [`Q ${state.projectedQ}`] : [])].join(", ");
      if (detail) text += " " + detail;
    }
    if (!text && panel.open) {
      if (state?.supported === false) text = "Automatic redraw requires the Windows Steam game.";
      else if (!targets().length && !hasMinQ()) text = "Add a watched sketch, choose Q targets, or enter a minimum Q threshold.";
    }
    if (message.textContent !== text) message.textContent = text;
  }

  async function refresh(action) {
    const current = ++generation;
    window.clearTimeout(timer);
    if (action) { busy = true; actionError = ""; render(); }
    try {
      let payload;
      if (action === "stop") {
        payload = { action };
      } else if (action === "start") {
        const minimums = customMinimumsInput?.value.trim() ? parseMinimumsInput(customMinimumsInput.value) : null;
        const minMatchesRaw = minMatchesInput?.value.trim();
        const minMatchCount = minMatchesRaw ? Number(minMatchesRaw) : 1;
        const minQ = minQInput?.value.trim() || null;
        payload = {
          action,
          targets: targets(),
          ...(minimums && { minimums }),
          ...(minMatchCount > 1 && { minMatchCount }),
          ...(minQ && { minQ }),
        };
      }
      const options = action ? { method: "POST", headers: { "content-type": "application/json", "x-redraw-control": "1" },
        body: JSON.stringify(payload) } : {};
      const next = await api("/api/auto-redraw", options);
      if (current === generation) {
        const prev = lastPhase;
        state = next;
        lastPhase = state?.phase ?? null;
        notifyTransition(prev, state);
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
  for (const control of [customMinimumsInput, minMatchesInput, minQInput]) {
    control?.addEventListener("input", () => { actionError = ""; render(); });
  }
  notifyToggle?.addEventListener("change", () => {
    if (notifyToggle.checked && typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().catch(() => {});
    }
  });
  panel.addEventListener("toggle", () => { if (!busy) void refresh(); });
  start.addEventListener("click", () => refresh("start"));
  stop.addEventListener("click", () => { stopping = true; void refresh("stop"); });
  void refresh();
  // The watch list calls this when its targets change, which makes an earlier start error obsolete.
  const onTargetsChanged = () => { actionError = ""; render(); };
  onTargetsChanged.applyMinimums = (minimumsText, { minQ = "" } = {}) => {
    panel.open = true;
    mode.value = "q";
    if (customMinimumsInput) customMinimumsInput.value = minimumsText ?? "";
    if (minQInput && minQ) minQInput.value = minQ;
    actionError = "";
    render();
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  return onTargetsChanged;
}
