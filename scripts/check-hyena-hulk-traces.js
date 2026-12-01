import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";

const docs = new URL("../docs/", import.meta.url);
const lines = text => text.trim().split(/\r?\n/).map(line => JSON.parse(line));
const runs = lines(gunzipSync(readFileSync(new URL("evidence/hyena-hulk-seed3.jsonl.gz", docs))).toString("utf8"));
const history = lines(readFileSync(new URL("steam-hyena-hulk-26885190-26933131.jsonl", docs), "utf8")).filter(r => r.trial === 3);
const [old, current] = ["26885190", "26933131"];
const [slow, fast] = ["no-early-medal/late", "early-medal/early"];

function run(experiment, build) {
  const found = runs.filter(r => r.experiment === experiment && r.build === build);
  assert.equal(found.length, 1, `Missing or duplicated run: ${experiment} ${build}`);
  return found[0];
}

function digest(value) {
  // PR #48 sorted object keys recursively and preserved array order and the native Decimal representation.
  const sorted = JSON.stringify(value, (key, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
  return createHash("sha256").update(sorted).digest("hex");
}

function changedSequences(a, b) {
  const changes = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (!isDeepStrictEqual(a[i], b[i])) changes.push(i + 1);
  }
  return changes;
}

function checkRecording(r) {
  assert.equal(r.result, "defeat");
  assert.equal(r.opponent, "hyena_hulk");
  assert.equal(r.seed, 3);
  assert.equal(r.events.length, r.eventCount);
  assert.equal(r.events[0].sub, "EncounterStart");
  assert.equal(r.events.at(-1).sub, "EncounterEnd");
  assert.equal(digest(r.events.slice(-500)), r.retainedTailSha256);
  for (const [i, event] of r.events.entries()) {
    assert.equal(event.sequence, i + 1);
    assert.ok(event.elapsedMs >= (r.events[i - 1]?.elapsedMs ?? 0));
  }
  let player = r.initialPlayer;
  const changes = r.playerStatChanges.map(({ afterEvent, changed }) => {
    player = { ...player, ...changed };
    return [afterEvent, player];
  });
  assert.equal(digest(changes), r.statChangesSha256);
  let state = r.seed;
  for (const [site, emitted, , sample] of r.draws) {
    assert.ok(site === -1 || r.sites[site]?.length);
    assert.ok(emitted >= 0 && emitted < r.eventCount);
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    assert.equal(sample, state / 2 ** 32);
  }
}

function verify() {
  for (const r of runs) checkRecording(r);
  const medalSite = { [old]: "data-skill-tree-Dc8Ect5l.js:2:193883", [current]: "data-skill-tree-BMPR6qco.js:3:193732" };
  const expectedSetup = { [old]: "d6b80f5a3844d60cb6cb78618d46bb066dbe18e8ab2122a519d28b3c90280083",
    [current]: "3e48ec560bfc6d019f5415571a291abc14d0e72c3323c18f9ea9cd9381bd3bd4" };
  for (const build of [old, current]) assert.equal(run("historical-setup", build).preChallengeSampleSha256, expectedSetup[build]);
  const naturalShort = run("natural-A", old);
  const naturalLong = run("natural-B", old);
  assert.equal(naturalShort.sites[naturalShort.draws[17][0]][0], medalSite[old]);
  assert.equal(naturalShort.draws[17][1], 28);
  assert.notEqual(naturalLong.sites[naturalLong.draws[17][0]][0], medalSite[old]);
  const reference = run(slow, old);
  const regimes = [
    [slow, old, [1, 36, 75, 76]], ["early-medal/late", current, [1, 18, 37, 76, 77]],
    ["no-early-medal/early", old, [1, 36, 73, 74]], [fast, current, [1, 18, 37, 74, 75]],
  ];
  for (const [experiment, originalBuild, positions] of regimes) {
    const baseline = history.find(r => r.build === originalBuild);
    const pair = [old, current].map(build => run(experiment, build));
    assert.deepEqual(pair[0].events, pair[1].events);
    for (const r of pair) {
      assert.equal(r.combatInputsSha256, reference.combatInputsSha256);
      assert.equal(r.statChangesSha256, reference.statChangesSha256);
      assert.equal(r.activeSpeedupSeconds, 0);
      assert.equal(r.battleSpeedupCapMinutes, r.build === old ? 15 : 20);
      assert.deepEqual(r.draws.flatMap(([site], i) => site === -1 ? [i + 1] : []), positions);
      assert.equal(r.eventCount, baseline.eventCount);
      assert.equal(digest(r.sourceTotals), baseline.damageHash);
      assert.deepEqual(r.postTerminalDraws.map(draw => draw.site), [medalSite[r.build]]);
      assert.equal(r.draws.length + r.postTerminalDraws.length, baseline.drawCount);
    }
    console.log(`${experiment}: ${pair[0].eventCount} matching events across builds, terminal at ${pair[0].events.at(-1).elapsedMs} ms`);
  }

  const long = run(slow, old).events;
  const short = run(fast, current).events;
  assert.deepEqual(run("natural-A", old).events, short);
  for (const build of [old, current]) assert.deepEqual(run("natural-B", build).events, long);
  assert.equal(run("natural-A", old).combatInputsSha256, run("natural-B", old).combatInputsSha256);
  assert.equal(run("natural-A", old).statChangesSha256, run("natural-B", old).statChangesSha256);
  const firstDifference = changedSequences(long, short)[0];
  assert.equal(firstDifference, 30);
  for (const events of [long, short]) {
    assert.equal(events[firstDifference - 1].sub, "Inspiration");
    assert.equal(events.at(-2).sub, "Bleed Recoil");
    assert.equal(events.at(-2).tgt, "p");
  }
  assert.deepEqual(changedSequences(long, run("no-early-medal/early", old).events), [110]);
  assert.deepEqual(changedSequences(short, run("early-medal/late", old).events), [110, 111]);
  const measured = history.find(r => r.build === old).durationMs - history.find(r => r.build === current).durationMs;
  const resolved = long.at(-1).elapsedMs - short.at(-1).elapsedMs;
  console.log(`First differing event: ${firstDifference} (${long[firstDifference - 1].sub}). Resolution gap: ${resolved.toFixed(3)} ms. Historical log gap: ${measured} ms.`);
}

const [command, experiment, build] = process.argv.slice(2);
if (!command) verify();
else if (command === "--events") {
  for (const event of run(experiment, build).events) console.log(JSON.stringify(event));
} else throw new Error("Usage: node scripts/check-hyena-hulk-traces.js [--events <experiment> <build>]");
