const link = document.getElementById("steamFightLogLink");
const dashboardTitle = document.title;
const dialog = document.getElementById("fightLogDialog");
link.setAttribute("aria-haspopup", "dialog");

let returningToDashboard = false;
let slowTimer = null;

function clearSlowTimer() {
  if (slowTimer !== null) {
    window.clearTimeout(slowTimer);
    slowTimer = null;
  }
}

function isPlainClick(event) {
  return !event.defaultPrevented && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function returnToDashboard() {
  if (returningToDashboard || !history.state?.steamFightLog) return;
  returningToDashboard = true;
  history.back();
}

// The log binds its own Back link and Escape key. If it never loads, the full-screen
// dialog needs a way out of its own.
function showFallback(frame, message) {
  if (!dialog.open || !frame.isConnected) return;
  frame.hidden = true;
  if (dialog.querySelector(".fight-log-fallback")) return;
  const bar = document.createElement("div");
  bar.className = "fight-log-fallback";
  bar.setAttribute("role", "alert");
  const text = document.createElement("p");
  text.textContent = message;
  const back = document.createElement("button");
  back.type = "button";
  back.className = "mini-button";
  back.textContent = "Return to dashboard";
  back.addEventListener("click", returnToDashboard);
  bar.append(text, back);
  dialog.append(bar);
  back.focus();
}

function showFightLog() {
  const frame = document.createElement("iframe");
  frame.id = "steamFightLogFrame";
  frame.title = "Steam fight log";
  frame.src = location.href;
  frame.hidden = true;
  frame.addEventListener("fight-log-selection", ({ detail }) => {
    const url = new URL(location.href);
    url.searchParams.set("fight", detail);
    history.replaceState(history.state, "", url);
  });
  clearSlowTimer();
  slowTimer = window.setTimeout(() => showFallback(frame, "The Steam fight log is taking too long to open."), 10000);
  frame.addEventListener("load", () => {
    clearSlowTimer();
    // Bind navigation before exposing the log so a fast click cannot navigate inside the frame.
    const log = frame.contentDocument;
    const backLink = log?.getElementById("returnToDashboard");
    if (!backLink) {
      showFallback(frame, "Could not open the Steam fight log. Check that the simulator is still running, then try again.");
      return;
    }
    dialog.querySelector(".fight-log-fallback")?.remove();
    backLink?.addEventListener("click", (event) => {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      returnToDashboard();
    });
    log?.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      returnToDashboard();
    });
    frame.hidden = false;
    backLink?.focus({ preventScroll: true });
  });
  dialog.append(frame);
  dialog.showModal();
  document.title = `Steam fight log · ${dashboardTitle}`;
}

link.addEventListener("click", (event) => {
  if (!isPlainClick(event)) return;
  event.preventDefault();
  if (dialog.open) return;
  // Keep dashboard state and imported files in the original document while the log is open.
  history.pushState({ steamFightLog: true }, "", link.href);
  showFightLog();
});

dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  returnToDashboard();
});

dialog.addEventListener("close", clearSlowTimer);

window.addEventListener("popstate", () => {
  returningToDashboard = false;
  if (history.state?.steamFightLog) {
    if (!dialog.open) showFightLog();
  } else if (dialog.open) {
    clearSlowTimer();
    dialog.close();
    dialog.replaceChildren();
    document.title = dashboardTitle;
    link.focus({ preventScroll: true });
  }
});
