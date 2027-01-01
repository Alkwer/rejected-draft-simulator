export const RARE_WINS_UNCERTAIN = "Rare wins make the projected advantage uncertain.";
export const ROUTES_INCOMPLETE = "Some routes could not be fully evaluated.";

export function describeUnevaluatedUnrevealed(count) {
  if (!(count > 0)) return "";
  return count === 1
    ? "1 unrevealed sketch on this board was not evaluated."
    : `${count} unrevealed sketches on this board were not evaluated.`;
}

const decisions = {
  no_framed: "No eligible Framed sketches on this board.",
  incomplete: "The projection could not cover the full comparison.",
  outside_window: "Neither route reaches the next softcap in this window.",
  farm_framed: "Farming Framed reaches the next softcap sooner.",
  start_now: "Starting Q farming now reaches the next softcap sooner.",
  same_time: "Both routes reach the next softcap at about the same time.",
};

export function duration(seconds) {
  if (seconds > 0 && seconds < 0.1) return `${Number(seconds.toPrecision(2))} s`;
  if (seconds < 60) return `${Number(seconds.toFixed(1))} s`;
  if (seconds < 3600) return `${Number((seconds / 60).toFixed(1))} min`;
  return `${Number((seconds / 3600).toFixed(2))} h`;
}

// Name the Concept milestones a forecast relies on the player to buy and the
// first one it leaves out, so a short window does not hide a large jump.
const MILESTONE_NOTE_SECONDS = 30 * 24 * 3600;

export function describeMilestoneOutlook({ manualMilestones = [], nextMilestone = null } = {}) {
  const notes = [];
  if (manualMilestones?.length) {
    const levels = manualMilestones.map(({ currency, level, seconds }) =>
      `${currency} ${level} ${seconds > 0 ? `at ${duration(seconds)}` : "now"}`).join(", ");
    const single = manualMilestones.length === 1;
    notes.push(`Assumes you buy ${levels} by hand once affordable; Steam does not autosynthesize ${single ? "this level" : "these levels"}.`);
  }
  if (nextMilestone && nextMilestone.seconds <= MILESTONE_NOTE_SECONDS) {
    notes.push(`Next Concept milestone after this forecast: ${nextMilestone.currency} ${nextMilestone.level} in ${duration(nextMilestone.seconds)}${
      nextMilestone.automatic ? ", autosynthesized" : ", bought by hand"}.`);
  }
  return notes.join(" ");
}

// Charges average across sampled paths, so a count can be fractional.
export function describeTimeSkips({ timeSkipsUsed = 0, timeSkipSeconds = 0, timeSkipsHeld = false } = {}) {
  if (!(timeSkipsUsed > 0)) return "";
  const count = Number(timeSkipsUsed.toFixed(1));
  if (timeSkipsHeld) {
    return `Assumes you use ${count} Temporal ${count === 1 ? "Skip" : `Skips${Number.isInteger(count) ? "" : " on average"}`
    } after the fights, or at the redraw without fights (+${duration(timeSkipSeconds)} of production).`;
  }
  const skips = count === 1 ? "1 Temporal Skip as soon as it is ready"
    : `${count} Temporal Skips${Number.isInteger(count) ? "" : " on average"}, each as soon as it is ready`;
  return `Assumes you use ${skips} (+${duration(timeSkipSeconds)} of production).`;
}

export function describeForecastNotes(projection = {}) {
  return [describeTimeSkips(projection), describeMilestoneOutlook(projection)].filter(Boolean).join(" ");
}

// Reported Q outside the finite Number range travels through JSON as scientific notation.
export function formatReportedNumber(value, formatFinite) {
  if (value == null) return "unknown";
  const number = Number(value);
  if ((!Number.isFinite(number) || number === 0) && typeof value === "string" && /^[1-9](?:\.\d+)?e[+-]?\d+$/i.test(value)) return value;
  return Number.isFinite(number) ? formatFinite(number) : "unknown";
}

function amount(value, digits = 4) {
  const [mantissa, exponent = 0] = String(value).toLowerCase().split("e");
  const n = Number(value);
  if (Number(mantissa) === 0) return "0";
  if (n >= 0.01 && n < 100000) return Number(n.toPrecision(digits)).toString();
  if (Number.isFinite(n) && n > 0) return n.toExponential(digits - 1);
  return `${Number(mantissa).toPrecision(digits)}e${exponent}`;
}

export function boardQReason(reason) {
  const messages = {
    steam_only: "Load a full Steam save to forecast pending Q.",
    invalid_window: "Enter a positive number of minutes until redraw.",
    missing_synthesis_state: "This save lacks the Concept Synthesis data required for a forecast.",
    missing_board: "The save does not list the opponents on this board.",
    missing_player_stats: "The save lacks the player stats required to estimate fights.",
    missing_sketch_data: "Missing opponent data",
    no_sampled_win: "No sampled win",
    outside_window: "No further win before redraw",
    fight_budget: "Fight projection limit reached",
    trial_budget: "Combat sample limit reached",
    reward_range: "Battle rewards exceed the supported numeric range",
  };
  return messages[reason] ?? String(reason ?? "Estimate unavailable").replaceAll("_", " ");
}

export function describeBoardQ(plan) {
  if (plan.status !== "ok") return { type: "q_forecast_unavailable", title: "Q forecast unavailable",
    detail: boardQReason(plan.reason ?? plan.status) };
  if (plan.goalDecisionAvailable === false) return {
    type: "q_forecast_unavailable", title: "Q goal comparison incomplete",
    detail: "Some routes could not be estimated for the selected goal. Compare the available chances below.",
  };
  const best = bestBoardQRow(plan);
  // The recommended route may pay off at another horizon than the compared one.
  const { horizonSeconds, pendingQ, baseline, notes } = plan.recommended ?? {
    horizonSeconds: plan.horizonSeconds, pendingQ: best?.pendingQ, baseline: plan.baseline, notes: best ?? plan.baselineNotes };
  const digits = boardQDigits(plan, pendingQ, baseline);
  const pending = `${amount(best ? pendingQ : baseline, digits)} pending Q${best?.sampledPaths ? " on average" : ""} at redraw in ${duration(horizonSeconds)}`;
  const routeNote = best?.clear ? `Fight every opponent you can beat, starting with ${best.steps[0].name}, and spend the rewards on shop upgrades.`
    : best?.switchAfter ? `${describeBoardQSwitch(best)} · ${boardWins(best)}.`
    : best ? `${boardWins(best)} before synthesis alone.` : "";
  const goalChance = best?.goalChance ?? plan.baselineGoalChance;
  const summary = plan.goalAmount != null
    ? `${pending}. Estimated ${Number((100 * goalChance).toFixed(1))}% chance to reach ${plan.goalAmount} pending Q.${routeNote ? " " + routeNote : ""}`
    : best ? `${pending} (synthesis alone: ${amount(baseline, digits)}). ${routeNote}`
    : `${pending}. ${plan.negligibleGain ? "Fights on this board add less than 1% to that." : "No evaluated farm beats synthesis alone."}`;
  const sample = plan.combatSample;
  const sampleNote = sample
    ? `${describeCombatSample(sample)} ${best?.combatSample
      ? RARE_WINS_UNCERTAIN : "Rare wins could change which option leads."}`
    : "";
  const milestones = describeForecastNotes(notes);
  const unrevealedNote = describeUnevaluatedUnrevealed(plan.unevaluatedUnrevealedCount);
  const incompleteRoutes = !plan.complete && (!unrevealedNote || plan.routesComplete === false
    || plan.rows.some(row => row.status !== "ok" && row.status !== "outside_window"));
  const evidence = [
    ...(sampleNote ? [sampleNote] : []),
    ...(unrevealedNote ? [unrevealedNote] : []),
    ...(incompleteRoutes && plan.routesComplete !== false ? [ROUTES_INCOMPLETE] : []),
  ];
  const detail = [
    summary,
    sampleNote,
    unrevealedNote,
    incompleteRoutes ? ROUTES_INCOMPLETE : "",
    milestones,
  ].filter(Boolean).join(" ");
  return {
    type: best ? "farm_for_q" : "synthesis_only",
    title: best?.clear ? best.name : best ? `Farm ${best.name}` : plan.redrawDue ? `Redraw in about ${duration(horizonSeconds)}` : "Synthesize until redraw",
    summary: best?.combatSample ? `${summary} ${RARE_WINS_UNCERTAIN}` : summary,
    ...(milestones && { assumptions: milestones }),
    ...(evidence.length && { evidence }),
    detail,
  };
}

function describeCombatSample({ name, wins, trials, interval }) {
  const percent = rate => `${Number((rate * 100).toPrecision(2))}%`;
  const range = interval ? ` · 95% CI ${percent(interval.lower)}–${percent(interval.upper)} per fight` : "";
  return `Against ${name}, the simulation found ${wins} ${wins === 1 ? "win" : "wins"} in ${trials} fights${range}.`;
}

export function describeBoardQSwitch(row) {
  return row.switchAfter === "first_win" ? `Switch after the first win against ${row.steps[0].name}`
    : `Switch at ${row.steps[0].name}’s victory limit`;
}

export function boardWins(row) {
  return `${amount(row.wins)} ${row.wins === 1 ? "win" : "wins"}${row.sampledPaths ? " on average" : ""}`;
}

function bestBoardQRow(plan) {
  return plan.rows.find(row => row.id === plan.bestId) ?? plan.routes?.find(row => row.id === plan.bestId);
}

export function boardQDigits(plan, bestPendingQ, baseline = plan.baseline) {
  const best = bestPendingQ ?? bestBoardQRow(plan)?.pendingQ;
  let digits = 4;
  while (best != null && digits < 13 && amount(best, digits) === amount(baseline, digits)) digits++;
  return digits;
}

export function formatPendingQ(value, digits) {
  return value == null ? "Unavailable" : amount(value, digits);
}

function forecast(result, horizon, sampledPaths, combatSample) {
  if (result.status === "unsupported") return "Projection unavailable.";
  let eta = combatSample ? "No sampled path reached the softcap" : "Softcap outside the window";
  if (result.secondsToSoftcap != null) {
    eta = result.softcapProbability != null
      ? `Softcap reached in ${amount(100 * result.softcapProbability, 3)}% of paths · average ${duration(result.secondsToSoftcap)} when reached`
      : `Softcap in ${duration(result.secondsToSoftcap)}${sampledPaths ? " on average" : ""}`;
  }
  return `${eta} · ${amount(result.projectedPendingQuintessence)} pending Q${sampledPaths ? " on average" : ""} after ${duration(horizon)}`;
}

export function describeFramedQ(plan) {
  if (plan.status !== "ok") {
    const messages = { steam_only: "Load a full Steam save to compare these routes.", invalid_window: "Enter a positive farm window.",
      missing_synthesis_state: "This save lacks the Concept Synthesis data required for a forecast.",
      reward_range: "Battle rewards exceed the supported numeric range." };
    return { verdict: messages[plan.reason] ?? messages[plan.status] ??
      `Forecast unavailable for this save (${(plan.reason ?? "unknown").replaceAll("_", " ")}).`, rows: [], details: [] };
  }
  const { direct, framed, route, preparationSeconds, horizonSeconds } = plan;
  let verdict = decisions[plan.decision];
  if (framed.softcapProbability != null && ["farm_framed", "start_now"].includes(plan.decision)) {
    verdict = plan.decision === "farm_framed" ? "Farming Framed gives a better chance of reaching the softcap in time."
      : "Starting Q farming now gives a better chance of reaching the softcap in time.";
  }
  const complete = route.filter(step => step.victories === step.goal).length;
  if (plan.combatSample) {
    if (plan.decision === "outside_window") verdict = "No sampled route reached the next softcap in this window.";
    verdict += " Rare fight wins make this estimate uncertain.";
  }
  const details = [
    `${complete} of ${route.length} eligible Framed maxed${plan.sampledPaths ? " on every sampled path" : ""}. Estimated combat and retries: ${duration(preparationSeconds)}${plan.sampledPaths ? " on average" : ""}.`,
    ...route.map(step => {
      const reason = step.reason === "no_sampled_win" ? " · no sampled win" : step.reason === "removed" ? " · removed from the board" : "";
      return `${step.name} · ${amount(step.victories)}/${step.goal} remaining victories credited${plan.sampledPaths ? " on average" : ""}${reason}`;
    }),
  ];
  const currency = Object.entries(plan.resources).filter(([, gain]) => gain > 0);
  if (plan.combatSample) details.push(describeCombatSample(plan.combatSample));
  if (currency.length) details.push(`Battle earnings · ${currency.map(([name, gain]) => `${amount(gain)} ${name}`).join(", ")}`);
  details.push("Both routes synthesize affordable milestones immediately and keep current upgrades. Fight times include estimated retries and exclude player input delays.");
  if (framed.reachedDuringPreparation) details.push("The farming route reaches the softcap during preparation.");
  if (framed.reason === "quintessence_time_cap") details.push("This universe limits Q production to the first hour of the redraw.");
  const directMilestones = describeForecastNotes(direct);
  const framedMilestones = describeForecastNotes(framed);
  if (directMilestones && directMilestones === framedMilestones) details.push(directMilestones);
  else {
    if (directMilestones) details.push(`Start Q now · ${directMilestones}`);
    if (framedMilestones) details.push(`Farm Framed first · ${framedMilestones}`);
  }
  const rows = [
    { title: "Start Q now", detail: forecast(direct, horizonSeconds) },
    { title: "Farm Framed first", detail: forecast(framed, horizonSeconds, plan.sampledPaths, plan.combatSample) },
  ];
  if (plan.allFramedNow?.status && plan.allFramedNow.status !== "unsupported") {
    rows.push({ title: "If all Framed paid out now", detail: `${forecast(plan.allFramedNow, horizonSeconds)} · hypothetical instant clear` });
  }
  return { verdict, target: `Tier ${direct.nextTier} at ${amount(direct.threshold)} pending Q.`,
    coverage: route.length ? `${complete}/${route.length} Framed maxed${plan.sampledPaths ? " on every sampled path" : ""} within ${duration(horizonSeconds)}.` : "", rows, details };
}
