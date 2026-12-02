import { isFullSteamSave, toNumber } from "./save.js";
import { addAmounts, readAmount, reportAmount, scaleAmount } from "./quintessence-amount.js";
import { STEAM_GENERATORS } from "./steam-economy-data.js";

export { STEAM_GENERATORS };

export function currencyGeneratorIncome(state) {
  const steam = isFullSteamSave(state) && STEAM_GENERATORS.some(([key]) => Object.hasOwn(state, key));
  const raw = {};
  const fundamentals = state.fundamentals ?? {};
  const global = readAmount(fundamentals.generatorMultiplier ?? 1);
  if (steam) {
    for (const [flag, currency, flat] of STEAM_GENERATORS) {
      if (state[flag] !== true) continue;
      const baseRate = flat == null ? scaleAmount(readAmount(state.totalBattleEarnedCurrencies?.[currency] ?? 0), 1e-4) : readAmount(flat);
      const previous = Object.hasOwn(raw, currency) ? raw[currency] : readAmount(0);
      raw[currency] = addAmounts(previous, baseRate);
    }
  }
  const rates = steam ? raw : state.currencyGeneratorRates ?? state.generatorRates ?? state.generatorsPerSecond ?? {};
  const nativeMultiplier = steam ? scaleAmount(readAmount(fundamentals.timeAcceleration ?? 1),
    Math.max(0.0001, 1 + toNumber(state.multiverse?.resolvedEffects?.generatorMultiplier))) : readAmount(1);
  return Object.fromEntries(Object.entries(rates).map(([currency, value]) => {
    const baseRate = readAmount(value);
    const key = currencyFundamentalKey(currency);
    const multiplier = scaleAmount(scaleAmount(global, fundamentals[`${key}GeneratorMultiplier`] ?? 1), nativeMultiplier);
    return [currency, { baseRate: reportAmount(baseRate), multiplier: reportAmount(multiplier),
      perSecond: reportAmount(scaleAmount(baseRate, multiplier)) }];
  }).filter(([, income]) => income.perSecond !== 0));
}

export function generatorRates(state) {
  return Object.fromEntries(Object.entries(currencyGeneratorIncome(state))
    .map(([currency, income]) => [currency, income.perSecond]));
}

export function currencyFundamentalKey(name) {
  return String(name).split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map((part, index) => (index === 0 ? part[0].toLowerCase() : part[0].toUpperCase()) + part.slice(1))
    .join("");
}
