import { STEAM_GENERATORS } from "./steam-economy-data.js";
import { isVerifiedSteamVersion } from "./steam-versions.js";

const CURRENCIES = ["Graphite", "Wax", "Charcoal", "Coffee", "Ink", "Marker", "Acrylic", "Spray", "Photon", "Gold Leaf"];
const FUNDAMENTAL_KEYS = ["graphite", "wax", "charcoal", "coffee", "ink", "marker", "acrylic", "spray", "photon", "goldLeaf"];
const MILESTONE_THRESHOLDS = ["1618", "16777216", "3.2e9", "1e15", "6.626e34", "1e80",
  "1e150", "1.79769e308", "1e616", "1e1024", "1e1618"];
const MILESTONE_PRODUCTION_EXPONENTS = [0, 0, 3, 6, 9, 15, 21, 27, 36, 45, 54, 66];
const GENERATORS_BY_CURRENCY = CURRENCIES.map(currency => STEAM_GENERATORS.filter(([, name]) => name === currency));
// Unlocked rarity victory boosts multiply a Concept's production by 1 + victories * rate.
// The victory counts persist across redraws.
const VICTORY_BOOSTS = Object.freeze({
  Wax: Object.freeze({ rarity: "rough", rate: 1e-5 }),
  Charcoal: Object.freeze({ rarity: "framed", rate: 3e-5 }),
  Coffee: Object.freeze({ rarity: "opus", rate: 5e-5 }),
  Ink: Object.freeze({ rarity: "masterpiece", rate: 1e-4 }),
});
export { VICTORY_BOOSTS as RARITY_VICTORY_BOOSTS };
const RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];
const SOFTCAP_FACTORS = { "mv-easy-1": 2, "mv-medium-1": 3, "mv-hard-1": 4, "mv-brutal-3": 5 };
const KNOWN_UNIVERSE = /^mv-(?:original|(?:easy|medium|hard)-[1-5]|brutal-[1-3])$/;
// The open game adds up production every 33 ms and charges a whole step at the softcap tier it started in.
const TICK_SECONDS = 0.033;
// A new milestone needs up to one step per Concept to reach Q.
const TICK_BATCH = 12;
const MAX_TICK_BATCHES = 100;
const LOG10_2 = Math.log10(2);
const DECIMAL_AMOUNT = /^\+?(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i;

export class InvalidProjection extends Error {}

export function isDecimalAmountText(value) {
  return typeof value === "string" && DECIMAL_AMOUNT.test(value.trim());
}

// Keep the same significant-digit representation as the Steam save. A Number
// alone would lose both higher synthesis milestones and late-game Q amounts.
export class Amount {
  constructor(mantissa, exponent = 0) {
    if (!Number.isFinite(mantissa) || mantissa < 0 || !Number.isSafeInteger(exponent)) {
      throw new InvalidProjection("invalid_decimal");
    }
    if (mantissa === 0) {
      this.m = 0;
      this.e = 0;
      return;
    }
    while (mantissa >= 10) {
      mantissa /= 10;
      exponent++;
    }
    while (mantissa < 1) {
      mantissa *= 10;
      exponent--;
    }
    if (!Number.isSafeInteger(exponent)) throw new InvalidProjection("invalid_decimal");
    this.m = mantissa;
    this.e = exponent;
  }

  static from(value) {
    if (value instanceof Amount) return value;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const mantissa = value.mantissa ?? value.m;
      const exponent = value.exponent ?? value.e;
      if ((typeof mantissa !== "number" && typeof mantissa !== "string") ||
          (typeof exponent !== "number" && (typeof exponent !== "string" || !/^[+-]?\d+$/.test(exponent.trim())))) {
        throw new InvalidProjection("invalid_decimal");
      }
      return Amount.from(mantissa).times(new Amount(1, Number(exponent)));
    }
    if (typeof value !== "number" && typeof value !== "string") throw new InvalidProjection("invalid_decimal");
    const match = String(value).trim().match(DECIMAL_AMOUNT);
    if (!match) throw new InvalidProjection("invalid_decimal");
    const [whole, fraction = ""] = match[1].split(".");
    const digits = whole + fraction;
    const first = digits.search(/[1-9]/);
    const scale = Number(match[2] ?? 0);
    if (!Number.isSafeInteger(scale)) throw new InvalidProjection("invalid_decimal");
    if (first < 0) return ZERO;
    const exponent = scale + (whole.length - first - 1);
    return new Amount(Number(`${digits[first]}.${digits.slice(first + 1, first + 17)}`), exponent);
  }

  static powerOfTwo(power) {
    const remainder = power % 1023;
    if (power === remainder) return Amount.from(2 ** remainder);
    const logarithm = (power - remainder) * LOG10_2;
    const exponent = Math.floor(logarithm);
    return new Amount(10 ** (logarithm - exponent), exponent).times(Amount.from(2 ** remainder));
  }

  compare(other) {
    if (!this.m || !other.m) return Math.sign(this.m - other.m);
    return Math.sign(this.e - other.e || this.m - other.m);
  }

  plus(other) {
    if (this.compare(other) < 0) return other.plus(this);
    if (!other.m || this.e - other.e > 16) return this;
    return new Amount(this.m + other.m * 10 ** (other.e - this.e), this.e);
  }

  minus(other) {
    if (this.compare(other) <= 0) return ZERO;
    if (!other.m || this.e - other.e > 16) return this;
    return new Amount(this.m - other.m * 10 ** (other.e - this.e), this.e);
  }

  times(other) {
    return new Amount(this.m * other.m, this.e + other.e);
  }

  div(other) {
    return new Amount(this.m / other.m, this.e - other.e);
  }

  asNumber() {
    return Number(this.toString());
  }

  toString() {
    return this.m === 0 ? "0" : `${this.m}e${this.e}`;
  }
}

const ZERO = new Amount(0);
const ONE = new Amount(1);
const TWO = new Amount(2);
export const MILESTONE_AMOUNTS = MILESTONE_THRESHOLDS.map((threshold) => Amount.from(threshold));
const MILESTONE_PRODUCTION = MILESTONE_PRODUCTION_EXPONENTS.map((exponent) => new Amount(1, exponent));
const SCALING_GENERATOR_RATE = new Amount(1, -4);

// Phase boundaries can change the order of floating-point operations. Ignore
// insignificant differences on the normalized mantissas when ranking runs.
export function comparePendingQuintessence(left, right, relativeTolerance = 0) {
  const a = Amount.from(left);
  const b = Amount.from(right);
  const order = a.compare(b);
  if (!relativeTolerance || !order || !a.m || !b.m || Math.abs(a.e - b.e) > 1) return order;
  const exponent = Math.max(a.e, b.e);
  const normalizedA = a.m * 10 ** (a.e - exponent);
  const normalizedB = b.m * 10 ** (b.e - exponent);
  return Math.abs(normalizedA - normalizedB) <= relativeTolerance * Math.max(normalizedA, normalizedB) ? 0 : order;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function scalar(value, fallback, lower = 0) {
  const number = value == null ? fallback : value;
  if ((typeof number !== "number" && typeof number !== "string") || String(number).trim() === "" ||
      !Number.isFinite(Number(number)) || Number(number) < lower) {
    throw new InvalidProjection("invalid_modifier");
  }
  return Number(number);
}

function count(value, fallback = 0) {
  const number = scalar(value, fallback);
  if (!Number.isSafeInteger(number)) throw new InvalidProjection("invalid_count");
  return number;
}

// Pinnacle multiplies Q production by (1 + (victory cap + 100) / 10000) for each sketch
// maxed in the current redraw.
export function pinnacleMultiplier(fundamentals, maxedSketches) {
  const cap = scalar(fundamentals?.maxVictories, 0);
  const pinnacle = scalar(fundamentals?.quintessencePinnacle, 0);
  return cap > 0 && pinnacle > 0 ? Math.max(1, (1 + (cap + 100) / 10000) ** maxedSketches) : 1;
}

export function rarityVictoryConceptMultiplier(fundamentals, currency, victories) {
  const boost = VICTORY_BOOSTS[currency];
  const key = FUNDAMENTAL_KEYS[CURRENCIES.indexOf(currency)];
  return boost && fundamentals?.[`${key}RarityVictoryConceptBoost`] > 0 ? 1 + victories * boost.rate : 1;
}

function amountOrZero(value) {
  return value == null ? ZERO : Amount.from(value);
}

function tierAt(pending, base) {
  if (pending.compare(base) < 0) return 0;
  const ratio = pending.div(base);
  let tier = 1 + Math.floor((Math.log10(ratio.m) + ratio.e) / LOG10_2);
  if (!Number.isSafeInteger(tier)) throw new InvalidProjection("unsupported_softcap_tier");
  // Resolve rounding around a doubled boundary using the amounts themselves.
  if (pending.compare(base.times(Amount.powerOfTwo(tier))) >= 0) tier++;
  if (pending.compare(base.times(Amount.powerOfTwo(tier - 1))) < 0) tier--;
  return tier;
}

function softcapPenalty(simulation) {
  const { tier, universe, effects } = simulation;
  const milestoneTierCount = Math.floor(tier / 10);
  const factor = SOFTCAP_FACTORS[universe] ?? 1;
  const reduction = Math.floor(scalar(effects.softcapMilestonePenaltyReduction, 0));
  // Steam evaluates these penalties as JS numbers before applying them to
  // decimal Q. An overflowing denominator really does stop production.
  const regular = (2 * factor) ** (tier - milestoneTierCount);
  if (!Number.isFinite(regular)) return ZERO;
  let milestones = 1;
  for (let index = 1; index <= milestoneTierCount; index++) {
    milestones *= Math.max(2, 10 * index - reduction) * factor;
    if (!Number.isFinite(milestones)) return ZERO;
  }
  return Amount.from(1 / (regular * milestones));
}

function qMultiplier(simulation) {
  const { effects, equipped, recycled, universe, fundamentals, galleryCounts } = simulation;
  const isEmpty = simulation.redrawVictories > 0 && RARITIES.every((rarity) => !galleryCounts[rarity]);
  const bonus = Math.max(1e-4, 1 + scalar(effects.quintessenceSquaredMultiplier, 0, -Infinity));
  const qBrush = Amount.from(bonus + scalar(recycled.qe, 0)).times(Amount.from(scalar(equipped.qe, 1) || 1));
  const doubles = scalar(effects.quintessenceFirstClearDoublings, 0);
  const originalBoost = universe === "mv-original" ? Math.max(1, scalar(effects.originalUniverseQuintessenceMultiplier, 1)) : 1;
  const galleryBoost = isEmpty ? 1 + scalar(effects.emptyGalleryQuintessenceMultiplier, 0) : 1;
  let multiplier = simulation.pinnacle.times(qBrush).times(Amount.from(2 ** doubles))
    .times(Amount.from(originalBoost)).times(Amount.from(galleryBoost))
    .times(Amount.from(1 + scalar(fundamentals.quintessenceGain, 0) / 100));
  if (universe === "mv-easy-4") {
    for (let index = 0; index < 100; index++) multiplier = multiplier.times(simulation.glossaryMultiplier);
  }
  return multiplier;
}

function synthesisRates(simulation) {
  const { milestones, effects, equipped, recycled, universe, fundamentals, victoryBoostCounts } = simulation;
  const time = scalar(fundamentals.timeAcceleration, 1) || 1;
  const modeMultiplier = simulation.gameMode === "easy" ? 10 : 1;
  return CURRENCIES.map((currency, index) => {
    const milestone = milestones[index];
    if (!milestone || (index > 0 && universe === "mv-easy-4")) return ZERO;
    let multiplier = MILESTONE_PRODUCTION[milestone].times(Amount.from(time)).times(Amount.from(modeMultiplier));
    if (index === 0) return multiplier.times(qMultiplier(simulation));

    const key = FUNDAMENTAL_KEYS[index];
    const rarityMultiplier = rarityVictoryConceptMultiplier(fundamentals, currency, victoryBoostCounts[currency]);
    const multiverseBoost = index === CURRENCIES.length - 1
      ? 1 : Math.max(1e-4, 1 + scalar(effects[`${key}ConceptProductionMultiplier`], 0, -Infinity));
    const collectibleKey = `concept:${currency}`;
    return multiplier
      .times(Amount.from(1 + scalar(fundamentals[`${key}ConceptBoost`], 0) / 100))
      .times(Amount.from(rarityMultiplier))
      .times(Amount.from(multiverseBoost + scalar(recycled[collectibleKey], 0)))
      .times(Amount.from(scalar(equipped[collectibleKey], 1) || 1));
  });
}

function generatorRates(simulation) {
  const { fundamentals, effects } = simulation;
  const globalMultiplier = Amount.from(scalar(fundamentals.generatorMultiplier, 1) || 1)
    .times(Amount.from(scalar(fundamentals.timeAcceleration, 1) || 1))
    .times(Amount.from(Math.max(1e-4, 1 + scalar(effects.generatorMultiplier, 0, -Infinity))));
  return CURRENCIES.map((currency, index) => {
    let baseRate = ZERO;
    for (const [flag, , flat] of GENERATORS_BY_CURRENCY[index]) {
      if (!simulation.generatorUnlocks[flag]) continue;
      baseRate = baseRate.plus(flat == null
        ? simulation.battleEarned[index].times(SCALING_GENERATOR_RATE)
        : Amount.from(flat));
    }
    return baseRate.times(globalMultiplier)
      .times(Amount.from(scalar(fundamentals[`${FUNDAMENTAL_KEYS[index]}GeneratorMultiplier`], 1)));
  });
}

// Steam autosynthesizes a level only with the Conceptual Bridge and below the
// best level reached before. Other levels wait for the player to buy them.
function isAutosynthesized(simulation, index) {
  return simulation.bridge && simulation.milestones[index] < simulation.bestMilestones[index];
}

function upgradeMilestone(simulation, index) {
  const level = simulation.milestones[index] + 1;
  const purchases = isAutosynthesized(simulation, index) ? simulation.automaticMilestones : simulation.manualMilestones;
  purchases.push({ currency: CURRENCIES[index], level, seconds: simulation.elapsed });
  simulation.bestMilestones[index] = Math.max(simulation.bestMilestones[index], level);
  if (simulation.milestones[index]++ === 0) simulation.concepts[index] = simulation.concepts[index].plus(ONE);
}

function nextMilestoneAmount(simulation, index) {
  if (simulation.milestonePolicy === "fixed" || (index > 0 && simulation.universe === "mv-easy-4") ||
      (simulation.milestonePolicy === "bridge" && (!simulation.bridge ||
        simulation.milestones[index] >= simulation.bestMilestones[index]))) return null;
  return MILESTONE_AMOUNTS[simulation.milestones[index]];
}

function synthesizeAvailableMilestones(simulation) {
  for (let index = 0; index < CURRENCIES.length; index++) {
    let required = nextMilestoneAmount(simulation, index);
    while (required && simulation.totalEarned[index].compare(required) >= 0) {
      upgradeMilestone(simulation, index);
      required = nextMilestoneAmount(simulation, index);
    }
  }
}

/**
 * Concept milestone levels a redraw keeps, as in Steam v0.9782. Graphite always stays. Wax and
 * Charcoal stay with their multiverse perk, Coffee in the universe that preserves it, and one
 * chosen Concept with Concept Spark. A kept Concept restarts with a count of 1.
 * @param {Record<string, any>} state
 * @returns {Record<string, number>}
 */
export function conceptMilestonesAfterRedraw(state) {
  const { currentUniverseId, firstClearPerkIds, conceptSparkCurrency } = state.multiverse ?? {};
  const perks = Array.isArray(firstClearPerkIds) ? firstClearPerkIds : [];
  const kept = new Set(["Graphite"]);
  // The Graphite-only universe has no other Concepts to keep.
  if (currentUniverseId !== "mv-easy-4") {
    if (perks.includes("preserve-wax-charcoal-milestones")) kept.add("Wax").add("Charcoal");
    if (currentUniverseId === "mv-easy-3") kept.add("Coffee");
    if (perks.includes("concept-spark") && conceptSparkCurrency) kept.add(conceptSparkCurrency);
  }
  return Object.fromEntries(CURRENCIES.map((currency) =>
    [currency, kept.has(currency) ? count(state.conceptMilestones?.[currency]) : 0]));
}

function getMilestones(milestones) {
  return CURRENCIES.map((currency) => {
    const level = count(milestones?.[currency]);
    if (level > MILESTONE_THRESHOLDS.length) throw new InvalidProjection("unsupported_synthesis_milestone");
    return level;
  });
}

// Steam v0.9782 replaces a missing or zero Temporal Skip setting with these values.
export const TIME_SKIP_DEFAULTS = Object.freeze({ durationMinutes: 30, chargeHours: 6, cap: 4 });

// Steam refills fractional charges in real time up to the cap and never trims a
// stored count above it.
export function refillTimeSkipCharges(charges, seconds, { rechargeSeconds, cap }) {
  if (charges >= cap) return charges;
  return Math.min(cap, charges + Math.max(0, seconds) / rechargeSeconds);
}

// Steam stores fractional Temporal Skip charges. They refill in real time up to
// the cap; each whole charge grants the configured minutes of offline gains.
function getTimeSkips(state, enabled) {
  if (!enabled || !(scalar(state.fundamentals.timeSkipsUnlocked, 0) > 0)) return null;
  return { charges: scalar(state.timeSkipCharges, 0), used: 0, seconds: 0, held: enabled === "hold" };
}

function timeSkipSettings(simulation) {
  const { fundamentals } = simulation;
  return {
    duration: (scalar(fundamentals.timeSkipDurationMinutes, 0) || TIME_SKIP_DEFAULTS.durationMinutes) * 60,
    recharge: (scalar(fundamentals.timeSkipChargeHours, 0) || TIME_SKIP_DEFAULTS.chargeHours) * 3600,
    cap: scalar(fundamentals.maxTimeSkips, 0) || TIME_SKIP_DEFAULTS.cap,
  };
}

function getProjectionState(state, milestonePolicy, timeSkips) {
  if (!isRecord(state) || !isRecord(state.concepts) || !isRecord(state.conceptMilestones) ||
      !isRecord(state.fundamentals) || state.redrawCount == null || state.pendingQuintessence == null) {
    throw new InvalidProjection("missing_synthesis_state");
  }
  if (state.saveProfile && state.saveProfile !== "steam") throw new InvalidProjection("unsupported_steam_build");
  if (!state.lastOpenedGameVersion) throw new InvalidProjection("unknown_steam_build");
  const version = String(state.lastOpenedGameVersion).replace(/^v/i, "").replace(/\.0$/, "");
  if (!isVerifiedSteamVersion(version)) throw new InvalidProjection("unsupported_steam_build");
  const universe = state.multiverse?.currentUniverseId ?? "mv-original";
  if (!KNOWN_UNIVERSE.test(universe)) throw new InvalidProjection("unsupported_steam_universe");
  const gameMode = state.gameMode ?? "standard";
  if (!["standard", "easy", "speedrun", "madman"].includes(gameMode)) {
    throw new InvalidProjection("unsupported_steam_mode");
  }
  const effects = state.multiverse?.resolvedEffects ?? {};
  const pending = Amount.from(state.pendingQuintessence);
  const base = count(state.redrawCount) === 0
    ? Amount.from(1000).plus(Amount.from(scalar(effects.firstSoftcapAndRedrawQuintessenceBonus, 0)))
    : Amount.from(state.totalQuintessenceGained);
  if (!base.m) throw new InvalidProjection("invalid_softcap_base");
  const tier = tierAt(pending, base);
  return {
    universe, gameMode, effects, milestonePolicy, pending, base, tier, gameVersion: "v" + version,
    equipped: state.multiverse?.collectibles?.equippedEffects ?? {},
    recycled: state.multiverse?.collectibles?.recycled ?? {},
    bridge: state.conceptualBridgeUnlocked === true,
    runTime: scalar(state.activeTime, 0) + scalar(state.offlineTime, 0),
    qTimeCap: universe === "mv-brutal-1" ? 3600 : Infinity,
    milestones: getMilestones(state.conceptMilestones),
    bestMilestones: getMilestones(state.maxReachedConceptMilestones),
    concepts: CURRENCIES.map((currency) => amountOrZero(state.concepts[currency])),
    totalEarned: CURRENCIES.map((currency) => amountOrZero(state.totalEarnedCurrencies?.[currency])),
    battleEarned: CURRENCIES.map((currency) => amountOrZero(state.totalBattleEarnedCurrencies?.[currency])),
    generatorUnlocks: Object.fromEntries(STEAM_GENERATORS.map(([flag]) => [flag, state[flag] === true])),
    victoryBoostCounts: Object.fromEntries(Object.keys(VICTORY_BOOSTS)
      .map((currency) => [currency, count(state.conceptVictoryBoostCounts?.[currency])])),
    redrawVictories: count(state.redrawVictories),
    maxedSketches: count(state.maxedSketchesThisRedraw),
    galleryCounts: { ...state.availableSketchCountsByRarity },
    // A closed game solves the whole stretch at once instead of ticking.
    ticks: milestonePolicy !== "fixed",
    pinnacle: Amount.from(state.quintessencePinnacleMultiplier ?? 1),
    glossaryMultiplier: Amount.from(state.glossaryMultiplier ?? 1),
    fundamentals: { ...state.fundamentals },
    elapsed: 0,
    hit: null,
    manualMilestones: [],
    automaticMilestones: [],
    timeSkips: getTimeSkips(state, timeSkips),
  };
}

function applyPhase(simulation, phase) {
  const { victoryRarity, victories, maxedSketches, currencyGains, generatorUnlocks, fundamentals } = phase;
  const creditedVictories = count(victories);
  for (let index = 0; index < CURRENCIES.length; index++) {
    const currency = CURRENCIES[index];
    const reward = amountOrZero(currencyGains?.[currency]);
    simulation.totalEarned[index] = simulation.totalEarned[index].plus(reward);
    simulation.battleEarned[index] = simulation.battleEarned[index].plus(reward);
    const boost = VICTORY_BOOSTS[currency];
    if (boost && boost.rarity === victoryRarity &&
        simulation.fundamentals[`${FUNDAMENTAL_KEYS[index]}RarityVictoryConceptBoost`] > 0) {
      simulation.victoryBoostCounts[currency] += creditedVictories;
    }
    if (phase.conceptVictoryBoostCounts?.[currency] != null && boost) {
      simulation.victoryBoostCounts[currency] = count(phase.conceptVictoryBoostCounts[currency]);
    }
    const suppliedMilestone = phase.conceptMilestones?.[currency];
    if (suppliedMilestone != null) {
      const level = count(suppliedMilestone);
      if (level > MILESTONE_THRESHOLDS.length || level < simulation.milestones[index]) {
        throw new InvalidProjection("invalid_milestone_transition");
      }
      while (simulation.milestones[index] < level) upgradeMilestone(simulation, index);
    }
  }
  simulation.redrawVictories += creditedVictories;
  simulation.fundamentals = { ...simulation.fundamentals, ...fundamentals };
  Object.assign(simulation.generatorUnlocks, generatorUnlocks);
  const addedMaxed = count(maxedSketches);
  simulation.maxedSketches += addedMaxed;
  if (addedMaxed || fundamentals?.maxVictories != null || fundamentals?.quintessencePinnacle != null) {
    simulation.pinnacle = Amount.from(pinnacleMultiplier(simulation.fundamentals, simulation.maxedSketches));
  }
  if (phase.glossaryMultiplier != null) simulation.glossaryMultiplier = Amount.from(phase.glossaryMultiplier);
  if (RARITIES.includes(victoryRarity) && addedMaxed) {
    simulation.galleryCounts[victoryRarity] = Math.max(0, (simulation.galleryCounts[victoryRarity] ?? 0) - addedMaxed);
  }
  Object.assign(simulation.galleryCounts, phase.availableSketchCountsByRarity);
  if (phase.equippedBrushEffects) simulation.equipped = phase.equippedBrushEffects;
  synthesizeAvailableMilestones(simulation);
}

function integratedPolynomial(coefficients, seconds) {
  const duration = Amount.from(seconds);
  return coefficients.reduceRight((value, coefficient) => value.times(duration).plus(coefficient), ZERO);
}

function synthesisPolynomials(concepts, rates) {
  const coefficients = concepts.map((amount) => [amount]);
  for (let index = CURRENCIES.length - 1; index > 0; index--) {
    if (!rates[index].m) continue;
    coefficients[index].forEach((coefficient, power) => {
      coefficients[index - 1][power + 1] = coefficient.times(rates[index]).div(Amount.from(power + 1));
    });
  }
  const pending = [ZERO, ...coefficients[0]
    .map((coefficient, power) => coefficient.times(rates[0]).div(Amount.from(power + 1)))];
  return { concepts: coefficients, pending };
}

function solveArrival(coefficients, target, duration) {
  let low = 0;
  let high = duration;
  for (let step = 0; step < 60; step++) {
    const middle = (low + high) / 2;
    if (middle === low || middle === high) break;
    if (integratedPolynomial(coefficients, middle).compare(target) >= 0) high = middle;
    else low = middle;
  }
  return high;
}

// After a jump in production, such as a new milestone, one step of the open game can pass many tiers at the old
// penalty. Follow its steps until production settles and return the raw Q they used up.
function growByTicks(simulation, coefficients, rates, duration) {
  const { base } = simulation;
  let counts = simulation.concepts, time = 0, raw = ZERO;
  for (let batch = 0; batch < MAX_TICK_BATCHES && time < duration; batch++) {
    // Steps that enter just the next tier barely differ from the exact solution.
    const ahead = integratedPolynomial(coefficients, Math.min(duration, time + TICK_BATCH * TICK_SECONDS)).minus(raw);
    if (simulation.pending.plus(ahead.times(softcapPenalty(simulation))).compare(base.times(Amount.powerOfTwo(simulation.tier + 1))) < 0) break;
    for (let tick = 0; tick < TICK_BATCH && time < duration; tick++) {
      const step = Math.min(TICK_SECONDS, duration - time), seconds = Amount.from(step);
      const before = simulation.pending;
      const gain = counts[0].times(rates[0]).times(seconds).times(softcapPenalty(simulation));
      const arrival = (/** @type {Amount} */ amount) => simulation.elapsed + time + step * amount.minus(before).div(gain).asNumber();
      const target = base.times(Amount.powerOfTwo(simulation.tier));
      simulation.pending = before.plus(gain);
      if (simulation.pendingGoal && simulation.goalArrival == null && simulation.pending.compare(simulation.pendingGoal) >= 0) {
        simulation.goalArrival = arrival(simulation.pendingGoal);
      }
      if (simulation.pending.compare(target) >= 0) {
        simulation.hit ??= arrival(target);
        simulation.tier = tierAt(simulation.pending, base);
      }
      const made = counts.map((count, index) => count.times(rates[index]).times(seconds));
      counts = counts.map((count, index) => (index + 1 < counts.length ? count.plus(made[index + 1]) : count));
      time += step;
    }
    raw = integratedPolynomial(coefficients, time);
  }
  return raw;
}

// An instant interval is a Temporal Skip: its gains arrive when the skip is used.
function growPending(simulation, coefficients, rates, duration, instant = false) {
  const qSeconds = Math.min(duration, Math.max(0, simulation.qTimeCap - simulation.runTime - simulation.elapsed));
  const arrival = (raw) => simulation.elapsed + (instant ? 0 : solveArrival(coefficients, raw, qSeconds));
  let rawRemaining = integratedPolynomial(coefficients, qSeconds);
  let rawSpent = ZERO;
  if (simulation.ticks && !instant) {
    rawSpent = growByTicks(simulation, coefficients, rates, qSeconds);
    rawRemaining = rawRemaining.minus(rawSpent);
  }
  let target = simulation.base.times(Amount.powerOfTwo(simulation.tier));
  while (rawRemaining.m) {
    const penalty = softcapPenalty(simulation);
    if (!penalty.m) return;
    const rawToTarget = target.minus(simulation.pending).div(penalty);
    if (simulation.pendingGoal && simulation.goalArrival == null && simulation.pendingGoal.compare(target) <= 0) {
      const rawToGoal = simulation.pendingGoal.minus(simulation.pending).div(penalty);
      if (rawRemaining.compare(rawToGoal) >= 0) simulation.goalArrival = arrival(rawSpent.plus(rawToGoal));
    }
    if (rawRemaining.compare(rawToTarget) < 0) {
      simulation.pending = simulation.pending.plus(rawRemaining.times(penalty));
      return;
    }
    rawRemaining = rawRemaining.minus(rawToTarget);
    rawSpent = rawSpent.plus(rawToTarget);
    if (simulation.hit == null) simulation.hit = arrival(rawSpent);
    simulation.pending = target;
    simulation.tier++;
    target = target.times(TWO);
  }
}

function produce(simulation, generators, interval, instant = false) {
  const rates = synthesisRates(simulation);
  const polynomials = synthesisPolynomials(simulation.concepts, rates);
  growPending(simulation, polynomials.pending, rates, interval, instant);
  simulation.concepts = polynomials.concepts.map((coefficients) => integratedPolynomial(coefficients, interval));
  simulation.totalEarned = simulation.totalEarned.map((amount, index) =>
    amount.plus(generators[index].times(Amount.from(interval))));
}

// Use each whole charge at once unless the forecast holds them. At constant rates an
// earlier skip loses nothing and keeps the charges below the refill cap. Holding pays
// only when fights or milestones raise production first.
// Steam keeps milestone levels fixed during the skip and checks them after it.
function useTimeSkips(simulation) {
  const skips = simulation.timeSkips;
  while (skips && !skips.held && skips.charges >= 1) {
    const { duration } = timeSkipSettings(simulation);
    skips.charges -= 1;
    skips.used++;
    skips.seconds += duration;
    produce(simulation, generatorRates(simulation), duration, true);
    synthesizeAvailableMilestones(simulation);
  }
}

function releaseTimeSkips(simulation) {
  if (!simulation.timeSkips?.held) return;
  simulation.timeSkips.held = false;
  useTimeSkips(simulation);
}

// `observe` sees each stretch of constant rates before it runs.
function advance(simulation, duration, observe = null) {
  const end = simulation.elapsed + duration;
  while (simulation.elapsed < end) {
    const generators = generatorRates(simulation);
    let interval = end - simulation.elapsed;
    const arrivals = [];
    for (let index = 0; index < CURRENCIES.length; index++) {
      const required = nextMilestoneAmount(simulation, index);
      if (!required || !generators[index].m) continue;
      const seconds = required.minus(simulation.totalEarned[index]).div(generators[index]).asNumber();
      if (seconds > interval) continue;
      if (seconds < interval) arrivals.length = 0;
      interval = seconds;
      arrivals.push({ index, required });
    }
    const skips = simulation.timeSkips;
    const { recharge, cap } = skips ? timeSkipSettings(simulation) : {};
    const refills = skips && skips.charges < cap;
    const charged = refills && !skips.held && Math.min(1, cap) - skips.charges <= interval / recharge;
    if (charged) {
      const seconds = (Math.min(1, cap) - skips.charges) * recharge;
      if (seconds < interval) arrivals.length = 0;
      interval = Math.min(interval, seconds);
    }
    observe?.(interval);
    produce(simulation, generators, interval);
    simulation.elapsed = Math.min(end, simulation.elapsed + interval);
    if (refills) skips.charges = charged ? Math.min(1, cap) : Math.min(cap, skips.charges + interval / recharge);
    // Set event thresholds directly to avoid rounding a crossing below its milestone.
    for (const { index, required } of arrivals) {
      if (simulation.totalEarned[index].compare(required) < 0) simulation.totalEarned[index] = required;
    }
    synthesizeAvailableMilestones(simulation);
    useTimeSkips(simulation);
  }
}

// Report what the horizon leaves out of the forecast: levels already earned
// but held back by the policy, and the first level generators reach afterwards.
function milestoneOutlook(simulation) {
  const generators = generatorRates(simulation);
  const unboughtMilestones = [];
  let nextMilestone = null;
  for (let index = 0; index < CURRENCIES.length; index++) {
    if (index > 0 && simulation.universe === "mv-easy-4") continue;
    const level = simulation.milestones[index];
    const required = MILESTONE_AMOUNTS[level];
    if (!required) continue;
    const currency = CURRENCIES[index];
    if (simulation.totalEarned[index].compare(required) >= 0) {
      unboughtMilestones.push({ currency, level: level + 1 });
      continue;
    }
    if (!generators[index].m) continue;
    const seconds = simulation.elapsed + required.minus(simulation.totalEarned[index]).div(generators[index]).asNumber();
    if (Number.isFinite(seconds) && (!nextMilestone || seconds < nextMilestone.seconds)) {
      nextMilestone = { currency, level: level + 1, seconds, automatic: isAutosynthesized(simulation, index) };
    }
  }
  return { manualMilestones: simulation.manualMilestones, unboughtMilestones, nextMilestone };
}

function pendingRate(simulation) {
  if (simulation.runTime + simulation.elapsed >= simulation.qTimeCap) return ZERO;
  return simulation.concepts[0].times(synthesisRates(simulation)[0]).times(softcapPenalty(simulation));
}

/**
 * Forecast pending Q with the continuous synthesis model used by the Steam
 * game for its offline gain and time-to-goal estimates. Phase effects are
 * applied at the end of each phase. The comparison target is the next tier
 * in the starting save and the horizon covers preparation and waiting.
 * The "affordable" milestone policy buys every reachable level at once and
 * lists the purchases Steam leaves to the player in manualMilestones; "bridge"
 * applies only the levels Steam autosynthesizes and lists them in automaticMilestones; "fixed"
 * buys none, like a closed game. With timeSkips, the forecast
 * uses every unlocked Temporal Skip charge as soon as it is whole. "hold" keeps them until
 * the last phase that fits ends, or until the horizon without phases.
 * @param {Record<string, any>} state
 * @param {{ phases?: Record<string, any>[], horizonSeconds?: number, maxWaitSeconds?: number,
 *   milestonePolicy?: "affordable" | "bridge" | "fixed", pendingGoal?: any, timeSkips?: boolean | "hold" }} [options]
 * @returns {Record<string, any>}
 */
export function estimateSteamQuintessence(state, {
  phases = [], horizonSeconds, maxWaitSeconds = 1800, milestonePolicy = "affordable", pendingGoal, timeSkips = false,
} = {}) {
  try {
    const horizon = scalar(horizonSeconds ?? maxWaitSeconds, 1800);
    if (!["affordable", "bridge", "fixed"].includes(milestonePolicy) || !Array.isArray(phases) ||
        phases.some((phase) => !isRecord(phase) || phase.seconds == null) || ![true, false, "hold"].includes(timeSkips)) {
      throw new InvalidProjection("invalid_projection_options");
    }
    const durations = phases.map((phase) => scalar(phase.seconds, 0));
    const preparationSeconds = durations.reduce((total, seconds) => total + seconds, 0);
    if (!Number.isFinite(preparationSeconds)) throw new InvalidProjection("invalid_projection_options");
    const simulation = getProjectionState(state, milestonePolicy, timeSkips);
    const holdsTimeSkips = simulation.timeSkips?.held === true;
    const startPending = simulation.pending;
    if (pendingGoal != null) {
      simulation.pendingGoal = Amount.from(pendingGoal);
      if (startPending.compare(simulation.pendingGoal) >= 0) simulation.goalArrival = 0;
    }
    const currentTier = simulation.tier;
    const threshold = simulation.base.times(Amount.powerOfTwo(currentTier));
    const quintessencePerSecond = pendingRate(simulation).toString();
    synthesizeAvailableMilestones(simulation);
    useTimeSkips(simulation);

    for (let index = 0; index < phases.length; index++) {
      const duration = durations[index];
      const remaining = Math.max(0, horizon - simulation.elapsed);
      advance(simulation, Math.min(duration, remaining));
      if (duration > remaining) break;
      applyPhase(simulation, phases[index]);
    }
    const preparationComplete = preparationSeconds <= horizon;
    if (phases.length && preparationComplete) releaseTimeSkips(simulation);
    const pendingAfterPreparation = preparationComplete ? simulation.pending.toString() : null;
    advance(simulation, Math.max(0, horizon - simulation.elapsed));
    releaseTimeSkips(simulation);
    const reached = simulation.hit != null;
    const reason = reached ? "softcap_within_horizon"
      : simulation.runTime + simulation.elapsed >= simulation.qTimeCap ? "quintessence_time_cap"
      : simulation.pending.compare(startPending) === 0 ? "no_quintessence_gained_in_horizon"
      : "softcap_beyond_horizon";
    return {
      status: reached ? "reached" : "not_reached",
      reason,
      gameVersion: simulation.gameVersion,
      payoutConstrained: ["speedrun", "madman"].includes(simulation.gameMode) || ["mv-easy-5", "mv-brutal-3"].includes(simulation.universe),
      milestonePolicy,
      horizonSeconds: horizon,
      ...(pendingGoal != null && { secondsToPendingGoal: simulation.goalArrival ?? null }),
      currentTier,
      nextTier: currentTier + 1,
      threshold: threshold.toString(),
      pendingQuintessence: startPending.toString(),
      quintessencePerSecond,
      preparationSeconds,
      preparationComplete,
      pendingAfterPreparation,
      reachedDuringPreparation: reached && preparationSeconds > 0 && simulation.hit <= preparationSeconds,
      waitSeconds: reached && preparationComplete ? Math.max(0, simulation.hit - preparationSeconds) : null,
      secondsToSoftcap: simulation.hit,
      projectedPendingQuintessence: simulation.pending.toString(),
      projectedQuintessencePerSecond: pendingRate(simulation).toString(),
      projectedTier: simulation.tier,
      projectedConceptMilestones: Object.fromEntries(CURRENCIES.map((currency, index) => [currency, simulation.milestones[index]])),
      ...milestoneOutlook(simulation),
      ...(milestonePolicy === "bridge" && { automaticMilestones: simulation.automaticMilestones }),
      ...(simulation.timeSkips && { timeSkipsUsed: simulation.timeSkips.used, timeSkipSeconds: simulation.timeSkips.seconds,
        ...(holdsTimeSkips && { timeSkipsHeld: true }) }),
    };
  } catch (error) {
    if (!(error instanceof InvalidProjection)) throw error;
    return { status: "unsupported", reason: error.message };
  }
}

/**
 * Amounts after synthesizing for `seconds`, using every whole Temporal Skip charge first when `timeSkips` is on.
 * This is the forecast's own production without its summary, so that it can be compared with the game's.
 * @param {Record<string, any>} state
 * `closed` solves the stretch as a closed game does.
 * @param {{ seconds?: number, timeSkips?: boolean, milestonePolicy?: "affordable" | "bridge" | "fixed", closed?: boolean }} [options]
 * @returns {{ pending: string, concepts: Record<string, string>, earned: Record<string, string>, milestones: Record<string, number> }}
 */
export function projectSynthesis(state, { seconds = 0, timeSkips = false, milestonePolicy = "bridge", closed = false } = {}) {
  const simulation = getProjectionState(state, milestonePolicy, timeSkips);
  simulation.ticks = !closed;
  synthesizeAvailableMilestones(simulation);
  useTimeSkips(simulation);
  advance(simulation, scalar(seconds, 0));
  const named = (/** @type {any[]} */ values) => Object.fromEntries(CURRENCIES.map((currency, index) => [currency, values[index]]));
  return { pending: simulation.pending.toString(), concepts: named(simulation.concepts.map(String)),
    earned: named(simulation.totalEarned.map(String)), milestones: named(simulation.milestones) };
}

/**
 * Synthesis without any equipped Brush. Each step lists its stretches of constant rates, which end when a
 * milestone arrives on its own or Q stops at its time cap. Brushes multiply these rates and never move a
 * milestone, so one timeline serves every Brush schedule. Amounts are natural logarithms.
 * `rates[i]` turns Concept i into Concept i - 1, and Graphite Concepts (i = 0) into Q. `unlocked` lists the
 * Concepts that start with a count of 1 at this stretch.
 * @param {Record<string, any>} state
 * @param {number[]} durations Seconds of each step.
 * @returns {{ concepts: number[], steps: { seconds: number, rates: number[], unlocked: number[] }[][] } | null}
 */
export function synthesisTimeline(state, durations) {
  try {
    const simulation = getProjectionState(state, "bridge", false);
    simulation.equipped = {};
    synthesizeAvailableMilestones(simulation);
    const ln = (/** @type {Amount} */ amount) => (amount.m > 0 ? Math.log(amount.m) + amount.e * Math.LN10 : -Infinity);
    const concepts = simulation.concepts.map(ln);
    let levels = [...simulation.milestones];
    const steps = durations.map((duration) => {
      /** @type {{ seconds: number, rates: number[], unlocked: number[] }[]} */
      const stretches = [];
      const observe = (/** @type {number} */ seconds) => {
        if (!(seconds > 0)) return;
        const rates = synthesisRates(simulation).map(ln);
        if (simulation.runTime + simulation.elapsed >= simulation.qTimeCap) rates[0] = -Infinity;
        const unlocked = simulation.milestones.flatMap((level, index) => (level > 0 && levels[index] === 0 ? [index] : []));
        levels = [...simulation.milestones];
        stretches.push({ seconds, rates, unlocked });
      };
      const untilCap = simulation.qTimeCap - simulation.runTime - simulation.elapsed;
      const first = untilCap > 0 && untilCap < duration ? untilCap : duration;
      advance(simulation, first, observe);
      if (first < duration) advance(simulation, duration - first, observe);
      return stretches;
    });
    return { concepts, steps };
  } catch (error) {
    if (!(error instanceof InvalidProjection)) throw error;
    return null;
  }
}

// Combine completed forecasts after each path has applied its own milestone
// unlocks and softcaps. Weight the normalized amounts before converting to text.
export function averageSteamQuintessence(paths) {
  const first = paths[0].result;
  if (paths.length === 1 || paths.every(({ result }) => result === first)) return first;
  const unsupported = paths.find(({ result }) => result.status === "unsupported");
  if (unsupported) return unsupported.result;
  const totalWeight = paths.reduce((sum, { weight }) => sum + weight, 0);
  const reached = paths.filter(({ result }) => result.secondsToSoftcap != null);
  const reachedWeight = reached.reduce((sum, { weight }) => sum + weight, 0);
  const meanAmount = key => {
    if (paths.every(({ result }) => result[key] === first[key])) return first[key];
    if (paths.some(({ result }) => result[key] == null)) return null;
    return paths.reduce((sum, { weight, result }) => sum.plus(Amount.from(result[key]).times(Amount.from(weight))), ZERO)
      .div(Amount.from(totalWeight)).toString();
  };
  const meanNumber = (key, entries, weightTotal) => entries.length && entries.every(({ result }) => result[key] != null)
    ? entries.reduce((sum, { weight, result }) => sum + result[key] * (weight / weightTotal), 0) : null;
  // List a milestone the forecast buys or leaves unbought on any path, at the
  // weighted mean time of the paths that reach it. Report the next level only
  // when every path agrees on it.
  const sameLevel = (milestone) => (other) => other.currency === milestone.currency && other.level === milestone.level;
  const mergeMilestones = (list) => {
    const merged = [];
    for (const { result } of paths) {
      for (const milestone of list(result)) if (!merged.some(sameLevel(milestone))) merged.push(milestone);
    }
    return merged.map(milestone => {
      if (milestone.seconds == null) return milestone;
      const reached = paths.filter(({ result }) => list(result).some(sameLevel(milestone)));
      const weight = reached.reduce((sum, path) => sum + path.weight, 0);
      return { ...milestone, seconds: reached.reduce((sum, path) =>
        sum + list(path.result).find(sameLevel(milestone)).seconds * (path.weight / weight), 0) };
    });
  };
  const nextLevel = result => result.nextMilestone ? [result.nextMilestone] : [];
  const [nextMilestone = null] = paths.every(({ result }) => first.nextMilestone && nextLevel(result).some(sameLevel(first.nextMilestone)))
    ? mergeMilestones(nextLevel) : [];
  const manualMilestones = mergeMilestones(result => result.manualMilestones ?? []);
  const unboughtMilestones = mergeMilestones(result => result.unboughtMilestones ?? []);
  const projectedConceptMilestones = Object.fromEntries(CURRENCIES.map(currency => {
    const level = first.projectedConceptMilestones[currency];
    return [currency, paths.every(({ result }) => result.projectedConceptMilestones[currency] === level) ? level : null];
  }));
  const reason = reachedWeight ? "softcap_within_horizon"
    : paths.every(({ result }) => result.reason === first.reason) ? first.reason : "softcap_beyond_horizon";
  return {
    ...first,
    status: reachedWeight ? "reached" : "not_reached",
    reason,
    preparationSeconds: meanNumber("preparationSeconds", paths, totalWeight),
    preparationComplete: paths.every(({ result }) => result.preparationComplete),
    pendingAfterPreparation: meanAmount("pendingAfterPreparation"),
    reachedDuringPreparation: paths.every(({ result }) => result.reachedDuringPreparation),
    waitSeconds: meanNumber("waitSeconds", reached, reachedWeight),
    secondsToSoftcap: meanNumber("secondsToSoftcap", reached, reachedWeight),
    ...(reachedWeight && reachedWeight < totalWeight && { softcapProbability: reachedWeight / totalWeight }),
    projectedPendingQuintessence: meanAmount("projectedPendingQuintessence"),
    projectedQuintessencePerSecond: meanAmount("projectedQuintessencePerSecond"),
    projectedTier: paths.every(({ result }) => result.projectedTier === first.projectedTier) ? first.projectedTier : null,
    projectedConceptMilestones,
    manualMilestones,
    unboughtMilestones,
    nextMilestone,
    ...(first.timeSkipsUsed != null && {
      timeSkipsUsed: meanNumber("timeSkipsUsed", paths, totalWeight),
      timeSkipSeconds: meanNumber("timeSkipSeconds", paths, totalWeight),
      ...(paths.some(({ result }) => result.timeSkipsHeld) && { timeSkipsHeld: true }),
    }),
  };
}
