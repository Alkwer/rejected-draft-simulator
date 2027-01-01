// @ts-check
const outcomeLabels = {
  win: new Set(["player", "attacker", "win", "wins", "winning", "won", "victory", "success", "successful", "successfully", "clear", "cleared"]),
  loss: new Set(["enemy", "target", "defender", "loss", "lose", "loses", "lost", "death", "defeat", "defeated", "fail", "failed", "failure"]),
  timeout: new Set(["time_out", "stall", "stalled", "stalling", "still_fighting", "still_fighting_at_cutoff"]),
};
const timeoutReasons = new Set(["timeout", "timeout_stall", "timeout_regen_wall", "timeout_armor_wall",
  "timeout_absorb_wall", "timeout_opacity_remedy_wall", "timeout_leap_status_wall", "timeout_haste_runaway", "timeout_max_seconds"]);

export function normalizeFightOutcome(raw) {
  return fightOutcomeEvidence(raw).outcome;
}

export function fightOutcomeEvidence(raw) {
  const outcomes = new Set([raw.winner, raw.outcome, raw.result, raw.status].map(classifyOutcome));
  for (const reason of [raw.reason, raw.cause, raw.deathCause, raw.resultReason, raw.outcomeReason]) {
    outcomes.add(outcomeFromReason(normalizeLabel(reason)));
  }
  outcomes.delete("unknown");
  if (raw.won === true || raw.playerWon === true || raw.victory === true) outcomes.add("win");
  if (raw.loss === true || raw.defeat === true) outcomes.add("loss");
  const noVictory = raw.won === false || raw.playerWon === false;
  if (raw.outcomeConflict === true || outcomes.size > 1 || (noVictory && outcomes.has("win"))) {
    return { outcome: "unknown", outcomeConflict: true };
  }
  return { outcome: outcomes.values().next().value ?? (noVictory ? "loss" : "unknown") };
}

function classifyOutcome(value) {
  const label = normalizeLabel(value);
  const outcome = outcomeFromReason(label);
  if (outcome !== "unknown") return outcome;
  for (const [result, labels] of Object.entries(outcomeLabels)) {
    if (labels.has(label)) return result;
  }
  return "unknown";
}

function outcomeFromReason(label) {
  if (label === "enemy_hp_zero") return "win";
  if (label === "player_hp_zero" || label === "seppuku") return "loss";
  if (timeoutReasons.has(label)) return "timeout";
  return "unknown";
}

function normalizeLabel(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}
