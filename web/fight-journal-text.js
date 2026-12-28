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
