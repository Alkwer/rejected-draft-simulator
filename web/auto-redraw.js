// The server owns the search. Reloading or opening another tab only reads its state.
import { validAuditThresholds } from "./audit-threshold.js";
import { revealView } from "./views.js";

const isActivePhase = phase => phase === "running" || phase === "auditing";
const matchDetail = (state, nameFor) =>
  [...(state.hits ?? []).map(nameFor), ...(state.projectedQ ? [`Q ${state.projectedQ}`] : [])].join(", ");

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

/**
 * Parse minimums typed as Rough/Framed/Opus/Masterpiece, Scrap/Rough/Framed/Opus/Masterpiece,
 * or the "r/f/o/m + N Scrap" labels the Q presets table shows. Returns Scrap-first counts.
 */
export function parseMinimumsInput(value) {
  let trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  let scrap = null;
  const suffix = trimmed.match(/^(.*?)\s*\+\s*(\d+)\s*scrap$/i);
  if (suffix) {
    trimmed = suffix[1];
    scrap = Number(suffix[2]);
  }
  const parts = trimmed.split(/[/,\s]+/).filter(Boolean).map(Number);
  const valid = parts.every(n => Number.isSafeInteger(n) && n >= 0) && (scrap == null || Number.isSafeInteger(scrap));
  if (valid && parts.length === 4) return [scrap ?? 0, ...parts];
  if (valid && parts.length === 5 && scrap == null) return parts;
  throw new Error("Enter minimums as Rough/Framed/Opus/Masterpiece (for example 23/12/1/0 or 23/12/1/0 + 2 Scrap) or leave blank.");
}

export function notificationsForTransition(prevPhase, nextState, nameFor = id => id) {
  if (!nextState || prevPhase === nextState.phase || !isActivePhase(prevPhase)) return [];
  const notices = [];
  // The server sets hits only when a search keeps a board.
  if (prevPhase === "running" && Array.isArray(nextState.hits)) {
    notices.push({
      kind: "matched",
      title: "Rejected Draft Simulator — Redraw matched",
      body: matchDetail(nextState, nameFor) || (nextState.number != null ? `Kept redraw #${nextState.number}.` : "Board matched."),
    });
  }
  if (nextState.phase === "complete") {
    notices.push({
      kind: "matched",
      title: "Rejected Draft Simulator — Audit complete",
      body: nextState.message || "Audit complete.",
    });
  } else if (nextState.phase === "error") {
    notices.push({
      kind: "error",
      title: nextState.task === "audit" ? "Rejected Draft Simulator — Audit stopped" : "Rejected Draft Simulator — Redraw stopped",
      body: nextState.message || "Game automation encountered an error.",
    });
  }
  return notices;
}

export function initAutoRedraw({ api, getTargets, nameFor }) {
  const start = document.querySelector("#autoRedrawStart");
  const stop = document.querySelector("#autoRedrawStop");
  const message = document.querySelector("#autoRedrawStatus");
  const redrawHint = document.querySelector("#autoRedrawHint");
  const auditHint = document.querySelector("#auditHint");
  const criteria = document.querySelector("#autoRedrawMinimums");
  const panel = document.querySelector("#autoRedrawSettings");
  const customMinimumsInput = document.querySelector("#autoRedrawCustomMinimums");
  const minMatchesInput = document.querySelector("#autoRedrawMinMatches");
  const minQInput = document.querySelector("#autoRedrawMinQ");
  const notifyToggle = document.querySelector("#autoRedrawNotify");
  const auditPanel = document.querySelector("#auditSettings");
  const auditStart = document.querySelector("#auditStart");
  const afterMatch = document.querySelector("#auditAfterMatch");
  const opening = document.querySelector("#auditOpening");
  const opus = document.querySelector("#auditOpus");
  const panels = [panel, auditPanel];
  let state, busy = false, timer, generation = 0, actionError = "", stopping = false, lastPhase = null;
  const targets = () => getTargets();
  const hasMinQ = () => Boolean(minQInput?.value.trim());

  function notifyTransition(prevPhase, nextState) {
    if (!notifyToggle?.checked) return;
    const notices = notificationsForTransition(prevPhase, nextState, nameFor);
    if (!notices.length) return;
    playChime(notices.some(notice => notice.kind === "error") ? "error" : "matched");
    for (const notice of notices) sendBrowserNotice(notice.title, notice.body);
  }

  function render() {
    const searching = state?.phase === "running";
    const auditing = state?.phase === "auditing";
    const active = isActivePhase(state?.phase);
    for (const control of [customMinimumsInput, minMatchesInput, minQInput, afterMatch, opening, opus]) {
      if (control) control.disabled = active || busy;
    }
    if (active) {
      if (!state.auditOnly) afterMatch.checked = Boolean(state.adaptiveAudit);
      if (state.adaptiveAudit) {
        opening.value = state.adaptiveAudit.opening;
        opus.value = state.adaptiveAudit.opus;
      }
    }
    auditStart.disabled = !state?.supported || active || busy;
    stop.textContent = auditing ? "Stop audit" : "Stop automatic redraw";
    start.disabled = !state?.supported || active || busy || (!targets().length && !hasMinQ());
    stop.hidden = !active;
    stop.disabled = busy;
    // Keep keyboard focus in the panel when the Stop button it was on disappears.
    if (stopping && !active && !busy) {
      stopping = false;
      if (document.activeElement === stop || document.activeElement === document.body) {
        const next = state?.task === "audit" ? auditPanel.querySelector("summary")
          : start.disabled ? panel.querySelector("summary") : start;
        // Stop also works from the other views, where these controls are hidden. The status line stays visible there.
        if (next.closest("[data-view][hidden]")) {
          message.tabIndex = -1;
          message.focus();
        } else next.focus();
      }
    }
    const labels = ["Scrap", "Rough", "Framed", "Opus", "Masterpiece"];
    const activeMins = active ? (state.minimums ?? []).map((n, i) => n && `${n} ${labels[i]}`).filter(Boolean).join(", ") : "";
    const customText = customMinimumsInput?.value.trim();
    criteria.textContent = searching
      ? `Minimums: ${activeMins || "none"}.`
      : customText
        ? `Requires minimums ${customText} set in the game.`
        : "Uses the rarity minimums currently set in the game.";
    let text = actionError || state?.message || "";
    if (searching) {
      const parts = [text];
      if (state.targets?.length) {
        const prefix = state.minMatchCount > 1 ? `at least ${state.minMatchCount} of ` : "";
        parts.push(prefix + state.targets.map(nameFor).join(" or "));
      }
      if (state.minQ) parts.push(`Q >= ${state.minQ}`);
      if (activeMins) parts.push(activeMins);
      if (state.adaptiveAudit) parts.push("Audit after match");
      text = parts.filter(Boolean).join(" · ");
    }
    if (!actionError && (state?.phase === "matched" || auditing || state?.phase === "complete")) {
      const detail = matchDetail(state, nameFor);
      if (detail) text += " " + detail;
      if (state.progress?.skipped?.length) text += ` Excluded: ${state.progress.skipped.join(", ")}.`;
    }
    if (message.textContent !== text) message.textContent = text;
    // What a tool still needs is said beside its button. The status line above shows in every view.
    const unsupported = state?.supported === false ? "Game automation requires the Windows Steam game." : "";
    redrawHint.textContent = unsupported || (!active && !targets().length && !hasMinQ() ? "Add a watched sketch or enter a minimum projected Q." : "");
    auditHint.textContent = unsupported;
  }

  async function refresh(action) {
    const current = ++generation;
    window.clearTimeout(timer);
    if (action) { busy = true; actionError = ""; render(); }
    try {
      let payload;
      if (action === "stop" || action === "audit") {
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
      if (action === "audit" || (action === "start" && afterMatch.checked)) {
        if (!validAuditThresholds({ opening: opening.valueAsNumber, opus: opus.valueAsNumber })) {
          auditPanel.open = true;
          throw new Error("Use multiples of 5. The Opus threshold must be lower than the opening threshold.");
        }
        payload.adaptiveAudit = { opening: opening.valueAsNumber, opus: opus.valueAsNumber };
      }
      const options = action ? { method: "POST", headers: { "content-type": "application/json", "x-redraw-control": "1" },
        body: JSON.stringify(payload) } : {};
      const next = await api("/api/auto-redraw", options);
      if (current === generation) {
        const prev = lastPhase;
        state = next;
        lastPhase = state?.phase ?? null;
        notifyTransition(prev, state);
        if (isActivePhase(state.phase)) actionError = "";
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
        if (isActivePhase(state?.phase) || (!document.hidden && panels.some(p => p.open)))
          timer = window.setTimeout(() => refresh(), 2500);
      }
    }
  }
  for (const control of [customMinimumsInput, minMatchesInput, minQInput, opening, opus, afterMatch]) {
    control?.addEventListener("input", () => { actionError = ""; render(); });
  }
  notifyToggle?.addEventListener("change", () => {
    if (notifyToggle.checked && typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().catch(() => {});
    }
  });
  for (const p of panels) p.addEventListener("toggle", () => { if (!busy) void refresh(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !busy && (isActivePhase(state?.phase) || panels.some(p => p.open))) void refresh();
  });
  auditStart.addEventListener("click", () => refresh("audit"));
  start.addEventListener("click", () => refresh("start"));
  stop.addEventListener("click", () => { stopping = true; void refresh("stop"); });
  void refresh();
  // The watch list calls this when its targets change, which makes an earlier start error obsolete.
  const onTargetsChanged = () => { actionError = ""; render(); };
  onTargetsChanged.applyMinimums = (minimumsText, { minQ = "" } = {}) => {
    revealView(panel);
    panel.open = true;
    if (customMinimumsInput) customMinimumsInput.value = minimumsText ?? "";
    if (minQInput && minQ) minQInput.value = minQ;
    actionError = "";
    render();
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  return onTargetsChanged;
}
