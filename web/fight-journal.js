// The server compares every fight Steam reports with a forecast. This panel shows the totals per opponent.
import { shareChart } from "./charts.js";
import { bandName, calibrationSummary, fightJournalStatus, fightVerdict, forecastWins } from "./fight-journal-text.js";
import { readJsonResponse } from "./http-json.js";

const REFRESH_MS = 15_000;
const FIRST_ROWS = 10;
const panel = document.querySelector("#fightJournal");
const status = panel.querySelector("#fightJournalStatus");
const wrap = panel.querySelector("#fightJournalTable");
const body = wrap.querySelector("tbody");
const more = panel.querySelector("#fightJournalMore");
let rows = [];
let showAll = false;
const calibration = panel.querySelector("#calibration");
let shownBands = "";

function renderCalibration(bands) {
  const key = JSON.stringify(bands);
  if (key === shownBands) return;
  shownBands = key;
  calibration.hidden = !bands.length;
  if (!bands.length) return;
  const charted = bands.filter(({ fights }) => fights >= 5);
  const forecast = ({ expectedLow, expectedHigh, fights }) => (expectedLow + expectedHigh) / 2 / fights;
  const chart = charted.length ? shareChart({
    summary: calibrationSummary(bands),
    x: { max: 1, title: "Forecast win chance", ticks: [0, 0.25, 0.5, 0.75, 1].map(share => [share, `${share * 100}%`]) },
    y: "Fights won",
    lines: [{ label: "A perfect forecast", tone: "plain", points: [[0, 0], [1, 1]] },
      { label: "Your fights with the 95% range", tone: "good", dots: true, bars: true,
        points: charted.map(band => [forecast(band), band.wins / band.fights]),
        band: charted.map(band => [forecast(band), band.lower, band.upper]) }],
  }) : Object.assign(document.createElement("p"), { textContent: calibrationSummary(bands) });
  calibration.querySelector("#calibrationChart").replaceChildren(chart);
  calibration.querySelector("tbody").replaceChildren(...bands.map(band => {
    const line = document.createElement("tr");
    line.append(Object.assign(document.createElement("th"), { scope: "row", textContent: bandName(band) }),
      ...[String(band.fights), String(band.wins), forecastWins(band), fightVerdict(band)]
        .map(textContent => Object.assign(document.createElement("td"), { textContent })));
    if (band.differs) line.className = "differs";
    return line;
  }));
}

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
      const journal = await readJsonResponse(response, "Could not read the recorded fights.");
      if (!journal.ok) throw new Error(journal.error ?? "Could not read the recorded fights.");
      rows = journal.rows;
      const text = fightJournalStatus(journal).join(" ");
      if (status.textContent !== text) status.textContent = text;
      render();
      renderCalibration(journal.calibration ?? []);
    } catch (error) {
      // A stopped server makes fetch throw a TypeError with a browser-specific message.
      status.textContent = error instanceof TypeError ? "The simulator is not responding. Start it again to continue recording." : error.message;
    }
  }
  window.setTimeout(refresh, REFRESH_MS);
}
more.addEventListener("click", () => { showAll = !showAll; render(); });
void refresh();
