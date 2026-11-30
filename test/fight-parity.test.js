import test from "node:test";
import assert from "node:assert/strict";

import {
  compareFightParityFixture,
  normalizeFightFixture,
  renderFightParityMarkdown,
} from "../src/fight-parity.js";

const deterministicWinFixture = {
  id: "deterministic_direct_win",
  targetId: "training_target",
  observed: {
    outcome: "win",
    seconds: 1.001,
    playerHp: 1000,
    enemyHp: 0,
    damageBreakdown: {
      player: { total: 0 },
      enemy: { direct: 10, total: 10 },
    },
  },
  player: {
    id: "player",
    maxHp: 1000,
    attack: 10,
    attackSpeed: 1000,
    accuracy: 100,
    minDamage: 100,
    maxDamage: 100,
  },
  enemy: {
    id: "training_target",
    name: "Training Target",
    maxHp: 10,
    attack: 0,
    attackSpeed: 10000,
  },
};

test("compareFightParityFixture matches a deterministic observed fight", () => {
  const parity = compareFightParityFixture({
    fixture: deterministicWinFixture,
    seed: "fight-parity-match",
    maxSeconds: 5,
    traceSeconds: 3,
  });

  assert.equal(parity.ok, true);
  assert.equal(parity.comparedFields, 7);
  assert.equal(parity.fixtureId, "deterministic_direct_win");
  assert.equal(parity.targetId, "training_target");
  assert.deepEqual(parity.deviations, []);
  assert.equal(parity.observed.outcome, "win");
  assert.equal(parity.simulated.outcome, "win");
  assert.equal(parity.simulated.reason, "enemy_hp_zero");
  assert.ok(parity.trace.events.some((event) => event.event === "attack"));
  assert.ok(parity.trace.events.some((event) => event.event === "finish"));
});

test("parity keeps an unverified captured setup from falling back to the current player's stats", () => {
  const parity = compareFightParityFixture({
    fixture: { ...deterministicWinFixture, player: null, setupSource: "unverified" },
    player: deterministicWinFixture.player,
  });
  assert.equal(parity.status, "unverified_setup");
  assert.equal(parity.ok, false);
  assert.equal(parity.observed.outcome, "win");
  assert.equal(parity.trace, null);
  const oldDownload = { ...deterministicWinFixture, source: "browser_save_history",
    captureDiagnostics: { selectedSource: "browser_save_history" } };
  assert.equal(compareFightParityFixture({ fixture: oldDownload }).status, "unverified_setup");
});

test("sparse timed attacks match the correct occurrence and report indistinguishable candidates", () => {
  const fixture = { ...deterministicWinFixture, enemy: { ...deterministicWinFixture.enemy, maxHp: 75 } };
  const compare = (observed, tolerances) => compareFightParityFixture({ fixture: { ...fixture, observed }, tolerances });
  assert.equal(compare({ events: [{ event: "attack", time: 2, enemyHp: 55 }] }).status, "match");
  const ambiguous = compare({ events: [{ event: "attack", time: 1.5 }] }, { seconds: 0.6 });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.status, "ambiguous_observation");
  assert.equal(ambiguous.deviations[0].code, "event_ambiguous");
});

test("HP alone cannot validate a timeout or silently replace a partial captured setup", () => {
  const fixture = { player: { maxHp: 5 }, enemy: { maxHp: 5 }, observed: { outcome: "timeout" } };
  assert.equal(compareFightParityFixture({ fixture }).status, "missing_stats");
  assert.equal(compareFightParityFixture({ fixture, player: deterministicWinFixture.player }).status, "missing_stats");
  assert.equal(compareFightParityFixture({ fixture: { ...fixture, enemy: { id: "other", maxHp: 5 } },
    enemy: deterministicWinFixture.enemy }).status, "target_mismatch");
  assert.equal(compareFightParityFixture({ fixture: { ...deterministicWinFixture, enemy: { id: "training_target" } },
    enemy: deterministicWinFixture.enemy }).status, "match");
});

test("fight parity recognizes terminal HP codes in both nested and flat observations", () => {
  assert.equal(normalizeFightFixture({ observed: { outcome: "player_hp_zero" } }).observed.outcome, "loss");
  assert.equal(normalizeFightFixture({ result: "enemy_hp_zero" }).observed.outcome, "win");
  assert.equal(normalizeFightFixture({ observed: { reason: "player_hp_zero" } }).observed.outcome, "loss");
  assert.equal(normalizeFightFixture({ result: { status: "timeout_stall" } }).observed.outcome, "timeout");
});

test("conflicting target identities never compare another encounter's stats", () => {
  for (const overrides of [
    { targetId: "other" },
    { observed: { outcome: "win", targetId: "other" } },
    { enemy: { ...deterministicWinFixture.enemy, id: "other" } },
    { targetId: "other", enemy: undefined },
  ]) {
    const parity = compareFightParityFixture({ targetId: "training_target", enemy: deterministicWinFixture.enemy,
      fixture: { ...deterministicWinFixture, ...overrides } });
    assert.equal(parity.status, "target_mismatch");
    assert.equal(parity.comparedFields, 0);
    assert.equal(parity.trace, null);
  }
});

test("fixture parsing preserves nested status modifiers and ignores blank numeric observations", () => {
  const stats = { ...deterministicWinFixture.enemy, immunities: ["bleedChance"], vulnerability: ["burnChance", 2],
    vulnerabilityEffects: { burnChance: ["burnDamage"] } };
  const fixture = { ...deterministicWinFixture, enemy: { id: stats.id, stats }, observed: { enemyHp: " " } };
  const normalized = normalizeFightFixture(fixture);
  assert.deepEqual(normalized.enemy.immunities, stats.immunities);
  assert.deepEqual(normalized.enemy.vulnerability, stats.vulnerability);
  assert.deepEqual(normalized.enemy.vulnerabilityEffects, stats.vulnerabilityEffects);
  assert.equal(compareFightParityFixture({ fixture }).status, "no_observation");
  fixture.observed = { damageBreakdown: { enemy: { unknown: 0 } } };
  assert.equal(compareFightParityFixture({ fixture }).status, "no_observation");
});

test("fight parity compares full fight damage when the event trace ends before combat", () => {
  const parity = compareFightParityFixture({
    fixture: deterministicWinFixture,
    maxSeconds: 5,
    traceSeconds: 0.5,
  });

  assert.equal(parity.ok, true);
  assert.equal(parity.comparedFields, 7);
  assert.ok(parity.trace.events.every(({ time }) => time <= 0.5));
  assert.ok(!parity.trace.events.some(({ event }) => event === "attack" || event === "finish"));
  assert.equal(parity.simulated.damageBreakdown.enemy.direct, 10);
  assert.equal(parity.simulated.damageBreakdown.enemy.total, 10);
});

test("compareFightParityFixture reports outcome and numeric mismatches", () => {
  const parity = compareFightParityFixture({
    fixture: {
      ...deterministicWinFixture,
      id: "deterministic_mismatch",
      observed: {
        ...deterministicWinFixture.observed,
        outcome: "loss",
        seconds: 4,
        playerHp: 0,
        enemyHp: 10,
      },
    },
    seed: "fight-parity-mismatch",
    maxSeconds: 5,
    traceSeconds: 3,
  });

  assert.equal(parity.ok, false);
  assert.ok(parity.deviations.some((item) => item.code === "outcome_mismatch"));
  assert.ok(parity.deviations.some((item) => item.code === "duration_mismatch"));
  assert.ok(parity.deviations.some((item) => item.code === "player_hp_mismatch"));
  assert.ok(parity.deviations.some((item) => item.code === "enemy_hp_mismatch"));
});

test("empty observations cannot pass parity, while an observed zero or event can", () => {
  const compare = (observed) => compareFightParityFixture({ fixture: { ...deterministicWinFixture, observed } });
  const empty = compare({ outcome: "unknown", reason: "No combat log", events: [null, {}] });
  assert.equal(empty.status, "no_observation");
  assert.equal(empty.ok, false);
  assert.equal(empty.comparedFields, 0);
  assert.match(renderFightParityMarkdown(empty), /NO OBSERVATION/);
  assert.equal(compare({ enemyHp: 0 }).comparedFields, 1);
  assert.equal(compare({ events: [{ event: "attack" }] }).status, "match");
});

test("a large finite HP mismatch survives JSON export", () => {
  const fixture = { ...deterministicWinFixture, player: { ...deterministicWinFixture.player, maxHp: 1e305 },
    observed: { playerHp: 7e304 } };
  const { deviations } = JSON.parse(JSON.stringify(compareFightParityFixture({ fixture })));
  assert.equal(deviations[0].actual, 7e304);
  assert.equal(deviations[0].expected, 1e305);
});

test("indexed events must match type, action and observation order", () => {
  const compare = (events) => compareFightParityFixture({
    fixture: { ...deterministicWinFixture, observed: { events } },
  });
  const attack = compare([]).trace.events.find((event) => event.event === "attack");
  assert.equal(compare([{ index: 1, event: "start" },
    { index: attack.index, event: "attack", action: attack.action.type }]).status, "match");
  for (const events of [
    [{ index: 1, event: "attack" }],
    [{ index: attack.index, event: "attack", action: "wrong_action" }],
    [{ index: attack.index }, { index: 1 }],
    [{ index: 1 }, { index: 1 }],
  ]) {
    assert.equal(compare(events).status, "mismatch");
  }
});

test("compareFightParityFixture applies combat speed multiplier from fixture assumptions", () => {
  const parity = compareFightParityFixture({
    fixture: {
      ...deterministicWinFixture,
      id: "deterministic_speed_multiplier",
      observed: {
        ...deterministicWinFixture.observed,
        seconds: 0.5,
      },
      assumptions: {
        combatSpeedMultiplier: 2,
      },
    },
    seed: "fight-parity-speed",
    maxSeconds: 5,
    traceSeconds: 3,
  });

  assert.equal(parity.ok, true);
  assert.equal(parity.simulated.seconds, 0.5);
  assert.deepEqual(parity.deviations, []);
});

test("renderFightParityMarkdown summarizes the fixture comparison", () => {
  const parity = compareFightParityFixture({
    fixture: deterministicWinFixture,
    seed: "fight-parity-markdown",
    maxSeconds: 5,
    traceSeconds: 3,
  });
  const markdown = renderFightParityMarkdown(parity);

  assert.match(markdown, /# Fight Parity Fixture/);
  assert.match(markdown, /deterministic_direct_win/);
  assert.match(markdown, /PASS/);
  assert.match(markdown, /Training Target/);
});
