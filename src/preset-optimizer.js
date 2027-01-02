// @ts-check
import { fightPriority } from "./fight-priority.js";
import { pairedInterval } from "./paired-comparison.js";
import { nextRunToolState } from "./preset-generator.js";
import { createRng } from "./rng.js";
import { sketchIds } from "./save.js";
import { boosterRestriction, getPreciseEraserEligibility } from "./tool-rules.js";

const RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];
const MAPS = { guarantee: "guaranteedSketchSelections", banish: "banishedSketchSelections" };
const LISTS = { booster: "autoBoosterSketches", eraser: "autoEraserSketches", swapper: "autoSwapperSketches" };
const RARITY_LABELS = { scrap: "Scrap", rough: "Rough", framed: "Framed", opus: "Opus", masterpiece: "Masterpiece" };
const SCREEN_BOARDS = 5;
const NARROW_BOARDS = 18;
const CONFIRM_BOARDS = 40;
const VERIFY_BOARDS = 48;
const FINALISTS = 3;
const MAX_ROUNDS = 60;
const ALTERNATIVES = 4;
// A real but tiny gain is not worth editing a preset for.
const MIN_GAIN_LOG10 = Math.log10(1.01);

const last = (list, count) => list.slice(Math.max(0, list.length - count));

/**
 * A complete, editable copy of a loadout: every selection list is present.
 * @param {Record<string, any>} [preset]
 * @returns {Record<string, any>}
 */
export function normalizePreset(preset = {}) {
  const copy = { ...preset };
  for (const field of Object.values(MAPS)) {
    copy[field] = Object.fromEntries(RARITIES.map(rarity => [rarity, [...(sketchIds(preset[field]?.[rarity]) ?? [])]]));
  }
  for (const field of Object.values(LISTS)) copy[field] = [...(sketchIds(preset[field]) ?? [])];
  return copy;
}

/**
 * Single changes to a loadout that the game accepts. `ranked` comes from rankPresetSketches,
 * `slots` from presetSlots and `frontier` lists the Targeted Redraw minimums allowed for it.
 */
export function proposePresetMoves({ preset, minimums = null, ranked, slots, state, frontier = [] }) {
  const base = normalizePreset(preset);
  const byId = new Map(ranked.map(item => [item.id, item]));
  const name = id => byId.get(id)?.name ?? id;
  const guaranteed = new Set(RARITIES.flatMap(rarity => base.guaranteedSketchSelections[rarity]));
  const banished = new Set(RARITIES.flatMap(rarity => base.banishedSketchSelections[rarity]));
  const usable = ranked.filter(item => item.known && !item.isRetired);
  const best = [...usable].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const worst = [...best].reverse();
  const moves = [];
  const add = (label, change) => {
    const next = normalizePreset(base);
    change(next);
    moves.push({ label, preset: next, minimums });
  };

  const editList = (label, read, cap, candidates) => {
    const current = read(base);
    const fresh = candidates.filter(id => !current.includes(id)).slice(0, ALTERNATIVES);
    if (current.length < cap) for (const id of fresh) add(`${label}: add ${name(id)}`, next => read(next).push(id));
    for (const old of current) {
      add(`${label}: remove ${name(old)}`, next => read(next).splice(current.indexOf(old), 1));
      if (current.length <= cap) {
        for (const id of fresh.slice(0, 2)) add(`${label}: ${name(old)} → ${name(id)}`, next => { read(next)[current.indexOf(old)] = id; });
      }
    }
  };

  for (const rarity of RARITIES) {
    const free = items => items.filter(item => item.rarity === rarity && !guaranteed.has(item.id) && !banished.has(item.id));
    editList(`${RARITY_LABELS[rarity]} guarantee`, value => value.guaranteedSketchSelections[rarity], slots.guarantees[rarity] ?? 0,
      free(best).map(item => item.id));
    editList(`${RARITY_LABELS[rarity]} banish`, value => value.banishedSketchSelections[rarity], slots.banishes[rarity] ?? 0,
      free(worst).filter(item => !item.isParagon).map(item => item.id));
  }
  const nextRun = nextRunToolState(state);
  const playable = best.filter(item => !banished.has(item.id));
  editList("Auto booster", value => value.autoBoosterSketches, slots.boosters,
    playable.filter(item => !item.slowing && !boosterRestriction(item.sketch, nextRun)).map(item => item.id));
  editList("Auto eraser", value => value.autoEraserSketches, slots.erasers,
    playable.filter(item => item.winRate < 1 && getPreciseEraserEligibility(item.sketch, nextRun).eligible).map(item => item.id));
  editList("Auto swapper", value => value.autoSwapperSketches, slots.swappers,
    worst.filter(item => !banished.has(item.id) && !guaranteed.has(item.id) && !item.isParagon).map(item => item.id));

  if (state.portfolioPriorityUnlocked) {
    const priority = item => fightPriority(base, item.id);
    const all = value => next => { for (const item of ranked) next[item.id] = priority(item) === 0 ? 0 : value(item); };
    // Equal numbers already follow the catalog.
    if (new Set(ranked.map(priority).filter(value => value > 0)).size > 1) add("Priorities: catalog order", all(() => 1));
    add("Priorities: lower rarities first", all(item => RARITIES.indexOf(item.rarity) + 1));
    const enabled = playable.filter(item => priority(item) > 0);
    // Slow or unbeatable sketches cost time; the strongest payers may be worth fighting first.
    for (const item of last(enabled, ALTERNATIVES)) add(`Priorities: skip ${item.name}`, next => { next[item.id] = 0; });
    for (const item of enabled.slice(0, ALTERNATIVES)) {
      if (priority(item) > 1 || ranked.some(other => priority(other) === 0)) add(`Priorities: ${item.name} in the first group`, next => { next[item.id] = 1; });
    }
    for (const item of best.filter(entry => priority(entry) === 0 && !banished.has(entry.id)).slice(0, ALTERNATIVES)) {
      add(`Priorities: fight ${item.name}`, next => { next[item.id] = 1; });
    }
  }
  const current = minimums && JSON.stringify(minimums);
  for (const point of frontier) {
    if (JSON.stringify(point) !== current) moves.push({ label: `Minimums: ${["rough", "framed", "opus", "masterpiece"].map(key => point[key] ?? 0).join("/")}`, preset: base, minimums: point });
  }
  const seen = new Set([presetKey(base, minimums)]);
  return moves.filter(move => {
    const key = presetKey(move.preset, move.minimums);
    return !seen.has(key) && seen.add(key);
  });
}

function presetKey(preset, minimums) {
  const entries = Object.entries(preset).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([entries, minimums]);
}

function shuffled(items, rng) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Improve a loadout one change at a time.
 *
 * Each round screens single changes on a few boards, gives the most promising ones more boards,
 * then confirms the finalists on boards none of them has seen. Only a change whose paired gain
 * stays above zero there is kept. The last comparison uses a separate set of boards again, so
 * the reported gain is free of the search's selection bias.
 *
 * `evaluate(tasks)` farms `{ preset, minimums, boards, seed }` tasks and resolves to one array of
 * log10 Q per board for each task, or null for a setting the game rejects.
 * @param {{ preset: Record<string, any>, minimums: Record<string, number> | null,
 *   moves: (setting: { preset: Record<string, any>, minimums: Record<string, number> | null }) => any,
 *   evaluate: (tasks: any[]) => Promise<any[]>, budgetMs?: number, now?: () => number, seed?: string,
 *   onProgress?: ((progress: Record<string, any>) => void) | null, signal?: AbortSignal | null, screenBoards?: number,
 *   narrowBoards?: number, confirmBoards?: number, verifyBoards?: number, measured?: { boards: number, ms: number } }} options
 */
export async function optimizePreset({
  preset, minimums, moves: propose, evaluate, budgetMs = 300_000, now = () => performance.now(), seed = "preset-optimizer",
  onProgress = null, signal = null, screenBoards = SCREEN_BOARDS, narrowBoards = NARROW_BOARDS,
  confirmBoards = CONFIRM_BOARDS, verifyBoards = VERIFY_BOARDS, measured = { boards: 0, ms: 0 },
}) {
  const startedAt = now();
  const rng = createRng(`${seed}:order`);
  const original = { preset: normalizePreset(preset), minimums };
  let incumbent = original;
  const accepted = [];
  const rejected = new Set();
  let boardsFarmed = 0;
  // Cost per board. The caller's boards include the start of its workers, so they only stand in
  // until the search has farmed a batch of its own.
  let cost = { ...measured };
  let ownCost = false;
  let screened = 0;
  const proposed = new Set();
  let stopped = "no_better_change";
  // The final check is reserved up front, from the measured cost of a board.
  const remaining = () => budgetMs - (now() - startedAt) - (cost.boards ? 2 * verifyBoards * cost.ms / cost.boards : 0);
  const affordable = boards => cost.boards === 0 || boards * cost.ms / cost.boards <= remaining();
  const farm = async (settings, boards, boardSeed) => {
    signal?.throwIfAborted();
    const before = now();
    const samples = await evaluate(settings.map(setting => ({ preset: setting.preset, minimums: setting.minimums, boards, seed: `${seed}:${boardSeed}` })));
    const farmed = samples.reduce((sum, logs) => sum + (logs?.length ?? 0), 0);
    boardsFarmed += farmed;
    const batch = { boards: farmed, ms: now() - before };
    if (farmed >= 2 * screenBoards) {
      cost = ownCost ? { boards: cost.boards + batch.boards, ms: cost.ms + batch.ms } : batch;
      ownCost = true;
    } else if (!cost.boards) cost = batch;
    return samples;
  };
  const report = (stage, round, extra = {}) => onProgress?.({ stage, round, accepted: accepted.length, boardsFarmed,
    elapsedMs: now() - startedAt, budgetMs, ...extra });

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (now() - startedAt >= budgetMs) { stopped = "time_budget"; break; }
    const options = shuffled(propose(incumbent).filter(move => !rejected.has(presetKey(move.preset, move.minimums))), rng);
    if (round === 1 && !options.length) { stopped = "no_changes_available"; break; }
    const [baseline] = await farm([incumbent], screenBoards, `screen:${round}`);
    if (!baseline || baseline.some(value => value == null)) { stopped = "no_q_forecast"; break; }
    report("screening", round, { completed: 0, total: options.length });
    for (const move of options) proposed.add(presetKey(move.preset, move.minimums));
    const candidates = [];
    const chunk = 8;
    let complete = true;
    const before = screened;
    for (let i = 0; i < options.length; i += chunk) {
      // Leave time to confirm what has been found so far. The first group always runs, because
      // only its boards show what one really costs.
      if (screened > 0 && !affordable(chunk * screenBoards + (FINALISTS + 1) * (narrowBoards + confirmBoards))) { complete = false; break; }
      const group = options.slice(i, i + chunk);
      const samples = await farm(group, screenBoards, `screen:${round}`);
      group.forEach((move, index) => {
        screened++;
        const gain = pairedInterval(samples[index], baseline, { confidence: 0.9 });
        if (gain && gain.upper > 0) candidates.push({ move, logs: samples[index], mean: gain.mean });
        else rejected.add(presetKey(move.preset, move.minimums));
      });
      report("screening", round, { completed: Math.min(i + chunk, options.length), total: options.length });
    }
    candidates.sort((a, b) => b.mean - a.mean);
    let finalists = candidates.filter(item => item.mean > 0).slice(0, Math.max(FINALISTS, Math.ceil(options.length / 6)));
    if (finalists.length && affordable((finalists.length + 1) * narrowBoards)) {
      report("narrowing", round, { total: finalists.length });
      const [base, ...samples] = await farm([incumbent, ...finalists.map(item => item.move)], narrowBoards, `narrow:${round}`);
      const pooled = [...baseline, ...base];
      finalists = finalists.map((item, index) => ({ ...item, mean: pairedInterval([...item.logs, ...(samples[index] ?? [])], pooled)?.mean ?? -Infinity }))
        .filter(item => item.mean > 0).sort((a, b) => b.mean - a.mean);
    }
    finalists = finalists.slice(0, FINALISTS);
    // Changes that fail here are settled for this loadout. With time left, the next round
    // screens the ones this round never reached.
    const settle = () => {
      for (const { move } of candidates) rejected.add(presetKey(move.preset, move.minimums));
      stopped = complete ? "no_better_change" : "time_budget";
      return complete || screened === before;
    };
    if (!finalists.length) {
      if (settle()) break;
      continue;
    }
    if (!affordable((finalists.length + 1) * confirmBoards)) { stopped = "time_budget"; break; }
    report("confirming", round, { total: finalists.length });
    const [base, ...samples] = await farm([incumbent, ...finalists.map(item => item.move)], confirmBoards, `confirm:${round}`);
    const confirmed = finalists
      .map((item, index) => ({ move: item.move, gain: pairedInterval(samples[index], base, { confidence: 0.9, comparisons: finalists.length }) }))
      .flatMap(({ move, gain }) => (gain && gain.lower > 0 && gain.mean >= MIN_GAIN_LOG10 ? [{ move, gain }] : [])).sort((a, b) => b.gain.mean - a.gain.mean);
    if (!confirmed.length) {
      if (settle()) break;
      continue;
    }
    const [{ move, gain }] = confirmed;
    incumbent = { preset: move.preset, minimums: move.minimums };
    accepted.push({ label: move.label, gain: ratioInterval(gain) });
    stopped = round === MAX_ROUNDS ? "round_limit" : "time_budget";
    report("accepted", round, { label: move.label });
  }

  /** @type {ReturnType<typeof ratioInterval>} */
  let verification = null;
  if (accepted.length) {
    report("verifying", accepted.length);
    const [before, after] = await farm([original, incumbent], verifyBoards, "verify");
    verification = ratioInterval(pairedInterval(after, before));
  }
  return {
    status: !accepted.length ? "unchanged" : verification && verification.lower > 1 ? "improved" : "unconfirmed",
    stopped, accepted, verification, preset: incumbent.preset, minimums: incumbent.minimums,
    originalMinimums: original.minimums,
    coverage: { screened, proposed: proposed.size, boardsFarmed, seconds: (now() - startedAt) / 1000 },
  };
}

/** @param {ReturnType<typeof pairedInterval>} interval */
function ratioInterval(interval) {
  return interval && { ratio: 10 ** interval.mean, lower: 10 ** interval.lower, upper: 10 ** interval.upper, boards: interval.pairs };
}
