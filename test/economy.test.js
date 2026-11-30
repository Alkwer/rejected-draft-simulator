import assert from "node:assert/strict";
import test from "node:test";
import { createEconomyPlan } from "../src/economy.js";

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
