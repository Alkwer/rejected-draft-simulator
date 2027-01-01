// @ts-check
import { rankArtistGains } from "./artist-gains.js";
import { createMonteCarloAccumulator, runMonteCarlo, runMonteCarloWinRate } from "./combat.js";
import { STEAM_ARTISTS } from "./combat/steam-artists.js";
import { freshFarmAssumptions } from "./long-farm-plan.js";
import { amountRatio, readAmount, scaleAmount } from "./quintessence-amount.js";
import { toNumber } from "./save.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { nextSkillRanks } from "./steam-skill-tree.js";

export const ARTIST_GOAL = 0.9;
const MAX_BOOST = 1e6;
const SEARCH_TRIALS = 100;
const SEARCH_STEPS = 9;
const FULL_TRIALS = 1000;
const QUICK_TRIALS = 200;
// Without a single win in this many fights the 95% interval stays far below the goal.
const HOPELESS_TRIALS = 20;

/**
 * Stats of an Artist beaten `level` times on this path.
 * @param {Record<string, number>} stats @param {number} level @returns {Record<string, number>}
 */
export function scaleArtist(stats, level) {
  if (!(level > 0)) return { ...stats };
  const defence = 1.025 ** level;
  const speed = 1.001 ** level;
  return {
    ...stats,
    attack: stats.attack * 1.02 ** level,
    maxHp: stats.maxHp * 1.03 ** level,
    attackSpeed: Math.max(100, stats.attackSpeed / speed),
    ...(stats.armor && { armor: stats.armor * defence }),
    ...(stats.blockAmount && { blockAmount: stats.blockAmount * defence }),
    ...(stats.blockChance && { blockChance: Math.min(99, stats.blockChance * speed) }),
  };
}

/** The Artist of the save's universe. Universe modifiers do not apply to the fight. @param {any} state */
export function artistFromState(state) {
  const multiverse = state?.multiverse;
  if (!multiverse) return null;
  const universeId = multiverse.currentUniverseId ?? "mv-original";
  if (!Object.hasOwn(STEAM_ARTISTS, universeId)) return null;
  const artist = STEAM_ARTISTS[universeId];
  const level = toNumber(state.gameMode === "easy" ? state.easyArtistDefeats : multiverse.homeArtistDifficulty);
  const stats = scaleArtist(artist.stats, level);
  const enemy = { ...stats, id: "mv-artist", name: "The Artist", rarity: "artist", source: "encounter" };
  return { universeId, artist, level, stats, enemy };
}

/** Price of the tool that unlocks the fight and how much of it the wallet holds. @param {any} state @param {{ currency: string, cost: string }} artist */
function unlockPrice(state, { currency, cost }) {
  const words = currency.split(" ");
  const key = words[0].toLowerCase() + words.slice(1).join("");
  const discount = Math.min(100, Math.max(0, toNumber(state.fundamentals?.[`${key}UpgradeCost`])));
  const effect = Math.max(0, toNumber(state.multiverse.resolvedEffects?.toolCostMultiplier));
  const price = scaleAmount(readAmount(cost), (1 - discount / 100) / (1 + effect));
  const balance = readAmount(state.currencies?.[currency] ?? 0) ?? readAmount(0);
  return { currency, price: price.toString(), balance: balance.toString(), share: price.m ? Math.min(1, amountRatio(balance, price) ?? (balance.compare(price) > 0 ? 1 : 0)) : 1 };
}

/**
 * Skills whose levels this universe keeps. The game marks the universe as completed at the win and stores the higher level
 * at every reincarnation, so the list stays useful after the win and on a repeat visit. An Easy mode win completes nothing.
 * @param {any} state @param {string} universeId @param {Record<string, any> | null} sketches
 */
function keptSkills(state, universeId, sketches) {
  if (state.gameMode === "easy") return [];
  const ids = STEAM_ARTISTS[universeId].keeps.split(" ");
  const next = new Map((state[STEAM_SKILL_CATALOG] ? nextSkillRanks(state, ids, sketches) : []).map(rank => [rank.id, rank]));
  return ids.map(id => ({ id, name: state[STEAM_SKILL_CATALOG]?.[id]?.name ?? id, level: toNumber(state.skillLevels?.[id]),
    next: next.get(id) ?? null }));
}

/** @param {any} state @param {number} level Wins over this Artist on the current path. */
function artistStage(state, level) {
  const easy = state.gameMode === "easy";
  const beaten = easy ? level > 0 : state.multiverse.currentUniverseArtistDefeated === true;
  return { easy, beaten, unlocked: beaten || state.multiverse.currentUniverseArtistUnlocked === true };
}

/**
 * What is left to do in the save's universe, read from the save without simulating a fight.
 * @param {any} state @param {Record<string, any> | null} [sketches]
 */
export function universeProgress(state, sketches = null) {
  const found = artistFromState(state);
  if (!found) return null;
  const { universeId, artist, level } = found;
  const { easy, beaten, unlocked } = artistStage(state, level);
  const kept = keptSkills(state, universeId, sketches).flatMap(skill => (skill.next ? [{ ...skill, next: skill.next }] : []));
  /** @type {any} */
  let cheapest = null;
  for (const skill of kept) {
    if (skill.next.maxed || skill.next.lock) continue;
    if (!cheapest || readAmount(skill.next.cost).compare(readAmount(cheapest.next.cost)) < 0) cheapest = skill;
  }
  return { typeCode: artist.typeCode, easy, beaten, unlocked, unlock: unlocked ? null : unlockPrice(state, artist),
    skills: kept.length ? { total: kept.length, maxed: kept.filter(skill => skill.next.maxed).length, cheapest } : null };
}

/**
 * Odds of the fight the player can start now, for every analysis, or null while the Artist is locked or already beaten.
 * The fights match the first ones of the full check in `planArtist`. A sample too close to the goal grows up to the size
 * of that check, so both give the same verdict. A fight without any win in the first `minTrials` stops there, because
 * those can be the slowest.
 * @param {{ state: any, baseStats: Record<string, any>, maxSeconds?: number, seed?: string, minTrials?: number }} options
 */
export function currentArtistOdds({ state, baseStats, maxSeconds = 600, seed = "artist", minTrials = HOPELESS_TRIALS }) {
  const found = artistFromState(state);
  if (!found) return null;
  const { easy, beaten, unlocked } = artistStage(state, found.level);
  if (!unlocked || beaten) return null;
  const sample = createMonteCarloAccumulator({
    enemy: found.enemy, player: baseStats, assumptions: freshFarmAssumptions(state), maxSeconds, seed });
  sample.advanceTo(minTrials);
  if (sample.finish().wins > 0) {
    for (let trials = QUICK_TRIALS; trials <= FULL_TRIALS; trials += QUICK_TRIALS) {
      const { lower, upper } = sample.advanceTo(trials);
      if (lower >= ARTIST_GOAL || upper < ARTIST_GOAL) break;
    }
  }
  const { winRate, winRateCi95, medianSeconds, medianCensored, avgSeconds, timeoutRate, timeoutSeconds, trials: fights } = sample.finish();
  return { ready: winRate >= ARTIST_GOAL, easy, winRate, winRateCi95, medianSeconds, medianCensored, avgSeconds, timeoutRate, timeoutSeconds, trials: fights };
}

/**
 * Chance to beat the Artist with the saved stats, and the smallest boost that reaches the goal. With `sketches` it also
 * ranks what on the current board cuts that boost the most.
 * @param {{ state: any, baseStats: Record<string, any>, sketches?: Record<string, any> | null, trials?: number, maxSeconds?: number, seed?: string }} options
 */
export function planArtist({ state, baseStats, sketches = null, trials = FULL_TRIALS, maxSeconds = 600, seed = "artist" }) {
  const found = artistFromState(state);
  if (!found) return { status: "unavailable" };
  const { universeId, artist, level, stats: artistStats, enemy } = found;
  const { easy, beaten, unlocked } = artistStage(state, level);
  const base = { universeId, typeCode: artist.typeCode, level, goal: ARTIST_GOAL, unlocked,
    keeps: keptSkills(state, universeId, sketches) };
  if (beaten && !easy) return { ...base, status: "defeated" };

  const assumptions = freshFarmAssumptions(state);
  const fight = { enemy, assumptions, maxSeconds, seed };
  const { winRate, winRateCi95, medianSeconds, medianCensored, timeoutRate, trials: fights } = runMonteCarlo({ ...fight, player: baseStats, trials });
  /** @param {string[]} stats */
  const boostFor = stats => {
    /** @param {number} factor */
    const reaches = factor => runMonteCarloWinRate({ ...fight, trials: SEARCH_TRIALS,
      player: { ...baseStats, ...Object.fromEntries(stats.map(name => [name, toNumber(baseStats[name]) * factor])) } }) >= ARTIST_GOAL;
    let low = 1;
    let high = 2;
    while (!reaches(high)) {
      if (high >= MAX_BOOST) return null;
      low = high;
      high = Math.min(MAX_BOOST, high * high);
    }
    for (let step = 0; step < SEARCH_STEPS; step += 1) {
      const middle = Math.sqrt(low * high);
      if (reaches(middle)) high = middle;
      else low = middle;
    }
    return high;
  };
  const boosts = winRate >= ARTIST_GOAL ? null : { attack: boostFor(["attack"]), maxHp: boostFor(["maxHp"]), both: boostFor(["attack", "maxHp"]) };
  const gains = boosts?.both && sketches
    ? rankArtistGains({ state, baseStats, sketches, assumptions, needed: boosts.both, goal: ARTIST_GOAL, fight }) : null;
  return { ...base, status: "ok", winRate, winRateCi95, medianSeconds, medianCensored, timeoutRate, trials: fights, maxSeconds,
    enemy: { maxHp: artistStats.maxHp, attack: artistStats.attack, attackSpeed: artistStats.attackSpeed },
    boosts, gains,
    ...(!base.unlocked && { unlock: unlockPrice(state, artist) }) };
}
