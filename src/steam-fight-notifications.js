import { steamResultLocales, steamResultTargets } from "./steam-fight-result-locales.js";

const cooldownNumber = String.raw`\p{Decimal_Number}+(?:[.,٫]\p{Decimal_Number}+)?`;

function splitDefeatTemplate(template) {
  const endOfResult = Math.max(template.lastIndexOf("!"), template.lastIndexOf("！")) + 1;
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const suffix = template.slice(endOfResult).split("{cooldown}").map(escape).join(cooldownNumber);
  return { prefix: template.slice(0, endOfResult), suffix: new RegExp(`^${suffix}$`, "u") };
}

const defeatTemplates = steamResultLocales.map(locale => splitDefeatTemplate(locale[2]));
const resultMessages = new Map(steamResultTargets.map((id, index) => {
  const localized = steamResultLocales.map((locale, language) => {
    const name = locale[index + 3];
    if (!name) return null;
    const { prefix, suffix } = defeatTemplates[language];
    return {
      victory: locale[1].replace("{name}", () => name),
      defeat: { prefix: prefix.replace("{name}", () => name), suffix },
    };
  }).filter(Boolean);
  return [id, {
    victory: new Set(localized.map(({ victory }) => victory)),
    defeat: localized.map(({ defeat }) => defeat),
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

function fightOutcome(notice, messages) {
  const line = typeof notice?.message === "string" && notice.message.split(/\r?\n/, 1)[0].trim();
  if (!line) return null;
  const matches = (entry) => (notice.type === "VICTORY" && entry.victory.has(line)) ||
    (notice.type === "DEFEAT" && entry.defeat.some(({ prefix, suffix }) =>
      line === prefix || (line.startsWith(prefix) && suffix.test(line.slice(prefix.length)))));
  if (!matches(messages)) return null;
  for (const other of resultMessages.values()) if (other !== messages && matches(other)) return null;
  return notice.type === "VICTORY" ? "win" : "loss";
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
