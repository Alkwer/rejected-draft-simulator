import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeSteamArchive } from "../fixtures/steam-archive.js";
import { installedSteamBuild, syncSteamCatalog } from "../src/steam-catalog.js";
import { createWebServer } from "../src/web-server.js";
import { gameBuildMessage } from "../web/game-build.js";
import { readGameBundle } from "../src/sketch-data.js";

function writeTestArchive(dir, { profile = "steam", stat = 40, checksum, shopEffect = "e=>new D(1).plus(new D(.3).times(e))", skillMaxLevel = 33 } = {}) {
  const sketch = `const profiles={steam:{id:"steam",sketchStatOverrides:{},sketchRewardOverrides:{}},"steam-demo":{}};
    const version="v0.99",sketches=[{id:"sample",name:"Sample",rarity:"rough",stats:{maxHp:new D(${stat}),attack:1,attackSpeed:500},rewards:[]}];`;
  const store = "const $v=89,options={version:$v,skipHydration:true};";
  const shop = `const upgrades=[{id:"upgrade_sample",stat:"attack",currency:"Wax",baseCost:new D("1e40"),costMultiplier:10,multiplier:${shopEffect},maxLevel:25,isHidden:!0}];`
    + `const di=[{id:"root",name:"Rough Beginnings",maxLevel:${skillMaxLevel},effectPerLevel:1,effectType:"ROUGH_CHANCE",baseCost:new D(1),costMultiplier:new D(20),parentId:null,category:"rarities"}];`;
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  const members = {
    "package.json": JSON.stringify({ name: "rejected-draft", version: "0.99.0" }),
    "dist/steam-build-renderer.json": JSON.stringify({ profile, target: "renderer", buildId: "fixture",
      files: { "assets/data-sketches-A.js": checksum ?? digest(sketch), "assets/game-store-A.js": digest(store),
        "assets/data-skill-tree-A.js": digest(shop), "assets/main-A.js": digest("") } }),
    "dist/assets/data-skill-tree-A.js": shop,
    "dist/assets/game-store-A.js": store,
    "dist/assets/data-sketches-A.js": sketch,
  };
  writeSteamArchive(dir, members);
}

test("a hotfix that keeps the version number is reported until the catalog is refreshed", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-hotfix-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const install = path.join(dir, "steamapps", "common", "Rejected Draft"), dataPath = path.join(dir, "catalog.json");
  const steamBuild = id => fs.writeFileSync(path.join(dir, "steamapps", "appmanifest_4574820.acf"), `"installdir" "Rejected Draft" "buildid" "${id}"`);
  fs.mkdirSync(install, { recursive: true });
  steamBuild(1234);
  writeTestArchive(install);
  const { metadata } = syncSteamCatalog({ steamDir: install, dataPath });
  assert.deepEqual(installedSteamBuild({ metadata, steamDir: install }),
    { stale: false, installed: { buildId: "1234", rendererBuildId: "fixture", gameVersion: "v0.99" } });
  assert.equal(installedSteamBuild({ metadata: { ...metadata, rendererBuildId: "older" }, steamDir: install }).stale, true);
  assert.equal(installedSteamBuild({ metadata, steamDir: null, roots: [path.join(dir, "elsewhere")] }), null);

  const server = createWebServer({ dataPath, steamDir: install });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/`;
  const check = async () => (await fetch(`${url}game-build`)).json();
  assert.equal((await fetch(`${url}game-build`, { headers: { origin: "https://example.com" } })).status, 403);
  assert.equal(gameBuildMessage(await check()), "");
  steamBuild(1235);
  assert.equal(gameBuildMessage(await check()), "Steam installed build 1235. Forecasts still use data from build 1234.");
  assert.equal((await fetch(`${url}import-bundle`, { method: "POST" })).status, 200);
  assert.equal((await check()).stale, false);
  fs.rmSync(path.join(install, "resources"), { recursive: true });
  assert.match((await check()).unreadable, /app\.asar/);
});

test("the build notice names versions when they differ and never invents a build", () => {
  const catalog = { gameVersion: "v0.99", buildId: "1" };
  assert.match(gameBuildMessage({ stale: true, installed: { gameVersion: "v1.0", buildId: "2" }, catalog }), /installed v1\.0\..*from v0\.99\./);
  assert.match(gameBuildMessage({ stale: true, installed: { gameVersion: "v0.99", buildId: null }, catalog }), /has changed/);
  assert.equal(gameBuildMessage({ stale: false, installed: null, catalog }), "");
});

test("Steam import discovers a secondary library, verifies resources, and replaces the catalog as one file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-steam-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const steamapps = path.join(dir, "steamapps");
  const library = path.join(dir, "games library");
  const install = path.join(library, "steamapps", "common", "Rejected Draft");
  const dataPath = path.join(dir, "data", "catalog.json");
  fs.mkdirSync(steamapps);
  fs.mkdirSync(install, { recursive: true });
  fs.writeFileSync(path.join(steamapps, "libraryfolders.vdf"), `"1" { "path" ${JSON.stringify(library)} }`);
  fs.writeFileSync(path.join(library, "steamapps", "appmanifest_4574820.acf"), '"installdir" "Rejected Draft" "buildid" "1234"');
  writeTestArchive(install);
  const options = { roots: [dir], steamDir: null, dataPath };
  const checkCli = (...args) => {
    const run = spawnSync(process.execPath, ["src/update-data.js", "--steam-dir", install, "--data", dataPath, "--json", ...args],
      { encoding: "utf8" });
    return { status: run.status, result: JSON.parse(run.stdout) };
  };
  assert.equal(syncSteamCatalog({ ...options, check: true }).stale, true);
  const stale = checkCli("--fail-if-stale");
  assert.equal(stale.status, 2);
  assert.equal(stale.result.stale, true);
  assert.equal(stale.result.ok, false);
  assert.equal(checkCli("--check").status, 0);
  assert.equal(fs.existsSync(dataPath), false);
  const first = syncSteamCatalog(options);
  const fresh = checkCli("--check", "--fail-if-stale");
  assert.equal(fresh.status, 0);
  assert.equal(fresh.result.stale, false);
  assert.equal(fresh.result.ok, true);
  assert.equal(first.metadata.buildId, "1234");
  assert.equal(first.metadata.gameVersion, "v0.99");
  assert.equal(first.metadata.saveVersion, 89);
  assert.equal(readGameBundle(dataPath).sketches.sample.stats.maxHp, 40);
  assert.deepEqual(readGameBundle(dataPath).shopUpgrades.upgrade_sample, {
    id: "upgrade_sample", statName: "attack", currency: "Wax", baseCost: 1e40, costMultiplier: 10,
    perLevel: 0.3, maxLevel: 25, requiredSkillId: "stats-hidden-upgrades", hidden: true,
  });
  assert.deepEqual(readGameBundle(dataPath).skillTree.root, {
    id: "root", name: "Rough Beginnings", maxLevel: 33, effectPerLevel: 1, effectType: "ROUGH_CHANCE",
    baseCost: "1e0", costMultiplier: "2e1", parentId: null, category: "rarities",
  });
  assert.equal(syncSteamCatalog({ ...options, steamDir: install }).updated, false);
  assert.equal(syncSteamCatalog({ ...options, check: true }).stale, false);
  const original = fs.readFileSync(dataPath, "utf8");
  const cached = JSON.parse(original);
  cached.sketches.sample.stats = Object.fromEntries(Object.entries(cached.sketches.sample.stats).reverse());
  fs.writeFileSync(dataPath, JSON.stringify(cached));
  assert.equal(syncSteamCatalog(options).updated, false, "stat field order does not change a forecast");
  for (const key of ["storeAsset", "mainAsset", "appId"]) {
    const changed = { ...cached, metadata: { ...cached.metadata, [key]: "obsolete" } };
    fs.writeFileSync(dataPath, JSON.stringify(changed));
    assert.equal(syncSteamCatalog({ ...options, check: true }).stale, true, key);
    assert.equal(syncSteamCatalog(options).updated, true, key);
  }
  for (const unusable of [null, { metadata: cached.metadata, sketches: [null] },
    { ...cached, sketches: { sample: { id: "sample", name: "Sample", rarity: "rough" } } },
    { ...cached, shopUpgrades: { upgrade_sample: null } },
    { ...cached, skillTree: { root: null } }]) {
    const contents = JSON.stringify(unusable);
    fs.writeFileSync(dataPath, contents);
    assert.throws(() => syncSteamCatalog({ ...options, roots: [] }), /installation not found/);
    assert.equal(syncSteamCatalog({ ...options, check: true }).stale, true);
    assert.equal(fs.readFileSync(dataPath, "utf8"), contents);
    assert.equal(syncSteamCatalog(options).updated, true);
    assert.equal(fs.readFileSync(dataPath, "utf8"), original);
  }
  for (const [settings, error] of [
    [{ profile: "steam-demo" }, /full Steam/],
    [{ checksum: "incorrect" }, /differs from/],
    [{ shopEffect: "e=>e*e" }, /Unsupported Steam shop upgrade/],
    [{ skillMaxLevel: 0 }, /Unsupported Steam skill tree node/],
    [{ stat: '"1e500"' }, /numeric value/],
    [{ stat: 0 }, /Incomplete/],
  ]) {
    writeTestArchive(install, settings);
    assert.throws(() => syncSteamCatalog(options), error);
    assert.equal(fs.readFileSync(dataPath, "utf8"), original);
  }
  assert.equal(syncSteamCatalog({ ...options, roots: [] }).offline, true);
  assert.throws(() => syncSteamCatalog({ ...options, roots: [], check: true }), /installation not found/);
});
