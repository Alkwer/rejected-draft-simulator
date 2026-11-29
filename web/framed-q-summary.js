const decisions = {
  no_framed: "No eligible Framed sketches on this board.",
  incomplete: "The projection could not cover the full comparison.",
  outside_window: "Neither route reaches the next softcap in this window.",
  farm_framed: "Farming Framed reaches the next softcap sooner.",
  start_now: "Starting Q farming now reaches the next softcap sooner.",
  same_time: "Both routes reach the next softcap at about the same time.",
};

function duration(seconds) {
  if (seconds < 60) return `${Number(seconds.toFixed(1))} s`;
  if (seconds < 3600) return `${Number((seconds / 60).toFixed(1))} min`;
  return `${Number((seconds / 3600).toFixed(2))} h`;
}

function amount(value) {
  const [mantissa, exponent = 0] = String(value).toLowerCase().split("e");
  const n = Number(value);
  if (Number(mantissa) === 0) return "0";
  if (n >= 0.01 && n < 100000) return Number(n.toPrecision(4)).toString();
  if (Number.isFinite(n) && n > 0) return n.toExponential(3);
  return `${Number(mantissa).toPrecision(4)}e${exponent}`;
}

function forecast(result, horizon) {
  if (result.status === "unsupported") return "Projection unavailable.";
  const eta = result.secondsToSoftcap == null ? "Softcap outside the window" : `Softcap in ${duration(result.secondsToSoftcap)}`;
  return `${eta} · ${amount(result.projectedPendingQuintessence)} pending Q after ${duration(horizon)}`;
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
  const verdict = decisions[plan.decision];
  const complete = route.filter(step => step.victories === step.goal).length;
  const details = [
    `${complete} of ${route.length} eligible Framed maxed in ${duration(preparationSeconds)} of estimated combat and retries.`,
    ...route.map(step => {
      const reason = step.reason === "no_sampled_win" ? " · no sampled win" : step.reason === "removed" ? " · removed from the board" : "";
      return `${step.name} · ${step.victories}/${step.goal} remaining victories credited${reason}`;
    }),
  ];
  const currency = Object.entries(plan.resources).filter(([, gain]) => gain > 0);
  if (currency.length) details.push(`Battle earnings · ${currency.map(([name, gain]) => `${amount(gain)} ${name}`).join(", ")}`);
  details.push("Both routes synthesize affordable milestones immediately and keep current upgrades. Fight times include estimated retries and exclude player input delays.");
  if (framed.reachedDuringPreparation) details.push("The farming route reaches the softcap during preparation.");
  if (framed.reason === "quintessence_time_cap") details.push("This universe limits Q production to the first hour of the redraw.");
  const rows = [
    { title: "Start Q now", detail: forecast(direct, horizonSeconds) },
    { title: "Farm Framed first", detail: forecast(framed, horizonSeconds) },
  ];
  if (plan.allFramedNow?.status && plan.allFramedNow.status !== "unsupported") {
    rows.push({ title: "If all Framed paid out now", detail: `${forecast(plan.allFramedNow, horizonSeconds)} · hypothetical instant clear` });
  }
  return { verdict, target: `Tier ${direct.nextTier} at ${amount(direct.threshold)} pending Q.`,
    coverage: route.length ? `${complete}/${route.length} Framed maxed within ${duration(horizonSeconds)}.` : "", rows, details };
}
