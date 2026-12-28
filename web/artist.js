import { artistGains, artistKeeps, artistSummary } from "./artist-text.js";

/** Panel for the Artist check. Returns a function that clears it when the save changes. */
export function initArtist(getSavePayload) {
  const button = document.querySelector("#checkArtist");
  const result = document.querySelector("#artistResult");
  let controller;

  function clear() {
    controller?.abort();
    controller = null;
    button.disabled = false;
    result.replaceChildren();
  }

  const element = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });

  function gainsTable(rows) {
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    head.append(...["Action", "Boost still needed", "Time"].map(text => Object.assign(element("th", text), { scope: "col" })));
    const body = table.createTBody();
    for (const { action, needed, time } of rows) {
      body.insertRow().append(Object.assign(element("th", action), { scope: "row" }), element("td", needed), element("td", time));
    }
    return table;
  }

  function show(plan) {
    const [headline, ...details] = artistSummary(plan);
    result.replaceChildren(element("strong", headline), ...details.map(text => element("p", text)));
    const gains = artistGains(plan);
    if (gains) {
      result.append(element("p", gains.intro));
      if (gains.rows.length) result.append(gainsTable(gains.rows));
      result.append(...gains.notes.map(text => element("p", text)));
    }
    const keeps = artistKeeps(plan);
    if (!keeps.length) return;
    const list = document.createElement("ul");
    list.append(...keeps.map(text => element("li", text)));
    result.append(element("p", "Skill levels you keep after beating the Artist and reincarnating:"), list);
  }

  button.addEventListener("click", async () => {
    clear();
    const save = getSavePayload();
    if (!save) {
      result.textContent = "Load a full Steam save first.";
      return;
    }
    controller = new AbortController();
    const { signal } = controller;
    button.disabled = true;
    result.textContent = "Simulating the fight…";
    try {
      const response = await fetch("/api/artist", {
        method: "POST", headers: { "content-type": "application/json" }, signal, body: JSON.stringify(save),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not check the Artist.");
      if (!signal.aborted) show(data.plan);
    } catch (error) {
      if (!signal.aborted) result.textContent = error.message;
    } finally {
      if (!signal.aborted) button.disabled = false;
    }
  });
  return clear;
}
