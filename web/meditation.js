import { formatZeroBuffNote } from "./board-tools.js";

const percent = value => (value * 100).toFixed(1) + "%";

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function statLabel(stat) {
  return stat.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

function statsLabel(item, profile) {
  const names = item.stats.map(statLabel).join(", ");
  if (profile) return "Priority stats: " + names;
  if (item.drawCount === item.stats.length) return "Buffs: " + names;
  return `Rolls ${item.drawCount} of ${item.stats.length}: ${names}`;
}

function formatRolls(bestRolls = []) {
  return bestRolls.map(roll => `${roll.stats.map(statLabel).join(" + ")} (${percent(roll.winRate)})`).join(", ");
}

function formatBuffs(buffs = []) {
  return buffs.map(buff => `${statLabel(buff.stat)} +${Number(((buff.multiplier - 1) * 100).toFixed(2))}%`).join(", ");
}

function showCandidates(output, candidates, profile) {
  const first = candidates[0];
  output.append(element("p", statsLabel(first, profile)));
  if (!profile && first.bestRolls?.length) {
    output.append(element("p", `Best rolls to keep: ${formatRolls(first.bestRolls)}.`));
  }
  if (!profile && first.zeroStats?.length) {
    output.append(element("p", `Zero in your build now: ${first.zeroStats.map(statLabel).join(", ")} (no effect if rolled).`));
  }
  if (candidates.length < 2) return;
  const details = document.createElement("details");
  const list = document.createElement("ol");
  for (const item of candidates) {
    const row = element("li", profile ? item.name : `${item.name} · ${percent(item.winRate)} win chance`);
    let detail = statsLabel(item, profile);
    if (!profile && item.bestRolls?.length) detail += ` · Best: ${formatRolls(item.bestRolls)}`;
    row.append(element("small", detail));
    list.append(row);
  }
  details.append(element("summary", `Compare ${candidates.length} sketches`), list);
  output.append(details);
}

export function initMeditation({ api, requestSettings }) {
  const panel = document.querySelector("#meditationPanel");
  const button = document.querySelector("#compareMeditations");
  const status = document.querySelector("#meditationStatus");
  const output = document.querySelector("#meditationResult");
  let target;
  let controller;

  function setTarget(next) {
    controller?.abort();
    controller = null;
    target = next;
    panel.hidden = !next;
    button.disabled = !next;
    output.replaceChildren();
    status.textContent = next ? `Find a sketch to meditate on before fighting ${next.name}.` : "";
  }

  button.addEventListener("click", async () => {
    if (!target || button.disabled) return;
    controller = new AbortController();
    const { signal } = controller;
    button.disabled = true;
    output.replaceChildren();
    status.textContent = `Comparing meditations for ${target.name}…`;
    try {
      const { plan } = await api("/api/meditation", {
        method: "POST", signal, body: JSON.stringify({ ...requestSettings(), targetId: target.id }),
      });
      if (signal.aborted) return;
      const first = plan.candidates?.[0];
      if (plan.status === "profile") {
        status.textContent = first ? `Meditate on ${first.name} for ${target.name}.` : "No available sketch matches this target’s stat priorities.";
        if (first) {
          output.append(element("p", "Ranked by target stat priorities in the legacy web catalog."));
          showCandidates(output, plan.candidates, true);
        }
      } else if (first) {
        if (first.clearGain) status.textContent = `Meditate on ${first.name} for ${target.name}.`;
        else if (first.winRate > plan.baselineWinRate) status.textContent = `${first.name} leads the sample for ${target.name}, but the gain is uncertain.`;
        else status.textContent = `Keep your current setup for ${target.name}. No meditation improved the sampled win chance.`;
        output.append(element("p", `Current setup: ${percent(plan.baselineWinRate)} win chance. With ${first.name}: ${percent(first.winRate)}.`));
        if (plan.activeBuffs?.length) {
          const fromText = plan.activeSketch ? ` from ${plan.activeSketch.name}` : "";
          output.append(element("p", `Active now: ${formatBuffs(plan.activeBuffs)}${fromText}.${formatZeroBuffNote(plan.activeZeroStats)}`));
        }
        showCandidates(output, plan.candidates, false);
        const limitNote = plan.horizonExtended
          ? ` Using an extended ${Number.isInteger(plan.maxSeconds / 60) ? plan.maxSeconds / 60 : (plan.maxSeconds / 60).toFixed(1)} min fight limit.`
          : "";
        output.append(element("small", `${plan.trials.toLocaleString("en-US")} fights per option, starting from the saved build. Gold hits give +${Number(((plan.multiplier - 1) * 100).toFixed(2))}% to rolled stats and replace current buffs.${limitNote}`));
        if (plan.cooldownSeconds > 0) output.append(element("p", `Cooldown at save time: ${plan.cooldownSeconds} seconds remaining.`));
      } else {
        status.textContent = unavailableReasons[plan.reason] ?? "No eligible meditation is available on this board.";
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) button.disabled = false;
    }
  });
  return { setTarget };
}

const unavailableReasons = {
  locked: "Unlock Pre-Battle Meditation to compare sketches.",
  board_missing: "Load a save with an active board.",
  steam_demo: "Meditation forecasts require the full Steam edition.",
  permanent: "This universe already applies meditation buffs automatically.",
  in_progress: "Finish the open meditation in the game and reload the save.",
  incomplete: "The save is missing meditation or combat data. Load a complete Steam save to compare sketches.",
  no_candidates: "No visible sketch on this board is eligible for a new meditation.",
};
