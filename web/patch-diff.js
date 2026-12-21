// @ts-check
function formatDiffValue(value) {
  if (typeof value === "string" && /^[a-f0-9]{32,}$/i.test(value)) return `${value.slice(0, 12)}…`;
  return JSON.stringify(value);
}

export function renderPatchDiff(container, patchDiff) {
  if (!container) return;
  container.replaceChildren();
  if (!patchDiff) {
    container.hidden = true;
    return;
  }
  const catalogChanges = patchDiff.catalogChanges ?? [];
  const mechanicsChanges = patchDiff.mechanicsDiff?.changes ?? [];
  const heading = document.createElement("p");
  heading.className = "patch-diff-summary";
  const fromLabel = patchDiff.previousVersion ?? patchDiff.previousRevision?.slice(0, 8) ?? "previous";
  const toLabel = patchDiff.currentVersion ?? "current";
  if (!catalogChanges.length && !mechanicsChanges.length) {
    heading.textContent = `Patch diff (${fromLabel} -> ${toLabel}): no sketch or combat mechanic changes detected.`;
    container.append(heading);
    container.hidden = false;
    return;
  }
  heading.textContent = `Patch diff (${fromLabel} -> ${toLabel}): ${catalogChanges.length} sketch change(s), ${mechanicsChanges.length} combat mechanic change(s).`;
  container.append(heading);

  if (mechanicsChanges.length) {
    const title = document.createElement("h4");
    title.textContent = "Combat mechanics";
    const list = document.createElement("ul");
    list.className = "patch-diff-list";
    for (const change of mechanicsChanges.slice(0, 20)) {
      const li = document.createElement("li");
      li.textContent = `${change.field}: ${formatDiffValue(change.before)} -> ${formatDiffValue(change.after)}`;
      list.append(li);
    }
    container.append(title, list);
  }
  if (catalogChanges.length) {
    const title = document.createElement("h4");
    title.textContent = "Catalog changes";
    const list = document.createElement("ul");
    list.className = "patch-diff-list";
    for (const change of catalogChanges.slice(0, 25)) {
      const li = document.createElement("li");
      li.textContent = change.field
        ? `${change.field}: ${formatDiffValue(change.before)} -> ${formatDiffValue(change.after)}`
        : `${change.name ?? change.id ?? "sketch"}: ${change.summary ?? change.kind ?? "updated"}`;
      list.append(li);
    }
    container.append(title, list);
  }
  container.hidden = false;
}
