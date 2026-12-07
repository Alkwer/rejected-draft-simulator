import { createSeededFight, createWinTrial } from "./combat.js";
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
const LONG_FIGHT_MIN_CONFIGURED_SECONDS = 60;
const LONG_FIGHT_MAX_SECONDS = 1800;
const LONG_FIGHT_PROBE_TRIALS = 32;
const LONG_FIGHT_TIMEOUT_RATE = 0.35;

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

function activeMeditationSummary(state, sketches) {
  const buffs = Array.isArray(state.activeMeditationBuffs)
    ? state.activeMeditationBuffs
      .filter(buff => buff?.stat && Number.isFinite(Number(buff.multiplier)))
      .map(buff => ({ stat: buff.stat, multiplier: Number(buff.multiplier) }))
    : [];
  const sketchId = typeof state.meditationSketchId === "string" && state.meditationSketchId ? state.meditationSketchId : null;
  const activeSketch = sketchId ? { id: sketchId, name: sketches[sketchId]?.name ?? sketchId } : null;
  // Meditation multiplies a stat, so a buff on a stat that is 0 in the build changes nothing.
  const stats = normalizeStats(state.playerStats ?? {});
  const activeZeroStats = [...new Set(buffs.map(buff => buff.stat))].filter(stat => !(toNumber(stats[stat]) > 0));
  return { activeBuffs: buffs, activeSketch, activeZeroStats };
}

function meditationOptions(state, sketches, savedAt) {
  const active = activeMeditationSummary(state, sketches);
  const unavailable = reason => ({ status: "unavailable", reason, ...active });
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
  return { status: "ranked", candidates, multiplier: goldMeditationMultiplier(state), cooldownSeconds, ...active };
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

export function planMeditation({
  save, sketches, targetId, seed = "meditation", maxSeconds = 300, trials = 2048, maxTotalFights = TOTAL_FIGHT_BUDGET,
}) {
  const state = { ...save.state, saveProfile: isFullSteamSave(save) ? "steam" : "steam-demo" };
  const targetMeta = { targetId, targetName: sketches[targetId]?.name ?? targetId };
  const options = meditationOptions(state, sketches, toNumber(save.meta?.savedAt ?? state.lastSaveTime));
  if (options.status !== "ranked") return { ...options, ...targetMeta };
  const { candidates, multiplier, cooldownSeconds, activeBuffs, activeSketch, activeZeroStats } = options;
  const buffs = state.activeMeditationBuffs ?? [];
  const budget = Math.max(1, Math.floor(toNumber(maxTotalFights, TOTAL_FIGHT_BUDGET)));
  const count = Math.max(1, Math.min(Math.floor(trials), 2048, Math.floor(budget / (1 + candidates.length))));
  const current = normalizeStats(state.playerStats);
  const clean = { ...current };
  createSteamStatProjection(state, clean).clearMeditation();
  const boosted = { ...clean };
  const projection = createSteamStatProjection({ ...state, activeMeditationBuffs: [] }, boosted);
  for (const stat of new Set(candidates.flatMap(item => item.stats))) projection.addMeditation(stat, multiplier);

  const configuredMaxSeconds = Math.max(1, toNumber(maxSeconds, 300));
  const baseSettings = { enemy: enemyFromSketch(sketches[targetId]), assumptions: combatAssumptionsFromSave(save), seed };
  const initialFight = createSeededFight({ ...baseSettings, maxSeconds: configuredMaxSeconds, player: current });
  let effectiveMaxSeconds = configuredMaxSeconds;
  let baseline = [];
  let baselineTimeouts = 0;
  for (let i = 0; i < count; i++) {
    const outcome = initialFight(i);
    baseline.push(outcome.winner === "player");
    if (outcome.winner === "timeout") baselineTimeouts++;
  }
  const initialTimeoutRate = baselineTimeouts / count;
  if (configuredMaxSeconds >= LONG_FIGHT_MIN_CONFIGURED_SECONDS
      && configuredMaxSeconds < LONG_FIGHT_MAX_SECONDS
      && initialTimeoutRate >= LONG_FIGHT_TIMEOUT_RATE) {
    const probeCount = Math.min(count, LONG_FIGHT_PROBE_TRIALS);
    let checkedMaxSeconds = configuredMaxSeconds;
    let probeTimeoutRate = initialTimeoutRate;
    let bestWindow = null;
    while (checkedMaxSeconds < LONG_FIGHT_MAX_SECONDS && probeTimeoutRate >= LONG_FIGHT_TIMEOUT_RATE) {
      checkedMaxSeconds = Math.min(LONG_FIGHT_MAX_SECONDS, Math.max(600, checkedMaxSeconds * 2));
      const probeFight = createSeededFight({ ...baseSettings, maxSeconds: checkedMaxSeconds, player: current });
      let probeWins = 0;
      let probeTimeouts = 0;
      for (let i = 0; i < probeCount; i++) {
        const outcome = probeFight(i);
        if (outcome.winner === "player") probeWins++;
        else if (outcome.winner === "timeout") probeTimeouts++;
      }
      probeTimeoutRate = probeTimeouts / probeCount;
      if (probeWins > 0 || initialTimeoutRate - probeTimeoutRate >= 0.25) {
        bestWindow = checkedMaxSeconds;
      }
    }
    if (bestWindow != null) {
      effectiveMaxSeconds = bestWindow;
      const extendedBaseline = createWinTrial({ ...baseSettings, maxSeconds: effectiveMaxSeconds, player: current });
      baseline = Array.from({ length: count }, (_, i) => extendedBaseline(i));
    }
  }
  const settings = { ...baseSettings, maxSeconds: effectiveMaxSeconds };
  const baselineWins = baseline.filter(Boolean).length;
  const baselineWinRate = baselineWins / count;
  for (const candidate of candidates) {
    const rng = createRng(`${seed}:meditation:${candidate.stats.join(",")}:${candidate.drawCount}`);
    const fightByRoll = new Map();
    const rollStats = new Map();
    let gains = 0;
    let losses = 0;
    for (let i = 0; i < count; i++) {
      // A zero stat still consumes a draw, even though multiplying it changes no fight.
      const changed = drawStats(candidate, rng).filter(stat => boosted[stat] !== (clean[stat] ?? 0));
      const key = changed.join(",");
      let win;
      if (!buffs.length && !changed.length) {
        win = baseline[i];
      } else {
        if (!fightByRoll.has(key)) {
          const player = { ...clean };
          for (const stat of changed) player[stat] = boosted[stat];
          fightByRoll.set(key, createWinTrial({ ...settings, player }));
        }
        win = fightByRoll.get(key)(i);
        if (win && !baseline[i]) gains++;
        if (!win && baseline[i]) losses++;
      }
      if (candidate.drawCount < candidate.stats.length) {
        let entry = rollStats.get(key);
        if (!entry) {
          entry = { stats: changed, wins: 0, baseWins: 0, trials: 0 };
          rollStats.set(key, entry);
        }
        entry.trials++;
        if (win) entry.wins++;
        if (baseline[i]) entry.baseWins++;
      }
    }
    candidate.winRate = (baselineWins + gains - losses) / count;
    // Paired sign test with a conservative Hoeffding bound and a board-wide comparison correction.
    candidate.clearGain = gains - losses > Math.sqrt(2 * (gains + losses) * Math.log(candidates.length / 0.05));
    candidate.zeroStats = candidate.stats.filter(stat => boosted[stat] === (clean[stat] ?? 0));
    if (candidate.drawCount < candidate.stats.length) {
      candidate.bestRolls = [...rollStats.values()]
        .filter(entry => entry.stats.length > 0 && entry.wins > entry.baseWins)
        .map(entry => ({
          stats: entry.stats,
          winRate: entry.wins / entry.trials,
          baselineWinRate: entry.baseWins / entry.trials,
          trials: entry.trials,
        }))
        .sort((a, b) => (b.winRate - b.baselineWinRate) - (a.winRate - a.baselineWinRate)
          || b.winRate - a.winRate || b.trials - a.trials || a.stats.join(",").localeCompare(b.stats.join(",")))
        .slice(0, 3);
    } else {
      candidate.bestRolls = [];
    }
  }
  candidates.sort((a, b) => b.winRate - a.winRate || a.name.localeCompare(b.name));
  return {
    status: "ranked", ...targetMeta, candidates, baselineWinRate, trials: count, multiplier, cooldownSeconds,
    activeBuffs, activeSketch, activeZeroStats, maxSeconds: effectiveMaxSeconds,
    ...(effectiveMaxSeconds > configuredMaxSeconds && { horizonExtended: true, configuredMaxSeconds }),
  };
}
