const link = document.getElementById("steamFightLogLink");
const dashboardTitle = document.title;
const dialog = document.getElementById("fightLogDialog");
link.setAttribute("aria-haspopup", "dialog");

let returningToDashboard = false;

function isPlainClick(event) {
  return !event.defaultPrevented && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function returnToDashboard() {
  if (returningToDashboard || !history.state?.steamFightLog) return;
  returningToDashboard = true;
  history.back();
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
  frame.addEventListener("load", () => {
    // Bind navigation before exposing the log so a fast click cannot navigate inside the frame.
    const log = frame.contentDocument;
    const backLink = log?.getElementById("returnToDashboard");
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
  // Keep dashboard state and imported files in the original document while the log is open.
  history.pushState({ steamFightLog: true }, "", link.href);
  showFightLog();
});

dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  returnToDashboard();
});

window.addEventListener("popstate", () => {
  returningToDashboard = false;
  if (history.state?.steamFightLog) {
    if (!dialog.open) showFightLog();
  } else if (dialog.open) {
    dialog.close();
    dialog.replaceChildren();
    document.title = dashboardTitle;
    link.focus({ preventScroll: true });
  }
});
