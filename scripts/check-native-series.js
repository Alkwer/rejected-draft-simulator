import assert from "node:assert/strict";
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { simulateFight } from "../src/combat.js";
import { createRng } from "../src/rng.js";

const references = JSON.parse(fs.readFileSync(new URL("../fixtures/native-combat-regressions.json", import.meta.url), "utf8"));
const checked = new Set();
const archives = { 30: "v0978", 31: "v0978", 33: "v09782", 36: "v09782" };
const lines = Object.entries(archives).flatMap(([model, version]) => {
  const file = new URL(`../docs/evidence/steam-model${model}-${version}.jsonl.gz`, import.meta.url);
  return gunzipSync(fs.readFileSync(file)).toString().trimEnd().split("\n").map(line => ({ model, record: JSON.parse(line) }));
});
const groups = new Map();
for (const {model, record} of lines) {
  const { forecast: f, observed: o, trial, setupHash } = record;
  assert.equal(f.modelVersion, model);
  assert.equal(f.trials, 1000);
  assert.equal(f.seed, "native-validation-" + trial);
  assert.equal(setupHash, createHash("sha256").update(JSON.stringify({ player: f.player, assumptions: f.assumptions })).digest("hex"));
  assert.ok(Math.abs(Object.values(f.probabilities).reduce((a,b) => a + b, 0) - 1) < 1e-12);
  assert.ok(["victory", "defeat"].includes(o.outcome));
  assert.equal(o.changes, 0);
  assert.equal(o.events.length, o.eventCount);
  assert.ok(o.eventCount > 0 && o.seconds > 0 && o.notificationSeconds > 0);
  assert.ok(Math.abs(o.seconds - o.notificationSeconds) < 0.005);
  assert.equal(o.censored, o.seconds >= f.maxSeconds);
  for (const [index, e] of o.events.entries()) {
    assert.equal(e.sequence, index + 1);
    assert.ok(e.elapsedMs >= (o.events[index - 1]?.elapsedMs ?? 0));
  }
  const key = [model, f.dataMetadata.buildId, f.target.id, setupHash, f.maxSeconds].join("/");
  const group = groups.get(key) ?? { trials: new Set(), observed: [0, 0, 0], expected: [0, 0, 0], events: 0, times: [], within: 0, terminal: 0 };
  assert.ok(!group.trials.has(trial));
  group.trials.add(trial);
  group.observed[o.censored ? 2 : o.outcome === "victory" ? 0 : 1]++;
  for (const [i, outcome] of ["win", "loss", "timeout"].entries()) group.expected[i] += f.probabilities[outcome];
  group.events += o.eventCount;
  group.times.push(o.seconds);
  if (!o.censored) {
    group.terminal++;
    if (o.seconds >= f.duration.p10Seconds && o.seconds <= f.duration.p90Seconds) group.within++;
  }
  groups.set(key, group);

  const legacySteam = model === "30"
    ? { legacyBalloon: true, legacyMissedSelfBuffs: true, legacyHitRules: true }
    : model === "31"
      ? { legacyMissedSelfBuffs: true, legacyHitRules: true }
      : model === "33"
        ? { legacyHitRules: true }
        : {};
  const assumptions = { ...f.assumptions, steam: { ...f.assumptions.steam, ...legacySteam } };
  if (trial === 1) {
    const reference = references.find(r => r.model === model && r.target === f.target.id && r.build === f.dataMetadata.buildId && r.setupHash === setupHash);
    assert.ok(reference, "Missing duration and damage reference for " + key);
    checked.add(reference);
    const result = simulateFight({ player: f.player, enemy: f.enemy, assumptions, rng: createRng(reference.seed),
      maxSeconds: f.maxSeconds, trace: { seconds: f.maxSeconds, maxEvents: 10000 } });
    assert.equal(result.winner, reference.winner);
    assert.equal(+result.seconds.toPrecision(10), reference.seconds, key);
    const incoming = result.trace.flatMap(t => t.damageEvents).filter(e => e.side === "player");
    const amount = hits => +hits.reduce((sum, hit) => sum + hit.requestedDamage, 0).toPrecision(10);
    assert.deepEqual({
      enemyAttack: amount(incoming.filter(e => e.source === "direct" && e.attackerSide === "enemy")),
      selfAttack: amount(incoming.filter(e => e.source === "direct" && e.attackerSide === "player")),
      balloon: amount(incoming.filter(e => e.tags.includes("Balloon"))),
    }, reference.incoming, key);
  }
  if (process.argv.includes("--replay")) {
    const counts = { win: 0, loss: 0, timeout: 0 };
    for (let i = 0; i < f.trials; i++) {
      const result = simulateFight({ player: f.player, enemy: f.enemy, assumptions,
        maxSeconds: f.maxSeconds, rng: createRng(f.seed + ":" + i) });
      counts[result.winner === "player" ? "win" : result.winner === "enemy" ? "loss" : "timeout"]++;
    }
    for (const outcome of Object.keys(counts)) assert.equal(counts[outcome] / f.trials, f.probabilities[outcome]);
  }
}
assert.equal(checked.size, references.length);
assert.deepEqual([...groups.values()].map(g => g.trials.size).sort((a, b) => a - b), [3, 3, 4, 4, 4, 6, 6, 8, 8, 8, 8, 8, 8, 8, ...Array(8).fill(8)]);
for (const [key, g] of groups) {
  const n = g.trials.size;
  console.log(key, JSON.stringify({ n, observed: g.observed, expected: g.expected.map(v => +(v / n).toFixed(4)),
    durationRange: [Math.min(...g.times), Math.max(...g.times)], within: g.within, terminal: g.terminal, events: g.events }));
}
