// The verdict colour tells the player whether to act, stop or wait before they read the detail.
const TONES_BY_TYPE = {
  target: "go",
  fight_artist: "go",
  unlock_artist: "go",
  keep_for_artist: "neutral",
  farm: "go",
  buy_upgrades: "go",
  farm_for_q: "go",
  redraw: "caution",
  no_target_farm: "caution",
  unavailable: "caution",
  synthesis_only: "neutral",
  q_forecast_unavailable: "neutral",
  uncertain: "neutral",
  softcap: "neutral",
  target_complete: "neutral",
};

export function decisionTone({ type, title } = {}) {
  if (type && Object.hasOwn(TONES_BY_TYPE, type)) return TONES_BY_TYPE[type];
  const text = String(title ?? "");
  if (/^(Redraw|Consider redraw|No gain|Farm route check failed)\b/.test(text)) return "caution";
  if (/\b(incomplete|unavailable|still open)\b/.test(text)) return "neutral";
  if (/^(Fight|Rematch|Farm|Keep this board|Buy|Meditate|Start Q)\b/.test(text)) return "go";
  return "neutral";
}
