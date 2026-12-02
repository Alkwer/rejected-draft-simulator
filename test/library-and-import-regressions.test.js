import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serializeSave } from "../src/web-core.js";
import { archiveCatalog, catalogRevisions } from "../src/catalog-history.js";
import { readFarmCheckpoint } from "../src/farm-checkpoint.js";
import { syncSteamCatalog } from "../src/steam-catalog.js";
import { createCalibrationReport, parseCombatLogImport } from "../src/calibration.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { parseSaveEnvelope } from "../web/save-format.js";
import { decodeSaveText } from "../src/save.js";
import { parseRouteSpecs } from "../src/route-options.js";
import { compareSnapshots, importObservations, indexedLibraryOverview, libraryExclusions, libraryOverview, libraryTrend,
  readObservation, readSnapshot, snapshotDecisionMarkdown, snapshotDifferences, storeSnapshot, updateSnapshotAnnotation } from "../src/research-library.js";
import { createWebServer } from "../src/web-server.js";
import { catalogCountermeasures } from "../src/target-profile.js";

const playerStats = { maxHp: 100, attack: 20, attackSpeed: 1000 };
const save = { version: 87, meta: { profile: "steam", gameVersion: "v0.9773" }, state: { playerStats, availableSketches: ["a"] } };
const catalog = { a: { id: "a", name: "Sample", rarity: "rough", stats: playerStats, rewards: [], currencyRewards: [] } };
const metadata = { gameVersion: "v0.9773", buildId: "123", platform: "steam", saveVersion: 87 };
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-library-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("replay preserves reservoir order of object boards and canonicalizes unrelated properties", () => {
  const x = { state: { b: 2, a: 1, availableSketches: { slotZ: "a", slotA: "b" } } };
  const equivalent = { state: { a: 1, b: 2, availableSketches: x.state.availableSketches } };
  assert.equal(serializeSave(x).saveHash, serializeSave(equivalent).saveHash);
  assert.deepEqual(Object.values(JSON.parse(serializeSave(x).json).state.availableSketches), ["a","b"]);
  assert.notEqual(serializeSave(x).saveHash, serializeSave({ state: { ...x.state, availableSketches: { slotA: "b", slotZ: "a" } } }).saveHash);
});

test("calibration checks the build, schema, malformed optional stats and observed time after import", () => {
  const log = { targetId: "a", playerStats, outcome: "loss", seconds: 2, combatAssumptions: combatAssumptionsFromSave(save) };
  const records = [log, { ...log, buildId: "other" }, { ...log, saveVersion: 86 },
    { ...log, playerStats: { ...playerStats, armor: "invalid" } }, { ...log, seconds: -5 }];
  const imported = parseCombatLogImport(JSON.stringify({ metadata, logs: records })).logs;
  const report = createCalibrationReport({ save, sketches: catalog, dataMetadata: metadata, externalLogs: imported, trials: 2, maxSeconds: 5 });
  assert.deepEqual(report.comparisons.map(c => c.tuningExclusion), [null,"calibration_build_mismatch","calibration_schema_mismatch","calibration_player_stats_invalid",null]);
  assert.equal(report.comparisons[4].actual.seconds, null);
  assert.equal(report.comparisons[4].durationIssue,"invalid_observed_duration");
  assert.equal(report.comparisons[0].buildId,"123");
});

test("partial pin, malformed offline records and a damaged revision are isolated", t => {
  const dir = temp(t), file = path.join(dir,"data.json");
  fs.writeFileSync(file, JSON.stringify({ id: "partial", save: {}, settings: {} }));
  assert.ok(readFarmCheckpoint(file).damaged);
  const old = { metadata, sketches: catalog };
  const a = archiveCatalog(file,old), b = archiveCatalog(file,{ ...old, metadata: { ...metadata, buildId:"2" } });
  fs.writeFileSync(b.path, "{oops");
  const warnings = [], labels = [];
  assert.deepEqual(catalogRevisions(file,{ warnings, previousNames: (id,name) => labels.push([id,name]) }).map(r => r.id),[a.id]);
  assert.match(warnings[0],new RegExp(b.id)); assert.deepEqual(labels,[["a","Sample"]]);
  fs.writeFileSync(file,JSON.stringify({ ...old, sketches: { a: { ...catalog.a, rewards: null } } }));
  assert.throws(() => syncSteamCatalog({dataPath:file,roots:[]}),/installation not found/i);
  assert.deepEqual(parseRouteSpecs("a:b|"),[{name:"a",ids:["b"]}]);
  const encoded = Buffer.from(JSON.stringify(save)).toString("base64url");
  for (const decode of [parseSaveEnvelope,decodeSaveText]) {
    assert.equal(decode(encoded).version,87);
    assert.throws(() => decode(encoded+"!"),/Invalid Rejected Draft save/);
  }
  assert.equal(catalogCountermeasures({stats:{ armor: 12 }})[0].counter,"Armor penetration");
});

test("snapshot library deduplicates, preserves decisions, compares builds and separates observation cohorts", t => {
  const dir = temp(t);
  const input = { name: "Start", tags: "farm", decision: "Fight", saveText: JSON.stringify(save) };
  const first = storeSnapshot(dir,input);
  assert.equal(storeSnapshot(dir,input).created,false);
  const next = structuredClone(save); next.state.playerStats.attack = 300; next.state.currencies = { Photon: 6 };
  const second = storeSnapshot(dir,{ ...input,name:"End",saveText:JSON.stringify(next) });
  const result = compareSnapshots({ left:readSnapshot(dir,first.id), right:readSnapshot(dir,second.id),
    targetId:"a",sketches:catalog,dataMetadata:metadata, trials:12,maxSeconds:10 });
  assert.deepEqual(result.changes.map(c=>c.key),["attack","Photon"]);
  assert.equal(result.results.length,2);
  assert.throws(()=>readSnapshot(dir,"../"),/snapshot/);
  const csvCell = value => '"' + JSON.stringify(value).replaceAll('"', '""') + '"';
  const setup = [playerStats, playerStats, combatAssumptionsFromSave(save)].map(csvCell).join(",");
  const csv = 'encounterId,buildId,modelVersion,targetId,outcome,seconds,maxSeconds,forecastWinRate,note,playerStats,targetStats,combatAssumptions\n'
    + `a,123,28,a,win,3,300,0.2,"early, quick",${setup}\nb,123,28,a,loss,5,300,0.2,late,${setup}`;
  const imp = text => importObservations(dir,{text,snapshotId:first.id});
  assert.deepEqual(imp(csv),{created:2,duplicates:0,issues:[]});
  assert.equal(imp(csv).duplicates,2);
  assert.equal(imp(csv.replace("a,win,3","a,loss,3")).issues[0].code,"conflicting_encounter_id");
  assert.equal(imp(csv.replaceAll("123,28","321,29").replace("a,321","c,321").replace("b,321","d,321")).created,2);
  assert.equal(imp(JSON.stringify({targetId:"a",outcome:"timeout",seconds:3})).created,1);
  assert.equal(imp(JSON.stringify({targetId:"a",outcome:"loss",seconds:-1})).issues.length,1);
  assert.equal(imp(JSON.stringify({targetId:"a",outcome:"win",seconds:3,maxSeconds:"invalid"})).issues[0].code,"invalid_setup_model_or_horizon");
  assert.equal(imp(JSON.stringify({targetId:"a",outcome:"loss",seconds:3,playerStats:{...playerStats,armor:"oops"}})).issues[0].code,"invalid_combat_stats");
  const damaged = path.join(dir,"snapshots","f".repeat(64));
  fs.mkdirSync(damaged); fs.writeFileSync(path.join(damaged,"entry.json"),"null");
  const overview=libraryOverview(dir);
  assert.equal(overview.warnings.length,1);
  assert.equal(overview.snapshots.find(s=>s.id===second.id).metrics["Stat · attack"],300);
  assert.deepEqual(overview.profiles.map(g=>g.count),[2,2]); assert.equal(overview.ungrouped,1);
  assert.equal(overview.snapshots[0].decision,"Fight");
});

test("library separates full combat conditions even when records share a setup and snapshot", async t => {
  const dir = temp(t);
  const snapshotId = storeSnapshot(dir, { saveText: JSON.stringify(save) }).id;
  const base = { encounterId: "first", targetId: "a", outcome: "win", seconds: 3, maxSeconds: 30,
    buildId: "current", modelVersion: 28, forecastWinRate: 0.4, setupId: "same",
    playerStats, targetStats: playerStats, combatAssumptions: combatAssumptionsFromSave(save) };
  const importLogs = (...logs) => importObservations(dir, { text: JSON.stringify(logs), snapshotId });
  assert.equal((await indexedLibraryOverview(dir)).observations, 0);
  assert.equal(importLogs(base, { ...base, encounterId: "second" }, { ...base, encounterId: "third", targetStats: { ...playerStats, maxHp: 2000, attack: 100 } },
    { ...base, encounterId: "fourth", playerImmunities: ["Burn"] }, { ...base, encounterId: "fifth", targetStats: { maxHp: 20 } }).created, 5);
  const changed = importLogs({ ...base, targetStats: { ...playerStats, attack: 70 }, vulnerability: ["burn", 2] });
  assert.equal(changed.duplicates, 0);
  assert.deepEqual(changed.issues, [{ record: 1, code: "conflicting_encounter_id", differences: ["targetStats", "targetVulnerability"] }]);
  assert.equal(importLogs(base).duplicates, 1);
  const [a, b] = await Promise.all([indexedLibraryOverview(dir), indexedLibraryOverview(dir)]);
  assert.deepEqual(a, b);
  assert.equal(a.ungrouped, 1);
  assert.deepEqual(a.profiles.map(group => group.count).sort(), [1, 1, 2]);
});

test("library recovers JSONL past the first corrupt line and keeps physical line numbers", t => {
  const dir = temp(t);
  const valid = { targetId: "a", outcome: "Victory", seconds: 2 };
  const text = ["broken", JSON.stringify(valid), "", ...["not won", "no victory", "win rate unknown"]
    .map(outcome => JSON.stringify({ ...valid, outcome }))].join("\n");
  const result = importObservations(dir, { text });
  assert.equal(result.created, 1);
  assert.deepEqual(result.issues.map(issue => issue.line), [1, 4, 5, 6]);
  const explicit = importObservations(dir, { filename: "serial.jsonl", text: "\r\n" + JSON.stringify({ ...valid, outcome: "not won" }) });
  assert.deepEqual(explicit.issues, [{ line: 2, code: "invalid_outcome_target_or_duration" }]);
});

test("snapshot differences capture combat unlocks and board state and history sorts by saved time", async t => {
  const dir = temp(t);
  const earlier = { ...save, meta: { profile: "steam", savedAt: "2026-11-28T15:00:00Z" },
    state: { ...save.state, lastOpenedGameVersion: "v0.9773" } };
  const later = { ...earlier, meta: { ...earlier.meta, savedAt: "2026-11-30T15:00:00Z" },
    state: { ...earlier.state, skillLevels: { "fund-seppuku": 1 }, glossaryUnlocks: ["a"], victoryLapActive: true,
      multiverse: { currentUniverseId: "mv-easy-2" }, boostedSketchIds: ["a"], hiddenSketches: ["a"] } };
  const changes = snapshotDifferences(earlier, later).map(change => change.key);
  assert.deepEqual(changes, ["fund-seppuku", "universe", "unlocks", "victoryLapActive", "boosted", "hidden"]);
  storeSnapshot(dir, { name: "Later", saveText: JSON.stringify(later) });
  storeSnapshot(dir, { name: "Earlier", saveText: JSON.stringify(earlier) });
  const { snapshots } = await indexedLibraryOverview(dir);
  assert.deepEqual(snapshots.map(snapshot => [snapshot.name, snapshot.gameVersion]), [["Earlier", "v0.9773"], ["Later", "v0.9773"]]);
});

test("library and calibration exclude the same incomplete Steam settings and retain the source", async t => {
  const dir = temp(t);
  const incomplete = { targetId: "a", outcome: "loss", seconds: 2, maxSeconds: 30,
    buildId: "27080706", patchVersion: "v0.978", modelVersion: 30, forecastWinRate: 0.4,
    playerStats, targetStats: playerStats, combatAssumptions: { combatSpeedMultiplier: 1, flowStateActive: false } };
  const complete = { ...incomplete, combatAssumptions: combatAssumptionsFromSave(save) };
  const batch = [incomplete, { ...incomplete, patchVersion: undefined }, complete];
  assert.equal(importObservations(dir, { text: JSON.stringify(batch) }).created, 3);
  const { entries } = await libraryExclusions(dir);
  const dataMetadata = { gameVersion: "v0.978", buildId: "27080706", platform: "steam" };
  const report = createCalibrationReport({ externalLogs: [incomplete, complete], dataMetadata, trials: 2 });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].exclusion, report.comparisons[0].tuningExclusion);
  const first = entries.find(record => record.patch === "v0.978");
  assert.deepEqual(readObservation(dir, first.id).source, incomplete);
  assert.equal((await indexedLibraryOverview(dir)).profiles[0].count, 1);
});

test("CSV import reports physical lines and recovers around field and column errors", t => {
  const dir = temp(t);
  const text = '\ufefftargetId,outcome,seconds,note\r\n'
    + 'a,win,2,"first line\r\nsecond line"\r\n\r\n'
    + 'b,loss,2,too,many\r\n'
    + 'c,loss,2,stray"quote\r\n'
    + 'd,timeout,5,good\r\n'
    + 'e,win,9,"unfinished\r\nf,win,9,ambiguous';
  assert.deepEqual(importObservations(dir, { filename: "fights.csv", text }), {
    created: 2, duplicates: 0, issues: [
      { line: 5, code: "unexpected_csv_column_count" },
      { line: 6, code: "invalid_quoted_csv_cell" },
      { line: 8, code: "unclosed_csv_field_remaining_rows_ambiguous" },
    ],
  });
});

test("snapshot deltas preserve separate Quintessence balances and exact values", () => {
  const left = { state: { ...save.state, quintessence: "1e300", pendingQuintessence: "1e90" } };
  const right = { state: { ...save.state, currencies: { Quintessence: "2e400" }, pendingQuintessence: 0 } };
  assert.deepEqual(snapshotDifferences(left, right), [
    { section: "currencies", key: "Quintessence", before: "1e300", after: "2e400" },
    { section: "quintessence", key: "pendingQuintessence", before: "1e90", after: 0 },
  ]);
  delete left.state.pendingQuintessence;
  assert.equal(snapshotDifferences(left, right)[1].before, null);
});

test("a same-save reimport recovers damaged content and retains its previous files and annotations", async t => {
  const dir = temp(t);
  const input = { name: "Original", decision: "Fight", saveText: JSON.stringify(save) };
  const { id } = storeSnapshot(dir, input);
  updateSnapshotAnnotation(dir, { id, decision: "Updated decision", outcome: "Fight won" });
  assert.equal((await indexedLibraryOverview(dir, {})).warnings.length, 0);
  const location = path.join(dir, "snapshots", id);
  const damaged = JSON.stringify({ ...save, state: { ...save.state, redrawCount: 123 } });
  fs.writeFileSync(path.join(location, "save.json"), damaged);
  assert.throws(() => readSnapshot(dir, id), /damaged/);
  assert.match((await indexedLibraryOverview(dir, {})).warnings[0], /Unreadable snapshot Original/);
  assert.deepEqual(storeSnapshot(dir, input), { id, created: false, recovered: true });
  const backup = fs.readdirSync(location).find(name => name.startsWith(".recovery-"));
  assert.equal(fs.readFileSync(path.join(location, backup, "save.json"), "utf8"), damaged);
  assert.equal(JSON.parse(fs.readFileSync(path.join(location, backup, "entry.json"), "utf8")).decision, "Fight");
  assert.equal(readSnapshot(dir, id).state.redrawCount, undefined);
  assert.match(snapshotDecisionMarkdown(dir, id), /Updated decision/);
  assert.equal((await indexedLibraryOverview(dir, {})).warnings.length, 0);
  fs.writeFileSync(path.join(location, "save.json"), JSON.stringify({ state: {} }));
  assert.throws(() => readSnapshot(dir, id), /damaged/);
  assert.equal(storeSnapshot(dir, input).recovered, true);
});

test("snapshot history pages, filtered trends and editable Markdown decisions use immutable save identities", async t => {
  const dir = temp(t);
  const ids = Array.from({ length: 28 }, (_, index) => storeSnapshot(dir, {
    name: "Board " + index, group: index % 2 ? "slot A" : "slot B",
    saveText: JSON.stringify({ ...save, meta: { ...save.meta, savedAt: 1_000 + index },
      state: { ...save.state, quintessence: String(index), redrawCount: index } }),
  }).id);
  const second = await indexedLibraryOverview(dir, { page: "2" });
  assert.deepEqual(second.history, { page: 2, pages: 2, total: 28 });
  assert.deepEqual(second.snapshots.map(snapshot => snapshot.id), ids.slice(25));
  assert.ok(second.snapshots.every(snapshot => !Object.hasOwn(snapshot, "metrics")));
  const forecast = { targetId: "a", model: "30", catalog: "2026", seed: "before", maxSeconds: 300, wins: 75, trials: 100 };
  updateSnapshotAnnotation(dir, { id: ids[0], group: "slot A", decision: "Try **before**", outcome: "Won later", forecast, followUpId: ids[1] });
  assert.throws(() => updateSnapshotAnnotation(dir, { id: ids[1], followUpId: ids[0] }), /same time or later/);
  const filtered = await indexedLibraryOverview(dir, { group: "slot a" });
  assert.equal(filtered.history.total, 15);
  assert.equal(filtered.snapshots[0].decision, "Try **before**");
  assert.equal(serializeSave(readSnapshot(dir, ids[0])).saveHash, ids[0]);
  assert.deepEqual((await libraryTrend(dir, { group: "slot a", metric: "Quintessence" })).entries.map(entry => entry.value),
    ["0", ...Array.from({ length: 14 }, (_, i) => String(i * 2 + 1))]);
  const markdown = snapshotDecisionMarkdown(dir, ids[0]);
  assert.match(markdown, /Wins 75\/100 \(75.0%\)/);
  assert.match(markdown, /Won later/);
  assert.match(markdown, /\| progress \| redrawCount \| 0 \| 1 \|/);
});

test("an HTTP health check completes while a large observations import continues", { timeout: 15_000 }, async t => {
  const libraryDir = temp(t);
  const server = createWebServer({ libraryDir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const logs = Array.from({ length: 300 }, (_, index) => ({ targetId: "a", outcome: "loss", seconds: 3, encounterId: String(index) }));
  let finished = false;
  const importing = fetch(base + "/api/library/observations", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ text: JSON.stringify(logs) }),
  }).then(response => response.json()).finally(() => { finished = true; });
  const observationsDir = path.join(libraryDir, "observations");
  let published = false;
  try {
    while (!finished && !published) {
      published = fs.existsSync(observationsDir) && fs.readdirSync(observationsDir).some(name => /^[a-f0-9]{64}$/.test(name));
      if (!published) await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(published);
    const health = await fetch(base + "/api/health").then(response => response.json());
    assert.equal(health.ok, true);
    assert.equal(finished, false);
  } finally { assert.equal((await importing).created, logs.length); }
});
