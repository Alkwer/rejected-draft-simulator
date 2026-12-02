import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { archiveCatalog, catalogRevisions, diffCatalogs, resolveCatalogFile } from "../src/catalog-history.js";
import { formatDevServerUrl } from "../src/dev-server-runtime.js";
import { readFarmCheckpoint, writeFarmCheckpoint } from "../src/farm-checkpoint.js";
import { parseSketches, readGameBundle, readOnlyGameBundle } from "../src/sketch-data.js";
import { steamAutoRepeatTarget } from "../src/combat-assumptions.js";
import { syncSteamCatalog } from "../src/steam-catalog.js";

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-catalog-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("catalog import and offline fallback reject malformed status definitions", t => {
  const file = path.join(directory(t), "catalog.json");
  for (const [field, expression] of [["immunities", '[a,"Burn"]'], ["vulnerability", '["Burn",bogus]']]) {
    const source = '{id:"sample",name:"Sample",rarity:"rough",stats:{maxHp:10,attackSpeed:500,' + field + ":" + expression + "},rewards:[]}";
    assert.throws(() => parseSketches(source, { strict: true }), new RegExp(field + ".*sample"));
    const sketch = { id: "sample", name: "Sample", rarity: "rough", stats: { maxHp: 10, attackSpeed: 500 }, currencyRewards: [], rewards: [], [field]: "Burn" };
    fs.writeFileSync(file, JSON.stringify({ sketches: { sample: sketch }, metadata: { platform: "steam" } }));
    assert.throws(() => syncSteamCatalog({ dataPath: file, roots: [] }), new RegExp("sample\\." + field));
  }
});

test("two publishers share an immutable revision and a damaged revision cannot enter the library", async t => {
  const file = path.join(directory(t), "catalog.json");
  const catalog = { metadata: { buildId: "1" }, sketches: { a: { name: "First" } } };
  fs.writeFileSync(file, JSON.stringify(catalog));
  const script = 'import fs from "node:fs"; import {archiveCatalog} from "./src/catalog-history.js"; ' +
    'let file=process.argv[1]; console.log(archiveCatalog(file,JSON.parse(fs.readFileSync(file))).id)';
  const publish = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, file]);
  const [a, b] = await Promise.all([publish(), publish()]);
  assert.equal(a.stdout, b.stdout);
  const first = resolveCatalogFile(file, a.stdout.trim());
  const second = archiveCatalog(file, { ...catalog, metadata: { buildId: "2" } });
  fs.writeFileSync(first, JSON.stringify({ ...catalog, metadata: { buildId: "wrong" } }));
  assert.throws(() => resolveCatalogFile(file, a.stdout.trim()), /checksum mismatch/);
  const warnings = [];
  assert.deepEqual(catalogRevisions(file, { warnings }).map(r => r.id), [second.id]);
  assert.match(warnings[0], /checksum mismatch/);
});

test("Steam sketch currency survives interleaved or reordered fields", () => {
  const stats = 'stats:{maxHp:10,attackSpeed:500}';
  const currency = 'currencyRewards:[{name:"Graphite",amount:new D(10)}]';
  for (const fields of [[stats, "rewards:[]", 'text:"}, unrelated, ["', currency], [currency, "rewards:[]", stats]]) {
    const source = '{id:"sample",name:"Sample",rarity:"rough",' + fields.join(",") + "}";
    assert.deepEqual(parseSketches(source, { strict: true }).sample.currencyRewards, [{ name: "Graphite", amount: 10 }]);
    assert.throws(() => parseSketches(source.replace("new D(10)", "other(10)"), { strict: true }), /reward/);
    assert.throws(() => parseSketches(source.replace(currency, "currencyRewards:[...unknown]"), { strict: true }), /reward.*sample/);
  }
});

test("archived catalog retains order and values, cache detects replacement", t => {
  const file = path.join(directory(t), "catalog.json");
  const original = { metadata: { gameVersion: "v1", buildId: "1" },
    sketches: { a: { name: "Old" } }, shopUpgrades: { x: 1, y: 1 } };
  const changed = { ...original, sketches: { a: { name: "New" } }, shopUpgrades: { y: 1, x: 1 } };
  fs.writeFileSync(file, JSON.stringify(original));
  const historical = archiveCatalog(file, original);
  assert.deepEqual(archiveCatalog(file, original), historical);
  assert.equal(catalogRevisions(file).length, 1);
  assert.equal(readGameBundle(resolveCatalogFile(file, historical.id)).sketches.a.name, "Old");
  assert.deepEqual(diffCatalogs(original, changed).map(x => x.field), ["sketches.a.name", "shopUpgrades.order"]);
  const cached = readOnlyGameBundle(file);
  assert.equal(readOnlyGameBundle(file), cached);
  assert.throws(() => { cached.sketches.a.name = "Changed"; }, TypeError);
  fs.writeFileSync(file + ".next", JSON.stringify(changed));
  fs.renameSync(file + ".next", file);
  assert.equal(readOnlyGameBundle(file).sketches.a.name, "New");
  assert.throws(() => resolveCatalogFile(file, "../unrelated"), /Unknown/);
});

test("replacing a damaged checkpoint preserves the exact original bytes", t => {
  const dir = directory(t);
  const file = path.join(dir, "pinned.json");
  fs.writeFileSync(file, "{damaged");
  const damaged = readFarmCheckpoint(file);
  assert.equal(damaged.damaged, true);
  assert.deepEqual(readFarmCheckpoint(file), damaged);
  const info = writeFarmCheckpoint(file, { slotName: "slot-1.json", save: { version: 87, state: { playerStats: { maxHp: 10, attack: 1, attackSpeed: 500 } } }, settings: { targetId: "a", seed: "test", trials: 1, maxSeconds: 30 } }, damaged);
  assert.equal(readFarmCheckpoint(file).id, info.id);
  const copies = fs.readdirSync(dir).filter(name => name.endsWith(".bak"));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, copies[0]), "utf8"), "{damaged");
});

test("object-shaped Steam boards and IPv6 launcher addresses", () => {
  const state = { availableSketches: { 0: "b" }, autoChallengeActive: true, autoChallengeUnlocked: true };
  assert.equal(steamAutoRepeatTarget(state, "a", "a"), null);
  assert.equal(steamAutoRepeatTarget(state, "b", "b"), "b");
  assert.equal(new URL(formatDevServerUrl({ host: "::", port: 4321 })).href, "http://[::1]:4321/");
  assert.equal(new URL(formatDevServerUrl({ host: "2001:db8::1", port: 4321 })).port, "4321");
});

test("CLI selects Find New Sketches without a target and preserves Markdown settings", () => {
  const args = ["src/cli.js", "--save", "fixtures/synthetic-save.txt", "--trials", "2", "--max-seconds", "5", "--seed", "audit"];
  for (const flag of ["--search-new", "--find-new-sketches"]) {
    const output = execFileSync(process.execPath, [...args, flag, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(output).redrawPlan.mode, "find_new_sketches");
  }
  const mistake = spawnSync(process.execPath, [...args, "--unknown-audit-flag"], { encoding: "utf8" });
  assert.equal(mistake.status, 1);
  assert.match(mistake.stderr, /Unknown option/);
  const md = execFileSync(process.execPath, [...args, "--target", "duct", "--markdown"], { encoding: "utf8" });
  assert.match(md, /seed: audit; fight limit: 5 s/);
  assert.match(md, /Stats source:/);
  assert.doesNotMatch(md, /synthetic-save\.txt/);
});
