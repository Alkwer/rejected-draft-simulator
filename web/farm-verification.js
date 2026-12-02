const percent = value => (100 * value).toFixed(1) + "%";
const score = sample => `${sample.wins}/${sample.trials}`;
const builds = { farm: "Long farm", risky_rewards: "Alternative farm", best_setup: "Final setup check" };
const limitations = {
  search_budget: "The extended search also reached its calculation limit.",
  reward_range: "Some rewards exceeded the range the simulator can project.",
  combat_data_missing: "Some projected fights have incomplete combat stats.",
  target_outside_lookahead: "None of the tested routes made the target visible.",
  payout_budget: "The first-win check exceeded its reward projection budget.",
  shop_data_missing: "The save lacks balances or upgrade levels for the shop comparison.",
};

function firstWinLabel(row) {
  if (row.id === "direct") return "Fight now";
  if (row.id === "shop") return "Buy upgrades, then fight";
  return `Win once against ${row.helperName}, then fight`;
}

export function describeVerifiedFarm(plan, name, shortFarm) {
  const { samples, firstWin, status, targetWinObserved } = plan.verification;
  const best = samples.filter(sample => sample.wins > 0).sort((a, b) => b.winRateLower95 - a.winRateLower95)[0];
  const rows = firstWin?.rows ?? [];
  const quick = rows.find(row => row.id === firstWin.bestId && row.helperId === firstWin.bestHelperId);
  if (quick && (!best || quick.chance >= 0.5)) {
    return { title: quick.id === "direct" ? `Try ${name} now` : firstWinLabel(quick),
      detail: `This route beat ${name} within an hour in ${quick.wins}/${firstWin.sessions} simulated sessions.`
        + (quick.uncertain ? " Few independent fights produced wins, so the estimate is uncertain." : "") };
  }
  if (best) {
    const first = best.stages[0];
    const setup = best.meditation || best.purchases?.length || best.waitSeconds;
    const buyFirst = first && best.purchaseSteps?.some(step => step.afterStage === 0 && !step.waited);
    return { title: first ? `Farm ${first.name} for ${name}` : setup ? `Prepare for ${name}` : `Try ${name} now`,
      detail: (buyFirst ? "Buy the starting upgrades listed in farm details. " : "")
        + (first?.opening?.meditation ? `Hit gold on ${first.opening.meditation.name}, then take ${first.name} to ${first.to} credited victories. `
          : first ? `Take ${first.name} to ${first.to} credited victories. ` : "")
        + `The tested setup won ${score(best)} fights against ${name} (${percent(best.winRate)}).`
        + (best.winRateLower95 < plan.requestedTargetWinRate ? ` This falls short of a confirmed ${percent(plan.requestedTargetWinRate)} win chance.` : "")
        + " See farm details for the steps." };
  }
  const shortWin = shortFarm?.currentWinRate > 0 || shortFarm?.baseline?.winRate > 0 || shortFarm?.best?.afterWinRate > 0;
  if (plan.targetWinObserved || plan.baseline?.wins || plan.forecast?.wins || targetWinObserved || shortWin ||
    rows.some(row => row.fightSamples?.some(sample => sample.kind === "target" && sample.wins))) {
    return { title: `A rare win is possible against ${name}`,
      detail: "Some trials produced a target win. The deeper check did not confirm a repeatable farm route." };
  }
  const reason = plan.verification.reason ?? rows.find(row => limitations[row.reason])?.reason;
  if (status !== "checked" || !samples.length || reason || (firstWin && firstWin.status !== "ok")) {
    return { title: "Farm check incomplete", detail: (limitations[reason] ?? "The deeper check could not verify the full projection.")
      + " The available evidence is insufficient to recommend a redraw." };
  }
  const final = samples.at(-1);
  return { title: `Redraw for ${name}`,
    detail: `No tested route produced a win against ${name}. The final setup won ${score(final)} fights.` };
}

export function renderFarmVerification(output, verification) {
  const add = (parent, tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const firstWin = verification.firstWin;
  if (firstWin?.status === "ok") {
    const details = document.createElement("details");
    add(details, "summary", "First win within one hour");
    for (const row of firstWin.rows.filter(row => row.fightSamples)) {
      const attempts = row.fightSamples.filter(s => s.kind === "target").map(s => score(s)
        + (s.credits == null ? "" : ` after ${s.credits} credits`));
      add(details, "p", `${firstWinLabel(row)} · ${row.wins}/${firstWin.sessions} sessions with a win.`
        + (attempts.length ? ` Independent target fights won: ${attempts.join(", ")}.` : " No target fight was reached."));
      if (row.purchases?.length) add(details, "p", row.purchases.map(p => p.id + " to level " + p.to).join(", "));
    }
    output.append(details);
  }
  for (const sample of verification.samples) {
    const details = document.createElement("details");
    add(details, "summary", `${builds[sample.kind]} · ${score(sample)} target fights won`);
    const steps = document.createElement("ol");
    if (sample.boosterId) add(steps, "li", "Apply Reward Booster to " + sample.boosterId + ".");
    const buyAfter = (index, waited) => {
      for (const step of sample.purchaseSteps ?? []) {
        if (step.afterStage === index && Boolean(step.waited) === waited) {
          add(steps, "li", "Buy " + step.purchases.map(item => item.id + " to level " + item.to).join(", ") + ".");
        }
      }
    };
    buyAfter(0, false);
    for (const [index, stage] of sample.stages.entries()) {
      if (stage.opening?.meditation) add(steps, "li", `Hit gold on ${stage.opening.meditation.name}.`);
      add(steps, "li", `${stage.name} · ${stage.from} → ${stage.to} credited victories`
        + (stage.opening ? ` · ${percent(stage.opening.winRate)} chance on the opening fight` : ""));
      buyAfter(index + 1, false);
    }
    if (sample.waitSeconds) add(steps, "li", `Allow ${sample.waitSeconds / 60} min for generators.`);
    buyAfter(sample.stages.length, true);
    if (sample.meditation) add(steps, "li", `Hit gold on ${sample.meditation.name} for ${sample.meditation.stats.join(", ")}.`);
    if (steps.childElementCount) details.append(steps);
    output.append(details);
  }
}
