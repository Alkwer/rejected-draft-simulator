import { steamResultLocales, steamResultTargets } from "./steam-fight-result-locales.js";

const resultMessages = new Map(steamResultTargets.map((id, index) => {
  const localized = steamResultLocales.filter(locale => locale[index + 3]);
  return [id, {
    victory: new Set(localized.map((locale) => locale[1].replace("{name}", locale[index + 3]))),
    defeat: localized.map((locale) => locale[2].replace("{name}", locale[index + 3])),
  }];
}));
const defaultPriorityTypes = new Set(["MILESTONE", "SKILL", "GLOSSARY", "FEATS"]);

export function hasSteamFightNotifications(targetId) {
  return resultMessages.has(targetId);
}

export function notificationHistoryPolicy(state) {
  const types = new Set([...defaultPriorityTypes, ...Object.keys(state.notificationSettings ?? {})]);
  return {
    docked: state.notificationStyle !== "basic",
    priorityTypes: [...types].filter((type) =>
      state.notificationSettings?.[type]?.priority ?? defaultPriorityTypes.has(type)).sort(),
  };
}

function fightOutcome(notice, { victory, defeat }) {
  const line = typeof notice?.message === "string" && notice.message.split(/\r?\n/, 1)[0].trim();
  if (!line) return null;
  if (notice.type === "VICTORY" && victory.has(line)) return "win";
  if (notice.type === "DEFEAT" && defeat.some((prefix) => line === prefix || line.startsWith(`${prefix} `))) return "loss";
  return null;
}

export function fightNotificationsEnabled({ state }) {
  const settings = state.notificationSettings;
  return state.combatLogUnlocked !== false && settings?.VICTORY?.inGame !== false && settings?.DEFEAT?.inGame !== false;
}

export function inspectSteamFightHistory(save, { targetId, since, until = Infinity, checkedThrough = since }) {
  const messages = resultMessages.get(targetId);
  if (!messages) return { status: "unavailable" };
  const history = save.state.notificationHistory;
  const savedAt = save.meta?.savedAt;
  if (!Number.isSafeInteger(savedAt)) return { status: "unavailable" };
  if (savedAt < since || savedAt < checkedThrough) return { status: "waiting" };
  if (!fightNotificationsEnabled(save)) return { status: "settings" };
  if (!Array.isArray(history)) return { status: "unavailable" };
  const chronological = history.filter((entry) => Number.isSafeInteger(entry?.timestamp) && entry.timestamp <= savedAt)
    .sort((a, b) => a.timestamp - b.timestamp);
  const { docked, priorityTypes } = notificationHistoryPolicy(save.state);
  const lifetime = (type) => priorityTypes.includes(type) ? 25000 : 5000;
  const resultLifetime = Math.min(lifetime("VICTORY"), lifetime("DEFEAT"));
  // Basic notifications expire even below capacity. At capacity the game evicts
  // by remaining lifetime, so a retained older entry only proves coverage if
  // it would have been evicted before either unseen fight result.
  const earliestUnseenExpiry = checkedThrough + resultLifetime;
  const capacity = docked ? 10 : 5;
  if ((!docked && savedAt >= earliestUnseenExpiry) ||
      (history.length >= capacity && !chronological.some((entry) => entry.timestamp <= checkedThrough &&
        entry.timestamp + lifetime(entry.type) <= earliestUnseenExpiry))) {
    return { status: "history-gap" };
  }
  for (const notice of chronological) {
    const outcome = fightOutcome(notice, messages);
    if (!outcome || notice.timestamp < since || notice.timestamp >= until) continue;
    const action = notice.action;
    if (action?.kind !== "combat-log" || !Number.isSafeInteger(action.startTime) || action.startTime <= 0 ||
        action.startTime > notice.timestamp || typeof action.encounterId !== "string" || !action.encounterId.trim()) {
      return { status: "missing-timing" };
    }
    if (action.startTime < since) continue;
    return {
      status: "imported", outcome,
      elapsedSeconds: (notice.timestamp - action.startTime) / 1000,
      evidence: { source: "steam-notification", encounterId: action.encounterId,
        startedAt: action.startTime, notifiedAt: notice.timestamp },
    };
  }
  if (savedAt >= until) return { status: "superseded" };
  return { status: "waiting", checkedThrough: savedAt };
}
