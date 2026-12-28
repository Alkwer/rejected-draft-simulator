// @ts-check
/** Text for the automatic fight comparison. */

const MIN_FIGHTS = 5;
const one = (/** @type {number} */ value) => value.toFixed(1);

/** Expected wins, as one number when both saves give the same. @param {{ expectedLow: number, expectedHigh: number }} row */
export function forecastWins({ expectedLow, expectedHigh }) {
  const [low, high] = [one(expectedLow), one(expectedHigh)];
  return low === high ? low : `${low}–${high}`;
}

/** @param {{ fights: number, wins: number, expectedLow: number, differs: boolean }} row */
export function fightVerdict({ fights, wins, expectedLow, differs }) {
  if (differs) return wins < expectedLow ? "Fewer wins than forecast" : "More wins than forecast";
  return fights < MIN_FIGHTS ? "Too few fights" : "Within luck";
}

/** @typedef {{ from: number, to: number, fights: number, wins: number, expectedLow: number, expectedHigh: number, lower: number, upper: number, differs: boolean }} Band */

/** @param {Band} band */
export const bandName = ({ from, to }) => `${Math.round(from * 100)}–${Math.round(to * 100)}%`;

/** Whether the forecasts are right as a group. @param {Band[]} bands */
export function calibrationSummary(bands) {
  const judged = bands.filter(({ fights }) => fights >= MIN_FIGHTS);
  if (!judged.length) return `The chart needs at least ${MIN_FIGHTS} fights with a similar forecast.`;
  const off = judged.filter(({ differs }) => differs).map(band => `${bandName(band)}: ${fightVerdict(band).toLowerCase()}`);
  return off.length ? `Luck does not explain these forecasts. ${off.join("; ")}.` : "Every forecast range agrees with the results within luck.";
}

/** What was recorded, then anything that stops the recording. @param {any} journal @returns {string[]} */
export function fightJournalStatus({ total, rows, watching, notifications, other, model, game }) {
  const lines = [];
  if (total.fights) {
    const differ = rows.filter((/** @type {{ differs: boolean }} */ row) => row.differs).length;
    lines.push(`${total.fights} ${total.fights === 1 ? "fight" : "fights"} compared: ${total.wins} won, ${forecastWins(total)} forecast.`,
      differ ? `${differ} ${differ === 1 ? "opponent differs" : "opponents differ"} by more than luck explains.` : "No opponent differs by more than luck explains.");
  } else lines.push("No fights compared yet.");
  if (!watching) lines.push("Start the simulator with its launcher to record fights.");
  else if (notifications === false) lines.push("Unlock the Combat Log and turn on in-game Victory and Defeat notifications in Steam to record fights.");
  else if (!total.fights) lines.push("Keep the game and the simulator running. Recording starts after your next defeat, when the starting health is known.");
  if (other) lines.push(`${other} older ${other === 1 ? "fight is" : "fights are"} left out: they were compared with another model than ${model} or another game version than ${game}.`);
  return lines;
}
