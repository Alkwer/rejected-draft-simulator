// @ts-check
import { requestError } from "./web-request-limits.js";
import { normalizeCombatLogEntry } from "./calibration.js";

const structuredFields = new Set(["playerStats", "targetStats", "combatAssumptions",
  "playerImmunities", "playerVulnerability", "immunities", "vulnerability"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function parseObservationCsv(text) {
  const logs = [];
  const issues = [];
  let headings;
  let cells = [], cell = "", quoted = false, closed = false, invalid = false;
  let line = 1, recordLine = 1;
  function finishRecord() {
    cells.push(cell);
    if (invalid || cells.some(value => value.trim())) {
      if (!headings) {
        headings = cells.map(value => value.trim());
        if (invalid || !headings.includes("targetId") || !headings.includes("outcome")
          || new Set(headings).size !== headings.length) {
          throw requestError("CSV needs unique headings including targetId and outcome.");
        }
      } else if (invalid || cells.length !== headings.length) {
        issues.push({ line: recordLine, code: invalid ? "invalid_quoted_csv_cell" : "unexpected_csv_column_count" });
      } else {
        const raw = Object.create(null);
        for (let index = 0; index < headings.length; index++) {
          const key = headings[index];
          if (FORBIDDEN_KEYS.has(key)) continue;
          const value = cells[index];
          if (!value || !structuredFields.has(key)) {
            raw[key] = value;
            continue;
          }
          try { raw[key] = JSON.parse(value); }
          catch { raw[key] = value; }
        }
        const log = normalizeCombatLogEntry(raw);
        if (log) logs.push({ ...log, index: recordLine - 1 });
        else issues.push({ line: recordLine, code: "invalid_combat_log_record" });
      }
    }
    cells = []; cell = ""; closed = false; invalid = false;
  }
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      const newline = ch === "\r" && text[i + 1] === "\n" ? ch + text[++i] : ch;
      if (quoted) cell += newline;
      else finishRecord();
      line++;
      if (!quoted) recordLine = line;
    } else if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (!invalid) {
      if (ch === ",") { cells.push(cell); cell = ""; closed = false; }
      else if (ch === '"' && !cell && !closed) quoted = true;
      else if (closed || ch === '"') invalid = true;
      else cell += ch;
    }
  }
  if (quoted) {
    if (!headings) throw requestError("The CSV header contains an unclosed quoted field.");
    issues.push({ line: recordLine, code: "unclosed_csv_field_remaining_rows_ambiguous" });
  } else finishRecord();
  if (!headings) throw requestError("CSV needs unique headings including targetId and outcome.");
  return { logs, diagnostics: { format: "csv", accepted: logs.length, rejected: issues.length, issues } };
}
