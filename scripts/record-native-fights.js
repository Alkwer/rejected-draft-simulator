import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { readSaveFile } from "../src/save.js";
import { withAsarFile } from "../src/steam-install.js";
import { readGameBundle } from "../src/sketch-data.js";
import { createSteamFightForecast, steamFightSetup } from "../src/steam-fight-forecast.js";

const [installation, catalogFile, saveFile, targetId, horizon, repetitions, destination, scenarioFile] = process.argv.slice(2);
const maxSeconds = Number(horizon);
const count = Number(repetitions);
if (!destination || !Number.isInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > 1800 ||
    !Number.isInteger(count) || count < 1 || count > 100) {
  throw Error("Usage: node scripts/record-native-fights.js <Windows game folder> <catalog> <copied save> <target ID> <horizon seconds> <repeats 1-100> <new output folder>");
}
const bundle = readGameBundle(catalogFile);
const original = readSaveFile(saveFile);
const scenario = scenarioFile ? JSON.parse(fs.readFileSync(scenarioFile, "utf8")) : {};
if (Object.keys(scenario).some(key => !["playerStats", "universeId"].includes(key)) ||
    Object.entries(scenario.playerStats ?? {}).some(([key, value]) => !Object.hasOwn(original.state.playerStats, key) || !Number.isFinite(value))) {
  throw Error("Provide numeric player stat overrides and an optional universeId.");
}
const archive = ["app.asar", "game.asar"].map(n => path.join(installation, "resources", n)).find(f => fs.existsSync(f));
if (!archive) throw Error("Missing renderer archive.");
const assets = withAsarFile(archive, read => {
  const manifest = JSON.parse(read("dist/steam-build-renderer.json"));
  assert.equal(manifest.buildId, bundle.dataMetadata.rendererBuildId, "catalog / renderer mismatch");
  return [bundle.dataMetadata.storeAsset, bundle.dataMetadata.shopAsset].map(asset => {
    const file = "assets/" + asset;
    assert.equal(createHash("sha256").update(read("dist/" + file)).digest("hex"), manifest.files[file]);
    return file;
  });
});
fs.mkdirSync(destination);
const game = fs.mkdtempSync(path.join(os.tmpdir(), "rd-native-game-"));
const resources = path.join(game, "resources");
const bootstrap = path.join(resources, "app");
try {
  fs.mkdirSync(bootstrap, { recursive: true });
  for (const entry of fs.readdirSync(installation, { withFileTypes: true })) {
    if (entry.name !== "locales" && !/\.(dll|pak|bin|dat)$|^vk_swiftshader_icd\.json$/i.test(entry.name)) continue;
    fs.cpSync(path.join(installation, entry.name), path.join(game, entry.name), { recursive: true });
  }
  const exe = path.join(game, "Isolated simulator measurement.exe");
  fs.copyFileSync(path.join(installation, "Rejected Draft.exe"), exe);
  fs.copyFileSync(archive, path.join(resources, "game.asar"));
  fs.mkdirSync(path.join(bootstrap, "build"));
  fs.writeFileSync(path.join(bootstrap, "build", "icon.png"), withAsarFile(archive, read => read("build/icon.png", null)));
  fs.copyFileSync(fileURLToPath(new URL("./native-measurement/main.mjs", import.meta.url)), path.join(bootstrap, "main.mjs"));
  fs.writeFileSync(path.join(bootstrap, "package.json"), JSON.stringify({ name: "rd-isolated-measurement", main: "main.mjs", type: "module" }));
  for (let i = 1; i <= count; i++) await measure(exe, i);
} finally {
  fs.rmSync(game, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}

async function measure(exe, trial) {
  const profile = path.join(game, String(trial), "rejected-draft-test-profile");
  const slots = path.join(profile, "saves", "steam");
  const slot = original.meta?.slot ?? 1;
  fs.mkdirSync(slots, { recursive: true });
  fs.writeFileSync(path.join(slots, "last-slot.txt"), String(slot));
  fs.copyFileSync(saveFile, path.join(slots, "slot-" + slot + ".json"));
  const reservation = net.createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const endpoint = "http://127.0.0.1:" + port;
  const child = spawn(exe, ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + port, "--disable-steam-overlay", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"], {
    cwd: game, env: { ...process.env, RD_TEST_PROFILE: profile, RD_TEST_PORT: String(port) }, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", bytes => { stderr = (stderr + bytes.toString()).slice(-4000); });
  const exited = new Promise(resolve => { child.once("exit", resolve); child.once("error", resolve); });
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready && child.exitCode === null; i++) {
      await delay(150);
      ready = await fetch(endpoint + "/json/version").then(r => r.ok).catch(() => false);
    }
    assert.ok(ready, "Isolated renderer did not open its measurement port. " + stderr + (fs.existsSync(path.join(profile, "boot-error")) ? fs.readFileSync(path.join(profile, "boot-error"), "utf8") : ""));
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, "isolation.json"))).profile, profile);
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 20000 });
    await page.waitForURL(/\/resources\/game\.asar\/dist\//);
    const intro = page.getByRole("button", { name: /click anywhere to continue/i });
    try { await intro.click({ timeout: 30000, force: true }); }
    catch (error) {
      throw new Error("Could not start the copied slot. Renderer screen: " + (await page.locator("body").innerText()).slice(0, 600), { cause: error });
    }
    const capture = await page.evaluate(async ({ assets, archivedStats, universeId, targetId }) => {
      const [storeExports, skillExports] = await Promise.all(assets.map(asset => import(new URL(asset, document.URL))));
      const store = Object.values(storeExports).find(v => typeof v?.getState === "function" && v.getState().challengeSketch);
      const tracker = Object.values(skillExports).find(v => typeof v?.getEncounter === "function");
      if (!store || !tracker) throw Error("The native store or tracker could not be identified.");
      for (const [flag, toggle] of [["autoChallengeActive","toggleAutoChallenge"],["autoRetryActive","toggleAutoRetry"],
        ["randomizerActive","toggleRandomizer"],["victoryLapActive","toggleVictoryLap"]]) {
        if (store.getState()[flag]) store.getState()[toggle]();
      }
      if (store.getState().combatState.isFighting) store.getState().fleeBattle();
      // Keep the copied pre-fight loadout fixed across independent launches, including offline purchases.
      if (universeId) store.setState({ multiverse: { ...store.getState().multiverse, currentUniverseId: universeId } });
      // The game refuses to challenge a sketch at its victory limit. Only this isolated copy forgets those wins.
      store.setState({ sketchVictories: { ...store.getState().sketchVictories, [targetId]: 0 } });
      const fixed = { ...store.getState().playerStats };
      for (const [key, stat] of Object.entries(fixed)) {
        if (typeof stat?.plus === "function" && ["string", "number"].includes(typeof archivedStats[key])) fixed[key] = new stat.constructor(archivedStats[key]);
      }
      store.setState({ autoBuyUnlocked: false, playerStats: fixed });
      const serialize = value => JSON.parse(JSON.stringify(value));
      const events = [];
      let start, encounter, action = 0, timestamp, changes = 0;
      const hook = (method, capture) => {
        const original = tracker[method];
        tracker[method] = function(...args) { capture(...args); return original.apply(this, args); };
      };
      hook("beginEncounter", meta => { start = timestamp = meta.startTime; encounter = meta.id; });
      hook("setResolutionTime", t => { timestamp = t; });
      hook("beginAction", () => { action++; });
      hook("recordOutcome", event => {
        // A first encounter opens, is interrupted at once and opens again. Keep only the fight itself.
        if (event.sub === "EncounterStart") events.length = action = 0;
        if (encounter) events.push({ ...serialize(event), sequence: events.length + 1, actionId: action,
          elapsedMs: Math.max(events.at(-1)?.elapsedMs ?? 0, timestamp - start) });
      });
      const expected = JSON.stringify(fixed);
      // The native store can recompute stats during a fight as offline purchases settle.
      // Restore only the archived input stats synchronously in this controlled experiment.
      let restorations = 0;
      store.subscribe(s => {
        if (s.playerStats === fixed || JSON.stringify(s.playerStats) === expected) return;
        restorations++;
        store.setState({ playerStats: fixed });
      });
      const nativeTick = store.getState().consolidateCombatTick;
      store.setState({ consolidateCombatTick(...args) {
        if (encounter && JSON.stringify(store.getState().playerStats) !== expected) changes++;
        return nativeTick(...args);
      } });
      window.measurement = {
        start(target) {
          const s = store.getState();
          if (JSON.stringify(s.playerStats) !== expected) throw Error("Setup changed before Challenge.");
          if (s.challengeCooldownUntil > Date.now()) return false;
          s.challengeSketch(target);
          return !!encounter && store.getState().combatState.enemyId === target;
        },
        result() {
          if (!encounter) return null;
          const log = tracker.getEncounter({ encounterId: encounter, startTime: start });
          if (!log || log.result === "live" || !(log.endTime > start)) return null;
          const notices = store.getState().notificationHistory ?? [];
          const notice = notices.findLast(n => n.timestamp >= start && ["VICTORY", "DEFEAT"].includes(n.type));
          return serialize({ outcome: log.result, eventCount: log.eventCount, nativeTail: log.events, events, changes, restorations,
            seconds: (log.endTime - start) / 1000, notificationSeconds: notice ? (notice.timestamp - start) / 1000 : null,
            sources: log.totals.sources, killingBlow: log.killingBlowSource });
        },
      };
      const s = store.getState();
      return serialize({ playerStats: s.playerStats, fundamentals: s.fundamentals, multiverse: s.multiverse, combatState: s.combatState,
        skillLevels: s.skillLevels, seppukuConfig: s.seppukuConfig, erasedSketchIds: s.erasedSketchIds, activeBattleSpeedupRemainingSeconds: s.activeBattleSpeedupRemainingSeconds,
        autoRetryActive: s.autoRetryActive, autoChallengeActive: s.autoChallengeActive, lastOpenedGameVersion: s.lastOpenedGameVersion });
    }, { assets, archivedStats: { ...original.state.playerStats, ...scenario.playerStats }, universeId: scenario.universeId, targetId });
    if (scenario.universeId) assert.equal(capture.multiverse.currentUniverseId, scenario.universeId);
    const save = { ...original, meta: { ...original.meta, gameVersion: bundle.dataMetadata.gameVersion, savedAt: Date.now() },
      state: { ...original.state, ...capture } };
    const setup = steamFightSetup(save, targetId);
    const forecast = createSteamFightForecast({ save, ...bundle, targetId, trials: 1000, seed: "native-validation-" + trial, maxSeconds });
    const setupHash = createHash("sha256").update(JSON.stringify(setup)).digest("hex");
    const prefix = path.join(destination, String(trial));
    fs.writeFileSync(prefix + "-forecast.json", JSON.stringify({ setupHash, forecast }), { flag: "wx" });
    await page.waitForFunction(target => window.measurement.start(target), targetId, { polling: 150, timeout: 30000 });
    const result = await (await page.waitForFunction(() => window.measurement.result(), null,
      { polling: 200, timeout: Math.max(180000, maxSeconds * 4000) })).jsonValue();
    assert.equal(result.changes, 0, "A combat tick ran with different effective player stats.");
    assert.equal(result.eventCount, result.events.length);
    assert.deepEqual(result.events.slice(-result.nativeTail.length), result.nativeTail);
    delete result.nativeTail;
    fs.writeFileSync(prefix + "-native.json.gz", gzipSync(JSON.stringify({ setupHash, targetId, ...result })), { flag: "wx" });
    console.log(JSON.stringify({ trial, targetId, setupHash, win: forecast.probabilities.win, outcome: result.outcome,
      seconds: result.seconds, changes: result.changes, events: result.events.length }));
  } finally {
    await browser?.close().catch(() => {});
    child.kill();
    await Promise.race([exited, delay(2500)]);
  }
}
