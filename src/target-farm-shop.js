// @ts-check
import { readAmount, reportAmount } from "./quintessence-amount.js";
import { projectRouteEconomy, SHOP_UPGRADES, upgradeCost } from "./route.js";
import { toNumber } from "./save.js";
import {
  areStatUpgradesAvailable, canAffordUpgrade, missingUpgradeSkill, SECRET_STASH_ID, shopUpgradesForState, spendUpgradeCurrency,
} from "./shop-upgrades.js";
import { RewardProjectionError } from "./steam-stat-projection.js";

const OFFENSE = ["attack", "attackSpeed", "armorPen", "minDamage", "maxDamage"];
const SURVIVAL = ["maxHp", "armor", "regen", "dodge", "blockChance"];
const SINGLE_PRODUCT_CATALOG_LIMIT = 5;
const MAX_CACHED_WALLETS = 128;
const EMPTY_CART_PLAN = { carts: [], signature: "[]" };

export function createTargetFarmShop({ state, baseStats, forecast, targetStat }) {
  // A reward projection can synthesize empty maps for omitted save data.
  // Check the unprojected save before assuming a balance or upgrade level.
  if (![state.currencies, state.shopLevels].every(value => value && typeof value === "object" && !Array.isArray(value))) {
    const withoutShop = stats => ({ winRate: forecast(stats), purchases: [] });
    return {
      baseline: withoutShop(baseStats),
      evaluate: ({ stats }) => withoutShop(stats),
      purchaseSignature: () => EMPTY_CART_PLAN.signature,
    };
  }

  // Victories change the wallet and combat stats. The catalog, purchase rules
  // and starting shop levels stay fixed for this farm comparison.
  const unsupportedPrices = new Set();
  const orders = areStatUpgradesAvailable(state) ? purchaseOrders(state, targetStat, unsupportedPrices) : [];
  const currencies = [...new Set((orders[0] ?? []).map(({ upgrade }) => upgrade.currency))];
  const cachedPlans = new Map();
  let originalCart;
  let costRangeLimited = false;

  function planForWallet(projectedState) {
    const balances = projectedState.currencies ?? {};
    for (const currency of unsupportedPrices) {
      if (readAmount(balances[currency])?.asNumber() === Infinity) costRangeLimited = true;
    }
    if (!currencies.length) return EMPTY_CART_PLAN;
    const amounts = currencies.map(currency => Object.hasOwn(balances, currency)
      ? reportAmount(readAmount(balances[currency])) : 0);
    const walletKey = JSON.stringify(amounts);
    const cached = cachedPlans.get(walletKey);
    if (cached) return cached;

    const wallet = Object.fromEntries(currencies.map((currency, index) => [currency, amounts[index]]));
    const unique = new Map();
    // Keep the original winning basket available when a larger wallet would
    // otherwise make a greedy policy spend more on its first product.
    if (originalCart && currencies.every(currency => {
      if (wallet[currency] === originalCart.wallet[currency]) return true;
      const previous = readAmount(originalCart.wallet[currency]);
      return previous != null && readAmount(wallet[currency])?.compare(previous) >= 0;
    })) {
      unique.set(originalCart.key, originalCart);
    }
    for (const order of orders) {
      const { purchases, costRange } = affordableCart(state, wallet, order);
      costRangeLimited ||= costRange;
      if (!purchases.length) continue;
      const key = cartKey(purchases);
      if (!unique.has(key)) unique.set(key, { wallet, purchases, key });
    }
    const plan = unique.size ? { carts: [...unique.values()], signature: JSON.stringify([...unique.keys()].sort()) } : EMPTY_CART_PLAN;
    if (cachedPlans.size === MAX_CACHED_WALLETS) cachedPlans.delete(cachedPlans.keys().next().value);
    cachedPlans.set(walletKey, plan);
    return plan;
  }

  const baseline = bestCart({ state, stats: baseStats }, forecast, () => planForWallet(state));
  if (baseline.purchases.length) {
    const baselineKey = cartKey(baseline.purchases);
    originalCart = planForWallet(state).carts.find(({ key }) => key === baselineKey);
  }
  return {
    baseline,
    get costRangeLimited() { return costRangeLimited; },
    evaluate(projected) {
      return bestCart(projected, forecast, () => planForWallet(projected.state));
    },
    purchaseSignature(projectedState) {
      return planForWallet(projectedState).signature;
    },
  };
}

function purchaseOrders(state, targetStat, unsupportedPrices) {
  const catalog = shopUpgradesForState(state, SHOP_UPGRADES);
  const fundamentals = state.fundamentals ?? {};
  const stashUnlocked = toNumber(state.skillLevels?.[SECRET_STASH_ID]) > 0 || Boolean(state.secretStashUnlocked);
  const offers = Object.values(catalog).flatMap(upgrade => {
    if (missingUpgradeSkill(state, upgrade, stashUnlocked)) return [];
    const from = Math.max(0, Math.floor(toNumber(state.shopLevels?.[upgrade.id])));
    if (from >= (upgrade.maxLevel ?? Number.MAX_SAFE_INTEGER)) return [];
    const costAt = level => upgradeCost({ upgrade, level, fundamentals, state });
    const costs = [costAt(from)];
    if (!Number.isFinite(costs[0])) {
      if (costs[0] === Infinity) unsupportedPrices?.add(upgrade.currency);
      return [];
    }
    return [{ upgrade, from, costs, costAt }];
  });

  const byPrice = (a, b) => a.costs[0] - b.costs[0] || a.upgrade.id.localeCompare(b.upgrade.id, "en");
  const priority = (stats, offer) => {
    const index = stats.indexOf(offer.upgrade.statName);
    return index < 0 ? stats.length : index;
  };
  const byStat = (stats, tieBreak) => (a, b) => priority(stats, a) - priority(stats, b) || tieBreak(a, b);
  const cheapestFirst = [...offers].sort(byPrice);
  // The same bounded set of checkout policies is offered before and after farming.
  // Every policy buys as many levels as possible of each product in its order.
  const orders = [
    cheapestFirst,
    [...offers].sort(byStat(OFFENSE, byPrice)),
    [...offers].sort(byStat(SURVIVAL, (a, b) => byPrice(b, a))),
  ];
  if (targetStat && offers.some(({ upgrade }) => upgrade.statName === targetStat)) {
    orders.push([...offers].sort(byStat([targetStat], byPrice)));
  }
  if (offers.length <= SINGLE_PRODUCT_CATALOG_LIMIT) orders.push(...cheapestFirst.map(offer => [offer]));
  return orders;
}

// Best affordable cart for a projected wallet. The catalog and starting shop levels come from
// the unprojected save, as in createTargetFarmShop.
export function bestProjectedCart({ state, projected, forecast, targetStat }) {
  if (![state.currencies, state.shopLevels].every(value => value && typeof value === "object" && !Array.isArray(value))
      || !areStatUpgradesAvailable(state)) {
    return { winRate: forecast(projected.stats), purchases: [] };
  }
  const orders = purchaseOrders(state, targetStat);
  const balances = projected.state.currencies ?? {};
  const currencies = [...new Set((orders[0] ?? []).map(({ upgrade }) => upgrade.currency))];
  const wallet = Object.fromEntries(currencies.map(currency => [currency,
    Object.hasOwn(balances, currency) ? reportAmount(readAmount(balances[currency])) : 0]));
  const carts = [];
  const seen = new Set();
  for (const order of orders) {
    const { purchases } = affordableCart(state, wallet, order);
    const key = cartKey(purchases);
    if (!purchases.length || seen.has(key)) continue;
    seen.add(key);
    carts.push({ wallet, purchases });
  }
  return bestCart(projected, forecast, () => ({ carts }));
}

// Reuse the short farm's strategies with the current wallet and shop levels.
export function targetPurchaseOrders(state, targetStat) {
  if (!state.shopLevels || !state.currencies || !areStatUpgradesAvailable(state)) return [];
  return purchaseOrders(state, targetStat).map(order => order.map(({ upgrade }) => upgrade.id));
}

function bestCart({ state, stats }, forecast, planForWallet) {
  let best = { winRate: forecast(stats), purchases: [] };
  if (best.winRate === 1) return best;
  const seenStats = new Set([statsKey(stats)]);
  for (const { wallet, purchases } of planForWallet().carts) {
    let projected;
    try {
      projected = projectRouteEconomy({
        state: { ...state, currencies: wallet }, baseStats: stats, buyUpgradeIds: purchases.map(({ id }) => id),
      });
    } catch (error) {
      if (!(error instanceof RewardProjectionError)) throw error;
      continue;
    }
    const { stats: improved } = projected;
    if (Object.values(improved).some(value => typeof value === "number" && !Number.isFinite(value))) continue;
    const improvedKey = statsKey(improved);
    if (seenStats.has(improvedKey)) continue;
    seenStats.add(improvedKey);
    const winRate = forecast(improved);
    if (winRate > best.winRate) {
      best = {
        winRate,
        purchases: purchases.map(purchase => ({ ...purchase, to: toNumber(projected.state.shopLevels[purchase.id]) }))
          .filter(({ from, to }) => to > from),
      };
    }
    if (best.winRate === 1) break;
  }
  return best;
}

function affordableCart(state, wallet, order) {
  const remaining = { ...wallet };
  const purchases = [];
  let costRange = false;
  for (const { upgrade, from, costs, costAt } of order) {
    const { id, statName, currency } = upgrade;
    let to = from;
    while (to < (upgrade.maxLevel ?? Number.MAX_SAFE_INTEGER)) {
      const index = to - from;
      const cost = costs[index] ?? (costs[index] = costAt(to));
      if (cost === Infinity && Number(remaining[currency]) === Infinity) costRange = true;
      if (!canAffordUpgrade(remaining[currency], cost)) break;
      spendUpgradeCurrency(state, remaining, currency, cost);
      to++;
    }
    if (to > from) purchases.push({ id, stat: statName, currency, from, to });
  }
  return { purchases, costRange };
}

function cartKey(purchases) {
  // Preserve purchase order within each stat. Other stats do not enter its projection.
  const byStat = new Map();
  for (const { id, stat, to } of purchases) {
    if (!byStat.has(stat)) byStat.set(stat, []);
    byStat.get(stat).push([id, to]);
  }
  return JSON.stringify([...byStat.keys()].sort().map(stat => byStat.get(stat)));
}

function statsKey(stats) {
  return JSON.stringify(Object.entries(stats).sort(([a], [b]) => a.localeCompare(b, "en")));
}
