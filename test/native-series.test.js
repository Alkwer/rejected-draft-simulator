import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { binomialP, summarizeNativeSeries } from "../src/native-series.js";
import { LAST_NATIVE_VALIDATED_MODEL } from "../src/model-version.js";

const record = (trial, { win, outcome, seconds, maxSeconds = 70, scenario = "s" }) => ({
  scenario, trial, setupHash: "h",
  forecast: { modelVersion: "33", dataMetadata: { buildId: "1" }, target: { id: "t" }, trials: 1000, maxSeconds,
    probabilities: { win, loss: 1 - win, timeout: 0 }, duration: { p10Seconds: 20, p90Seconds: 40, p90Censored: false } },
  observed: { outcome, seconds },
});

test("exact binomial probabilities match hand-computed values", () => {
  assert.ok(Math.abs(binomialP(0, 4, 0.5) - 0.125) < 1e-12);
  assert.ok(Math.abs(binomialP(2, 4, 0.5) - 1) < 1e-12);
  assert.ok(Math.abs(binomialP(3, 3, 0.1) - 0.001) < 1e-12);
  assert.deepEqual([binomialP(0, 5, 0), binomialP(1, 5, 0), binomialP(5, 5, 1), binomialP(0, 0, 0.3)], [1, 0, 1, 1]);
});

test("a native series is reviewed only when outcomes or durations contradict its forecasts", () => {
  const series = (count, options) => Array.from({ length: count }, (_, i) => record(i + 1, options));
  const [fine] = summarizeNativeSeries([...series(5, { win: 0.7, outcome: "victory", seconds: 30 }), record(6, { win: 0.7, outcome: "defeat", seconds: 45 })]);
  assert.deepEqual([fine.verdict, fine.observed, fine.within, fine.terminal], ["consistent", [5, 1, 0], 5, 6]);
  const [wrongOutcome] = summarizeNativeSeries(series(6, { win: 0.95, outcome: "defeat", seconds: 30 }));
  assert.equal(wrongOutcome.verdict, "review");
  const [wrongTime] = summarizeNativeSeries(series(6, { win: 0.95, outcome: "victory", seconds: 10 }));
  assert.equal(wrongTime.verdict, "review");
  // One native win among four fights contradicts zero wins in 4,000 simulated ones.
  const [rare] = summarizeNativeSeries([record(1, { win: 0, outcome: "victory", seconds: 30 }), ...series(3, { win: 0, outcome: "defeat", seconds: 30 })]);
  assert.equal(rare.verdict, "review");
  const [cut] = summarizeNativeSeries(series(1, { win: 0.5, outcome: "victory", seconds: 90 }));
  assert.deepEqual([cut.observed, cut.terminal, cut.durationP], [[0, 0, 1], 0, null]);
  assert.equal(summarizeNativeSeries([record(1, { win: 1, outcome: "victory", seconds: 30 }),
    record(1, { win: 1, outcome: "victory", seconds: 30, scenario: "other" })]).length, 2);
});

test("the native suite covers distinct scenarios and an archive backs the validated model", () => {
  const suite = JSON.parse(fs.readFileSync(new URL("../fixtures/native-suite.json", import.meta.url), "utf8"));
  assert.equal(new Set(suite.scenarios.map(item => item.name)).size, suite.scenarios.length);
  assert.ok(Object.values(suite.playerStats).every(Number.isFinite));
  for (const scenario of suite.scenarios) {
    assert.ok(scenario.repeats >= 1 && scenario.maxSeconds >= 1);
    assert.ok(Object.keys(scenario.playerStats).every(key => Object.hasOwn(suite.playerStats, key)));
  }
  const archives = fs.readdirSync(new URL("../docs/evidence/", import.meta.url));
  assert.ok(archives.some(name => name.startsWith(`steam-model${LAST_NATIVE_VALIDATED_MODEL}-`)));
});
