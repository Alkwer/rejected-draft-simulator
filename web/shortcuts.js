// @ts-check
function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function initShortcuts({ reloadSteam, setGoal, focusTargetFilter, openHelp }) {
  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      reloadSteam?.();
    } else if (event.key === "1") {
      event.preventDefault();
      setGoal?.("board");
    } else if (event.key === "2") {
      event.preventDefault();
      setGoal?.("target");
    } else if (event.key === "3") {
      event.preventDefault();
      setGoal?.("pending_q");
    } else if (event.key === "/") {
      event.preventDefault();
      focusTargetFilter?.();
    } else if (event.key === "?") {
      event.preventDefault();
      openHelp?.();
    }
  });
}
