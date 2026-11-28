import { extractCombatLogs } from "./calibration.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { resolveTargetId } from "./cli-convenience.js";
import { compareFightParityFixture } from "./fight-parity.js";
import { normalizeFightOutcome } from "./fight-outcome.js";
import { analyzeSave } from "./save-analysis.js";
import { decodeSaveText, isSteamSave, normalizeStats, toNumber } from "./save.js";
import { invalidCombatStats, isRecord } from "../web/save-format.js";

export function createCompanionFightFixture({
  saveText,
  sketches = {},
  dataMetadata = null,
  targetId = null,
  observed = null,
  browserSnapshot = null,
  seed = "companion-fixture",
  maxSeconds = 300,
  traceSeconds = 60,
} = {}) {
  const save = decodeSaveText(saveText);
  const resolvedTargetId = inferTargetId({ save, sketches, targetId, observed, browserSnapshot });
  const target = sketches[resolvedTargetId];
  if (!Object.hasOwn(sketches, resolvedTargetId)) throw Object.assign(new Error(`Unknown target sketch: ${resolvedTargetId}`), { status: 400 });

  const observedSource = selectObservedFight({ save, sketches, targetId: resolvedTargetId, observed, browserSnapshot });
  const setup = selectFightSetup(save, observedSource);
  const analysis = analyzeSave({ save: setup?.snapshot ?? save, sketches, targetId: resolvedTargetId, dataMetadata });
  const statSource = setup?.player ? "recordedPlayerStats" : setup ? analysis.stats.recommendedSource : null;
  const player = setup?.player ?? analysis.stats.sources[statSource] ?? null;
  const enemy = {
    id: target.id,
    name: target.name,
    ...target.stats,
    immunities: target.immunities,
    vulnerability: target.vulnerability,
  };
  const combatAssumptions = setup?.assumptions ?? (setup ? combatAssumptionsFromSave(setup.snapshot) : null);
  const setupSource = setup?.source ?? "unverified";
  const captureDiagnostics = buildCaptureDiagnostics({ save, browserSnapshot, observedSource, combatAssumptions, setupSource });
  const fixture = {
    id: `companion_${resolvedTargetId}_${observedSource.source}`,
    source: observedSource.source,
    capturedAt: new Date().toISOString(),
    gameVersion: dataMetadata?.gameVersion ?? null,
    saveVersion: setup?.snapshot?.version ?? save.version ?? null,
    targetId: resolvedTargetId,
    targetName: target.name,
    statSource,
    setupSource,
    seed,
    maxSeconds,
    traceSeconds,
    includeRng: true,
    player,
    enemy,
    assumptions: combatAssumptions,
    captureDiagnostics,
    observed: observedSource.observed ?? {
      outcome: "unknown",
      reason: "No observed fight log was found in the provided browser snapshot or save.",
    },
  };
  const warnings = [
    ...analysis.warnings.map((item) => ({
      title: item.code ?? "save warning",
      detail: item.message ?? item.detail ?? String(item),
    })),
    ...observedSource.warnings,
    ...(!setup ? [{
      title: "fight setup unverified",
      detail: "The observation was captured without verified pre-fight stats and combat settings. Parity was not checked.",
    }] : []),
  ];
  const parity = observedSource.observed ? compareFightParityFixture({ fixture }) : null;

  return {
    mode: "companion-fight-fixture",
    source: observedSource.source,
    targetId: resolvedTargetId,
    targetName: target.name,
    saveVersion: fixture.saveVersion,
    gameVersion: dataMetadata?.gameVersion ?? null,
    statSource,
    filename: fixtureFilename({ targetId: resolvedTargetId, saveVersion: fixture.saveVersion, source: observedSource.source }),
    cliEquivalent: setup ? `npm.cmd run simulate -- --save <save.txt> --target ${resolvedTargetId} --fight-fixture <downloaded-fixture.json> --export markdown` : null,
    fixture,
    parity,
    warnings,
  };
}

function selectFightSetup(save, { source, observed, snapshot }) {
  const { playerStats, combatAssumptions } = observed ?? {};
  if (invalidCombatStats(playerStats).length === 0 && isRecord(combatAssumptions) &&
      Number.isFinite(combatAssumptions.combatSpeedMultiplier) && combatAssumptions.combatSpeedMultiplier > 0 &&
      typeof combatAssumptions.flowStateActive === "boolean" &&
      (!combatAssumptions.flowStateActive || (Number.isFinite(combatAssumptions.flowStateLevel) &&
        combatAssumptions.flowStateLevel >= 0 && Array.isArray(combatAssumptions.flowStateKnownTargetIds) &&
        combatAssumptions.flowStateKnownTargetIds.every((id) => typeof id === "string")))) {
    const { vulnerabilityEffects, ...stats } = playerStats;
    const player = { ...normalizeStats(stats), ...(isRecord(vulnerabilityEffects) && { vulnerabilityEffects }) };
    return { source: "fight_log", player, assumptions: combatAssumptions };
  }
  if (snapshot) return { source: "browser_save_history", snapshot };
  // An explicit observation may be paired with a save supplied by the caller.
  if (source === "provided_observation" || !observed) {
    return { source: source === "provided_observation" ? "provided_save" : "current_save", snapshot: save };
  }
  return null;
}

function buildCaptureDiagnostics({ save, browserSnapshot, observedSource, combatAssumptions, setupSource }) {
  const saveLogs = extractCombatLogs(save);
  const history = Array.isArray(browserSnapshot?.saveHistory) ? browserSnapshot.saveHistory : [];
  const localStorageCandidates = Array.isArray(browserSnapshot?.localStorageCandidates)
    ? browserSnapshot.localStorageCandidates
    : [];
  const visibleCombatLogText = extractVisibleCombatLogText(browserSnapshot?.visibleCombatLog);
  return {
    companionVersion: firstString(browserSnapshot?.companionVersion),
    selectedSource: observedSource.source,
    setupSource,
    combatLoggingEnabled: save?.state?.combatLoggingEnabled ?? null,
    saveCombatLogCount: saveLogs.length,
    saveCombatLogTargetIds: uniqueStrings(saveLogs.map((log) => log.targetId)).slice(0, 12),
    saveHistoryCount: history.length,
    saveHistoryUniqueCount: uniqueStrings(history.map(saveHistoryFingerprint)).length,
    localStorageCandidateCount: localStorageCandidates.length,
    localStorageCandidateKeys: localStorageCandidates.map((item) => String(item?.key ?? "")).filter(Boolean).slice(0, 20),
    browserObservedPresent: Boolean(browserSnapshot?.observed),
    browserLastFightPresent: Boolean(browserSnapshot?.lastFight),
    visibleCombatLogPresent: Boolean(visibleCombatLogText),
    visibleCombatLogCharacters: visibleCombatLogText?.length ?? 0,
    combatSpeedMultiplier: combatAssumptions?.combatSpeedMultiplier ?? null,
  };
}

function selectObservedFight({ save, sketches, targetId, observed, browserSnapshot }) {
  const provided = normalizedObservation(observed, sketches);
  if (provided) return { source: "provided_observation", observed: provided, warnings: [] };

  const browser = [browserSnapshot?.observed, browserSnapshot?.lastFight, browserSnapshot]
    .map((raw) => normalizedObservation(raw, sketches))
    .find((entry) => entry?.targetId === targetId);
  if (browser) return { source: "browser_snapshot", observed: browser, warnings: [] };

  const visibleCombatLog = normalizeVisibleCombatLog(browserSnapshot?.visibleCombatLog, sketches, targetId);
  if (visibleCombatLog) return { source: "browser_visible_combat_log", observed: visibleCombatLog, warnings: [] };

  const localStorageLog = latestLocalStorageCandidate(browserSnapshot, targetId, sketches);
  if (localStorageLog) return { source: "browser_local_storage", observed: localStorageLog, warnings: [] };

  const saveLog = latestSaveCombatLog(save, targetId, sketches);
  if (saveLog) return { source: "save_combat_log", observed: saveLog, warnings: [] };

  const saveHistory = latestSaveHistoryObservation({ save, browserSnapshot, targetId });
  if (saveHistory) return { source: "browser_save_history", ...saveHistory, warnings: [] };

  return {
    source: "no_observed_fight",
    observed: null,
    warnings: [{
      title: "no observed fight",
      detail: "No combat log or active battle log was found. Try capturing immediately after a fight while the game page is still open.",
    }],
  };
}

function latestSaveCombatLog(save, targetId, sketches) {
  const latest = extractCombatLogs(save).findLast((log) => resolveTargetId(log.targetId ?? log.targetName, sketches) === targetId);
  if (!latest) return null;
  return {
    targetId,
    targetName: latest.targetName,
    outcome: latest.outcome,
    seconds: Number.isFinite(latest.seconds) ? latest.seconds : null,
    reason: latest.reason,
    damageBreakdown: latest.damageBreakdown,
    playerStats: latest.raw.playerStats ?? latest.raw.player?.stats ?? latest.raw.attackerStats,
    combatAssumptions: latest.combatAssumptions,
    targetStats: latest.targetStats,
    raw: latest.raw,
  };
}

function latestLocalStorageCandidate(browserSnapshot, targetId, sketches) {
  const candidates = Array.isArray(browserSnapshot?.localStorageCandidates)
    ? browserSnapshot.localStorageCandidates
    : [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    const parsed = parseJsonLike(candidate?.value);
    const observed = normalizedObservation(parsed, sketches);
    if (observed?.targetId === targetId) return observed;
  }
  return null;
}

function latestSaveHistoryObservation({ save, browserSnapshot, targetId }) {
  const history = normalizeSaveHistory(browserSnapshot, save);
  for (let index = history.length - 1; index > 0; index -= 1) {
    const match = compareSaveHistoryPair(history[index - 1], history[index], targetId);
    if (match) return match;
  }
  return null;
}

function normalizeSaveHistory(browserSnapshot, currentSave) {
  const entries = Array.isArray(browserSnapshot?.saveHistory) ? browserSnapshot.saveHistory : [];
  const history = entries
    .map((entry) => {
      const save = decodeHistorySave(entry);
      if (!save) return null;
      return {
        capturedAt: firstString(entry?.capturedAt, entry?.time, entry?.timestamp),
        save,
      };
    })
    .filter(Boolean);
  if (currentSave && history.length === 0) {
    history.push({
      capturedAt: firstString(browserSnapshot?.capturedAt),
      save: currentSave,
    });
  }
  return history;
}

function decodeHistorySave(entry) {
  if (!entry) return null;
  if (entry.save && typeof entry.save === "object") return entry.save;
  const text = firstString(entry.saveText, entry.value, entry.raw);
  if (!text) return null;
  try {
    return decodeSaveText(text);
  } catch {
    return null;
  }
}

function compareSaveHistoryPair(beforeEntry, afterEntry, targetId) {
  const beforeState = beforeEntry?.save?.state ?? beforeEntry?.save ?? {};
  const afterState = afterEntry?.save?.state ?? afterEntry?.save ?? {};
  const beforeRun = toNumber(beforeState.sketchRunVictories?.[targetId]);
  const afterRun = toNumber(afterState.sketchRunVictories?.[targetId]);
  const beforeTotal = toNumber(beforeState.sketchVictories?.[targetId]);
  const afterTotal = toNumber(afterState.sketchVictories?.[targetId]);
  if (afterRun <= beforeRun && afterTotal <= beforeTotal) return null;
  const active = beforeState.combatState;
  const runDelta = afterRun - beforeRun;
  const totalDelta = afterTotal - beforeTotal;
  // A counter increase alone can cover several fights or a different loadout.
  const singleVictory = runDelta >= 0 && totalDelta >= 0 && Math.max(runDelta, totalDelta) === 1;
  const matchingFight = active?.isFighting === true && active.enemyId === targetId &&
    !(active.encounterId && afterState.combatState?.isFighting &&
      active.encounterId === afterState.combatState.encounterId);
  const beforeSave = { ...beforeEntry.save, state: beforeState };
  const fields = isSteamSave(beforeSave) ? ["playerStats"] : ["playerStats", "battleStats", "currentRunStats"];
  const validStats = fields.some((key) =>
    invalidCombatStats(beforeState[key]).length === 0);
  const sameRun = ["redrawCount", "lastRedrawTime", "totalDeaths", "totalFlees", "redrawDeaths", "redrawFlees"]
    .every((key) => beforeState[key] === afterState[key])
    && beforeState.multiverse?.currentUniverseId === afterState.multiverse?.currentUniverseId;
  const verified = singleVictory && matchingFight && sameRun && validStats && beforeSave.version === afterEntry.save.version;
  return {
    snapshot: verified ? beforeSave : null,
    observed: {
      targetId, outcome: "win", reason: "Victory count increased in browser save history.",
      approximateSeconds: approximateSecondsBetween(beforeEntry, afterEntry),
      raw: { source: "browser_save_history", runVictoriesBefore: beforeRun, runVictoriesAfter: afterRun,
        totalVictoriesBefore: beforeTotal, totalVictoriesAfter: afterTotal },
    },
  };
}

function normalizedObservation(raw, sketches) {
  const observed = normalizeObservedCandidate(raw);
  if (!observed) return null;
  return { ...observed, targetId: resolveTargetId(observed.targetId ?? observed.targetName, sketches) };
}

function normalizeObservedCandidate(raw) {
  const parsed = parseJsonLike(raw);
  if (!parsed || typeof parsed !== "object") return null;
  const nested = parseJsonLike(parsed.observed ?? parsed.actual ?? parsed.result);
  if (nested && typeof nested === "object" && nested !== parsed) {
    const entry = normalizeObservedCandidate(nested);
    if (entry) {
      entry.targetId ??= firstString(parsed.targetId, parsed.enemyId, parsed.sketchId, parsed.target?.id);
      entry.targetName ??= firstString(parsed.targetName, parsed.enemyName, parsed.sketchName, parsed.target?.name);
      entry.playerStats ??= parsed.playerStats ?? parsed.player?.stats;
      entry.combatAssumptions ??= parsed.combatAssumptions ?? parsed.assumptions;
    }
    return entry;
  }

  const activeBattleLog = normalizeArray(parsed.activeBattleLog ?? parsed.events ?? parsed.logEvents);
  const combatState = parsed.combatState ?? parsed.state?.combatState ?? {};
  const target = parsed.target ?? parsed.enemy ?? {};
  const observed = {
    targetId: firstString(parsed.targetId, parsed.enemyId, parsed.sketchId, combatState.enemyId, target.id),
    targetName: firstString(parsed.targetName, parsed.enemyName, parsed.sketchName, target.name),
    outcome: normalizeFightOutcome(parsed),
    seconds: firstFiniteOrNull(parsed.seconds, parsed.durationSeconds, parsed.elapsedSeconds, combatState.elapsedSeconds),
    reason: firstString(parsed.reason, parsed.cause, parsed.deathCause, parsed.resultReason),
    playerHp: firstFiniteOrNull(
      parsed.playerHp,
      parsed.finalPlayerHp,
      parsed.currentPlayerHp,
      combatState.currentPlayerHp,
    ),
    enemyHp: firstFiniteOrNull(
      parsed.enemyHp,
      parsed.targetHp,
      parsed.finalEnemyHp,
      parsed.currentEnemyHp,
      combatState.currentEnemyHp,
    ),
    damageBreakdown: parsed.damageBreakdown ?? parsed.damage ?? parsed.trainingState?.damageBreakdown ?? null,
    playerStats: parsed.playerStats ?? parsed.player?.stats,
    combatAssumptions: parsed.combatAssumptions ?? parsed.assumptions,
    events: activeBattleLog,
    raw: parsed,
  };

  const hasUsefulData = observed.outcome !== "unknown"
    || observed.seconds != null
    || observed.playerHp != null
    || observed.enemyHp != null
    || activeBattleLog.length > 0
    || observed.damageBreakdown != null;
  return hasUsefulData ? observed : null;
}

function inferTargetId({ save, sketches, targetId, observed, browserSnapshot }) {
  const requested = resolveTargetId(targetId, sketches);
  if (requested) return requested;
  const visibleCombatLog = normalizeVisibleCombatLog(browserSnapshot?.visibleCombatLog, sketches);
  const candidates = [
    normalizedObservation(observed, sketches)?.targetId,
    normalizedObservation(browserSnapshot?.observed, sketches)?.targetId,
    normalizedObservation(browserSnapshot?.lastFight, sketches)?.targetId,
    visibleCombatLog?.targetId,
    browserSnapshot?.targetId,
    save?.state?.lastEnemyId,
    ...(save?.state?.availableSketches ?? []),
    "duct_taped_banana",
    "rose_window",
    "mobius_strip",
    "transcendent_paragon",
  ];
  for (const candidate of candidates) {
    const resolved = resolveTargetId(candidate, sketches);
    if (resolved && Object.hasOwn(sketches, resolved)) return resolved;
  }
  throw new Error("No available target found for fight fixture capture.");
}

function normalizeVisibleCombatLog(raw, sketches, expectedTargetId = null) {
  const source = parseJsonLike(raw) ?? raw;
  const text = extractVisibleCombatLogText(source);
  if (!text) return null;

  const targetName = firstMatch(text, /Enemy:\s*([^\r\n]+)/i)
    ?? firstMatch(text, /^(.+?)\s*\((?:VICTORY|DEFEAT|LOSS|WIN)\)/im);
  const explicitId = firstString(source?.targetId, source?.enemyId);
  const identified = resolveTargetId(explicitId ?? targetName, sketches);
  const targetId = identified && Object.hasOwn(sketches, identified) ? identified : explicitId ?? targetNameToId(targetName);
  if (expectedTargetId && targetId !== expectedTargetId) return null;

  const detailIndex = text.search(/Enemy:|Events:|Time:/i);
  const detailText = detailIndex >= 0 ? text.slice(detailIndex) : text;
  const seconds = firstFiniteOrNull(
    source?.seconds,
    source?.durationSeconds,
    source?.elapsedSeconds,
    numberFromMatch(text, /Time:\s*([0-9]+(?:[\.,][0-9]+)?)\s*s?/i),
  );
  const eventCount = firstFiniteOrNull(source?.eventCount, source?.eventsCount, numberFromMatch(text, /Events:\s*([0-9]+)/i));
  const observed = {
    targetId,
    targetName,
    outcome: outcomeFromVisibleCombatLog(detailText),
    seconds,
    approximateSeconds: seconds,
    eventCount,
    reason: "Visible Combat Log modal snapshot.",
    raw: {
      source: "visible_combat_log",
      text: text.slice(0, 20000),
    },
  };

  const hasUsefulData = observed.outcome !== "unknown"
    || observed.seconds != null
    || observed.eventCount != null
    || observed.targetName != null;
  return hasUsefulData ? observed : null;
}

function extractVisibleCombatLogText(raw) {
  const source = parseJsonLike(raw) ?? raw;
  const text = typeof source === "string"
    ? source
    : firstString(source?.text, source?.innerText, source?.content);
  return text ? text.replace(/\r\n/g, "\n").trim() : null;
}

function outcomeFromVisibleCombatLog(text) {
  const value = String(text ?? "");
  if (/\btimeout\b|\bstall\b/i.test(value)) return "timeout";
  if (/\bvictory\b|\bwin\b|\bsuccess\b/i.test(value)) return "win";
  if (/\bdefeat\b|\bloss\b|\blost\b|\bfailed\b|\bfail\b/i.test(value)) return "loss";
  return "unknown";
}

function targetNameToId(name) {
  if (!name) return null;
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || null;
}

function fixtureFilename({ targetId, saveVersion, source }) {
  const date = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  return `rejected-draft-fight-fixture-${safeName(targetId)}-S${saveVersion ?? "unknown"}-${safeName(source)}-${date}.json`;
}

function parseJsonLike(value) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function firstFiniteOrNull(...values) {
  for (const value of values) {
    const number = toNumber(value, NaN);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function firstMatch(text, pattern) {
  const match = String(text ?? "").match(pattern);
  return firstString(match?.[1]);
}

function numberFromMatch(text, pattern) {
  const value = firstMatch(text, pattern);
  if (!value) return null;
  const number = Number(String(value).replace(",", "."));
  return Number.isFinite(number) ? number : null;
}

function approximateSecondsBetween(beforeEntry, afterEntry) {
  const beforeTime = Date.parse(beforeEntry?.capturedAt ?? "");
  const afterTime = Date.parse(afterEntry?.capturedAt ?? "");
  if (!Number.isFinite(beforeTime) || !Number.isFinite(afterTime) || afterTime < beforeTime) return null;
  return (afterTime - beforeTime) / 1000;
}

function uniqueStrings(values) {
  return [...new Set(values
    .filter((value) => value != null)
    .map((value) => String(value))
    .filter((value) => value.trim()))];
}

function saveHistoryFingerprint(entry) {
  return firstString(entry?.saveText, entry?.value, entry?.raw, entry?.capturedAt) ?? "";
}

function safeName(value) {
  return String(value ?? "unknown").replace(/[^a-z0-9_-]+/gi, "_").replace(/^_+|_+$/g, "") || "unknown";
}
