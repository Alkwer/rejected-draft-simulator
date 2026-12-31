import { validRedrawMinimums } from "../web/redraw-minimums.js";
import { createWinTrial } from "./combat.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { guaranteedGoldMeditations, planMeditation } from "./meditation-plan.js";
import { pairedRateChange } from "./paired-comparison.js";
import { createRedrawBoardSampler } from "./redraw-boards.js";
import { getGlossaryUnlocks, isRedrawRarityEnabled, PARAGON_IDS } from "./redraw-chances.js";
import { analyzeTargetedRedrawLimits, parseMinimums } from "./redraw-planner.js";
import { createRng } from "./rng.js";
import { simulateRoute } from "./route.js";
import { isFullSteamSave, normalizeStats, sketchIds, toNumber } from "./save.js";
import { steamMeditationMultiplier } from "./steam-meditation.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { createSteamStatProjection, RewardProjectionError } from "./steam-stat-projection.js";
import {
  boosterRestriction, getPreciseEraserEligibility, getSketchFightEligibility, sketchToolUnlockState,
} from "./tool-rules.js";

const MAX_LOADOUTS = 5;
const MAX_CANDIDATES = 4;
const MAX_TOOL_BRANCHES = 24;
const MAX_ROUTE_WINS = 8;
const MAX_COMBAT_TRIALS = 16000;
const MAX_PAYOUT_ALTERNATIVES = 2;
const MAX_DRAWS = 8000;
const SENSITIVITY_STATS = ["attack", "maxHp", "armorPen", "burnDamage", "bleedChance", "poisonChance"];
const GUARANTEE_RARITIES = ["rough", "framed", "opus", "masterpiece"];

function badRequest(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function list(value, limit, label, { distinct = true } = {}) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > limit ||
      value.some(item => typeof item !== "string" || !item.trim() || item.length > 100)) {
    badRequest(`Use up to ${limit} values for ${label}.`);
  }
  const entries = value.map(item => item.trim());
  return distinct ? [...new Set(entries)] : entries;
}

function validateTrialCount(count, max, label) {
  if (!Number.isSafeInteger(count) || count < 1 || count > max) badRequest(`Choose ${label} from 1 to ${max}.`);
}

function parseLoadout(value, index) {
  if (!value || typeof value !== "object" || Array.isArray(value)) badRequest("Each loadout must be an object.");
  const { name, meditation, minimums } = value;
  if (name != null && (typeof name !== "string" || !name.trim() || name.length > 80)) badRequest("Use a loadout name of up to 80 characters.");
  if (!validRedrawMinimums(minimums)) {
    badRequest("Use whole rarity minimums from 0 to 100.");
  }
  let meditationPlan = null;
  if (meditation != null) {
    if (typeof meditation !== "object" || Array.isArray(meditation)) badRequest("Choose a meditation sketch and its rolled stats.");
    const [sketchId] = list([meditation.sketchId], 1, "meditation sketch");
    const zone = meditation.zone ?? "gold";
    if (!["normal", "teal", "gold"].includes(zone)) badRequest("Choose a normal, teal, or gold meditation zone.");
    const stats = list(meditation.stats, 5, "meditation stats");
    if (!stats.length) badRequest("Enter the stats in the meditation roll.");
    meditationPlan = { sketchId, zone, stats };
  }
  return {
    name: name?.trim() ?? `Loadout ${index + 1}`,
    routeIds: list(value.routeIds, MAX_ROUTE_WINS, "route fights", { distinct: false }),
    boostedIds: list(value.boostedIds, 2, "reward boosters"),
    erasedIds: list(value.erasedIds, 8, "precise erasers"),
    guaranteedIds: list(value.guaranteedIds, 12, "guarantees"),
    meditation: meditationPlan,
    minimums,
  };
}

function boostVariants(ids, basis, sketches) {
  const variants = [];
  for (const [index, id] of ids.entries()) {
    const name = key => sketches[key]?.name ?? key;
    variants.push({ ...basis, name: `Boost ${name(id)}`, boostedIds: [id] });
    for (const second of ids.slice(index + 1)) {
      variants.push({ ...basis, name: `Boost ${name(id)} + ${name(second)}`, boostedIds: [id, second] });
    }
  }
  return variants;
}

function candidateSets(ids) {
  return ids.flatMap((id, index) => [[id], ...ids.slice(index + 1).map(second => [id, second])]);
}

function parseToolSearch(value, boosterIds) {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) badRequest("Choose sketch IDs for the tool search.");
  return {
    boostedIds: boosterIds,
    erasedIds: list(value.eraserIds, MAX_CANDIDATES, "eraser search candidates"),
    guaranteedIds: list(value.guaranteeIds, MAX_CANDIDATES, "guarantee search candidates"),
    meditation: list(value.meditationIds, MAX_CANDIDATES, "meditation search candidates"),
  };
}

function toolBranches({ candidateIds, basis, explicit, state, sketches }) {
  const known = id => Object.hasOwn(sketches, id);
  const candidateList = Object.values(candidateIds).flat();
  const unknown = candidateList.find(id => !known(id));
  if (unknown) badRequest(`Unknown sketch ID ${unknown}.`);
  if (!candidateList.length) return null;

  const guaranteedRolls = new Map(guaranteedGoldMeditations(state, sketches).map(roll => [roll.id, roll]));
  const labels = { boostedIds: "Boost", erasedIds: "Erase", guaranteedIds: "Guarantee", meditation: "Meditate" };
  const sketchName = id => sketches[id].name ?? id;
  const signature = ({ routeIds, boostedIds, erasedIds, guaranteedIds, meditation, minimums }) =>
    JSON.stringify([routeIds, [...boostedIds].sort(), [...erasedIds].sort(), [...guaranteedIds].sort(),
      meditation ? [meditation.sketchId, meditation.zone, [...meditation.stats].sort()] : null,
      minimums ? Object.entries(minimums).sort() : null]);
  const seen = new Set(explicit.map(signature));
  const options = Object.entries(candidateIds)
    .map(([key, ids]) => (key === "meditation" ? ids.map(id => [id]) : candidateSets(ids)).map(ids => ({ key, ids })));
  const byToolCount = Array.from({ length: options.length }, () => []);
  function collect(index, selected) {
    if (index < options.length) {
      collect(index + 1, selected);
      for (const option of options[index]) collect(index + 1, [...selected, option]);
    } else if (selected.length) byToolCount[selected.length - 1].push(selected);
  }
  collect(0, []);

  const branches = [];
  let candidates = 0;
  const remaining = byToolCount.map(() => 0);
  while (byToolCount.some((group, index) => remaining[index] < group.length)) {
    for (const [index, group] of byToolCount.entries()) {
      const selected = group[remaining[index]++];
      if (!selected) continue;
      const label = selected.map(({ key, ids }) => `${labels[key]} ${ids.map(sketchName).join(" + ")}`).join(" · ");
      const loadout = { ...basis, name: label.length <= 80 ? label : label.slice(0, 77) + "…" };
      let reason;
      for (const { key, ids } of selected) {
        if (key !== "meditation") loadout[key] = ids;
        else {
          const roll = guaranteedRolls.get(ids[0]);
          if (roll) loadout.meditation = { sketchId: roll.id, stats: roll.stats, zone: "gold" };
          else reason = `${sketchName(ids[0])} has no guaranteed Gold meditation roll on this board.`;
        }
      }
      const key = reason ? JSON.stringify([signature(loadout), label]) : signature(loadout);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates++;
      if (branches.length >= MAX_TOOL_BRANCHES) continue;
      const forbidden = reason ?? searchToolRestriction({ loadout, state, sketches });
      branches.push({ loadout, changedGuarantees: selected.some(({ key }) => key === "guaranteedIds"),
        ...(forbidden && { reason: forbidden }) });
    }
  }
  return { branches, candidates, branchLimit: MAX_TOOL_BRANCHES, truncated: candidates > branches.length };
}

function searchToolRestriction({ loadout, state, sketches }) {
  for (const [ids, assigned, max, restriction, tool] of [
    [loadout.boostedIds, state.boostedSketchIds, state.fundamentals?.rewardBoosterUses, boosterRestriction, "Reward Booster"],
    [loadout.erasedIds, state.erasedSketchIds, state.fundamentals?.preciseEraserUses,
      (sketch, state) => getPreciseEraserEligibility(sketch, state).reason, "Precise Eraser"],
  ]) {
    const saved = new Set(sketchIds(assigned));
    const additions = ids.filter(id => !saved.has(id));
    for (const id of additions) {
      const blocked = eligibilityError(state, sketches[id], { allowMaxed: true }) ?? restriction(sketches[id], state);
      if (blocked) return `${sketches[id].name ?? id} · ${blocked.replaceAll("_", " ")}`;
    }
    if (additions.length && saved.size + additions.length > 1 + toNumber(max)) return `No ${tool} uses remain for this combination.`;
  }
  return guaranteesError(loadout.guaranteedIds, state, sketches);
}

function eligibilityError(state, sketch, { allowMaxed = false } = {}) {
  const availability = getSketchFightEligibility(sketch, state);
  return availability.eligible || (allowMaxed && availability.reason === "max_victories") ? null : availability.message;
}

function guaranteesError(guarantees, state, sketches) {
  const known = getGlossaryUnlocks(state);
  const unscrambled = new Set(sketchIds(state.unscrambledGlossaryItems));
  const retired = new Set(sketchIds(state.multiverse?.retiredSketchIds));
  for (const id of guarantees) {
    const sketch = sketches[id];
    if (!GUARANTEE_RARITIES.includes(sketch.rarity) || id.startsWith("training_dummy_") || retired.has(id) ||
        !isRedrawRarityEnabled(state, sketch.rarity)) return `${sketch.name ?? id} cannot be guaranteed in this universe.`;
    const extraSlotUnlocked = unscrambled.has(id) && !PARAGON_IDS.has(id) &&
      toNumber(state.fundamentals?.[`${sketch.rarity}UnscrambledGuarantee`]) > 0;
    if (!known?.has(id) && !extraSlotUnlocked) return `The save does not unlock a guarantee for ${sketch.name ?? id}.`;
  }
  return null;
}

function redrawOdds({ loadout, targetId, sketches, state, draws, seed }) {
  if (state.multiverse?.currentUniverseId === "mv-medium-5" &&
      toNumber(state.redrawCount) - toNumber(state.streamlinedSearchRetries) >= 20) return { status: "unavailable", reason: "Redraw limit reached." };
  const guaranteedIds = loadout.guaranteedIds;
  const minimums = parseMinimums(loadout.minimums ?? state.targetedRedrawMins);
  const settings = { sketches, state, guaranteedIds, minimums };
  const reason = guaranteesError(guaranteedIds, state, sketches);
  if (reason) return { status: "unavailable", reason };
  const sampler = createRedrawBoardSampler(sketches, state, settings);
  if (!sampler) return { status: "unavailable", reason: "The save has no supported redraw settings." };
  const limits = analyzeTargetedRedrawLimits(settings);
  if (limits.infeasibleReasons.length) return { status: "unavailable", reason: limits.infeasibleReasons.map(item => item.message).join(" ") };
  if (guaranteedIds.some(id => limits.guaranteeCapacity[sketches[id].rarity] < 1)) {
    return { status: "unavailable", reason: "The save does not provide an unlocked slot for every requested guarantee." };
  }
  if (sampler.hasMinimums && !limits.enabled) return { status: "unavailable", reason: "The rarity minimums do not meet the saved minimum-chance threshold." };
  if (guaranteedIds.some(id => !sampler.alwaysDrawn(id))) return { status: "unavailable", reason: "A requested guarantee is unavailable." };
  const requiredIds = [...new Set([targetId, ...loadout.routeIds, ...loadout.boostedIds, ...loadout.erasedIds,
    ...(loadout.meditation ? [loadout.meditation.sketchId] : [])])];
  const rng = createRng(seed);
  let targetHits = 0;
  let allHits = 0;
  let acceptedDraws = 0;
  for (let trial = 0; trial < draws; trial++) {
    const board = sampler.sample(rng);
    if (!sampler.meetsMinimums(board)) continue;
    acceptedDraws++;
    if (!board.includes(targetId)) continue;
    targetHits++;
    if (requiredIds.every(id => board.includes(id))) allHits++;
  }
  return { status: "ok", draws, acceptedDraws, requiredIds, minimums, guaranteedIds,
    targetChance: acceptedDraws ? targetHits / acceptedDraws : null,
    loadoutChance: acceptedDraws ? allHits / acceptedDraws : null,
    acceptanceChance: acceptedDraws / draws };
}

function applyMeditation({ loadout, save, sketches, targetId, state, seed, maxSeconds }) {
  const selection = loadout.meditation;
  const player = normalizeStats(state.playerStats);
  if (!selection) return { state, player };
  // Use the ordinary meditation planner for the saved unlocks, exact roll size
  // and effective gold multiplier. Limit this validation to the chosen sketch.
  const check = planMeditation({ save: { ...save, state: { ...state, availableSketches: [selection.sketchId] } },
    sketches, targetId, seed, maxSeconds, trials: 1 });
  if (check.status !== "ranked") return { error: `Meditation is unavailable (${check.reason.replaceAll("_", " ")}).` };
  const [candidate] = check.candidates;
  if (selection.stats.length !== candidate.drawCount || selection.stats.some(stat => !candidate.stats.includes(stat))) {
    return { error: `Choose exactly ${candidate.drawCount} eligible meditation stats (${candidate.stats.join(", ")}).` };
  }
  createSteamStatProjection(state, player).clearMeditation();
  const multiplier = selection.zone === "gold" ? check.multiplier : steamMeditationMultiplier(state, selection.zone);
  const unbuffed = { ...state, activeMeditationBuffs: [] };
  const projection = createSteamStatProjection(unbuffed, player);
  for (const stat of selection.stats) projection.addMeditation(stat, multiplier);
  const activeMeditationBuffs = selection.stats.map(stat => ({ stat, multiplier }));
  return { player, state: { ...unbuffed, ...projection.statePatch(), activeMeditationBuffs },
    meditation: { ...selection, multiplier, eligibleStats: candidate.stats, cooldownSeconds: check.cooldownSeconds } };
}

function fightSummary(sample, attemptGoal) {
  const attempts = chance => chance === 1 ? 1 : chance > 0
    ? Math.max(1, Math.ceil(Math.log1p(-attemptGoal) / Math.log1p(-chance))) : null;
  return { winRate: sample.winRate, wins: sample.wins, trials: sample.trials,
    lower: sample.winRateCi95.lower, upper: sample.winRateCi95.upper, p90Seconds: sample.p90Seconds,
    p90Censored: sample.p90Censored, attempts: attempts(sample.winRate), cautiousAttempts: attempts(sample.winRateCi95.lower) };
}

// The same payout build persists across target attempts. Average the chance
// of at least one success within each build rather than retrying the mean odds.
function attemptsAcrossPayouts(branches, goal) {
  const chanceWithin = attempts => branches.reduce((sum, { probability, winRate }) =>
    sum + probability * -Math.expm1(attempts * Math.log1p(-winRate)), 0);
  if (chanceWithin(1) >= goal) return 1;
  const eventually = branches.reduce((sum, { probability, winRate }) => sum + (winRate > 0 ? probability : 0), 0);
  if (eventually <= goal) return null;
  let low = 1;
  let high = 2;
  while (chanceWithin(high) < goal && high < Number.MAX_SAFE_INTEGER / 2) high *= 2;
  if (chanceWithin(high) < goal) return null;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (chanceWithin(middle) >= goal) high = middle;
    else low = middle;
  }
  return high;
}

/**
 * Win chance change from 10% more of one stat. Both builds fight with the same seeds, so most luck cancels out.
 * Payout branches share those seeds too, so their margins add up instead of averaging out.
 */
function statSensitivity(builds, { trials, ...context }, enemy) {
  const outcomes = player => {
    const wins = createWinTrial({ ...context, player, enemy });
    return Array.from({ length: trials }, (_, trial) => wins(trial));
  };
  const stats = SENSITIVITY_STATS.filter(stat => builds.some(build => build.stats[stat] > 0));
  if (!stats.length) return [];
  const saved = builds.map(build => outcomes(build.stats));
  return stats.map(stat => {
    const total = { gain: 0, lower: 0, upper: 0 };
    for (const [index, { probability, stats: player }] of builds.entries()) {
      if (!(player[stat] > 0)) continue;
      const { change, lower, upper } = pairedRateChange(saved[index], outcomes({ ...player, [stat]: player[stat] * 1.1 }));
      total.gain += probability * change;
      total.lower += probability * lower;
      total.upper += probability * upper;
    }
    return { stat, ...total };
  });
}

function currentBoardFight({ loadout, save, state, sketches, targetId, trials, maxSeconds, seed, attemptGoal, sensitivity: withSensitivity }) {
  const board = sketchIds(state.availableSketches);
  if (!board) return { status: "unavailable", reason: "The save has no active board." };
  for (const id of new Set([targetId, ...loadout.routeIds, ...loadout.boostedIds, ...loadout.erasedIds,
    ...(loadout.meditation ? [loadout.meditation.sketchId] : [])])) {
    const utilityOnly = id !== targetId && !loadout.routeIds.includes(id);
    const error = eligibilityError(state, sketches[id], { allowMaxed: utilityOnly });
    if (error) return { status: "unavailable", reason: `${sketches[id].name ?? id} · ${error}` };
  }
  const tools = [
    ["booster", "Reward Booster", loadout.boostedIds, state.boostedSketchIds],
    ["eraser", "Precise Eraser", loadout.erasedIds, state.erasedSketchIds],
  ];
  for (const [tool, label, requested, saved] of tools) {
    const assigned = new Set(sketchIds(saved));
    if (!requested.some(id => !assigned.has(id))) continue;
    const unlocked = sketchToolUnlockState(state, tool);
    if (unlocked === "unknown") return { status: "unavailable", reason: `The save does not report whether ${label} is unlocked.` };
    if (unlocked === "locked") return { status: "unavailable", reason: `${label} is unavailable in this save.` };
  }
  try {
    const prepared = applyMeditation({ loadout, save, sketches, targetId, state, seed, maxSeconds });
    if (prepared.error) return { status: "unavailable", reason: prepared.error };
    const assumptions = combatAssumptionsFromSave({ ...save, state: prepared.state });
    const context = { assumptions, maxSeconds, trials, seed };
    const route = simulateRoute({
      ...context, state: prepared.state, sketches, baseStats: prepared.player, targetId,
      routeIds: loadout.routeIds, boostedIds: loadout.boostedIds, erasedIds: loadout.erasedIds,
      includeStepCombat: true, requireAvailability: true, includeProjectedState: true, includePayoutStats: true,
      payoutBranchLimit: MAX_PAYOUT_ALTERNATIVES,
    });
    const rejected = [...route.tools.boostedSkipped, ...route.tools.erasedSkipped];
    if (rejected.length) return { status: "unavailable", reason: rejected.map(({ id, reason }) =>
      `${sketches[id].name ?? id} · ${reason.replaceAll("_", " ")}`).join("; ") };
    const firstSkipped = route.steps.find(step => step.status !== "defeated" || !step.fightSimulation?.wins);
    const steps = route.steps.map(step => ({ id: step.id, status: step.status, winRate: step.fightSimulation?.winRate,
      victoryCredits: step.victoryCredits, victoryCreditOptions: step.victoryCreditOptions, availabilityChanges: step.availabilityChanges }));
    const payoutForecast = route.target.payoutForecast;
    if (payoutForecast) {
      const { branches, complete, winRate } = payoutForecast;
      const available = branches.filter(branch => branch.available);
      const sensitivity = complete && withSensitivity ? statSensitivity(available, context, route.target.stats) : [];
      return { status: complete ? "ok" : "partial", winRate, steps, sensitivity,
        attempts: complete ? attemptsAcrossPayouts(available, attemptGoal) : null,
        payoutForecast: { ...payoutForecast, branches: branches.map(({ stats, ...branch }) => branch) },
        ...(prepared.meditation && { meditation: prepared.meditation }) };
    }
    if (firstSkipped) return { status: "unavailable", reason: `No verified win for ${firstSkipped.name} at its route step.`, steps };
    if (!route.target.availableAfterRoute) return { status: "unavailable",
      reason: route.target.availabilityReasonAfterRoute === "payout_search_limit" ? "The payout search budget could not verify target availability." :
        route.target.availabilityUncertain ? "An observed payout can make the target unavailable." : "The route makes the target unavailable.", steps };
    const fight = fightSummary(route.target.simulation, attemptGoal);
    const player = route.projectedStats;
    const sensitivity = withSensitivity ? statSensitivity([{ probability: 1, stats: player }], context, route.target.stats) : [];
    return { status: "ok", ...fight, steps, sensitivity, stats: player, currencies: route.currencies,
      ...(prepared.meditation && { meditation: prepared.meditation }) };
  } catch (error) {
    if (!(error instanceof RewardProjectionError)) throw error;
    return { status: "unavailable", reason: "Projected rewards exceed the supported numeric range." };
  }
}

function csvCell(value) {
  if (value == null) return "";
  if (typeof value !== "string") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function comparisonCsv(rows) {
  const columns = ["Loadout", "Route fights", "Boosters", "Erasers", "Guarantees", "Meditation", "Minimums",
    "Fight win rate", "95% lower", "95% upper", "Fight attempts sampled", "Attempts for goal", "Target redraw chance",
    "Full redraw chance", "Accepted draws", "Redraw trials", "Current board status", "Redraw status",
    "Payout win rate lower estimate", "Payout win rate upper estimate", "Unexamined payout probability", ...SENSITIVITY_STATS.map(stat => `+10% ${stat} gain`),
    ...SENSITIVITY_STATS.flatMap(stat => [`+10% ${stat} gain lower`, `+10% ${stat} gain upper`])];
  const data = rows.map(({ loadout, fight, redraw }) => [
    loadout.name, loadout.routeIds.join(", "), loadout.boostedIds.join(", "), loadout.erasedIds.join(", "),
    loadout.guaranteedIds.join(", "), loadout.meditation && `${loadout.meditation.sketchId} ${loadout.meditation.zone} ${loadout.meditation.stats.join(", ")}`,
    Object.entries(redraw.minimums ?? {}).map(([rarity, count]) => `${rarity}=${count}`).join(", "),
    fight.winRate, fight.lower, fight.upper, fight.trials, fight.attempts, redraw.targetChance,
    redraw.loadoutChance, redraw.acceptedDraws, redraw.draws, fight.reason ?? fight.status, redraw.reason ?? redraw.status,
    fight.payoutForecast?.winRateLower, fight.payoutForecast?.winRateUpper, fight.payoutForecast?.unexaminedProbability,
    ...SENSITIVITY_STATS.map(stat => fight.sensitivity?.find(item => item.stat === stat)?.gain),
    ...SENSITIVITY_STATS.flatMap(stat => {
      const row = fight.sensitivity?.find(item => item.stat === stat);
      return [row?.lower, row?.upper];
    }),
  ]);
  return [columns, ...data].map(line => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function compareWhatIf({
  save, sketches = {}, shopUpgrades, skillTree, targetId, trials = 100, redrawTrials = 500, maxSeconds = 300,
  seed = "compare-loadouts", loadouts = [], boosterCandidates = [], toolSearch, hiddenSketchIds, attemptGoal = 0.9,
  // Batch runs read only the rates of the last loadout. The trial budget stays the same, so the rates do too.
  ratesOnly = false,
} = {}) {
  if (!isFullSteamSave(save)) return { status: "unavailable", reason: "Load a full Steam save to compare loadouts." };
  if (!Object.hasOwn(sketches, targetId) || !sketches[targetId]?.stats) badRequest("Choose a known target.");
  if (!Array.isArray(loadouts) || loadouts.length > MAX_LOADOUTS) badRequest(`Compare up to ${MAX_LOADOUTS} custom loadouts.`);
  validateTrialCount(trials, 512, "fight trials");
  validateTrialCount(redrawTrials, 2000, "redraw trials");
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || maxSeconds > 1800) badRequest("Choose a positive fight limit of up to 1800 seconds.");
  if (!(attemptGoal > 0 && attemptGoal < 1)) badRequest("Choose an attempt goal greater than 0% and below 100%.");
  const candidates = list(boosterCandidates, MAX_CANDIDATES, "booster search candidates");
  const candidateIds = parseToolSearch(toolSearch, candidates);
  const saved = parseLoadout({ name: "Saved setup" }, 0);
  const requested = loadouts.map(parseLoadout);
  const explicit = [saved, ...requested, ...(candidateIds ? [] : boostVariants(candidates, requested[0] ?? saved, sketches))];
  const state = {
    ...save.state, saveProfile: "steam",
    ...(shopUpgrades && { [STEAM_SHOP_CATALOG]: shopUpgrades }),
    ...(skillTree && { [STEAM_SKILL_CATALOG]: skillTree }),
    hiddenSketches: [...new Set([...(sketchIds(save.state.hiddenSketches) ?? []), ...(sketchIds(hiddenSketchIds) ?? [])])],
  };
  if (!(toNumber(state.playerStats?.maxHp) > 0 && toNumber(state.playerStats?.attackSpeed) > 0)) {
    return { status: "unavailable", reason: "The Steam save has incomplete player stats." };
  }
  for (const loadout of explicit) {
    const unknown = [...loadout.routeIds, ...loadout.boostedIds, ...loadout.erasedIds, ...loadout.guaranteedIds,
      ...(loadout.meditation ? [loadout.meditation.sketchId] : [])].find(id => !Object.hasOwn(sketches, id));
    if (unknown) badRequest(`Unknown sketch ID ${unknown}.`);
  }
  const search = candidateIds && toolBranches({ candidateIds, basis: requested[0] ?? saved, explicit, state, sketches });
  const eligibleBranches = search?.branches.filter(branch => !branch.reason) ?? [];
  const applied = [...explicit, ...eligibleBranches.map(branch => branch.loadout)];
  const overkill = toNumber(state.fundamentals?.overkillMultiplier) > 0;
  const combatUnits = applied.reduce((sum, loadout) => {
    const steps = loadout.routeIds.length;
    const alternateSteps = overkill && steps > 0 ? (steps + 1 + SENSITIVITY_STATS.length) * MAX_PAYOUT_ALTERNATIVES : 0;
    return sum + steps + alternateSteps + 1 + SENSITIVITY_STATS.length;
  }, 0);
  const meditationUnits = applied.filter(loadout => loadout.meditation).length * 2;
  const fightTrials = Math.min(trials, Math.floor((MAX_COMBAT_TRIALS - meditationUnits) / combatUnits));
  const draws = Math.min(redrawTrials, Math.floor(MAX_DRAWS / applied.length));
  const results = (ratesOnly ? applied.slice(-1) : applied).map(loadout => ({
    loadout,
    fight: currentBoardFight({ loadout, save, state, sketches, targetId, trials: fightTrials, maxSeconds, seed, attemptGoal, sensitivity: !ratesOnly }),
    redraw: redrawOdds({ loadout, state, sketches, targetId, draws, seed: seed + ":redraw" }),
  }));
  const rows = results.slice(0, explicit.length);
  const searchSummary = search ? {
    candidates: search.candidates, branchLimit: search.branchLimit, checked: search.branches.length,
    truncated: search.truncated, compared: 0,
    rejected: search.branches.filter(branch => branch.reason).map(({ loadout, reason }) => ({ name: loadout.name, reason })),
  } : null;
  for (const [index, row] of results.slice(explicit.length).entries()) {
    const reason = eligibleBranches[index].changedGuarantees && row.redraw.status === "unavailable" ? row.redraw.reason
      : row.fight.status === "unavailable" && row.redraw.status === "unavailable" ? row.fight.reason : null;
    if (reason) searchSummary.rejected.push({ name: row.loadout.name, reason });
    else {
      rows.push(row);
      searchSummary.compared++;
    }
  }
  return { status: "ok", targetId, targetName: sketches[targetId].name ?? targetId,
    rows, attemptGoal, budget: { requestedFightTrials: trials, fightTrials, requestedRedrawTrials: redrawTrials, redrawTrials: draws,
      maxCombatTrials: MAX_COMBAT_TRIALS, maxDraws: MAX_DRAWS, maxSeconds },
    ...(searchSummary && { search: searchSummary }), csv: comparisonCsv(rows) };
}
