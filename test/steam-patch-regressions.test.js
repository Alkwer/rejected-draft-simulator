import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffCatalogs } from "../src/catalog-history.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { hasParryEnemyOverkill } from "../src/combat/steam-encounter.js";
import { runMonteCarlo, simulateFight } from "../src/combat.js";
import { readFarmCheckpoint, writeFarmCheckpoint } from "../src/farm-checkpoint.js";
import { DEFAULT_DATA_PATH, runtimeSteamCatalog } from "../src/game-data-update.js";
import { createRng } from "../src/rng.js";
import { projectionStateFromSave } from "../src/save.js";
import { validateDataCompatibility } from "../src/save-analysis.js";
import { syncSteamCatalog } from "../src/steam-catalog.js";
import { hasSteamFightNotifications } from "../src/steam-fight-notifications.js";
import { createWebLongFarmPlan } from "../src/web-core.js";
import { describeBoardDecision } from "../web/long-farm.js";

const project = path.resolve(import.meta.dirname, "..");
const catalog = JSON.parse(fs.readFileSync(DEFAULT_DATA_PATH, "utf8"));
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-patch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("reflected enemy damage credits Overkill from Steam v0.978 onward", () => {
  const player = { maxHp: 300, attack: 0, attackSpeed: 5000, parry: 100, parryDmg: 100 };
  const enemy = { maxHp: 10, attack: 100, minDamage: 100, maxDamage: 100, attackSpeed: 500 };
  for (const [gameVersion, credits] of [["v0.9772", 1], ["v0.9773", 1], ["v0.978", 10], ["v0.9781", 10], ["v0.9782", 10]]) {
    const assumptions = combatAssumptionsFromSave({ meta: { profile: "steam", gameVersion }, state: { fundamentals: { overkillMultiplier: 1 } } });
    const sample = runMonteCarlo({ player, enemy, assumptions, maxSeconds: 3, seed: "parry", trials: 8 });
    assert.deepEqual(sample.winCreditCounts, { [credits]: 8 });
    const reverse = simulateFight({ player: enemy, enemy: player, assumptions, rng: createRng("reverse"), maxSeconds: 3 });
    assert.equal(reverse.lethalEvent.source, "parry");
    assert.equal(reverse.playerHp, 0);
  }
  assert.match(catalog.combatMechanics.functions.attackImplementation, /^[0-9a-f]{64}$/);
});

test("Parry Overkill gate compares Steam patch numbers instead of matching one patch", () => {
  for (const version of ["v0.978", "0.978", "v0.978.0", "v0.9780", "v0.9781", "v0.9782", "V0.9784", "v0.98", "v1.0"]) {
    assert.equal(hasParryEnemyOverkill(version), true, version);
  }
  for (const version of ["v0.9772", "v0.9773", "v0.97", "", undefined, null, "main-ClrVWKXz.js", "v0.978-beta"]) {
    assert.equal(hasParryEnemyOverkill(version), false, String(version));
  }
});

test("death cause identifies the finishing Burn while preserving the dominant direct hit", () => {
  const player = { maxHp: 300, attack: 90, minDamage: 100, maxDamage: 100, attackSpeed: 1500, burnChance: 100, burnDamage: 30 };
  const result = simulateFight({ player, enemy: { maxHp: 100, attack: 0, attackSpeed: 10000 },
    assumptions: { steam: {} }, maxSeconds: 5, rng: createRng("burn") });
  assert.equal(result.damageBreakdown.enemy.direct, 90);
  assert.equal(result.deathCause, "status_damage");
  assert.ok(result.lethalEvent.tags.includes("Burn"));
  assert.equal(result.dominantDamageCause, "direct_damage");
});

test("raw saves, conflicting provenance and unverified scenarios reach the planner verdict", () => {
  const dataMetadata = catalog.metadata;
  const state = { saveProfile: "steam", lastOpenedGameVersion: "v0.9773", playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 500 },
    availableSketches: ["target"], fundamentals: { maxVictories: 100 } };
  const raw = { state };
  assert.ok(validateDataCompatibility({ save: raw, dataMetadata }).some(w => w.code === "game_version_mismatch"));
  const conflict = { state, meta: { gameVersion: "v0.978", profile: "steam" } };
  assert.ok(validateDataCompatibility({ save: conflict, dataMetadata }).some(w => w.code === "conflicting_save_version"));
  assert.equal(projectionStateFromSave(conflict).lastOpenedGameVersion, null);
  // The v prefix alone is not another version.
  const number = dataMetadata.gameVersion.replace(/^v/, "");
  const unprefixed = { state: { ...state, lastOpenedGameVersion: `v${number}` }, meta: { gameVersion: number, profile: "steam" } };
  assert.deepEqual(validateDataCompatibility({ save: unprefixed, dataMetadata }).filter(w => /version/.test(w.code)), []);
  assert.equal(projectionStateFromSave(unprefixed).lastOpenedGameVersion, number);
  const target = { id: "target", name: "Target", rarity: "rough", stats: { maxHp: 1, attack: 0, attackSpeed: 3000 }, rewards: [], currencyRewards: [] };
  const plan = createWebLongFarmPlan({ save: { state: { ...state, lastOpenedGameVersion: dataMetadata.gameVersion, multiverse: { currentUniverseId: "future" } }, version: 99 },
    sketches: { target }, dataMetadata: { ...dataMetadata, buildId: "future" }, targetId: "target", maxSeconds: 5, seed: "conditions" });
  assert.deepEqual(plan.compatibilityWarnings.map(w => w.code), ["unknown_universe","unverified_build","stale_sketch_data"]);
  assert.match(describeBoardDecision(plan, "Target").title, /verification/);
});

test("damaged optional checkpoint stats preserve the original bytes on repin", t => {
  const file = path.join(temporary(t), "point.json");
  const invalid = { id: "checkpoint", slotName: "slot-1", pinnedAt: new Date().toISOString(), settings: { targetId: "twig", seed: "pin", trials: 1, maxSeconds: 5 },
    save: { state: { playerStats: { maxHp: 10, attack: 1, attackSpeed: 100, armor: "broken" } } } };
  const bytes = JSON.stringify(invalid);
  fs.writeFileSync(file, bytes);
  const previous = readFarmCheckpoint(file);
  assert.equal(previous.damaged, true);
  writeFarmCheckpoint(file, invalid, previous);
  const [backup] = fs.readdirSync(path.dirname(file)).filter(f => f.endsWith(".bak"));
  assert.equal(fs.readFileSync(path.join(path.dirname(file), backup), "utf8"), bytes);
});

test("the bundled catalog seeds independent caches and damaged offline stats are rejected", t => {
  const dataPath = path.join(temporary(t), "catalog.json");
  assert.equal(runtimeSteamCatalog(dataPath), dataPath);
  const local = JSON.parse(fs.readFileSync(dataPath));
  local.sketches.imp_joker.stats.attack = "broken";
  fs.writeFileSync(dataPath, JSON.stringify(local));
  assert.equal(runtimeSteamCatalog(dataPath), dataPath);
  assert.throws(() => syncSteamCatalog({ roots: [], dataPath }), /imp_joker\.stats\.attack/);
  assert.equal(catalog.sketches.imp_joker.stats.attack, 625000);
  assert.ok(hasSteamFightNotifications("fabulous_twig"));
  assert.equal(Object.keys(catalog.sketches).filter(hasSteamFightNotifications).length, 233);
});

test("mixed catalog changes retain the relative order of common IDs", () => {
  const diff = diffCatalogs({ sketches: { one: {}, two: {} } }, { sketches: { two: {}, three: {}, one: {} } });
  assert.deepEqual(diff.map(row => row.field), ["sketches.three", "sketches.order"]);
});

test("both CLIs reject invalid requests before writing or simulating", t => {
  const destination = path.join(temporary(t), "new.json");
  for (const options of [["--chek"],["--history","--check"],["--diff"]]) {
    const res = spawnSync(process.execPath, ["src/update-data.js", "--json", "--data", destination, ...options], { cwd: project, encoding: "utf8" });
    assert.equal(res.status, 1);
    assert.equal(JSON.parse(res.stdout).ok, false);
    assert.equal(fs.existsSync(destination), false);
  }
  for (const options of [["--route-seconds","oops"],["--reward-decay","oops"],["--seed"],["--export","bad"]]) {
    const res = spawnSync(process.execPath, ["src/cli.js", "--list-targets", ...options], { cwd: project, encoding: "utf8" });
    assert.equal(res.status, 1);
    assert.ok(res.stderr.includes(options[0]));
  }
  const old = JSON.parse(execFileSync(process.execPath, ["src/cli.js", "--data", "fixtures/steam-26933131.json", "--patch-sanity", "--json"], { cwd: project }));
  assert.equal(old.patchSanity.ok, true);
  assert.equal(old.patchSanity.checkedTargets, 3);
});
