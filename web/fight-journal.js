// The server compares every fight Steam reports with a forecast. This panel shows the totals per opponent.
import { fightJournalStatus, fightVerdict, forecastWins } from "./fight-journal-text.js";

const REFRESH_MS = 15_000;
const FIRST_ROWS = 10;
const panel = document.querySelector("#fightJournal");
const status = panel.querySelector("#fightJournalStatus");
const wrap = panel.querySelector("#fightJournalTable");
const body = wrap.querySelector("tbody");
const more = panel.querySelector("#fightJournalMore");
let rows = [];
let showAll = false;

function render() {
  // Every opponent that differs stays visible, however long the list is.
  const visible = showAll ? rows : rows.slice(0, Math.max(FIRST_ROWS, rows.filter(row => row.differs).length));
  body.replaceChildren(...visible.map(row => {
    const line = document.createElement("tr");
    const name = Object.assign(document.createElement("th"), { scope: "row", textContent: row.name });
    line.append(name, ...[String(row.fights), String(row.wins), forecastWins(row), fightVerdict(row)]
      .map(textContent => Object.assign(document.createElement("td"), { textContent })));
    if (row.differs) line.className = "differs";
    return line;
  }));
  wrap.hidden = !rows.length;
  more.hidden = rows.length <= FIRST_ROWS || (!showAll && visible.length === rows.length);
  more.textContent = showAll ? "Show fewer" : `Show all ${rows.length} opponents`;
  more.setAttribute("aria-expanded", String(showAll));
}

async function refresh() {
  if (!document.hidden) {
    try {
      const response = await fetch("/api/fight-journal", { cache: "no-store" });
      const journal = await response.json();
      if (!response.ok || !journal.ok) throw new Error(journal.error ?? "Could not read the recorded fights.");
      rows = journal.rows;
      const text = fightJournalStatus(journal).join(" ");
      if (status.textContent !== text) status.textContent = text;
      render();
    } catch (error) {
      // A stopped server makes fetch throw a TypeError with a browser-specific message.
      status.textContent = error instanceof TypeError ? "The simulator is not responding. Start it again to continue recording." : error.message;
    }
  }
  window.setTimeout(refresh, REFRESH_MS);
}
more.addEventListener("click", () => { showAll = !showAll; render(); });
void refresh();
