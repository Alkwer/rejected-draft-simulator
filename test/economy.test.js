import assert from "node:assert/strict";
import test from "node:test";
import { createEconomyPlan } from "../src/economy.js";
import { createStrategyPlan } from "../src/strategy-planner.js";

test("the economy compares large balances to shop costs and divides large income and goals", () => {
  const plan = createEconomyPlan({
    state: { currencies: { Graphite: "1e400", Photon: "1e400" } },
    goalCurrencies: { Photon: "3e400" },
    runEV: { currencies: { Photon: { expectedPerRun: "5e399", battlePerSecond: "2e399" } } },
  });
  assert.ok(plan.purchasePlan.buyNow.some(item => item.currency === "Graphite" && item.currentCurrency === "1e400"));
  const forecast = plan.currencyForecasts.find(item => item.currency === "Photon");
  assert.equal(forecast.missing, "2e400");
  assert.equal(forecast.perSecond, "2e399");
  assert.equal(forecast.secondsToGoal, 10);
  assert.equal(forecast.runsToGoal, 4);
});

test("capped speed and damage upgrades have no marginal gain or purchase value", () => {
  const state = { shopLevels: { upgrade_spd_graphite: 25, upgrade_secret_burn_damage_graphite: 2500 } };
  const plan = createEconomyPlan({ state, baseStats: { attackSpeed: 1000, burnDamage: 500 } });
  assert.equal(plan.purchasePlan.capped.length, 2);
  for (const upgrade of plan.purchasePlan.capped) {
    assert.deepEqual(upgrade.marginalEffect, { multiplier: 1, percent: 0 });
    assert.equal(upgrade.marginalStatGain, 0);
    assert.equal(upgrade.score, 0);
    assert.equal(upgrade.roi, 0);
    assert.equal(upgrade.nextLevel, null);
  }
});

test("a zero strategy window accrues no passive or battle earnings", () => {
  const id = "target";
  const state = {
    quintessencePerSecond: 10, currencyGeneratorRates: { Graphite: 20 }, availableSketches: [id],
  };
  const sketches = { [id]: { id, stats: { maxHp: 1, attackSpeed: 1000 }, currencyRewards: [{ name: "Graphite", amount: 30 }] } };
  const currentRun = { targets: [{ id, winRate: 1, p90Seconds: 0 }] };
  const plan = createStrategyPlan({ state, sketches, currentRun, targetId: id, farmSeconds: 0 });
  assert.equal(plan.runEV.windowSeconds, 0);
  assert.equal(plan.runEV.quintessence.expected, 0);
  assert.equal(plan.runEV.currencies.Graphite.battleWindowExpected, 0);
  assert.equal(plan.runEV.currencies.Graphite.passiveExpected, 0);
  assert.equal(plan.runEV.currencies.Graphite.battleExpectedPerRun, 30);
  assert.equal(plan.economy.generatorEV.windowSeconds, 0);
  assert.equal(plan.economy.generatorEV.currencies.Graphite.windowExpected, 0);
});

test("explicit zero currency goals stay ready in the general and special forecasts", () => {
  const plan = createEconomyPlan({ state: { currencies: { Graphite: 100, Photon: 50 } },
    goalCurrencies: { Graphite: 0, Photon: 0 } });
  for (const forecast of [plan.specialCurrencies.Photon, ...plan.currencyForecasts.filter(({ currency }) =>
    currency === "Graphite" || currency === "Photon")]) {
    assert.equal(forecast.goal, 0);
    assert.equal(forecast.missing, 0);
    assert.equal(forecast.ready, true);
    assert.equal(forecast.secondsToGoal, 0);
  }
});
