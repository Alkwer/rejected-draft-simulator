// From the full Steam renderer, app 4574820, build 26933131 (v0.9773).
// dist/assets/locale-*.js supplies SKETCH_*_NAME, NOTIF_VICTORY and NOTIFICATION_DEFEATED_BY.
// Victory can add reward lines. The defeat prefixes end before the cooldown.
const resultLocales = [
  ["Hyena Hulk", "Marie Blurry", "{name} defeated!", "Defeated by {name}!"],
  ["Hyena Hulk", "Rozmycie Marie", "Pokonano {name}!", "Pokonane przez {name}!"],
  ["Hyena Hulk", "Marie Blurry", "¡{name} derrotado!", "¡Derrotado por {name}!"],
  ["鬣狗浩克", "模糊里夫人", "{name} 已被击败！", "被 {name} 击败了！"],
  ["Hyena Hulk", "Marie Blurry", "{name} besiegt!", "Besiegt durch {name}!"],
  ["Hyena Hulk", "Marie floue", "{name} vaincu!", "Vaincu par {name} !"],
  ["Hyena Hulk", "Marie Blurry", "{name} sconfitto!", "Respinto da {name}!"],
  ["Hyena Hulk", "Marie desfocada", "{name} deriu!", "Derrotado por {name}!"],
  ["Hyena Hulk", "Мари Блурри", "{name} побежден!", "Поражение от {name}!"],
  ["Hyena Hulk", "マリー・ブラリー", "{name} を倒した！", "{name}に倒された！"],
  ["Hyena Hulk", "ماري بلوري", "هزم {name}!", "هزم من قبل {name}!"],
  ["Hyena Hulk", "Marie Blurrie", "{name} verslagen!", "Verslagen door {name}!"],
  ["Hyena Hulk", "dna Marie Blurry", "{name} înfrânt!", "Înfrânt de {name}!"],
  ["Hyena Hulk", "Marie Blurry", "{name} 처치 완료!", "{name}에게 패배했습니다!"],
  ["Sırtlan Hulk", "Marie Flurie", "{name} yenildi!", "{name} seni yendi!"],
];

const resultMessages = new Map(["hyena_hulk", "marie_blur_ie"].map((id, index) => [
  id, {
    victory: new Set(resultLocales.map((locale) => locale[2].replace("{name}", locale[index]))),
    defeat: resultLocales.map((locale) => locale[3].replace("{name}", locale[index])),
  },
]));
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
  if (!Array.isArray(history)) return { status: fightNotificationsEnabled(save) ? "unavailable" : "settings" };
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
  if (!fightNotificationsEnabled(save)) return { status: "settings" };
  return { status: "waiting", checkedThrough: savedAt };
}
