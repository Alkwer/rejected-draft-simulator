import { sameGameVersion } from "./steam-versions.js";
import { isDeepStrictEqual } from "node:util";
import { extractCombatLogs, historicalCombatAssumptions, historicalFightEnemy, normalizeCombatLogEntry } from "./calibration.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { resolveTargetId } from "./cli-convenience.js";
import { compareFightParityFixture } from "./fight-parity.js";
import { fightOutcomeEvidence } from "./fight-outcome.js";
import { analyzeSave } from "./save-analysis.js";
import { decodeSaveText, isFullSteamSave, isSteamSave, normalizeStats, sketchIds, toNumber } from "./save.js";
import { invalidCombatStats, isRecord } from "../web/save-format.js";

export function createCompanionFightFixture({
  saveText,
  save = decodeSaveText(saveText),
  sketches = {},
  dataMetadata = null,
  targetId = null,
  observed = null,
  browserSnapshot = null,
  seed = "companion-fixture",
  maxSeconds = 300,
  traceSeconds = 60,
} = {}) {
  const resolvedTargetId = inferTargetId({ save, sketches, targetId, observed, browserSnapshot });
  const target = sketches[resolvedTargetId];
  if (!Object.hasOwn(sketches, resolvedTargetId)) throw Object.assign(new Error(`Unknown target sketch: ${resolvedTargetId}`), { status: 400 });

  const observedSource = selectObservedFight({ save, sketches, targetId: resolvedTargetId, observed, browserSnapshot, dataMetadata });
  const { setup } = observedSource;
  const analysis = analyzeSave({ save: setup?.snapshot ?? save, sketches, targetId: resolvedTargetId, dataMetadata });
  const statSource = setup?.player ? "recordedPlayerStats" : setup ? analysis.stats.recommendedSource : null;
  const player = setup?.player ?? analysis.stats.sources[statSource] ?? null;
  const enemy = setup?.enemy ?? (setup?.snapshot ? enemyFromSketch(target, resolvedTargetId) : null);
  const combatAssumptions = setup?.assumptions ?? (setup ? combatAssumptionsFromSave(setup.snapshot) : null);
  const setupSource = setup?.source ?? "unverified";
  const captureDiagnostics = buildCaptureDiagnostics({ save, browserSnapshot, observedSource, combatAssumptions, setupSource });
  const fixture = {
    id: `companion_${resolvedTargetId}_${observedSource.source}`,
    source: observedSource.source,
    capturedAt: new Date().toISOString(),
    gameVersion: observedSource.observed?.patchVersion ?? setup?.snapshot?.meta?.gameVersion
      ?? (setup?.snapshot ? dataMetadata?.gameVersion : null) ?? null,
    saveVersion: observedSource.observed?.saveVersion ?? setup?.snapshot?.version ?? null,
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
    gameVersion: fixture.gameVersion,
    statSource,
    filename: fixtureFilename({ targetId: resolvedTargetId, saveVersion: fixture.saveVersion, source: observedSource.source }),
    cliEquivalent: setup ? `npm.cmd run simulate -- --save <save.txt> --target ${resolvedTargetId} --fight-fixture <downloaded-fixture.json> --export markdown` : null,
    fixture,
    parity,
    warnings,
  };
}

function selectFightSetup(save, { source, observed, snapshot }, target, dataMetadata) {
  const { playerStats, combatAssumptions } = observed ?? {};
  const assumptions = historicalCombatAssumptions(combatAssumptions, observed?.platform);
  const platform = assumptions?.steam ? "steam" : "web";
  if (assumptions && (!isFullSteamSave(save) || assumptions.steam || observed?.platform === "web") &&
      invalidCombatStats(playerStats).length === 0) {
    const catalogMatches = Boolean(observed.patchVersion && observed.patchVersion === dataMetadata?.gameVersion &&
      (!dataMetadata.platform || dataMetadata.platform === platform) &&
      (observed.saveVersion == null || dataMetadata.saveVersion == null || observed.saveVersion === dataMetadata.saveVersion) &&
      (observed.buildId == null || observed.buildId === dataMetadata.buildId));
    const enemy = historicalFightEnemy(observed, target, { catalogMatches, historicalAssumptions: assumptions });
    if (!enemy) return null;
    const { vulnerabilityEffects, ...stats } = playerStats;
    const player = { ...normalizeStats(stats), ...(isRecord(vulnerabilityEffects) && { vulnerabilityEffects }) };
    return { source: "fight_log", player, enemy, assumptions };
  }
  if (snapshot?.meta?.gameVersion && dataMetadata?.gameVersion && !sameGameVersion(snapshot.meta.gameVersion, dataMetadata.gameVersion)) return null;
  if (snapshot) return { source: "browser_save_history", snapshot };
  // An explicit observation may be paired with a save supplied by the caller.
  if ((!playerStats && !combatAssumptions && !observed?.patchVersion && !observed?.saveVersion &&
       !Object.keys(observed?.targetStats ?? {}).length && source === "provided_observation") || !observed) {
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
    alternativeObservations: observedSource.alternatives ?? [],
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

function selectObservedFight({ save, sketches, targetId, observed, browserSnapshot, dataMetadata }) {
  const setupFor = candidate => selectFightSetup(save, candidate, sketches[targetId], dataMetadata);
  const provided = normalizedObservation(observed, sketches);
  if (provided) {
    const candidate = { source: "provided_observation", observed: { ...provided, targetId: provided.targetId ?? targetId } };
    return { ...candidate, setup: setupFor(candidate), warnings: [] };
  }

  const browserInputs = [browserSnapshot?.observed, browserSnapshot?.lastFight].filter(Boolean);
  if (!browserInputs.length) browserInputs.push(browserSnapshot);
  const history = latestSaveHistoryObservation({ save, browserSnapshot, targetId });
  const candidates = [
    ...browserInputs.map(raw => ({ source: "browser_snapshot", observed: normalizedObservation(raw, sketches) })),
    { source: "browser_visible_combat_log", observed: normalizeVisibleCombatLog(browserSnapshot?.visibleCombatLog, sketches, targetId) },
    { source: "browser_local_storage", observed: latestLocalStorageCandidate(browserSnapshot, targetId, sketches) },
    { source: "save_combat_log", observed: latestSaveCombatLog(save, targetId, sketches) },
    { source: "browser_save_history", ...history },
  ].filter(candidate => candidate.observed?.targetId === targetId);

  for (const candidate of candidates) candidate.setup = setupFor(candidate);
  candidates.sort((a, b) => Number(Boolean(b.setup)) - Number(Boolean(a.setup)) ||
    observationCompleteness(b.observed) - observationCompleteness(a.observed));
  if (candidates.length) {
    const [selected, ...others] = candidates;
    const warnings = [];
    const alternatives = [];
    for (const candidate of others) {
      const merged = mergeEncounterCopies(selected.observed, candidate.observed);
      const mergedSetup = merged && setupFor({ ...selected, observed: merged });
      if (merged && (!selected.setup || mergedSetup)) {
        selected.observed = merged;
        selected.setup = mergedSetup;
      } else {
        alternatives.push({ source: candidate.source, encounterId: candidate.observed.encounterId ?? null,
          outcome: candidate.observed.outcome, seconds: candidate.observed.seconds ?? null, verifiedSetup: Boolean(candidate.setup) });
      }
    }
    if (alternatives.length) warnings.push({ title: "separate fight observations",
      detail: "Other observations lack a shared encounter ID or contain conflicting fight information." });
    return { ...selected, alternatives, warnings };
  }

  const unavailable = {
    source: "no_observed_fight",
    observed: null,
    warnings: [{
      title: "no observed fight",
      detail: "No combat log or active battle log was found. Try capturing immediately after a fight while the game page is still open.",
    }],
  };
  return { ...unavailable, setup: setupFor(unavailable) };
}

function observationCompleteness(observation) {
  return Number(observation.outcome !== "unknown") + Number(Boolean(observation.events?.length)) +
    Number(Boolean(observation.damageBreakdown)) + Number(Boolean(observation.patchVersion)) +
    Number(Boolean(observation.encounterId)) +
    [observation.seconds, observation.playerHp, observation.enemyHp].filter(Number.isFinite).length;
}

function mergeEncounterCopies(primary, other) {
  if (!primary.encounterId || primary.encounterId !== other.encounterId || primary.outcomeConflict || other.outcomeConflict) return null;
  const merged = { ...primary };
  for (const key of ["outcome", "seconds", "playerHp", "enemyHp", "damageBreakdown", "playerStats", "targetStats",
    "combatAssumptions", "events", "patchVersion", "saveVersion", "buildId", "platform", "immunities", "vulnerability"]) {
    const hasValue = value => value !== undefined && (value !== null || key === "vulnerability") &&
      !(key === "outcome" && value === "unknown") &&
      !(Array.isArray(value) && value.length === 0 && key === "events") &&
      !(key === "targetStats" && Object.keys(value).length === 0);
    if (!hasValue(other[key])) continue;
    if (hasValue(primary[key]) && !isDeepStrictEqual(primary[key], other[key])) return null;
    merged[key] = other[key];
  }
  merged.targetStatsInvalid ||= other.targetStatsInvalid;
  return merged;
}

function latestSaveCombatLog(save, targetId, sketches) {
  const latest = extractCombatLogs(save).findLast((log) => resolveTargetId(log.targetId ?? log.targetName, sketches) === targetId);
  if (!latest) return null;
  return { ...normalizedObservation(latest.raw, sketches), ...historicalEvidence(latest.raw, latest), targetId };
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
      encounterId: active?.encounterId,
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
      const evidence = historicalEvidence(parsed);
      for (const key of Object.keys(evidence)) {
        if (entry[key] === undefined || (key === "targetStats" && !Object.keys(entry[key]).length)) entry[key] = evidence[key];
      }
      entry.targetStatsInvalid ||= evidence.targetStatsInvalid;
    }
    return entry;
  }

  const activeBattleLog = normalizeArray(parsed.activeBattleLog ?? parsed.events ?? parsed.logEvents);
  const combatState = parsed.combatState ?? parsed.state?.combatState ?? {};
  const target = parsed.target ?? parsed.enemy ?? {};
  const observed = {
    targetId: firstString(parsed.targetId, parsed.enemyId, parsed.sketchId, combatState.enemyId, target.id),
    targetName: firstString(parsed.targetName, parsed.enemyName, parsed.sketchName, target.name),
    ...fightOutcomeEvidence(parsed),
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
    ...historicalEvidence(parsed),
    events: activeBattleLog,
    raw: parsed,
  };

  const hasUsefulData = observed.outcome !== "unknown" || observed.outcomeConflict
    || observed.seconds != null
    || observed.playerHp != null
    || observed.enemyHp != null
    || activeBattleLog.length > 0
    || observed.damageBreakdown != null;
  return hasUsefulData ? observed : null;
}

function historicalEvidence(raw, log = normalizeCombatLogEntry(raw)) {
  return {
    encounterId: firstString(log?.encounterId, raw.combatState?.encounterId) ?? undefined,
    playerStats: raw.playerStats ?? raw.player?.stats ?? raw.attackerStats,
    combatAssumptions: log?.combatAssumptions ?? raw.combatAssumptions ?? raw.assumptions,
    targetStats: log?.targetStats ?? {},
    targetStatsInvalid: log?.targetStatsInvalid ?? false,
    immunities: log?.immunities,
    vulnerability: log?.vulnerability,
    patchVersion: log?.patchVersion ?? undefined,
    saveVersion: Number.isSafeInteger(raw.saveVersion) ? raw.saveVersion : undefined,
    buildId: firstString(raw.buildId, raw.dataMetadata?.buildId) ?? undefined,
    platform: firstString(raw.platform, raw.dataMetadata?.platform) ?? undefined,
  };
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
    ...(sketchIds(save?.state?.availableSketches) ?? []),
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
    numberFromMatch(text, /Time:\s*([0-9]+(?:[.,][0-9]+)?)\s*s?/i),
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
