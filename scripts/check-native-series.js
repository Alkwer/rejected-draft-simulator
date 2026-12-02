import assert from "node:assert/strict";
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { simulateFight } from "../src/combat.js";
import { createRng } from "../src/rng.js";

const series = new URL("../docs/evidence/steam-model30-v0978.jsonl.gz", import.meta.url);
const lines = gunzipSync(fs.readFileSync(series)).toString().trimEnd().split("\n");
const groups = new Map();
for (const line of lines) {
  const { forecast: f, observed: o, trial, setupHash } = JSON.parse(line);
  assert.equal(f.modelVersion, "30");
  assert.equal(f.trials, 1000);
  assert.equal(f.seed, "native-validation-" + trial);
  assert.equal(setupHash, createHash("sha256").update(JSON.stringify({ player: f.player, assumptions: f.assumptions })).digest("hex"));
  assert.ok(f.probabilities.win >= 0.2 && f.probabilities.win <= 0.8);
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
  const key = [f.dataMetadata.buildId, f.target.id, setupHash, f.maxSeconds].join("/");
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

  if (process.argv.includes("--replay")) {
    const counts = { win: 0, loss: 0, timeout: 0 };
    for (let i = 0; i < f.trials; i++) {
      const result = simulateFight({ player: f.player, enemy: f.enemy, assumptions: f.assumptions,
        maxSeconds: f.maxSeconds, rng: createRng(f.seed + ":" + i) });
      counts[result.winner === "player" ? "win" : result.winner === "enemy" ? "loss" : "timeout"]++;
    }
    for (const outcome of Object.keys(counts)) assert.equal(counts[outcome] / f.trials, f.probabilities[outcome]);
  }
}
assert.deepEqual([...groups.values()].map(g => g.trials.size).sort((a, b) => a - b), [4, 4, 6, 8, 8]);
for (const [key, g] of groups) {
  const n = g.trials.size;
  console.log(key, JSON.stringify({ n, observed: g.observed, expected: g.expected.map(v => +(v / n).toFixed(4)),
    durationRange: [Math.min(...g.times), Math.max(...g.times)], within: g.within, terminal: g.terminal, events: g.events }));
}
