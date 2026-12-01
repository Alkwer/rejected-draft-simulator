import { createFightTrace } from "./fight-trace.js";
import { fightOutcomeEvidence, normalizeFightOutcome } from "./fight-outcome.js";
import { combatStatNumber, invalidCombatStats, isRecord } from "../web/save-format.js";

const DEFAULT_TOLERANCES = {
  seconds: 0.05,
  hpAbsolute: 1e-6,
  hpRelative: 0.001,
  damageAbsolute: 1e-6,
  damageRelative: 0.001,
};
const PARITY_TRACE_MAX_EVENTS = 240;

export function compareFightParityFixture({
  fixture,
  player = null,
  enemy = null,
  targetId = null,
  seed = "fight-parity",
  maxSeconds = 300,
  traceSeconds = 60,
  includeRng = false,
  tolerances = {},
} = {}) {
  const normalized = normalizeFightFixture(fixture, { player, enemy, targetId });
  const effectiveTolerances = { ...DEFAULT_TOLERANCES, ...(normalized.tolerances ?? {}), ...tolerances };
  const deviations = [];

  const targetIds = new Set([targetId, normalized.targetId, normalized.observed.targetId,
    normalized.enemy.id, enemy?.id].filter(Boolean));
  const mismatchedTarget = targetIds.size > 1;
  const missingStats = [normalized.player, normalized.enemy].some(stats => invalidCombatStats(stats).length > 0);
  if (mismatchedTarget || normalized.unverifiedSetup || missingStats) {
    const status = mismatchedTarget ? "target_mismatch" : normalized.unverifiedSetup ? "unverified_setup" : "missing_stats";
    const messages = {
      target_mismatch: `Conflicting fight targets: ${[...targetIds].join(", ")}.`,
      unverified_setup: "Cannot run fight parity because the observation has no verified pre-fight setup.",
      missing_stats: "Cannot run fight parity fixture because player or enemy stats are missing.",
    };
    return {
      mode: "fight-parity",
      ok: false,
      status,
      comparedFields: 0,
      fixtureId: normalized.id,
      targetId: normalized.targetId,
      targetName: normalized.targetName,
      seed,
      maxSeconds,
      traceSeconds,
      observed: normalized.observed,
      simulated: null,
      trace: null,
      deviations: [{
        code: status,
        targetId: normalized.targetId,
        message: messages[status],
      }],
    };
  }

  const trace = createFightTrace({
    player: normalized.player,
    enemy: normalized.enemy,
    maxSeconds: normalized.maxSeconds ?? maxSeconds,
    traceSeconds: normalized.traceSeconds ?? traceSeconds,
    maxEvents: PARITY_TRACE_MAX_EVENTS,
    includeRng: normalized.includeRng ?? includeRng,
    seed: normalized.seed ?? seed,
    assumptions: normalized.assumptions ?? {},
  });
  const simulated = summarizeTrace(trace);

  let comparedFields = compareOutcome({ observed: normalized.observed, simulated, deviations });
  comparedFields += compareScalar({
    code: "duration_mismatch",
    label: "duration",
    actual: normalized.observed.seconds,
    expected: simulated.seconds,
    tolerance: effectiveTolerances.seconds,
    deviations,
    targetId: normalized.targetId,
    unit: "s",
  });
  comparedFields += compareScalar({
    code: "player_hp_mismatch",
    label: "player HP",
    actual: normalized.observed.playerHp,
    expected: simulated.playerHp,
    absoluteTolerance: effectiveTolerances.hpAbsolute,
    relativeTolerance: effectiveTolerances.hpRelative,
    deviations,
    targetId: normalized.targetId,
  });
  comparedFields += compareScalar({
    code: "enemy_hp_mismatch",
    label: "enemy HP",
    actual: normalized.observed.enemyHp,
    expected: simulated.enemyHp,
    absoluteTolerance: effectiveTolerances.hpAbsolute,
    relativeTolerance: effectiveTolerances.hpRelative,
    deviations,
    targetId: normalized.targetId,
  });
  comparedFields += compareBreakdown({
    observed: normalized.observed.damageBreakdown,
    simulated: simulated.damageBreakdown,
    tolerances: effectiveTolerances,
    deviations,
    targetId: normalized.targetId,
  });
  comparedFields += compareExpectedEvents({
    expectedEvents: normalized.observed.events,
    trace,
    tolerances: effectiveTolerances,
    deviations,
    targetId: normalized.targetId,
  });

  return {
    mode: "fight-parity",
    ok: comparedFields > 0 && deviations.length === 0,
    status: comparisonStatus(comparedFields, deviations),
    comparedFields,
    fixtureId: normalized.id,
    targetId: normalized.targetId,
    targetName: normalized.targetName,
    seed: trace.seed,
    maxSeconds: normalized.maxSeconds ?? maxSeconds,
    traceSeconds: normalized.traceSeconds ?? traceSeconds,
    observed: normalized.observed,
    simulated,
    trace,
    deviations,
  };
}

export function normalizeFightFixture(fixture, fallback = {}) {
  const source = parseJsonLike(fixture);
  const raw = source && typeof source === "object" ? source : {};
  const observed = normalizeObserved(raw);
  const fixtureTargetId = firstString(raw.targetId, raw.sketchId, raw.enemyId, observed.targetId, fallback.targetId);
  const fallbackEnemy = normalizeCombatant(fallback.enemy, fixtureTargetId);
  const capturedEnemy = [raw.enemy, raw.target, raw.targetStats].find(isRecord);
  const enemyIdentityOnly = capturedEnemy && Object.keys(capturedEnemy).every(key =>
    ["id", "name", "sketchId", "sketchName", "targetId", "targetName"].includes(key));
  const fixtureEnemy = normalizeCombatant(capturedEnemy, fixtureTargetId);
  const useFallback = !capturedEnemy || (enemyIdentityOnly && fallbackEnemy.id && fixtureEnemy.id === fallbackEnemy.id);
  const normalizedEnemy = useFallback ? fallbackEnemy : fixtureEnemy;
  const normalizedPlayer = normalizeCombatant(raw.player ?? raw.playerStats ?? fallback.player, "player");
  const targetName = firstString(
    raw.targetName,
    raw.sketchName,
    raw.enemyName,
    raw.enemy?.name,
    raw.target?.name,
    normalizedEnemy.name,
    observed.targetName,
  );

  return {
    id: firstString(raw.id, raw.fixtureId, raw.name) ?? "fight_fixture",
    targetId: fixtureTargetId ?? normalizedEnemy.id ?? null,
    targetName,
    player: normalizedPlayer,
    enemy: normalizedEnemy,
    observed: {
      ...observed,
      targetId: observed.targetId ?? fixtureTargetId ?? normalizedEnemy.id ?? null,
      targetName: observed.targetName ?? targetName,
    },
    seed: firstString(raw.seed),
    maxSeconds: finiteOrNull(raw.maxSeconds),
    traceSeconds: finiteOrNull(raw.traceSeconds),
    includeRng: typeof raw.includeRng === "boolean" ? raw.includeRng : null,
    unverifiedSetup: raw.setupSource === "unverified" || (raw.setupSource == null &&
      raw.captureDiagnostics?.selectedSource === raw.source &&
      ["browser_save_history", "browser_snapshot", "browser_visible_combat_log", "browser_local_storage", "save_combat_log"].includes(raw.source)),
    assumptions: raw.assumptions && typeof raw.assumptions === "object" ? raw.assumptions : {},
    tolerances: raw.tolerances && typeof raw.tolerances === "object" ? raw.tolerances : {},
  };
}

export function parityStatusLabel(parity) {
  if (parity.status === "unverified_setup") return "PRE-FIGHT SETUP UNVERIFIED";
  if (parity.status === "unverified_observation") return "UNVERIFIED OBSERVATION";
  if (parity.status === "ambiguous_observation") return "AMBIGUOUS OBSERVATION";
  if (parity.status === "no_observation") return "NO OBSERVATION";
  return parity.ok ? "PASS" : "FAIL";
}

export function renderFightParityMarkdown(parity) {
  const lines = [];
  lines.push(`# Fight Parity Fixture: ${parity.fixtureId}`);
  lines.push("");
  lines.push(`Status: **${parityStatusLabel(parity)}** (${parity.comparedFields} fields compared)`);
  lines.push(`Target: ${parity.targetName ?? parity.targetId ?? "unknown"} [${parity.targetId ?? "unknown"}]`);
  lines.push(`Seed: ${parity.seed}`);
  lines.push("");
  lines.push("| Side | Outcome | Time | Player HP | Enemy HP | Reason |");
  lines.push("| --- | --- | ---: | ---: | ---: | --- |");
  lines.push(`| Observed | ${parity.observed?.outcome ?? "unknown"} | ${formatNumber(parity.observed?.seconds)} | ${formatNumber(parity.observed?.playerHp)} | ${formatNumber(parity.observed?.enemyHp)} | ${parity.observed?.reason ?? ""} |`);
  lines.push(`| Simulated | ${parity.simulated?.outcome ?? "unknown"} | ${formatNumber(parity.simulated?.seconds)} | ${formatNumber(parity.simulated?.playerHp)} | ${formatNumber(parity.simulated?.enemyHp)} | ${parity.simulated?.reason ?? ""} |`);
  lines.push("");

  if (parity.deviations.length > 0) {
    lines.push("## Deviations");
    for (const item of parity.deviations) {
      lines.push(`- \`${item.code}\`: ${item.message}`);
    }
    lines.push("");
  }

  if (parity.trace?.events?.length > 0) {
    lines.push("## Trace");
    lines.push("| t | event | action | P HP | E HP | dmg P/E |");
    lines.push("| ---: | --- | --- | ---: | ---: | ---: |");
    for (const event of parity.trace.events.slice(0, 20)) {
      const action = event.action?.type
        ? `${event.attackerSide}->${event.defenderSide} ${event.action.type}`
        : "";
      lines.push(`| ${formatNumber(event.time)} | ${event.event} | ${action} | ${formatNumber(event.playerHp)} | ${formatNumber(event.enemyHp)} | ${formatNumber(event.damage?.player?.total)}/${formatNumber(event.damage?.enemy?.total)} |`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function normalizeObserved(fixture) {
  const observation = fixture.observed ?? fixture.actual ?? fixture.log ?? fixture.combatLog;
  const nested = parseJsonLike(observation ?? fixture.result);
  const raw = nested && typeof nested === "object" ? nested : observation == null ? fixture : {};
  const target = raw.target ?? raw.sketch ?? raw.enemy ?? {};
  return {
    targetId: firstString(raw.targetId, raw.sketchId, raw.enemyId, target.id),
    targetName: firstString(raw.targetName, raw.sketchName, raw.enemyName, target.name),
    ...fightOutcomeEvidence(raw),
    seconds: normalizeSeconds(raw),
    reason: firstString(raw.reason, raw.cause, raw.deathCause, raw.resultReason, raw.outcomeReason),
    playerHp: firstFiniteOrNull(
      raw.playerHp,
      raw.finalPlayerHp,
      raw.playerFinalHp,
      raw.remainingPlayerHp,
      raw.player?.hp,
      raw.player?.currentHp,
    ),
    enemyHp: firstFiniteOrNull(
      raw.enemyHp,
      raw.targetHp,
      raw.finalEnemyHp,
      raw.enemyFinalHp,
      raw.remainingEnemyHp,
      raw.enemy?.hp,
      raw.target?.hp,
    ),
    damageBreakdown: normalizeDamageBreakdown(raw.damageBreakdown ?? raw.damage ?? raw.breakdown),
    events: normalizeExpectedEvents(raw.events ?? raw.activeBattleLog ?? raw.logEvents ?? []),
    raw,
  };
}

function normalizeCombatant(raw, fallbackId = null) {
  if (!raw || typeof raw !== "object") return {};
  const statsSource = raw.stats && typeof raw.stats === "object" ? raw.stats : raw;
  const effects = raw.vulnerabilityEffects ?? statsSource.vulnerabilityEffects;
  return {
    ...numericObject(statsSource),
    ...raw.source === "catalog" && { source: raw.source, rarity: raw.rarity },
    id: firstString(raw.id, raw.sketchId, raw.targetId, fallbackId),
    name: firstString(raw.name, raw.sketchName, raw.targetName),
    ...(statsSource.isPreciseErased === true && { isPreciseErased: true }),
    immunities: arrayField(raw.immunities ?? statsSource.immunities, []),
    vulnerability: arrayField(raw.vulnerability ?? statsSource.vulnerability, null),
    vulnerabilityEffects: isRecord(effects) ? effects : {},
  };
}

function arrayField(value, fallback) {
  return Array.isArray(value) ? value : fallback;
}

function summarizeTrace(trace) {
  return {
    outcome: normalizeFightOutcome(trace.result),
    winner: trace.result.winner,
    reason: trace.result.reason,
    seconds: trace.result.seconds,
    playerHp: trace.result.playerHp,
    enemyHp: trace.result.enemyHp,
    deathCause: trace.result.deathCause ?? null,
    damageBreakdown: trace.result.damageBreakdown,
    eventSummary: summarizeEvents(trace.events),
  };
}

function summarizeEvents(events = []) {
  const byEvent = {};
  const byAction = {};
  for (const event of events) {
    byEvent[event.event] = (byEvent[event.event] ?? 0) + 1;
    const action = event.action?.type;
    if (action) byAction[action] = (byAction[action] ?? 0) + 1;
  }
  return {
    total: events.length,
    byEvent,
    byAction,
  };
}

function compareOutcome({ observed, simulated, deviations }) {
  if (observed.outcomeConflict) {
    deviations.push({ code: "outcome_ambiguous", message: "Recorded fight outcome fields disagree." });
    return 0;
  }
  if (!observed?.outcome || observed.outcome === "unknown") return 0;
  if (observed.outcome === simulated.outcome) return 1;
  deviations.push({
    code: "outcome_mismatch",
    actual: observed.outcome,
    expected: simulated.outcome,
    message: `Observed outcome ${observed.outcome}, but simulated outcome is ${simulated.outcome}.`,
  });
  return 1;
}

function compareScalar({
  code,
  label,
  actual,
  expected,
  tolerance = null,
  absoluteTolerance = null,
  relativeTolerance = null,
  deviations,
  targetId,
  unit = "",
}) {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return 0;
  const diff = Math.abs(actual - expected);
  const allowed = tolerance ?? relativeAllowance(actual, expected, absoluteTolerance, relativeTolerance);
  if (diff <= allowed) return 1;
  deviations.push({
    code,
    targetId,
    actual: round(actual),
    expected: round(expected),
    delta: round(actual - expected),
    tolerance: round(allowed),
    message: `Observed ${label} ${formatNumber(actual)}${unit}, but simulated ${formatNumber(expected)}${unit}.`,
  });
  return 1;
}

function relativeAllowance(actual, expected, absolute, relative) {
  return Math.max(absolute ?? 0, Math.max(Math.abs(actual), Math.abs(expected), 1) * (relative ?? 0));
}

function compareBreakdown({ observed, simulated, tolerances, deviations, targetId }) {
  if (!observed) return 0;
  let count = 0;
  for (const side of ["player", "enemy"]) {
    const observedSide = observed[side] ?? {};
    const simulatedSide = simulated?.[side] ?? {};
    for (const key of Object.keys(observedSide)) {
      count += compareScalar({
        code: "damage_breakdown_mismatch",
        label: `${side}.${key} damage`,
        actual: observedSide[key],
        expected: simulatedSide[key],
        absoluteTolerance: tolerances.damageAbsolute,
        relativeTolerance: tolerances.damageRelative,
        deviations,
        targetId,
      });
    }
  }
  return count;
}

function comparisonStatus(comparedFields, deviations) {
  if (deviations.some(({ code }) => !["event_ambiguous", "event_unverified", "outcome_ambiguous"].includes(code))) return "mismatch";
  if (deviations.some(({ code }) => code === "event_unverified")) return "unverified_observation";
  if (deviations.length > 0) return "ambiguous_observation";
  return comparedFields > 0 ? "match" : "no_observation";
}

function compareExpectedEvents({ expectedEvents, trace, tolerances, deviations, targetId }) {
  let count = 0;
  const observed = expectedEvents.flatMap((expected) => {
    const hasIdentity = Boolean(expected.event || expected.action || expected.attackerSide || expected.defenderSide ||
      Number.isInteger(expected.index));
    const hpFields = ["playerHp", "enemyHp"].filter((key) => Number.isFinite(expected[key]));
    if (!hasIdentity && !Number.isFinite(expected.time) && hpFields.length === 0) return [];
    return [{ expected, hasIdentity, matches: findSimulatedEvents(expected, trace.events, tolerances, hpFields) }];
  });

  // The latest possible match of the remaining observations bounds an
  // earlier candidate, even when some observations have no event index.
  const upperBounds = [];
  let latest = Infinity;
  for (let index = observed.length - 1; index >= 0; index--) {
    upperBounds[index] = latest;
    const match = observed[index].matches.findLast((eventIndex) => eventIndex < latest);
    if (match !== undefined) latest = match;
  }

  let searchFrom = 0;
  for (const [index, { expected, hasIdentity, matches: candidates }] of observed.entries()) {
    const matches = candidates.filter(eventIndex => eventIndex >= searchFrom && eventIndex < upperBounds[index]);
    if (matches.length > 1) {
      deviations.push({ code: "event_ambiguous", targetId,
        message: `Multiple simulated events match observation ${index + 1}. Supply an event index.` });
      searchFrom = matches[0] + 1;
      continue;
    }
    const simulatedIndex = matches[0] ?? -1;
    const uncovered = upperBounds[index] === Infinity && candidates.length === matches.length &&
      couldBeOutsideTrace(expected, trace, tolerances.seconds);
    if (simulatedIndex < 0 || uncovered) {
      const event = expected.event ?? expected.action ?? "event";
      const details = [
        Number.isInteger(expected.index) ? `#${expected.index}` : null,
        Number.isFinite(expected.time) ? `at ${formatNumber(expected.time)}s` : null,
        expected.attackerSide ? `attacker ${expected.attackerSide}` : null,
        expected.defenderSide ? `defender ${expected.defenderSide}` : null,
      ].filter(Boolean).join(", ");
      const description = details ? `${event} (${details})` : event;
      const unverified = uncovered;
      if (!unverified) count += 1;
      deviations.push({
        code: unverified ? "event_unverified" : "event_missing",
        targetId,
        expected: event,
        message: unverified
          ? `The simulated trace does not cover the full search window for ${description}.`
          : `Expected event ${description} was not found in the simulated trace.`,
      });
      continue;
    }

    if (hasIdentity) count += 1;
    const simulated = trace.events[simulatedIndex];
    searchFrom = simulatedIndex + 1;
    count += compareScalar({
      code: "event_time_mismatch",
      label: `${expected.event ?? "event"} time`,
      actual: expected.time,
      expected: simulated.time,
      tolerance: tolerances.seconds,
      deviations,
      targetId,
      unit: "s",
    });
    count += compareScalar({
      code: "event_player_hp_mismatch",
      label: `${expected.event ?? "event"} player HP`,
      actual: expected.playerHp,
      expected: simulated.playerHp,
      absoluteTolerance: tolerances.hpAbsolute,
      relativeTolerance: tolerances.hpRelative,
      deviations,
      targetId,
    });
    count += compareScalar({
      code: "event_enemy_hp_mismatch",
      label: `${expected.event ?? "event"} enemy HP`,
      actual: expected.enemyHp,
      expected: simulated.enemyHp,
      absoluteTolerance: tolerances.hpAbsolute,
      relativeTolerance: tolerances.hpRelative,
      deviations,
      targetId,
    });
  }
  return count;
}

function couldBeOutsideTrace(expected, trace, tolerance) {
  const lastEvent = trace.events.at(-1);
  if (lastEvent?.event === "finish" || (Number.isInteger(expected.index) && expected.index <= trace.events.length)) {
    return false;
  }
  if (Number.isFinite(expected.time) && expected.time - tolerance > trace.result.seconds) return false;

  const latestExpectedTime = Number.isFinite(expected.time) ? expected.time + tolerance : Infinity;
  if (trace.events.length === PARITY_TRACE_MAX_EVENTS) return latestExpectedTime >= lastEvent.time;
  const traceEnd = Math.max(0, Number(trace.traceSeconds) || 60);
  return trace.result.seconds > traceEnd && latestExpectedTime > traceEnd;
}

function findSimulatedEvents(expected, simulatedEvents, tolerances, hpFields) {
  const matches = (event) => (!expected.event || event.event === expected.event)
    && (!expected.action || event.action?.type === expected.action)
    && (!expected.attackerSide || event.attackerSide === expected.attackerSide)
    && (!expected.defenderSide || event.defenderSide === expected.defenderSide);
  if (Number.isInteger(expected.index)) {
    const index = expected.index - 1;
    return index >= 0 && index < simulatedEvents.length && matches(simulatedEvents[index]) ? [index] : [];
  }
  const candidates = [];
  for (let index = 0; index < simulatedEvents.length; index += 1) {
    const event = simulatedEvents[index];
    if (!matches(event)) continue;
    if (!Number.isFinite(expected.time) || Math.abs(event.time - expected.time) <= tolerances.seconds) candidates.push(index);
  }
  if (hpFields.length === 0) return candidates;
  const hpMatches = candidates.filter(index => hpFields.every(key => {
    const actual = expected[key];
    const simulated = simulatedEvents[index][key];
    return Number.isFinite(simulated) &&
      Math.abs(actual - simulated) <= relativeAllowance(actual, simulated, tolerances.hpAbsolute, tolerances.hpRelative);
  }));
  if (hpMatches.length || (!expected.event && !expected.action && !expected.attackerSide &&
      !expected.defenderSide && !Number.isFinite(expected.time))) return hpMatches;
  return candidates;
}

function normalizeExpectedEvents(rawEvents) {
  const parsed = parseJsonLike(rawEvents);
  const events = Array.isArray(parsed) ? parsed : [];
  return events.filter((event) => event && typeof event === "object").map((event) => ({
    ...event,
    event: firstString(event.event, event.type),
    action: firstString(event.action, event.actionType, event.action?.type),
    attackerSide: firstString(event.attackerSide),
    defenderSide: firstString(event.defenderSide),
    time: firstFiniteOrNull(event.time, event.seconds, event.elapsedSeconds),
    playerHp: firstFiniteOrNull(event.playerHp, event.finalPlayerHp, event.player?.hp),
    enemyHp: firstFiniteOrNull(event.enemyHp, event.targetHp, event.enemy?.hp, event.target?.hp),
  }));
}

function normalizeSeconds(raw) {
  const direct = firstFiniteOrNull(raw.seconds, raw.durationSeconds, raw.fightSeconds, raw.elapsedSeconds, raw.timeSeconds);
  if (direct != null) return direct;
  const ms = firstFiniteOrNull(raw.durationMs, raw.elapsedMs, raw.timeMs);
  return ms == null ? null : ms / 1000;
}

function normalizeDamageBreakdown(raw) {
  const parsed = parseJsonLike(raw);
  if (!parsed || typeof parsed !== "object") return null;
  return {
    player: numericObject(parsed.player ?? parsed.takenByPlayer ?? parsed.playerTaken ?? {}),
    enemy: numericObject(parsed.enemy ?? parsed.target ?? parsed.takenByEnemy ?? parsed.enemyTaken ?? {}),
  };
}

function numericObject(raw = {}) {
  if (!raw || typeof raw !== "object") return {};
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    const number = combatStatNumber(value);
    if (Number.isFinite(number)) result[key] = number;
  }
  return result;
}


function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function firstFiniteOrNull(...values) {
  for (const value of values) {
    const number = combatStatNumber(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function finiteOrNull(value) {
  const number = combatStatNumber(value);
  return Number.isFinite(number) ? number : null;
}

function parseJsonLike(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    try {
      return JSON.parse(Buffer.from(trimmed, "base64").toString("utf8"));
    } catch {
      return null;
    }
  }
}

function formatNumber(value) {
  if (value == null) return "n/a";
  const number = Number(value);
  if (!Number.isFinite(number)) return "n/a";
  if (Math.abs(number) >= 1e6 || (Math.abs(number) > 0 && Math.abs(number) < 0.001)) return number.toExponential(3);
  return String(round(number));
}

function round(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || Number.isInteger(number)) return number;
  return Math.round(number * 1e6) / 1e6;
}
