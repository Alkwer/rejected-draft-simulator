import assert from "node:assert/strict";
import test from "node:test";
import { createCompanionFightFixture } from "../src/companion-fight-fixture.js";

const targetId = "dummy";
const playerStats = { maxHp: 10, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 };
const targetStats = { maxHp: 1000, attack: 100, attackSpeed: 1000, minDamage: 100, maxDamage: 100, accuracy: 100 };
const sketches = { dummy: { id: targetId, name: "Dummy", stats: { ...targetStats, maxHp: 1 } } };
const historical = { targetId, gameVersion: "v0.874", saveVersion: 52, outcome: "loss",
  playerStats, targetStats, combatAssumptions: { combatSpeedMultiplier: 1, flowStateActive: false } };
const dataMetadata = { platform: "web", gameVersion: "v0.999", saveVersion: 60 };
function capture(log, browserSnapshot, board = { 0: targetId }) {
  const save = { version: 60, state: { playerStats, availableSketches: board, combatLogs: log ? [log] : [] } };
  return createCompanionFightFixture({ save, sketches, dataMetadata, browserSnapshot, maxSeconds: 2 });
}

test("historical opponent and version survive a newer catalog and a separate sparse browser observation", () => {
  const result = capture({ ...historical, encounterId: "older-fight" },
    { observed: { targetId, encounterId: "newer-fight", outcome: "win", seconds: 1 } });
  assert.equal(result.source, "save_combat_log");
  assert.equal(result.gameVersion, "v0.874");
  assert.equal(result.saveVersion, 52);
  assert.equal(result.fixture.enemy.maxHp, 1000);
  assert.equal(result.parity.simulated.outcome, "loss");
  assert.deepEqual(result.fixture.captureDiagnostics.alternativeObservations, [{
    source: "browser_snapshot", encounterId: "newer-fight", outcome: "win", seconds: 1, verifiedSetup: false,
  }]);
});

test("only consistent copies of the same encounter can enrich the selected observation", () => {
  const log = { ...historical, encounterId: "fight" };
  const browser = { targetId, encounterId: "fight", outcome: "loss", seconds: 1.001 };
  const merged = capture(log, { observed: browser });
  assert.equal(merged.fixture.observed.seconds, browser.seconds);
  assert.deepEqual(merged.fixture.captureDiagnostics.alternativeObservations, []);
  const conflict = capture(log, { observed: { ...browser, outcome: "win" } });
  assert.equal(conflict.fixture.observed.outcome, "loss");
  assert.equal(conflict.fixture.observed.seconds, null);
  assert.equal(conflict.fixture.captureDiagnostics.alternativeObservations.length, 1);
});

test("historical evidence without recorded enemy stats or matching catalog is unverified", () => {
  const result = capture({ ...historical, targetStats: null });
  assert.equal(result.parity.status, "unverified_setup");
  assert.equal(result.parity.simulated, null);
  assert.equal(result.fixture.enemy, null);
});

test("automatic target selection accepts arrays and object boards", () => {
  assert.equal(capture(null).targetId, targetId);
  assert.equal(capture(null, null, [targetId]).targetId, targetId);
  assert.throws(() => capture(null, null, {}), /No available target/);
  assert.throws(() => capture(null, null, null), /No available target/);
});
