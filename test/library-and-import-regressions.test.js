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
import { compareSnapshots, importObservations, indexedLibraryOverview, libraryOverview, readSnapshot, snapshotDifferences, storeSnapshot } from "../src/research-library.js";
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
