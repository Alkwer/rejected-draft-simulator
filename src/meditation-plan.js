import { createWinTrial } from "./combat.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import { enemyFromSketch } from "./combat/steam-encounter.js";
import { createRng } from "./rng.js";
import { isFullSteamSave, normalizeStats, sketchIds, toNumber } from "./save.js";
import { goldMeditationMultiplier, hasPermanentMeditation, meditationStatPool } from "./steam-meditation.js";
import { createSteamStatProjection } from "./steam-stat-projection.js";
import { visibleFarmSketchIds } from "./tool-rules.js";
import { remainingSketchVictories } from "./victory-limit.js";

const rarityOrder = ["scrap", "rough", "framed", "opus", "masterpiece"];
const extraDrawUnlocks = ["meditationPrimeUnlocked", "meditationFramedUnlocked", "meditationOpusUnlocked", "meditationMasterpieceUnlocked"];
const TOTAL_FIGHT_BUDGET = 16000;

function boardCandidates(state, sketches, board) {
  const visible = visibleFarmSketchIds({ ...state, availableSketches: board }, sketches);
  const hidden = new Set([...(sketchIds(state.hiddenSketches) ?? []), ...(sketchIds(state.multiverse?.retiredSketchIds) ?? [])]);
  const candidates = [];
  for (const id of board) {
    const sketch = Object.hasOwn(sketches, id) && sketches[id];
    if (!sketch || !visible.has(id) || hidden.has(id) || !rarityOrder.includes(sketch.rarity)) continue;
    if (state.combatState?.isFighting && state.combatState.enemyId === id) continue;
    if (remainingSketchVictories(state, id) === 0 && !toNumber(state.fundamentals.beyondMaxVictories)) continue;
    const stats = meditationStatPool(Object.keys(sketch.stats ?? {}), state.fundamentals).sort();
    if (!stats.length) continue;
    let draws = 1;
    for (let i = 0; i < rarityOrder.indexOf(sketch.rarity); i++) {
      if (toNumber(state.fundamentals[extraDrawUnlocks[i]]) > 0) draws = i + 2;
    }
    candidates.push({ id, name: sketch.name ?? id, stats, drawCount: Math.min(draws, stats.length) });
  }
  return candidates;
}

function drawStats({ stats, drawCount }, rng) {
  if (stats.length === drawCount) return stats;
  const pool = [...stats];
  const chosen = [];
  while (chosen.length < drawCount) chosen.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  return chosen.sort();
}

function meditationOptions(state, sketches, savedAt) {
  const unavailable = reason => ({ status: "unavailable", reason });
  if (!isFullSteamSave(state)) return unavailable("steam_demo");
  if (hasPermanentMeditation(state)) return unavailable("permanent");
  if (state.preBattleMeditationUnlocked === false) return unavailable("locked");
  if (state.isMeditationModalOpen || state.pendingMeditationChoice) return unavailable("in_progress");
  const board = sketchIds(state.availableSketches);
  if (!board) return unavailable("board_missing");
  if (!state.preBattleMeditationUnlocked || !state.fundamentals?.maxVictories || !state.sketchVictories) return unavailable("incomplete");
  const buffs = state.activeMeditationBuffs ?? [];
  if (!Array.isArray(buffs) || buffs.some(buff => !buff?.stat || !Number.isFinite(Number(buff.multiplier))
      || !Object.hasOwn(state.battleStats ?? {}, buff.stat))) return unavailable("incomplete");
  const candidates = boardCandidates(state, sketches, board);
  if (!candidates.length) return unavailable("no_candidates");
  const readyAt = toNumber(state.meditationCooldownStart) + toNumber(state.fundamentals.meditationCooldownMax) * 1000;
  const cooldownSeconds = state.meditationCooldownStart && savedAt ? Math.max(0, Math.ceil((readyAt - savedAt) / 1000)) : 0;
  return { status: "ranked", candidates, multiplier: goldMeditationMultiplier(state), cooldownSeconds };
}

export function guaranteedGoldMeditations(state, sketches) {
  const options = meditationOptions(state, sketches, toNumber(state.lastSaveTime));
  if (options.status !== "ranked") return [];
  const { candidates, multiplier, cooldownSeconds } = options;
  return candidates.filter(({ stats, drawCount }) => stats.length === drawCount)
    .map(({ id, name, stats }) => ({ id, name, stats, multiplier, cooldownSeconds }));
}

export function projectGoldMeditation({ state, baseStats, meditation }) {
  const stats = { ...baseStats };
  const projection = createSteamStatProjection(state, stats);
  projection.clearMeditation();
  for (const stat of meditation.stats) projection.addMeditation(stat, meditation.multiplier);
  const activeMeditationBuffs = meditation.stats.map(stat => ({ stat, multiplier: meditation.multiplier }));
  return { state: { ...state, ...projection.statePatch(), activeMeditationBuffs }, stats };
}

export function planMeditation({ save, sketches, targetId, seed = "meditation", maxSeconds = 300, trials = 2048 }) {
  const state = { ...save.state, saveProfile: isFullSteamSave(save) ? "steam" : "steam-demo" };
  const options = meditationOptions(state, sketches, toNumber(save.meta?.savedAt ?? state.lastSaveTime));
  if (options.status !== "ranked") return options;
  const { candidates, multiplier, cooldownSeconds } = options;
  const buffs = state.activeMeditationBuffs ?? [];
  const count = Math.max(1, Math.min(Math.floor(trials), 2048, Math.floor(TOTAL_FIGHT_BUDGET / (1 + candidates.length))));
  const current = normalizeStats(state.playerStats);
  const clean = { ...current };
  createSteamStatProjection(state, clean).clearMeditation();
  const boosted = { ...clean };
  const projection = createSteamStatProjection({ ...state, activeMeditationBuffs: [] }, boosted);
  for (const stat of new Set(candidates.flatMap(item => item.stats))) projection.addMeditation(stat, multiplier);

  const settings = { enemy: enemyFromSketch(sketches[targetId]), assumptions: combatAssumptionsFromSave(save), seed, maxSeconds };
  const baselineTrial = createWinTrial({ ...settings, player: current });
  const baseline = Array.from({ length: count }, (_, i) => baselineTrial(i));
  const baselineWins = baseline.filter(Boolean).length;
  for (const candidate of candidates) {
    const rng = createRng(`${seed}:meditation:${candidate.stats.join(",")}:${candidate.drawCount}`);
    const fightByRoll = new Map();
    let gains = 0;
    let losses = 0;
    for (let i = 0; i < count; i++) {
      // A zero stat still consumes a draw, even though multiplying it changes no fight.
      const changed = drawStats(candidate, rng).filter(stat => boosted[stat] !== (clean[stat] ?? 0));
      if (!buffs.length && !changed.length) continue;
      const key = changed.join(",");
      if (!fightByRoll.has(key)) {
        const player = { ...clean };
        for (const stat of changed) player[stat] = boosted[stat];
        fightByRoll.set(key, createWinTrial({ ...settings, player }));
      }
      const win = fightByRoll.get(key)(i);
      if (win && !baseline[i]) gains++;
      if (!win && baseline[i]) losses++;
    }
    candidate.winRate = (baselineWins + gains - losses) / count;
    // Paired sign test with a conservative Hoeffding bound and a board-wide comparison correction.
    candidate.clearGain = gains - losses > Math.sqrt(2 * (gains + losses) * Math.log(candidates.length / 0.05));
  }
  candidates.sort((a, b) => b.winRate - a.winRate || a.name.localeCompare(b.name));
  return { status: "ranked", candidates, baselineWinRate: baselineWins / count, trials: count, multiplier, cooldownSeconds };
}
