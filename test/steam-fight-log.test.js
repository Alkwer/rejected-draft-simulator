import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createWebServer } from "../src/web-server.js";
import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { createSteamFightMonitor, handleSteamFightRequest, listSteamFights } from "../src/steam-fight-log.js";

const slot = {
  version: 86, meta: { profile: "steam", gameVersion: "v0.9771", savedAt: 1770000000000 },
  state: {
    saveProfile: "steam",
    playerStats: { maxHp: 100, attack: 20, attackSpeed: 1000, minDamage: 100, maxDamage: 100 },
    availableSketches: ["hyena_hulk"], erasedSketchIds: ["hyena_hulk"],
  },
};

const archivedForecast = {
  target: { id: "hyena_hulk", name: "Hyena Hulk" },
  trials: 4,
  maxSeconds: 2,
  probabilities: { win: 0.25, loss: 0.75, timeout: 0 },
  duration: { medianSeconds: 1, p10Seconds: 0.5, p90Seconds: 1.5 },
  assumptions: { combatSpeedMultiplier: 1, steam: { universeId: "mv-original" } },
  player: { maxHp: 100, attack: 20 },
  enemy: { maxHp: 1000 },
};

test("archive comparisons use one forecast per observed fight at the same horizon and setup", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rd-group-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(outcome, elapsedSeconds, overrides = {}, source) {
    const id = randomUUID();
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, "result-1"), { recursive: true });
    const forecast = { ...archivedForecast, modelVersion: "6", dataMetadata: { buildId: "build" }, ...overrides };
    fs.writeFileSync(path.join(dir, "forecast.json"), JSON.stringify({
      id, gameVersion: "patch", source: "export", capturedAt: "2026-11-24T00:00:00Z", forecast,
    }));
    fs.writeFileSync(path.join(dir, "result-1", "observation.json"), JSON.stringify({ outcome, elapsedSeconds, source,
      ...(source === "steam-notification" && { setupEvidenceVersion: 1 }) }));
    return id;
  }
  write("win", 1, {}, "steam-notification");
  const victoryCredits = { baseCredits: 3, overkillMultiplier: 0.1 };
  const credited = write("loss", 3, { trials: 20, player: { attack: 20, maxHp: 100 },
    assumptions: { ...archivedForecast.assumptions, victoryCredits } });
  write("timeout", 1);
  write("loss", 1, { player: { attack: 21, maxHp: 100 } });
  write("loss", 1, { assumptions: { ...archivedForecast.assumptions, combatSpeedMultiplier: 2, victoryCredits } });
  write("win", 1, { modelVersion: null });
  const { groups, excluded } = handleSteamFightRequest({ root, pathname: "/api/steam-fights/comparisons", method: "GET" });
  assert.equal(excluded, 2);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].fights, 2);
  assert.deepEqual(groups[0].timingSources, { steamNotification: 1, manual: 1 });
  assert.deepEqual(groups[0].observed, { win: 1, loss: 0, timeout: 1 });
  assert.deepEqual(groups[0].expected, { win: 0.5, loss: 1.5, timeout: 0 });
  assert.deepEqual(groups[0].durationRange, { below: 0, within: 1, above: 1, indeterminate: 0 });
  const { fight } = handleSteamFightRequest({ root, pathname: `/api/steam-fights/${credited}`, method: "GET" });
  assert.deepEqual(fight.forecast.assumptions.victoryCredits, victoryCredits);
});

test("the archive index follows manual revisions and direct reads of corrupted or repaired files", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rd-archive-cache-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = randomUUID();
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "forecast.json"), JSON.stringify({
    id, source: "export", capturedAt: "2026-11-24T00:00:00Z", forecast: archivedForecast,
  }));
  assert.equal(listSteamFights(root)[0].outcome, null);
  const pathname = "/api/steam-fights/" + id;
  handleSteamFightRequest({ root, pathname: pathname + "/observation", method: "PUT",
    body: { revision: 0, outcome: "loss", elapsedSeconds: 1 } });
  assert.equal(listSteamFights(root)[0].outcome, "loss");
  handleSteamFightRequest({ root, pathname: pathname + "/observation", method: "PUT",
    body: { revision: 1, outcome: "win", elapsedSeconds: 1 } });
  assert.equal(listSteamFights(root)[0].outcome, "win");
  const observation = path.join(dir, "result-2", "observation.json");
  const bytes = fs.readFileSync(observation);
  fs.writeFileSync(observation, "{corrupt");
  assert.throws(() => handleSteamFightRequest({ root, pathname, method: "GET" }), { status: 422 });
  assert.deepEqual(listSteamFights(root), [{ id, unreadable: true }]);
  fs.writeFileSync(observation, bytes);
  assert.equal(handleSteamFightRequest({ root, pathname, method: "GET" }).fight.observation.outcome, "win");
  assert.equal(listSteamFights(root)[0].outcome, "win");
});

async function startServer(options) {
  const server = createWebServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/steam-fights`;
  return {
    request: (suffix = "", method = "GET", body, headers = {}) => fetch(url + suffix, {
      method, headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("saved Steam fight keeps the original slot and forecast across edits, retries and server restarts", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-steam-fight-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { steamSaveDir: dir, fightLogDir: path.join(dir, "log") };
  let server = await startServer(options);
  t.after(() => server.close());
  const request = (...args) => server.request(...args);
  const body = { id: randomUUID(), source: "steam", trials: 8, maxSeconds: 10 };
  const entry = "/" + body.id;
  assert.deepEqual((await (await request()).json()).fights, []);
  assert.equal((await request("", "POST", body)).status, 404);
  const file = path.join(dir, "slot-1.json");
  const bytes = Buffer.from(JSON.stringify(slot)).toString("base64") + "\r\n";
  fs.writeFileSync(file, bytes);
  const capture = await (await request("", "POST", body)).json();
  assert.equal(capture.ok, true, capture.error);
  const initial = capture.fight;
  assert.equal(initial.source, "slot-1.json");
  assert.equal(initial.forecast.target.id, "hyena_hulk");
  assert.equal(initial.forecast.enemy.maxHp, 500_000_000);
  assert.equal(initial.forecast.enemy.isPreciseErased, true);
  assert.equal(initial.gameVersion, slot.meta.gameVersion);
  assert.equal(initial.revision, 0);
  assert.equal(initial.observation, null);
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  fs.writeFileSync(file, JSON.stringify({ ...slot, state: { ...slot.state, erasedSketchIds: [] } }));
  assert.deepEqual((await (await request("", "POST", body)).json()).fight, initial);
  assert.equal((await request("", "POST", { ...body, maxSeconds: 20 })).status, 409);
  const download = await request(entry + "/save");
  assert.match(download.headers.get("content-disposition"), /attachment/);
  assert.equal(await download.text(), bytes);
  assert.equal((await request(entry + "/save", "GET", undefined, { origin: "https://example.org" })).status, 403);

  const record = (observation) => request(entry + "/observation", "PUT", observation);
  const result = { revision: 0, outcome: "loss", elapsedSeconds: 3.2 };
  const observed = (await (await record(result)).json()).fight;
  assert.equal(observed.observation.outcomeProbability, initial.forecast.probabilities.loss);
  assert.equal(observed.observation.medianDeltaSeconds, 3.2 - initial.forecast.duration.medianSeconds);
  assert.equal(observed.revision, 1);
  assert.deepEqual((await (await record(result)).json()).fight, observed);
  assert.equal((await record({ ...result, elapsedSeconds: 4 })).status, 409);
  assert.equal((await record({ ...result, elapsedSeconds: -1, revision: 1 })).status, 400);
  const corrected = (await (await record({ revision: 1, outcome: "win", elapsedSeconds: 12 })).json()).fight;
  assert.equal(corrected.revision, 2);
  assert.equal(corrected.observation.outcomeProbability, null);
  assert.deepEqual(corrected.forecast, initial.forecast);
  await server.close();
  server = await startServer(options);
  assert.deepEqual((await (await request(entry)).json()).fight, corrected);
  const { fights } = await (await request()).json();
  assert.equal(fights.length, 1);
  assert.equal(fights[0].outcome, "win");
});

test("Steam export capture validates the file, creates independent forecasts and preserves pending observations", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-export-fight-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = await startServer({ fightLogDir: dir });
  t.after(() => server.close());
  const capture = (body) => server.request("", "POST", body);
  const body = { source: "export", trials: 2, maxSeconds: 1, saveText: "\uFEFF" + JSON.stringify(slot) };
  assert.equal((await capture(null)).status, 400);
  assert.equal((await capture({ ...body, id: [randomUUID()] })).status, 400);
  assert.equal((await capture({ ...body, targetId: "nonexistent" })).status, 400);
  assert.equal((await capture({ ...body, saveText: "invalid" })).status, 400);
  assert.equal((await capture({ ...body, saveText: JSON.stringify({ version: 52, state: {} }) })).status, 400);
  assert.equal((await capture({ ...body, trials: 0 })).status, 400);
  assert.deepEqual((await (await server.request()).json()).fights, []);
  const first = (await (await capture(body)).json()).fight;
  const second = (await (await capture(body)).json()).fight;
  assert.notEqual(first.id, second.id);
  assert.equal(first.source, "export");
  assert.equal(first.observation, null);
  const download = await server.request(`/${first.id}/save`);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(body.saveText));
  assert.equal((await capture({ ...body, id: first.id, saveText: JSON.stringify(slot) })).status, 409);
  assert.equal((await (await server.request()).json()).fights.length, 2);
});

test("Steam monitor imports a Hyena result in the background from the captured slot after a restart", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-observed-fight-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { steamSaveDir: dir, fightLogDir: path.join(dir, "log"), watchSteamFightsOnStart: true };
  const original = path.join(dir, "slot-1.json");
  const later = path.join(dir, "slot-2.json");
  const empty = { ...slot, meta: { ...slot.meta, slot: 1, savedAt: Date.now() }, state: { ...slot.state, notificationHistory: [] } };
  fs.writeFileSync(original, JSON.stringify(empty));
  let server = await startServer(options);
  t.after(() => server.close());
  async function capture() {
    const { fight } = await (await server.request("", "POST", { trials: 1, maxSeconds: 2 })).json();
    return fight;
  }
  const first = await capture();
  const second = await capture();
  const start = Date.parse(second.capturedAt) + 10;
  const notices = [{ type: "DEFEAT", message: "Defeated by Hyena Hulk! 7 second cooldown.",
    action: { kind: "combat-log", startTime: start, encounterId: "combat-42" }, timestamp: start + 1999 }];
  const saved = { ...empty, meta: { ...empty.meta, savedAt: start + 2000 },
    state: { ...empty.state, notificationHistory: notices } };
  fs.writeFileSync(later, JSON.stringify({ ...saved, meta: { ...saved.meta, slot: 2 } }));
  fs.writeFileSync(path.join(dir, "last-slot.txt"), "2");
  await server.close();
  server = await startServer(options);
  const fetchFight = async (id) => (await server.request("/" + id)).json();
  assert.equal((await fetchFight(second.id)).fight.observation, null);
  fs.writeFileSync(original, Buffer.from(JSON.stringify(saved)).toString("base64"));
  // No open page or polling HTTP request is required to persist an observation.
  const persisted = path.join(options.fightLogDir, second.id, "result-1", "observation.json");
  const deadline = Date.now() + 10000;
  while (!fs.existsSync(persisted) && Date.now() < deadline) await delay(100);
  assert.ok(fs.existsSync(persisted));
  const rawObservation = JSON.parse(fs.readFileSync(persisted, "utf8"));
  assert.equal(rawObservation.elapsedSeconds, 1.999);
  assert.equal(rawObservation.outcomeProbability, second.forecast.probabilities.loss);
  const { fight } = await fetchFight(second.id);
  assert.equal(fight.revision, 1);
  assert.equal(fight.observation.source, "steam-notification");
  assert.equal(fight.observation.encounterId, "combat-42");
  assert.equal(fight.observation.elapsedSeconds, 1.999);
  assert.equal(fight.observation.gameVersion, empty.meta.gameVersion);
  assert.equal(fight.observation.saveVersion, empty.version);
  assert.equal(fight.observation.outcome, "loss");
  assert.deepEqual(fight.forecast, second.forecast);
  const older = await fetchFight(first.id);
  assert.equal(older.fight.observation, null);
  assert.equal(older.monitorStatus, "superseded");

  // A prior version stored rounded elapsed time and calculated the comparison with it.
  fs.writeFileSync(persisted, JSON.stringify({ ...rawObservation, elapsedSeconds: 2, outcomeProbability: null }));
  assert.deepEqual((await fetchFight(second.id)).fight, fight);

  // An explicit manual correction can replace automatic timing even when the values agree.
  const corrected = await server.request("/" + second.id + "/observation", "PUT", {
    revision: 1, outcome: "loss", elapsedSeconds: 1.999,
  });
  const correctedFight = (await corrected.json()).fight;
  assert.equal(correctedFight.revision, 2);
  assert.equal(correctedFight.observation.source, undefined);
  const atHorizon = await server.request("/" + second.id + "/observation", "PUT", {
    revision: 2, outcome: "loss", elapsedSeconds: 2,
  });
  assert.equal((await atHorizon.json()).fight.observation.outcomeProbability, null);
  await server.close();
  server = await startServer(options);
  assert.equal((await fetchFight(second.id)).fight.observation.elapsedSeconds, 2);
  assert.equal((await fetchFight(second.id)).fight.revision, 3);
});

test("the Steam monitor separates Marie Blurry from Hyena Hulk and leaves older Marie forecasts manual", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-marie-fight-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "log");
  const slotFile = path.join(dir, "slot-1.json");
  const pathname = "/api/steam-fights";
  const options = { root, dataPath: DEFAULT_DATA_PATH, steamSaveDir: dir };
  const marie = { id: "marie_blur_ie", name: "Marie Blurry" };
  const original = { ...slot, meta: { ...slot.meta, slot: 1, gameVersion: "v0.9773" } };
  const store = (savedAt, notificationHistory = []) => fs.writeFileSync(slotFile, JSON.stringify({
    ...original, meta: { ...original.meta, savedAt }, state: { ...original.state, notificationHistory },
  }));
  store(original.meta.savedAt);

  const legacyId = randomUUID();
  const legacyDir = path.join(root, legacyId);
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacy = { id: legacyId, source: "slot-1.json", capturedAt: new Date(original.meta.savedAt).toISOString(),
    gameVersion: original.meta.gameVersion, forecast: { ...archivedForecast, target: marie } };
  fs.copyFileSync(slotFile, path.join(legacyDir, "save.json"));
  fs.writeFileSync(path.join(legacyDir, "forecast.json"), JSON.stringify(legacy));

  const captureFight = async (targetId, source = {}) => (await handleSteamFightRequest({
    ...options, pathname, method: "POST", body: { targetId, trials: 1, maxSeconds: 2, ...source },
  })).fight;
  const previousMarie = await captureFight(marie.id);
  await delay(5);
  const latestMarie = await captureFight(marie.id);
  await delay(5);
  const hyena = await captureFight("hyena_hulk");
  const exportedMarie = await captureFight(marie.id, { source: "export", saveText: fs.readFileSync(slotFile, "utf8") });

  const hyenaStart = Date.parse(hyena.capturedAt) + 10;
  const hyenaResult = { type: "DEFEAT", message: "Defeated by Hyena Hulk! 7 second cooldown.",
    action: { kind: "combat-log", encounterId: "hyena-encounter", startTime: hyenaStart }, timestamp: hyenaStart + 800 };
  store(hyenaResult.timestamp, [hyenaResult]);
  const monitor = createSteamFightMonitor(options);
  t.after(() => monitor.stop());
  monitor.start();
  const loadFight = (id) => handleSteamFightRequest({ ...options, pathname: `${pathname}/${id}`, method: "GET" }).fight;
  assert.equal(loadFight(hyena.id).observation.encounterId, "hyena-encounter");
  assert.equal(loadFight(latestMarie.id).observation, null);
  assert.equal(monitor.status(latestMarie.id), "waiting");
  assert.equal(monitor.status(previousMarie.id), "superseded");
  assert.equal(monitor.status(legacyId), null);
  assert.equal(monitor.status(exportedMarie.id), null);

  const marieStart = hyenaResult.timestamp + 1;
  const marieResult = { type: "VICTORY", message: "Pokonano Rozmycie Marie!\n+2 zwycięstw",
    action: { kind: "combat-log", encounterId: "marie-encounter", startTime: marieStart }, timestamp: marieStart + 1250 };
  store(marieResult.timestamp, [hyenaResult, marieResult]);
  monitor.stop();
  const restarted = createSteamFightMonitor(options);
  t.after(() => restarted.stop());
  restarted.start();
  const { observation, forecast } = loadFight(latestMarie.id);
  assert.deepEqual(forecast.target, marie);
  assert.equal(observation.source, "steam-notification");
  assert.equal(observation.outcome, "win");
  assert.equal(observation.encounterId, "marie-encounter");
  assert.equal(observation.elapsedSeconds, 1.25);
  assert.deepEqual(loadFight(legacyId), { ...legacy, revision: 0, observation: null });
  assert.equal(loadFight(previousMarie.id).observation, null);
  assert.equal(loadFight(exportedMarie.id).observation, null);
  const manual = handleSteamFightRequest({
    ...options, pathname: `${pathname}/${legacyId}/observation`, method: "PUT",
    body: { revision: 0, outcome: "loss", elapsedSeconds: 1.5 },
  }).fight;
  assert.equal(manual.observation.outcome, "loss");
  assert.equal(manual.observation.source, undefined);
});

test("Steam monitor keeps an unverified match manual across restarts", async (t) => {
  for (const [name, { state = {}, meta = {}, withResult = false, missingCapture = false, failCheckpoint = false, status,
    resultType = "VICTORY",
    targetId = "hyena_hulk", message = "Hyena Hulk defeated!" }] of Object.entries({
    "changed combat stats": { state: { playerStats: { ...slot.state.playerStats, attack: 100 } }, status: "setup-changed" },
    "first loss save with a different universe and attack": { resultType: "DEFEAT", message: "Defeated by Hyena Hulk!",
      withResult: true, state: { multiverse: { currentUniverseId: "mv-medium-2" },
        playerStats: { ...slot.state.playerStats, attack: 200 } }, status: "setup-changed" },
    "first win save with an unexplained player stat change": {
      withResult: true, state: { playerStats: { ...slot.state.playerStats, attack: 200 } }, status: "setup-changed" },
    "changed eraser": { state: { erasedSketchIds: [] }, status: "setup-changed" },
    "changed eraser for Marie Blurry": { targetId: "marie_blur_ie", message: "Marie Blurry defeated!",
      state: { erasedSketchIds: [...slot.state.erasedSketchIds, "marie_blur_ie"] }, status: "setup-changed" },
    "disabled notifications": { state: { notificationSettings: { VICTORY: { inGame: false } } }, status: "settings" },
    "disabled defeats with a matching victory": { state: { notificationSettings: { DEFEAT: { inGame: false } } },
      withResult: true, status: "settings" },
    "locked combat log with a matching result": { state: { combatLogUnlocked: false }, withResult: true, status: "settings" },
    "disabled notifications during a checkpoint write failure": { state: { notificationSettings: { DEFEAT: { inGame: false } } },
      withResult: true, failCheckpoint: true, status: "settings" },
    "changed notification retention": { state: { notificationStyle: "basic" }, withResult: true, status: "history-gap" },
    "changed game version": { meta: { gameVersion: "v0.9772" }, withResult: true, status: "setup-changed" },
    "missing original save": { missingCapture: true, withResult: true, status: "setup-unverified" },
  })) {
    await t.test(name, async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-unverified-fight-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "log");
      const file = path.join(dir, "slot-1.json");
      const options = { root, dataPath: DEFAULT_DATA_PATH, steamSaveDir: dir };
      const store = (savedAt, snapshot = {}, history = [], extraMeta = {}) => fs.writeFileSync(file, JSON.stringify({
        ...slot, meta: { ...slot.meta, slot: 1, savedAt, ...extraMeta },
        state: { ...slot.state, notificationHistory: history, ...snapshot },
      }));
      store(slot.meta.savedAt);
      const base = "/api/steam-fights";
      const { fight: captured } = await handleSteamFightRequest({
        ...options, pathname: base, method: "POST", body: { targetId, trials: 1, maxSeconds: 2 },
      });
      const since = Date.parse(captured.capturedAt);
      const result = { type: resultType, message, timestamp: since + 400,
        action: { kind: "combat-log", startTime: since + 200, encounterId: "later-fight" } };
      if (missingCapture) fs.unlinkSync(path.join(root, captured.id, "save.json"));
      store(since + (withResult ? 500 : 100), state, withResult ? [result] : [], meta);
      const monitor = createSteamFightMonitor(options);
      t.after(() => monitor.stop());
      const checkpoint = path.join(root, captured.id, "monitor-checkpoint.json");
      const renameSync = fs.renameSync;
      const blocked = failCheckpoint && t.mock.method(fs, "renameSync", (from, to) => {
        if (to === checkpoint) throw Object.assign(new Error("checkpoint file is busy"), { code: "EBUSY" });
        return renameSync(from, to);
      });
      monitor.start();
      assert.equal(monitor.status(captured.id), status);
      store(since + 600, {}, [result]);
      if (blocked) {
        assert.equal(fs.existsSync(checkpoint), false);
        blocked.mock.restore();
        monitor.captured();
        assert.equal(JSON.parse(fs.readFileSync(checkpoint, "utf8")).status, "settings");
      }
      monitor.stop();
      const restarted = createSteamFightMonitor(options);
      t.after(() => restarted.stop());
      restarted.start();
      assert.equal(restarted.status(captured.id), status);
      const pathname = base + "/" + captured.id;
      assert.equal(handleSteamFightRequest({ ...options, pathname, method: "GET" }).fight.observation, null);
      const manual = handleSteamFightRequest({
        ...options, pathname: pathname + "/observation", method: "PUT",
        body: { revision: 0, outcome: "win", elapsedSeconds: 0.2 },
      });
      assert.equal(manual.fight.observation.outcome, "win");
      assert.equal(manual.fight.observation.source, undefined);
    });
  }
});

test("the Steam monitor accepts a verified victory with the expected stat reward", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-verified-win-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const slotFile = path.join(dir, "slot-1.json");
  const dataPath = path.join(dir, "catalog.json");
  const id = "hyena_hulk";
  const sketch = { id, name: "Hyena Hulk", rarity: "framed", stats: { maxHp: 10, attack: 0, attackSpeed: 1000 },
    rewards: [{ statName: "attack", amount: 5 }] };
  fs.writeFileSync(dataPath, JSON.stringify({ sketches: { [id]: sketch }, metadata: {
    platform: "steam", gameVersion: slot.meta.gameVersion, buildId: "test",
  } }));
  const original = { ...slot, meta: { ...slot.meta, savedAt: Date.now() },
    state: { ...slot.state, sketchVictories: { [id]: 0 }, sketchRunVictories: { [id]: 0 }, notificationHistory: [] } };
  fs.writeFileSync(slotFile, JSON.stringify(original));
  const options = { root: path.join(dir, "archive"), dataPath, steamSaveDir: dir };
  const base = "/api/steam-fights";
  const { fight } = await handleSteamFightRequest({ ...options, pathname: base, method: "POST",
    body: { trials: 1, maxSeconds: 2 } });
  const startTime = Date.parse(fight.capturedAt) + 10;
  const timestamp = startTime + 1000;
  fs.writeFileSync(slotFile, JSON.stringify({ ...original, meta: { ...original.meta, savedAt: timestamp },
    state: { ...original.state, sketchVictories: { [id]: 1 }, sketchRunVictories: { [id]: 1 },
      playerStats: { ...original.state.playerStats, attack: 25 },
      notificationHistory: [{ type: "VICTORY", message: "Hyena Hulk defeated!", timestamp,
        action: { kind: "combat-log", encounterId: "verified-victory", startTime } }] } }));
  const monitor = createSteamFightMonitor(options);
  monitor.captured();
  const result = handleSteamFightRequest({ ...options, pathname: base + "/" + fight.id, method: "GET" }).fight;
  assert.equal(result.observation.outcome, "win");
  assert.equal(result.observation.setupEvidenceVersion, 1);
});

test("Steam monitor restores inspected coverage after a restart with a full, overlapping history", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-fight-checkpoint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "log");
  const file = path.join(dir, "slot-1.json");
  const writeSlot = (savedAt, notificationHistory, state = {}) => fs.writeFileSync(file, JSON.stringify({
    ...slot, meta: { ...slot.meta, slot: 1, savedAt }, state: { ...slot.state, notificationHistory, ...state },
  }));
  const options = { root, dataPath: DEFAULT_DATA_PATH, steamSaveDir: dir };
  writeSlot(slot.meta.savedAt, []);
  const { fight: captured } = await handleSteamFightRequest({
    ...options, pathname: "/api/steam-fights", method: "POST", body: { trials: 1, maxSeconds: 2 },
  });
  const since = Date.parse(captured.capturedAt);
  const through = since + 100;
  const checkpoint = path.join(root, captured.id, "monitor-checkpoint.json");
  assert.equal(fs.existsSync(checkpoint), false);

  const general = (timestamp) => ({ type: "GENERAL", timestamp });
  writeSlot(through, [general(through)]);
  const originalMonitor = createSteamFightMonitor(options);
  t.after(() => originalMonitor.stop());
  originalMonitor.start();
  assert.equal(originalMonitor.status(captured.id), "waiting");
  const checkpointBeforeFailure = fs.readFileSync(checkpoint, "utf8");
  assert.equal(JSON.parse(checkpointBeforeFailure).checkedThrough, through);

  const renameSync = fs.renameSync;
  const failCheckpoint = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === checkpoint) throw Object.assign(new Error("checkpoint file is busy"), { code: "EBUSY" });
    return renameSync(from, to);
  });
  writeSlot(through + 20, [general(through + 20), general(through)]);
  originalMonitor.captured();
  assert.equal(originalMonitor.status(captured.id), "unavailable");
  assert.equal(fs.readFileSync(checkpoint, "utf8"), checkpointBeforeFailure);
  failCheckpoint.mock.restore();
  originalMonitor.stop();

  const startedAt = since + 300;
  const notifiedAt = startedAt + 5420;
  const notices = [
    { type: "DEFEAT", message: "Defeated by Hyena Hulk! 7 second cooldown.", timestamp: notifiedAt,
      action: { kind: "combat-log", startTime: startedAt, encounterId: "combat-after-checkpoint" } },
    ...Array.from({ length: 8 }, (_, index) => general(through + index)),
    general(through + 20),
  ];
  assert.equal(notices.length, 10);
  assert.ok(notices.every((notice) => notice.timestamp > since));
  writeSlot(notifiedAt + 1, notices);
  const restarted = createSteamFightMonitor(options);
  t.after(() => restarted.stop());
  restarted.start();
  const request = { ...options, pathname: "/api/steam-fights/" + captured.id, method: "GET" };
  const { fight } = handleSteamFightRequest(request);
  assert.equal(fight.revision, 1);
  assert.equal(fight.observation.source, "steam-notification");
  assert.equal(fight.observation.encounterId, "combat-after-checkpoint");
  assert.equal(fight.observation.elapsedSeconds, 5.42);
  restarted.captured();
  assert.equal(handleSteamFightRequest(request).fight.revision, 1);
});

test("Steam monitor follows the battle speedup countdown across a restart", async (t) => {
  for (const [name, { seconds, after, multiplier = 2, status, savedClock = true, reactivate = false }] of Object.entries({
    "natural expiry": { seconds: 0, after: 30, status: "waiting" },
    "reactivation after natural expiry": { seconds: 0, after: 30, status: "waiting", reactivate: true },
    "normal countdown in an older save": { seconds: 28, after: 2, status: "waiting", savedClock: false },
    "early disappearance": { seconds: 0, after: 2, status: "setup-changed" },
    "increased multiplier": { seconds: 28, after: 2, multiplier: 3, status: "setup-changed" },
    "increased remaining time below the original value": { seconds: 29.5, after: 2, status: "setup-changed" },
    "extension masked by a countdown": { seconds: 28.5, after: 2, status: "setup-changed" },
  })) {
    await t.test(name, async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-speedup-watch-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const options = { root: path.join(dir, "log"), dataPath: DEFAULT_DATA_PATH, steamSaveDir: dir };
      const file = path.join(dir, "slot-1.json");
      const originalTime = Date.now();
      const store = (time, remaining, rate = 2, notificationHistory = []) => fs.writeFileSync(file, JSON.stringify({
        ...slot, meta: { ...slot.meta, slot: 1, savedAt: time },
        state: { ...slot.state, ...(savedClock && { lastSaveTime: time }), notificationHistory,
          activeBattleSpeedupRemainingSeconds: remaining, fundamentals: { battleSpeedupRate: rate } },
      }));
      const base = "/api/steam-fights";
      store(originalTime, 30);
      const { fight } = await handleSteamFightRequest({
        ...options, pathname: base, method: "POST", body: { trials: 1, maxSeconds: 20 },
      });
      assert.equal(fight.forecast.assumptions.battleSpeedup.remainingSeconds, 30);
      const monitor = createSteamFightMonitor(options);
      t.after(() => monitor.stop());
      store(originalTime + 1000, 29);
      monitor.start();
      assert.equal(monitor.status(fight.id), "waiting");
      monitor.stop();

      const next = originalTime + after * 1000;
      store(next, seconds, multiplier);
      const restarted = createSteamFightMonitor(options);
      t.after(() => restarted.stop());
      restarted.start();
      assert.equal(restarted.status(fight.id), status);
      if (reactivate) {
        store(next + 1000, 60);
        restarted.captured();
        assert.equal(restarted.status(fight.id), "setup-changed");
      }

      const result = { type: "DEFEAT", message: "Defeated by Hyena Hulk!", timestamp: next + 2000,
        action: { kind: "combat-log", encounterId: "same-fight", startTime: Date.parse(fight.capturedAt) + 10 } };
      store(result.timestamp, Math.max(0, seconds - 2), multiplier, [result]);
      restarted.captured();
      const retrieved = handleSteamFightRequest({ ...options, pathname: `${base}/${fight.id}`, method: "GET" }).fight;
      assert.deepEqual(retrieved.forecast, fight.forecast);
      assert.equal(retrieved.observation?.encounterId, status === "waiting" && !reactivate ? "same-fight" : undefined);
    });
  }
});

test("Steam monitor excludes a forecast whose battle speedup changed before the recorded start", async (t) => {
  for (const [label, { beforeStart, remainingAtResult, checkpoint, clockLag = 0 }] of Object.entries({
    "expired in the first save with a result": { beforeStart: 11000, remainingAtResult: 0 },
    "expired on the game clock before the capture timestamp": { beforeStart: 50, remainingAtResult: 0, clockLag: 11000 },
    "expired across a monitor restart": { beforeStart: 11000, remainingAtResult: 0, checkpoint: true },
    "shortened within the forecast horizon": { beforeStart: 2000, remainingAtResult: 7 },
    "extended in the first save with a result": { beforeStart: 2000, remainingAtResult: 50 },
  })) {
    await t.test(label, async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-speedup-start-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const options = { root: path.join(dir, "log"), dataPath: DEFAULT_DATA_PATH, steamSaveDir: dir };
      const file = path.join(dir, "slot-1.json");
      const originalTime = Date.now();
      const store = (time, remaining, notificationHistory = [], lastSaveTime = time) => fs.writeFileSync(file, JSON.stringify({
        ...slot, meta: { ...slot.meta, slot: 1, savedAt: time },
        state: { ...slot.state, lastSaveTime, notificationHistory,
          activeBattleSpeedupRemainingSeconds: remaining, fundamentals: { battleSpeedupRate: 2 } },
      }));
      const base = "/api/steam-fights";
      store(originalTime, 10, [], originalTime - clockLag);
      const { fight } = await handleSteamFightRequest({
        ...options, pathname: base, method: "POST", body: { trials: 1, maxSeconds: 20 },
      });
      if (checkpoint) {
        store(originalTime + 10000, 0);
        const monitor = createSteamFightMonitor(options);
        try {
          monitor.start();
          assert.equal(monitor.status(fight.id), "waiting");
        } finally {
          monitor.stop();
        }
      }

      const startedAt = Date.parse(fight.capturedAt) + beforeStart;
      const notifiedAt = startedAt + 1000;
      const encounterId = "battle-speedup-changed";
      store(notifiedAt, remainingAtResult, [{ type: "DEFEAT", message: "Defeated by Hyena Hulk!", timestamp: notifiedAt,
        action: { kind: "combat-log", encounterId, startTime: startedAt } }]);
      const monitor = createSteamFightMonitor(options);
      t.after(() => monitor.stop());
      monitor.start();
      assert.equal(monitor.status(fight.id), "setup-changed");
      const get = (suffix) => handleSteamFightRequest({ ...options, pathname: `${base}/${suffix}`, method: "GET" });
      assert.deepEqual(get(fight.id).fight, fight);
      assert.deepEqual(get("comparisons"), { groups: [], excluded: 0 });

      if (beforeStart === 11000 || clockLag) {
        // Keep historical auto-imports readable while excluding their stale forecast from comparisons.
        const resultDir = path.join(options.root, fight.id, "result-1");
        fs.mkdirSync(resultDir);
        fs.writeFileSync(path.join(resultDir, "steam-observation.json"), JSON.stringify({
          source: "steam-notification", outcome: "loss", startedAt, notifiedAt, encounterId,
        }));
        assert.equal(get(fight.id).fight.observation.encounterId, encounterId);
        assert.deepEqual(get("comparisons"), { groups: [], excluded: 1 });
      }
    });
  }
});

test("an unreadable archive entry is reported by ID without blocking other fights", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-damaged-fight-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "log");
  const start = Date.now();
  const { target } = archivedForecast;
  function archiveFight(slotNumber, offset) {
    const id = randomUUID();
    const entryDir = path.join(root, id);
    const file = path.join(entryDir, "forecast.json");
    const capture = { id, capturedAt: new Date(start + offset).toISOString(), source: `slot-${slotNumber}.json` };
    fs.mkdirSync(entryDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...capture, forecast: archivedForecast }));
    fs.writeFileSync(path.join(entryDir, "save.json"), JSON.stringify(slot));
    return { id, entryDir, file, capture };
  }
  const older = archiveFight(1, 0);
  const brokenResult = archiveFight(1, 10);
  const malformedForecast = archiveFight(1, 20);
  const tracked = archiveFight(2, 30);
  const brokenForecast = archiveFight(3, 40);
  const latest = path.join(brokenResult.entryDir, "result-1");
  fs.mkdirSync(latest);
  fs.writeFileSync(path.join(latest, "observation.json"), "null");
  fs.writeFileSync(malformedForecast.file, JSON.stringify({ ...malformedForecast.capture, target }));
  fs.writeFileSync(brokenForecast.file, '{"forecast":');

  const notification = { type: "VICTORY", message: "Hyena Hulk defeated!", timestamp: start + 2019,
    action: { kind: "combat-log", startTime: start + 120, encounterId: "separate-slot" } };
  for (const slotNumber of [1, 2]) {
    fs.writeFileSync(path.join(dir, `slot-${slotNumber}.json`), JSON.stringify({
      ...slot, meta: { ...slot.meta, slot: slotNumber, savedAt: notification.timestamp },
      state: { ...slot.state, notificationHistory: [notification] },
    }));
  }

  const server = await startServer({ steamSaveDir: dir, fightLogDir: root, watchSteamFightsOnStart: true });
  t.after(() => server.close());
  const list = await server.request();
  assert.equal(list.status, 200);
  const { fights } = await list.json();
  assert.deepEqual(fights.filter((fight) => !fight.unreadable).map((fight) => fight.id), [tracked.id, older.id]);
  assert.deepEqual(fights.filter((fight) => fight.unreadable).map((fight) => fight.id).sort(),
    [brokenResult.id, brokenForecast.id, malformedForecast.id].sort());
  for (const { id } of [brokenResult, malformedForecast, brokenForecast]) {
    const response = await server.request(`/${id}`);
    assert.equal(response.status, 422);
    assert.ok((await response.json()).error.includes(id));
  }
  const newest = await (await server.request(`/${tracked.id}`)).json();
  assert.equal(newest.fight.observation.outcome, "win");
  assert.equal(newest.fight.observation.elapsedSeconds, 1.899);
  const previous = await (await server.request(`/${older.id}`)).json();
  assert.equal(previous.fight.observation, null);
  assert.equal(previous.monitorStatus, "superseded");
});

test("concurrent captures share work and a failed forecast can reuse the original save and catalog", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-in-flight-forecast-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "log");
  const dataPath = path.join(dir, "catalog.json");
  const file = path.join(dir, "slot-1.json");
  const original = { ...slot, meta: { ...slot.meta, slot: 1, savedAt: Date.now(), gameVersion: "fixture-patch" },
    state: { ...slot.state, notificationHistory: [] } };
  const bytes = JSON.stringify(original);
  fs.writeFileSync(file, bytes);
  const catalog = JSON.parse(fs.readFileSync(DEFAULT_DATA_PATH, "utf8"));
  fs.writeFileSync(dataPath, JSON.stringify(catalog));

  const monitor = createSteamFightMonitor({ root, steamSaveDir: dir });
  t.after(() => monitor.stop());
  monitor.start();
  const id = randomUUID();
  let rejectForecast;
  const failedForecast = new Promise((resolve, reject) => { rejectForecast = reject; });
  let attempts = 0;
  const request = {
    root, dataPath, steamSaveDir: dir, pathname: "/api/steam-fights", method: "POST",
    body: { id, trials: 1, maxSeconds: 2 }, pendingCaptures: new Map(), onCapture: monitor.captured,
    calculateForecast: (options) => {
      attempts++;
      assert.equal(options.save.state.playerStats.attack, original.state.playerStats.attack);
      assert.deepEqual(options.dataMetadata, catalog.metadata);
      assert.deepEqual(options.sketches.hyena_hulk, catalog.sketches.hyena_hulk);
      return failedForecast;
    },
  };
  const first = handleSteamFightRequest(request);
  const duplicate = handleSteamFightRequest(request);
  await assert.rejects(handleSteamFightRequest({ ...request, body: { ...request.body, trials: 2 } }), { status: 409 });
  assert.equal(attempts, 1);
  const download = handleSteamFightRequest({ ...request, pathname: `/api/steam-fights/${id}/save`, method: "GET" });
  assert.equal(download.download.toString("utf8"), bytes);
  const snapshot = JSON.parse(fs.readFileSync(path.join(root, id, "capture.json"), "utf8"));
  const startedAt = Date.parse(snapshot.record.capturedAt) + 10;
  const timestamp = startedAt + 1999;
  fs.writeFileSync(file, JSON.stringify({
    ...original, meta: { ...original.meta, savedAt: timestamp },
    state: { ...original.state,
      notificationHistory: [{ type: "DEFEAT", message: "Defeated by Hyena Hulk!", timestamp,
        action: { kind: "combat-log", startTime: startedAt, encounterId: "while-running" } }] },
  }));
  monitor.captured();
  const pendingObservation = path.join(root, id, "result-1", "steam-observation.json");
  const pendingResult = JSON.parse(fs.readFileSync(pendingObservation, "utf8"));
  assert.equal(pendingResult.elapsedSeconds, 1.999);
  fs.writeFileSync(pendingObservation, JSON.stringify({ ...pendingResult, elapsedSeconds: 2 }));
  fs.writeFileSync(dataPath, "{}");
  rejectForecast(new Error("Worker stopped"));
  for (const result of await Promise.allSettled([first, duplicate])) assert.match(result.reason.message, /Worker stopped/);

  const server = await startServer({ fightLogDir: root, steamSaveDir: dir, dataPath });
  t.after(() => server.close());
  const { fights } = await (await server.request()).json();
  assert.deepEqual(fights, [{ id, capturedAt: snapshot.record.capturedAt, source: "slot-1.json",
    target: snapshot.target, outcome: "loss", pending: true }]);
  const [firstRead, secondRead] = await Promise.all([server.request(`/${id}`), server.request(`/${id}`)]);
  assert.equal(firstRead.status, 200);
  assert.equal(secondRead.status, 200);
  const { fight } = await firstRead.json();
  assert.deepEqual((await secondRead.json()).fight, fight);
  assert.deepEqual(fight.forecast.dataMetadata, catalog.metadata);
  assert.equal(fight.forecast.player.attack, original.state.playerStats.attack);
  assert.equal(fight.capturedAt, snapshot.record.capturedAt);
  assert.equal(fight.observation.encounterId, "while-running");
  assert.equal(fight.observation.elapsedSeconds, 1.999);
  assert.equal(fight.observation.outcomeProbability, fight.forecast.probabilities.loss);
  assert.ok(fight.forecast.warnings.some(({ code }) => code === "game_version_mismatch"));
  const pendingAfterRead = (await (await server.request()).json()).fights[0];
  assert.equal(pendingAfterRead.pending, undefined);
  assert.deepEqual((await (await server.request("", "POST", request.body)).json()).fight, fight);
});

test("the fight log reads and retries historical forecasts without stored warnings", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rd-old-forecast-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = randomUUID();
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  const historical = { id, source: "slot-1.json", capturedAt: new Date().toISOString(),
    forecast: archivedForecast };
  fs.writeFileSync(path.join(dir, "forecast.json"), JSON.stringify(historical));
  const request = { root, pathname: "/api/steam-fights", method: "GET" };
  assert.equal(handleSteamFightRequest(request).fights[0].id, id);
  const { fight } = handleSteamFightRequest({ ...request, pathname: `${request.pathname}/${id}` });
  assert.deepEqual(fight, { ...historical, revision: 0, observation: null });
  assert.deepEqual(await handleSteamFightRequest({ ...request, method: "POST",
    body: { id, trials: archivedForecast.trials, maxSeconds: archivedForecast.maxSeconds } }), { fight });
});

test("the fight log excludes structurally incomplete forecasts from the readable archive", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rd-incomplete-forecast-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = { root, pathname: "/api/steam-fights", method: "GET" };
  const capturedAt = new Date().toISOString();
  const variants = [
    { target: archivedForecast.target },
    { ...archivedForecast, duration: { ...archivedForecast.duration, medianSeconds: null } },
    { ...archivedForecast, probabilities: { win: 0.25 } },
    { ...archivedForecast, warnings: [null] },
  ];
  const ids = variants.map((forecast) => {
    const id = randomUUID();
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "forecast.json"), JSON.stringify({
      id, source: "slot-1.json", capturedAt, forecast,
    }));
    assert.throws(() => handleSteamFightRequest({ ...request, pathname: `${request.pathname}/${id}` }), { status: 422 });
    return id;
  });
  assert.deepEqual(handleSteamFightRequest(request).fights, ids.sort().reverse().map((id) => ({ id, unreadable: true })));
});

test("the fight archive pages and searches saved summaries while preserving direct access", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rd-archive-pages-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ids = Array.from({ length: 34 }, (_, index) => {
    const id = randomUUID();
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    const forecast = index ? archivedForecast : { ...archivedForecast, target: { id: "unique-sketch", name: "Unique Sketch" } };
    const capturedAt = new Date(Date.UTC(2026, 10, 1 + index)).toISOString();
    fs.writeFileSync(path.join(dir, "forecast.json"), JSON.stringify({ id, source: "slot-1.json", capturedAt, forecast }));
    return id;
  });
  const request = { root, pathname: "/api/steam-fights", method: "GET" };
  const first = handleSteamFightRequest(request);
  assert.equal(first.fights.length, 30);
  assert.equal(first.total, 34);
  assert.equal(first.nextOffset, 30);
  const next = handleSteamFightRequest({ ...request, archivePage: { offset: first.nextOffset } });
  assert.equal(next.previousOffset, 0);
  assert.deepEqual(next.fights.map(fight => fight.id), ids.slice(0, 4).reverse());
  const search = handleSteamFightRequest({ ...request, archivePage: { query: "UNIQUE SKETCH" } });
  assert.deepEqual(search.fights.map(fight => fight.id), [ids[0]]);
  assert.equal(handleSteamFightRequest({ ...request, pathname: `${request.pathname}/${ids[0]}` }).fight.id, ids[0]);
});
