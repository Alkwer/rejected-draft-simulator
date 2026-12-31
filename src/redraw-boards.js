import {
  getGlossaryUnlocks, getSavedRarityChances, getSavedSketchChances, getSteamScrapChance,
  isRedrawRarityEnabled, normalizeList, PARAGON_IDS, PARAGONS, poissonBinomialAtLeast, RARITIES,
} from "./redraw-chances.js";
import { isFullSteamSave, toNumber } from "./save.js";

const PARAGON_UNLOCK_COUNTS = [35, 25, 25, 10];
// Extra discovery rolls on prestige in Steam build 26933131. Each tuple is
// [sketch, first redraw, glossary entries of this rarity, chance multiplier].
const DISCOVERY_ROLLS = [
  ["fountain_pen_duelist", 2, 0, 25], ["clockwork_heart", 3, 1, 20], ["rorschach_bat", 5, 2, 10],
  ["deep_diver", 6, 3, 4], ["canvas_flayer", 7, 4, 3], ["scorpion_mech", 8, 6, 3],
  ["plague_doctor", 9, 8, 3], ["cyber_skull", 10, 10, 2], ["sub_xero", 11, 0, 25],
  ["dumb_door", 13, 1, 15], ["miranara", 15, 2, 5], ["ink_son", 18, 3, 4],
  ["loopy", 21, 4, 3], ["bikachu", 24, 5, 3], ["eyezen", 27, 8, 3], ["kenpatchy", 30, 13, 3],
  ["wash_ink_ton", 40, 0, 7], ["marker_polo", 50, 1, 5], ["ed_ink_son", 60, 3, 3],
  ["art_istotle", 65, 5, 3], ["marie_blur_ie", 70, 7, 3], ["froyd", 75, 9, 3],
  ["show_pen", 80, 11, 2], ["franklyn", 90, 13, 2], ["vitruvian_man", 150, 1, 3],
];

export const LAST_DISCOVERY_REDRAW = Math.max(...DISCOVERY_ROLLS.map(([, first]) => first));

// An ordinary redraw rolls inclusion for each sketch. The previous board size
// is an observed count, not a cap on the next board.
export function createRedrawBoardSampler(sketches, state, {
  guaranteedIds = [], minimums = state.targetedRedrawMins,
} = {}) {
  const steam = isFullSteamSave(state);
  const saved = getSavedRarityChances(state);
  if (!["scrap", ...RARITIES].some((r) => state.rarityChances?.[r] != null || state.fundamentals?.[r + "Rarity"] != null)) return null;
  const chances = Object.fromEntries(RARITIES.map((r) => [r, saved[r] ?? 0]));
  const catalog = Object.values(sketches).filter(({ id, rarity }) =>
    !id.startsWith("training_dummy_") && (rarity === "scrap" || RARITIES.includes(rarity)));
  const regular = catalog.filter(({ id }) => !PARAGON_IDS.has(id));
  const rarityIds = RARITIES.map((rarity) => regular.filter((s) => s.rarity === rarity).map((s) => s.id));
  const savedGlossary = getGlossaryUnlocks(state);
  const glossary = savedGlossary ?? new Set();
  const unscrambled = new Set(normalizeList(state.unscrambledGlossaryItems));
  const retired = new Set(normalizeList(state.multiverse?.retiredSketchIds));
  const eligible = (s) => s && !s.id.startsWith("training_dummy_")
    && (s.rarity === "scrap" || RARITIES.includes(s.rarity))
    && !retired.has(s.id) && isRedrawRarityEnabled(state, s.rarity);
  const selections = state.guaranteedSketchSelections;
  const selectedIds = selections ? Object.values(selections).flatMap(normalizeList)
    : normalizeList(state.guaranteedSketchIds).filter((id) => state.sketchGuaranteeSources?.[id] !== "progression");
  const unlocked = (id) => !steam || !savedGlossary || glossary.has(id)
    || (unscrambled.has(id) && !PARAGON_IDS.has(id)
      && toNumber(state.fundamentals?.[`${sketches[id]?.rarity}UnscrambledGuarantee`]) > 0);
  const savedGuarantees = new Set(selectedIds.filter(unlocked));
  const declaredGuarantees = new Set([...selectedIds, ...guaranteedIds]);
  const guaranteed = new Set([...savedGuarantees, ...guaranteedIds].filter((id) => eligible(sketches[id])));
  const items = regular.map((s) => ({ id: s.id, rarity: s.rarity,
    weight: !steam && s.rarity === "masterpiece" && s.name?.includes("(*)") ? 0.001 : 1 }));
  const rolls = getSavedSketchChances({ sketches, state, rarityChances: chances, pool: { items } });
  const scrapRate = (steam ? getSteamScrapChance(state) : toNumber(state.rarityChances?.scrap, 100)) / 100;
  const inclusion = regular.filter(eligible).map(({ id, rarity }) => [id, rarity === "scrap" ? scrapRate : rolls.get(id)]);
  const catalogCounts = RARITIES.map((rarity) => catalog.filter((sketch) => sketch.rarity === rarity).length);
  const glossaryCounts = RARITIES.map((rarity) => catalog.filter((sketch) => sketch.rarity === rarity && glossary.has(sketch.id)).length);
  const counts = RARITIES.map((r, i) => state.glossaryRarityCounts?.[r] ?? glossaryCounts[i]);
  const baseChance = (rarity) => toNumber(state.fundamentals?.[rarity + "Rarity"],
    toNumber(state.rarityChances?.[rarity], 0));
  const nextDraw = toNumber(state.redrawCount) + 1;
  const discoveryRates = (rarityCounts) => new Map(steam ? DISCOVERY_ROLLS.flatMap(([id, first, required, factor]) => {
    const rarity = sketches[id]?.rarity;
    if (!rarity || glossary.has(id) || nextDraw < first || rarityCounts[RARITIES.indexOf(rarity)] < required) return [];
    return [[id, Math.max(0, Math.min(1, baseChance(rarity) * factor / 100))]];
  }) : []);
  const extraRolls = [...discoveryRates(counts)].filter(([id]) => eligible(sketches[id]));
  const getParagonRates = (rarityCounts) => PARAGONS.map((id, i) => {
    const rarity = RARITIES[i];
    if (!sketches[id]) return 0;
    const base = baseChance(rarity);
    // Prestige rolls the chain first, then filters its members by universe and retirement.
    if (declaredGuarantees.has(id) || base >= 100) return 1;
    if (rarityCounts[i] < PARAGON_UNLOCK_COUNTS[i] || i > 0 && !glossary.has(PARAGONS[i - 1])) return 0;
    return Math.max(0, Math.min(1, base / (100 * (1 + Math.max(0, catalogCounts[i] - rarityCounts[i]) * 0.1))));
  });
  const paragonRates = getParagonRates(counts);
  const banishGroups = RARITIES.flatMap((rarity, i) => {
    const ids = rarityIds[i];
    const slots = Math.max(0, Math.min(3, toNumber(state.fundamentals?.[rarity + "BanishSlots"])));
    const banned = normalizeList(state.banishedSketchSelections?.[rarity])
      .filter((id) => ids.includes(id) && !guaranteed.has(id) && (glossary.has(id) || unscrambled.has(id))).slice(0, slots);
    if (!banned.length) return [];
    const lastKnown = ids.findLastIndex((id) => glossary.has(id));
    return [{ banned, replacements: banned.map((id) =>
      ids.slice(0, Math.max(lastKnown, ids.indexOf(id)) + 1).filter((alt) => !banned.includes(alt) && eligible(sketches[alt]))) }];
  });
  const thresholds = Object.entries(minimums ?? {}).filter(([, value]) => toNumber(value) > 0);
  const paragonOutput = PARAGONS.map((id) => eligible(sketches[id]) && !guaranteed.has(id) ? id : null);
  const inclusionRates = new Map([...guaranteed].map((id) => [id, 1]));
  const possible = new Set(guaranteed);
  const certain = new Set(guaranteed);
  for (const [id, rate] of [...inclusion, ...extraRolls]) {
    if (rate > 0) possible.add(id);
    if (rate >= 1) certain.add(id);
    const previous = inclusionRates.get(id) ?? 0;
    inclusionRates.set(id, combineRolls(previous, rate));
  }
  let chainCertain = true;
  for (const [i, rate] of paragonRates.entries()) {
    if (rate <= 0) break;
    chainCertain &&= rate >= 1;
    if (!paragonOutput[i]) continue;
    possible.add(paragonOutput[i]);
    if (chainCertain) certain.add(paragonOutput[i]);
  }
  const initialPool = new Set(possible);
  for (const { banned, replacements } of banishGroups) {
    for (const [i, id] of banned.entries()) {
      certain.delete(id);
      if (possible.delete(id)) for (const alt of replacements[i]) possible.add(alt);
    }
  }
  const maxByRarity = {};
  for (const rarity of ["scrap", ...RARITIES]) {
    maxByRarity[rarity] = [...initialPool].filter((id) => sketches[id].rarity === rarity).length;
  }
  for (const { banned, replacements } of banishGroups) {
    const active = replacements.filter((_, index) => initialPool.has(banned[index]));
    maxByRarity[sketches[banned[0]].rarity] += maximumExtraReplacements(active, initialPool) - active.length;
  }
  return {
    canAppear: (id) => possible.has(id),
    alwaysDrawn: (id) => certain.has(id),
    savedGuarantees,
    maxByRarity,
    hasMinimums: thresholds.length > 0,
    meetsMinimums(board) {
      const byRarity = {};
      for (const id of board) byRarity[sketches[id].rarity] = (byRarity[sketches[id].rarity] ?? 0) + 1;
      return thresholds.every(([r, min]) => (byRarity[r] ?? 0) >= toNumber(min));
    },
    gameMinimumChance() {
      // Build 26933131 evaluates each rarity separately, before retirement and banish.
      const gameDiscoveryRates = discoveryRates(glossaryCounts);
      const gameParagonRates = getParagonRates(glossaryCounts);
      let combined = 1;
      let prefix = 1;
      for (const [index, rarity] of RARITIES.entries()) {
        prefix *= gameParagonRates[index];
        if (!isRedrawRarityEnabled(state, rarity) || !minimums?.[rarity]) continue;
        const ids = rarityIds[index];
        const required = minimums[rarity] - ids.filter((id) => declaredGuarantees.has(id)).length;
        const probabilities = ids.filter((id) => !declaredGuarantees.has(id))
          .map((id) => combineRolls(rolls.get(id), gameDiscoveryRates.get(id) ?? 0));
        combined *= (1 - prefix) * poissonBinomialAtLeast(probabilities, required)
          + prefix * poissonBinomialAtLeast(probabilities, required - 1);
      }
      if (!minimums?.scrap || scrapRate >= 1 || !isRedrawRarityEnabled(state, "scrap")) return combined;
      const scrap = catalog.filter(({ rarity }) => rarity === "scrap");
      const selected = scrap.filter(({ id }) => declaredGuarantees.has(id) && glossary.has(id)).length;
      return combined * poissonBinomialAtLeast(Array(scrap.length - selected).fill(scrapRate), minimums.scrap - selected);
    },
    exactMinimumChance() {
      if (thresholds.length === 0) return 1;
      if (!thresholds.every(([rarity, min]) => maxByRarity[rarity] >= min)) return 0;
      if (banishGroups.some(({ banned }) => banned.some((id) => initialPool.has(id)))) return null;
      const minimumChanceByRarity = new Map(thresholds.map(([rarity, min]) => {
        const rates = [...inclusionRates].filter(([id]) => sketches[id].rarity === rarity).map(([, rate]) => rate);
        return [rarity, [poissonBinomialAtLeast(rates, min), poissonBinomialAtLeast(rates, min - 1)]];
      }));
      let prefixChance = 1;
      let minimumChance = 0;
      for (let length = 0; length <= PARAGONS.length && prefixChance > 0; length++) {
        const next = paragonRates[length] ?? 0;
        let meets = 1;
        for (const [rarity, chances] of minimumChanceByRarity) {
          const index = RARITIES.indexOf(rarity);
          meets *= chances[index >= 0 && index < length && paragonOutput[index] ? 1 : 0];
        }
        minimumChance += prefixChance * (1 - next) * meets;
        prefixChance *= next;
      }
      return minimumChance;
    },
    sample(rng) {
      const board = new Set(guaranteed);
      for (const [id, rate] of inclusion) if (rng() < rate) board.add(id);
      for (const [id, rate] of extraRolls) if (rng() < rate) board.add(id);
      for (const [i, rate] of paragonRates.entries()) {
        if (rng() >= rate) break;
        if (paragonOutput[i]) board.add(paragonOutput[i]);
      }
      for (const { banned, replacements } of banishGroups) {
        for (const [i, id] of banned.entries()) {
          if (!board.delete(id)) continue;
          const choices = replacements[i].filter((alt) => !board.has(alt));
          if (choices.length) board.add(choices[Math.floor(rng() * choices.length)]);
        }
      }
      return [...board];
    },
  };
}

function combineRolls(base, extra) {
  return base + (1 - base) * Math.max(0, Math.min(1, extra));
}

// A banish can preserve an otherwise lost slot if it has a distinct replacement
// which would not already be attainable on the fullest board.
function maximumExtraReplacements(replacements, initialPool) {
  // Each list is a prefix of the same eligible sketches. Give the shortest
  // list first choice so that every counted slot has a distinct replacement.
  const used = new Set();
  for (const choices of [...replacements].sort((a, b) => a.length - b.length)) {
    const id = choices.find((candidate) => !initialPool.has(candidate) && !used.has(candidate));
    if (id !== undefined) used.add(id);
  }
  return used.size;
}
