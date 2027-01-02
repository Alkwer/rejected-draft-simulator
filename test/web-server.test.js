import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { createWebServer } from "../src/web-server.js";
import { compareFightParityFixture } from "../src/fight-parity.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { archiveCatalog } from "../src/catalog-history.js";
import { catalogFingerprint } from "../src/catalog-identity.js";

test("JSON upload limits apply to both declared-size and chunked bodies", async t => {
  const saveText = fs.readFileSync(new URL("../fixtures/synthetic-save.txt", import.meta.url), "utf8");
  const body = JSON.stringify({ saveText, targetId: "duct", trials: "1", maxSeconds: 5, seed: "ż" });
  const jsonBytes = Buffer.byteLength(body);
  const fixtureJsonBytes = jsonBytes * 4;
  const server = createWebServer({ requestLimits: { jsonBytes, fixtureJsonBytes } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origin = "https://kuzzigames.com";
  const analyze = await fetch(baseUrl + "/api/analyze", { method: "POST", body });
  assert.equal(analyze.status, 200);
  assert.equal((await analyze.json()).analysis.result.trials, 1);

  const oversized = await fetch(baseUrl + "/api/companion/analyze", {
    method: "POST", headers: { origin }, body: body + " ",
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.headers.get("access-control-allow-origin"), origin);
  assert.match((await oversized.json()).error, /smaller save/i);

  const chunked = await new Promise((resolve, reject) => {
    const request = http.request(baseUrl + "/api/analyze", { method: "POST" }, response => {
      response.setEncoding("utf8");
      let responseBody = "";
      response.on("data", chunk => { responseBody += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(responseBody) }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.write(body);
    request.end(" ");
  });
  assert.equal(chunked.status, 413);
  assert.match(chunked.body.error, /too large/i);

  const snapshot = JSON.stringify({ saveText, targetId: "duct", browserSnapshot: { saveHistory: [{ saveText }, { saveText }] } });
  assert.ok(Buffer.byteLength(snapshot) > jsonBytes);
  const capture = await fetch(baseUrl + "/api/companion/fight-fixture", { method: "POST", body: snapshot });
  assert.equal(capture.status, 200);
  assert.equal((await capture.json()).fixtureCapture.fixture.captureDiagnostics.saveHistoryCount, 2);
});

test("HTTP rejects simulation settings beyond the configured work limits before streaming", async t => {
  const server = createWebServer({ requestLimits: { assumedWins: 2, routeSteps: 2 } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origin = "https://kuzzigames.com";
  const expectError = async (route, fields, message) => {
    const companion = route.startsWith("/api/companion/");
    const response = await fetch(baseUrl + route, {
      method: "POST", headers: { accept: "application/x-ndjson", ...(companion && { origin }) },
      body: JSON.stringify({ targetId: "duct", streamBoard: true, ...fields }),
    });
    assert.equal(response.status, 400);
    if (route.startsWith("/api/companion/")) assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.match((await response.json()).error, message);
  };
  await expectError("/api/analyze", { nextMoveGoal: "pending_q", redrawInSeconds: 0 }, /positive redraw time/);
  await expectError("/api/analyze", { nextMoveGoal: "pending_q", pendingQGoal: "0" }, /positive pending Q goal/);
  await expectError("/api/analyze", { nextMoveGoal: "pending_q", pendingQGoal: "invalid" }, /positive pending Q goal/);
  for (const trials of [0, 1.5, 4001, "4001", "bad", [100]]) {
    await expectError("/api/analyze", { trials }, /trials/i);
  }
  await expectError("/api/analyze", { assumedVictories: { duct: 2, rose: 1 } }, /2 assumed victories/);
  await expectError("/api/analyze", { assumedVictories: [{ id: "duct", victories: "2" }, "duct"] }, /2 assumed victories/);
  await expectError("/api/analyze", { assumedVictoryIds: ["duct", "duct", "rose"] }, /up to 2 entries/);
  await expectError("/api/analyze", { routeIds: { 0: "duct", 1: "duct", 2: "rose" } }, /up to 2 entries/);
  await expectError("/api/analyze", { routeIds: "duct,duct,rose" }, /up to 2 entries/);
  await expectError("/api/analyze", { strategyOptions: { boosterCandidates: "first:duct,rose~second:duct" } }, /2 steps in total/);
  await expectError("/api/analyze", { strategyOptions: { farmSeconds: "86401" } }, /farm window/i);
  await expectError("/api/analyze", { strategyOptions: { goalCurrency: "Photon=oops,Gold=200",
    strategyProfile: "typo-profile", strategyMode: "typo-mode" } }, /Photon=oops.*typo-profile.*typo-mode/);
  await expectError("/api/companion/analyze", { trials: 4001 }, /trials/i);
  await expectError("/api/companion/analyze", { maxSeconds: 1801 }, /fight limit/i);
  await expectError("/api/companion/fight-fixture", { traceSeconds: 121 }, /trace duration/i);

  const saveText = fs.readFileSync(new URL("../fixtures/synthetic-save.txt", import.meta.url), "utf8");
  const valid = await fetch(baseUrl + "/api/analyze", {
    method: "POST", body: JSON.stringify({ saveText, targetId: "duct", trials: "1", maxSeconds: 5,
      routeIds: "duct_taped_banana,rose_window", assumedVictories: [{ id: "rose_window", victories: "2" }] }),
  });
  const payload = await valid.json();
  assert.equal(valid.status, 200, payload.error);
  assert.deepEqual(payload.analysis.routePreview.routeIds, ["duct_taped_banana", "rose_window"]);
});

test("other websites and rebound host names cannot call the simulator API", async t => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const send = (route, headers = {}, method = "POST") => new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: route, method, headers }, response => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.on("error", reject);
    request.end(method === "POST" ? JSON.stringify({ targetId: "duct", trials: 0 }) : undefined);
  });
  const local = `127.0.0.1:${port}`;
  // A plain-text POST from another site would otherwise start a simulation.
  assert.equal(await send("/api/analyze", { host: local, origin: "https://example.com", "content-type": "text/plain" }), 403);
  assert.equal(await send("/api/analyze", { host: local, origin: "https://kuzzigames.com" }), 403);
  // DNS rebinding keeps the Origin and Host consistent but names a foreign host.
  assert.equal(await send("/api/analyze", { host: `rebind.example:${port}`, origin: `http://rebind.example:${port}` }), 403);
  assert.equal(await send("/api/health", { host: `rebind.example:${port}` }, "GET"), 403);
  // The dashboard itself, tools without an Origin and LAN addresses keep working.
  assert.equal(await send("/api/analyze", { host: local, origin: `http://${local}` }), 400);
  assert.equal(await send("/api/analyze", { host: `localhost:${port}` }), 400);
  assert.equal(await send("/api/analyze", { host: `192.168.1.20:${port}` }), 400);
  assert.equal(await send("/api/health", { host: `[::1]:${port}` }, "GET"), 200);
  // The Companion and its health discovery accept the archived game and userscript managers only.
  for (const origin of ["https://kuzzigames.com", "chrome-extension://abc", "moz-extension://0f1e"]) {
    assert.equal(await send("/api/health", { host: local, origin }, "GET"), 200);
    assert.equal(await send("/api/companion/analyze", { host: local, origin }), 400);
  }
  assert.equal(await send("/api/health", { host: local, origin: "https://example.com" }, "GET"), 403);
  assert.equal(await send("/api/companion/analyze", { host: local, origin: "https://example.com" }), 403);
});

test("a full analysis queue returns 503 before sending NDJSON records", async t => {
  const server = createWebServer({ maxQueuedAnalyses: 0 });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const saveText = fs.readFileSync(new URL("../fixtures/synthetic-save.txt", import.meta.url), "utf8");
  const body = JSON.stringify({ saveText, targetId: "duct", trials: 1, maxSeconds: 5, streamBoard: true });
  const headers = `POST /api/analyze HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: application/x-ndjson\r\nContent-Length: ${Buffer.byteLength(body)}\r\n`;
  // Send both requests together so they reach the queue before the first analysis can finish.
  const response = await new Promise((resolve, reject) => {
    const socket = net.createConnection(server.address().port, "127.0.0.1", () => {
      socket.write(headers + "\r\n" + body + headers + "Connection: close\r\n\r\n" + body);
    });
    t.after(() => socket.destroy());
    socket.setEncoding("utf8");
    let received = "";
    socket.on("data", chunk => { received += chunk; });
    socket.on("end", () => resolve(received));
    socket.on("error", reject);
  });
  assert.match(response, /^HTTP\/1\.1 200 OK[\s\S]+"roster"[\s\S]+HTTP\/1\.1 503 Service Unavailable/i);
  assert.match(response, /HTTP\/1\.1 503 Service Unavailable[\s\S]+retry-after: 1[\s\S]+"ok":false,"error":"The simulation queue is full/i);
});

test("meditation advice follows the selected edition, board and target", async t => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/meditation`;
  const state = { availableSketches: ["vinchy", "mariline"], playerStats: { attack: 20, maxHp: 100, attackSpeed: 1000 },
    preBattleMeditationUnlocked: true };
  const request = (fields, snapshot = state) => fetch(url, { method: "POST",
    body: JSON.stringify({ saveText: JSON.stringify({ state: snapshot }), targetId: "mobius_strip", ...fields }) });
  const { plan } = await (await request({})).json();
  assert.equal(plan.status, "profile");
  assert.ok(plan.candidates.length > 0);
  const hidden = await (await request({ hiddenSketchIds: state.availableSketches })).json();
  assert.deepEqual(hidden.plan.candidates, []);
  assert.equal((await request({ targetId: "missing-target" })).status, 400);
  const locked = await (await request({}, { ...state, preBattleMeditationUnlocked: false })).json();
  assert.equal(locked.plan.reason, "locked");
});

test("needed stats and the fight order validate their input and answer for a full Steam save", async t => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const board = ["stick man", "smudge"];
  const state = { availableSketches: board, glossaryUnlocks: board, sketchVictories: {}, sketchRunVictories: {}, shopLevels: {}, currencies: {},
    fundamentals: { maxVictories: 5, rewardDecay: 1, lookahead: 5 }, portfolioPriorityUnlocked: true, sketchPriorities: { "stick man": 0, smudge: 0 },
    playerStats: { attack: 20, maxHp: 100, attackSpeed: 1000, minDamage: 100, maxDamage: 100 } };
  const request = (route, fields, meta = { profile: "steam" }) => fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST",
    body: JSON.stringify({ saveText: JSON.stringify({ meta, state }), targetId: "smudge", maxSeconds: 30, ...fields }) });
  const startBuffs = { Haste: 1000 };
  const { needed } = await (await request("/api/needed-stats", { goal: 0.5, startBuffs })).json();
  assert.equal(needed.status, "ok");
  assert.deepEqual(needed.startBuffs, startBuffs);
  assert.ok(needed.now.winRate >= needed.fresh.winRate);
  assert.equal((await request("/api/needed-stats", { goal: 2 })).status, 400);
  for (const route of ["/api/needed-stats", "/api/stat-curve", "/api/stat-ranking"]) {
    assert.equal((await request(route, { goal: 0.5, stat: "attack", startBuffs: { Haste: 1001 } })).status, 400, route);
  }
  const { plan } = await (await request("/api/clear-order", {})).json();
  assert.equal(plan.status, "ok");
  assert.ok(Object.keys(plan.preset).every(id => board.includes(id)));
  assert.equal((await request("/api/clear-order", { maxSeconds: -1 })).status, 400);
  assert.equal((await request("/api/clear-order", {}, {})).status, 422);
  const { plan: buffPlan } = await (await request("/api/buffstack", { targetId: board[0] })).json();
  assert.equal(buffPlan.status, "ok");
  assert.equal(buffPlan.target.id, board[0]);
  assert.equal((await request("/api/buffstack", { targetId: "" })).status, 400);
  assert.equal((await request("/api/buffstack", { targetId: board[0], maxSeconds: -1 })).status, 400);
  assert.equal((await request("/api/buffstack", { targetId: board[0] }, {})).status, 422);
});

test("long-farm requests follow the active Steam run and reject stale boards and invalid settings", async t => {
  const steamSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-long-farm-"));
  t.after(() => fs.rmSync(steamSaveDir, { recursive: true, force: true }));
  const server = createWebServer({ steamSaveDir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/long-farm`;
  const request = (settings, headers) => fetch(url, { method: "POST", headers,
    body: JSON.stringify({ saveSource: "steam", targetId: "stick man", ...settings }) });
  assert.equal((await request({}, { origin: "https://example.com" })).status, 403);
  assert.equal((await request({})).status, 404);
  const state = { redrawCount: 7, availableSketches: ["stick man"], sketchVictories: {}, fundamentals: { maxVictories: 200 },
    playerStats: { attack: 1e12, maxHp: 1e12, attackSpeed: 500 } };
  const encoded = Buffer.from(JSON.stringify({ meta: { profile: "steam" }, state })).toString("base64");
  fs.writeFileSync(path.join(steamSaveDir, "slot-1.json"), encoded);
  const staleMeditation = await fetch(url.replace("/long-farm", "/meditation"), { method: "POST",
    body: JSON.stringify({ saveSource: "steam", targetId: "stick man", scenarioRunKey: "earlier redraw" }) });
  assert.equal(staleMeditation.status, 409);
  assert.equal((await request({ scenarioSlot: "slot-2.json" })).status, 409);
  assert.equal((await request({ scenarioRunKey: "earlier redraw" })).status, 409);
  assert.equal((await request({ waitSeconds: -1 })).status, 400);
  const { plan, slotName, redrawCount } = await (await request({ waitSeconds: 0 })).json();
  assert.equal(slotName, "slot-1.json");
  assert.equal(redrawCount, 7);
  assert.equal(plan.status, "ready");
  const hidden = await (await request({ hiddenSketchIds: ["stick man"] })).json();
  assert.equal(hidden.plan.status, "unavailable");
});

test("farm checkpoints survive restarting the server and reject stale updates and a switched slot", async t => {
  const steamSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-checkpoint-"));
  const checkpointPath = path.join(steamSaveDir, "local", "checkpoint.json");
  const save = { meta: { profile: "steam" }, state: { redrawCount: 7, availableSketches: ["stick man"],
    playerStats: { maxHp: 10, attack: 1, attackSpeed: 1000 } } };
  fs.writeFileSync(path.join(steamSaveDir, "slot-1.json"), JSON.stringify(save));
  fs.writeFileSync(path.join(steamSaveDir, "slot-2.json"), JSON.stringify(save));
  const selectSlot = n => fs.writeFileSync(path.join(steamSaveDir, "last-slot.txt"), String(n));
  selectSlot(1);
  let server;
  async function start() {
    server = createWebServer({ steamSaveDir, checkpointPath });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${server.address().port}/api/farm-checkpoint`;
  }
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(steamSaveDir, { recursive: true, force: true });
  });
  let url = await start();
  const post = (body, route = "") => fetch(url + route, { method: "POST", body: JSON.stringify(body) });
  const settings = { scenarioSlot: "slot-1.json", scenarioRunKey: "[null,7,null,null]", targetId: "stick man",
    seed: "before", maxSeconds: 30, trials: 10, saveHash: "older-save", projectedWinRate: 1 };
  assert.equal((await fetch(url, { headers: { origin: "https://example.com" } })).status, 403);
  assert.equal((await post({ ...settings, scenarioRunKey: "earlier" })).status, 409);
  assert.equal((await post({ ...settings, targetId: "missing" })).status, 400);
  const pinned = await post(settings);
  assert.equal(pinned.status, 200);
  const { checkpoint } = await pinned.json();
  assert.equal(checkpoint.projection, null);
  assert.equal(Object.hasOwn(checkpoint, "save"), false);
  assert.equal((await post(settings)).status, 409);
  await new Promise(resolve => server.close(resolve));
  url = await start();
  assert.deepEqual((await (await fetch(url)).json()).checkpoint, checkpoint);
  selectSlot(2);
  assert.equal((await post({ checkpointId: checkpoint.id }, "/compare")).status, 409);
  selectSlot(1);
  const compared = await post({ checkpointId: checkpoint.id }, "/compare");
  assert.equal(compared.status, 200);
  const { comparison } = await compared.json();
  assert.equal(comparison.before, comparison.after);
  assert.deepEqual(comparison.changes, []);
  const replaced = await (await post({ ...settings, checkpointId: checkpoint.id })).json();
  assert.notEqual(replaced.checkpoint.id, checkpoint.id);
  assert.equal((await post({ checkpointId: checkpoint.id }, "/compare")).status, 409);
});

test("Steam board watch follows redraws and slot changes without treating unreadable saves as misses", async (t) => {
  const steamSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-board-"));
  t.after(() => fs.rmSync(steamSaveDir, { recursive: true, force: true }));
  const server = createWebServer({ steamSaveDir });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/steam-board`;
  const save = (slot, state) => {
    const data = { meta: { profile: "steam" }, state: { playerStats: { maxHp: 1, attack: 1, attackSpeed: 1 }, ...state } };
    fs.writeFileSync(path.join(steamSaveDir, `slot-${slot}.json`), Buffer.from(JSON.stringify(data)).toString("base64"));
  };
  assert.equal((await fetch(url, { headers: { origin: "https://example.com" } })).status, 403);
  assert.equal((await fetch(url)).status, 404);
  save(1, { redrawCount: 17, availableSketches: ["a", "boss"], guaranteedSketchSelections: { framed: ["a", "b"] },
    sketchVictories: { a: 20, boss: 3 }, sketchRunVictories: { boss: "2", outside: 1 } });
  fs.writeFileSync(path.join(steamSaveDir, "last-slot.txt"), "1");
  const response = await fetch(url);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const savedAt = slot => fs.statSync(path.join(steamSaveDir, `slot-${slot}.json`)).mtimeMs;
  assert.deepEqual(await response.json(), { ok: true, slotName: "slot-1.json", savedAt: savedAt(1), redrawCount: 17,
    runKey: JSON.stringify([null, 17, null, null]), board: ["a", "boss"], beatenThisRun: ["boss"], framed: { selected: 2, present: 1 } });
  save(1, { redrawCount: 18, availableSketches: { 0: "other" } });
  assert.deepEqual((await fetch(url).then(r => r.json())).board, ["other"]);
  save(2, {});
  fs.writeFileSync(path.join(steamSaveDir, "last-slot.txt"), "2");
  assert.equal((await fetch(url)).status, 422);
  save(2, { availableSketches: ["boss"] });
  assert.deepEqual(await fetch(url).then(r => r.json()), {
    ok: true, slotName: "slot-2.json", savedAt: savedAt(2), redrawCount: null, runKey: JSON.stringify([null, null, null, ["boss"]]),
    board: ["boss"], beatenThisRun: [], framed: null,
  });
});

test("active Steam slot and uploaded web save select their own catalogs", async (t) => {
  const steamSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-slot-http-"));
  t.after(() => fs.rmSync(steamSaveDir, { recursive: true, force: true }));
  const server = createWebServer({ steamSaveDir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/analyze`;
  const request = (source, headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ targetId: "stick man", trials: 1, maxSeconds: 5, ...source }) });
  assert.equal((await request({ saveSource: "steam" })).status, 404);
  assert.equal((await request({ saveText: "incomplete export" })).status, 400);
  const state = { playerStats: { maxHp: 100, attack: 100, attackSpeed: 1000 }, availableSketches: ["stick man"] };
  const save = { version: 86, meta: { profile: "steam" }, state: { ...state, saveProfile: "steam" } };
  fs.writeFileSync(path.join(steamSaveDir, "slot-4.json"), Buffer.from(JSON.stringify(save)).toString("base64"));
  for (const maxSeconds of [0, 2, 7, 1805, "300", null]) {
    const invalid = await request({ saveSource: "steam", maxSeconds }, { accept: "application/x-ndjson" });
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /fight limit/i);
  }
  assert.equal((await request({ saveSource: "steam", maxSeconds: 1800 })).status, 200);
  assert.equal((await request({ saveSource: "steam" }, { origin: "https://kuzzigames.com" })).status, 403);
  const native = await (await request({ saveSource: "steam" })).json();
  assert.equal(native.ok, true, native.error);
  assert.equal(native.slotName, "slot-4.json");
  assert.equal(native.analysis.bundle.platform, "steam");
  assert.equal(native.analysis.statSource, "playerStats");
  const switched = await (await request({ saveSource: "steam", scenarioSlot: "slot-1.json",
    assumedVictories: { "stick man": 2 }, routeIds: ["stick man"], hiddenSketchIds: ["stick man"] })).json();
  assert.equal(switched.slotChanged, true);
  assert.deepEqual(switched.analysis, native.analysis);
  const { saveHash, catalogHash, modelVersion } = native.analysis.replayIdentity;
  assert.match(saveHash, /^[0-9a-f]{64}$/);
  assert.match(catalogHash, /^[0-9a-f]{64}$/);
  const settings = { expectedSaveHash: saveHash, expectedCatalogHash: catalogHash, expectedModelVersion: modelVersion };
  const reordered = JSON.stringify({ state: { saveProfile: "steam", availableSketches: state.availableSketches,
    playerStats: { attackSpeed: 1000, attack: 100, maxHp: 100 } }, meta: save.meta, version: save.version });
  const replay = await (await request({ saveText: reordered, ...settings })).json();
  assert.deepEqual(replay.analysis, native.analysis);
  const changedModel = await request({ saveSource: "steam", ...settings, expectedModelVersion: "older" });
  assert.equal(changedModel.status, 409);
  assert.match((await changedModel.json()).error, /model version/i);
  const changedCatalog = await request({ saveSource: "steam", ...settings, expectedCatalogHash: "old" });
  assert.equal(changedCatalog.status, 409);
  assert.match((await changedCatalog.json()).error, /catalog has changed/i);
  const old = await (await request({ saveText: JSON.stringify({ version: 52, state }) })).json();
  assert.equal(old.ok, true, old.error);
  assert.equal(old.analysis.bundle.platform, "web");
});

test("web server exposes health and bundle import endpoints", async () => {
  const server = createWebServer({ updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((response) => response.json());
    assert.equal(health.ok, true);
    for (const [route, status] of [["/", 200], ["/styles.css", 200], ["/absent.css", 404], ["/invalid-%", 400]]) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`);
      assert.equal(response.status, status, route);
      await response.text();
    }

    const bundle = await fetch(`http://127.0.0.1:${port}/api/import-bundle`, { method: "POST" }).then((response) => response.json());
    assert.equal(bundle.ok, true);
    assert.ok(bundle.bundle.totalSketches > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Steam dashboard replays with the original archived catalog and checks model and save identity", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rd-archived-replay-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataPath = path.join(root, ".local", "steam-catalog.json");
  fs.mkdirSync(path.dirname(dataPath));
  const stats = { maxHp: 50, attack: 10, attackSpeed: 1000 };
  const target = { id: "original", name: "Archived target", rarity: "rough", stats, rewards: [], currencyRewards: [] };
  const catalog = { metadata: { platform: "steam", gameVersion: "v0.978", buildId: "27080706", saveVersion: 87, capturedAt: "2026-11-29" },
    sketches: { original: target } };
  const putCatalog = value => fs.writeFileSync(dataPath, JSON.stringify(value));
  putCatalog(catalog);
  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = settings => fetch(`http://127.0.0.1:${server.address().port}/api/analyze`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(settings),
  });
  const save = { version: 87, meta: { profile: "steam", gameVersion: "v0.978" }, state: {
    availableSketches: ["original"], playerStats: { ...stats, attack: 100 },
  } };
  const settings = { saveText: JSON.stringify(save), targetId: "original", trials: 1, maxSeconds: 5, referenceTimeMs: 42, seed: "archived-replay" };
  const original = await (await request(settings)).json();
  assert.equal(original.ok, true, original.error);
  const { saveHash, modelVersion, catalogHash, catalogRevision } = original.analysis.replayIdentity;
  const replay = { ...settings, expectedSaveHash: saveHash, expectedModelVersion: modelVersion,
    expectedCatalogHash: catalogHash, expectedCatalogRevision: catalogRevision };
  putCatalog({ ...catalog, metadata: { ...catalog.metadata, capturedAt: "2026-11-30" } });
  const withNewTimestamp = await (await request(replay)).json();
  assert.deepEqual(withNewTimestamp.analysis.result, original.analysis.result);
  assert.equal(withNewTimestamp.analysis.replayIdentity.catalogHash, catalogHash);
  assert.notEqual(withNewTimestamp.analysis.replayIdentity.catalogRevision, catalogRevision);

  // A replay keeps the redraw forecast it was made with instead of reading the journal again.
  const redrawContext = { overheadSeconds: 40, boardForecast: [{ seconds: 2700, log10Q: 9 }] };
  assert.deepEqual((await (await request({ ...replay, redrawContext })).json()).analysis.replayIdentity.redrawContext, redrawContext);
  assert.equal((await (await request({ ...replay, redrawContext: null })).json()).analysis.replayIdentity.redrawContext, undefined);
  for (const wrong of [{}, { overheadSeconds: -1 }, { overheadSeconds: 1, boardForecast: [{ seconds: 0 }] }]) {
    assert.equal((await request({ ...replay, redrawContext: wrong })).status, 400);
  }

  const archive = archiveCatalog(path.join(root, "data", "steam-catalog.json"), catalog);
  assert.equal(archive.id, catalogRevision);
  putCatalog({ ...catalog, sketches: { replacement: { ...target, id: "replacement" } } });
  const withArchive = await (await request(replay)).json();
  assert.equal(withArchive.analysis.replayCatalogArchived, true);
  assert.deepEqual(withArchive.analysis.result, original.analysis.result);
  assert.deepEqual(withArchive.analysis.replayIdentity, original.analysis.replayIdentity);
  for (const [endpoint, field] of [["what-if", "comparison"], ["meditation", "plan"], ["long-farm", "plan"]]) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${endpoint}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(replay),
    });
    const data = await response.json();
    assert.equal(response.status, 200, endpoint + ": " + data.error);
    assert.equal(data[field].replayCatalogArchived, true, endpoint);
  }
  const archivedLibrary = await fetch(`http://127.0.0.1:${server.address().port}/api/sketch-library?revision=${catalogRevision}`)
    .then(response => response.json());
  assert.equal(archivedLibrary.sketches[0].id, "original");
  assert.ok(archivedLibrary.revisions.some(revision => revision.id === catalogRevision));
  const legacyFingerprint = catalogFingerprint({ sketches: catalog.sketches, dataMetadata: catalog.metadata }, { legacy: true });
  const legacyHistory = await (await request({ ...replay, expectedCatalogRevision: undefined, expectedCatalogHash: legacyFingerprint })).json();
  assert.deepEqual(legacyHistory.analysis.result, original.analysis.result);

  fs.unlinkSync(archive.path);
  for (const [restart, error] of [
    [{ expectedModelVersion: "older" }, /model version/i],
    [{ expectedSaveHash: "other save" }, /the save has changed/i],
    [{}, /matching revision is unavailable/i],
  ]) {
    const response = await request({ ...replay, ...restart });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, error);
  }
});

test("web server import endpoint refreshes game data when enabled", async () => {
  let called = 0;
  const server = createWebServer({
    updateGameDataImpl: async () => {
      called += 1;
      return { updated: true, metadata: { gameVersion: "v0.881" } };
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const denied = await fetch(`http://127.0.0.1:${port}/api/import-bundle`, {
      method: "POST", headers: { origin: "https://kuzzigames.com" },
    });
    assert.equal(denied.status, 403);
    assert.equal(called, 0);
    const bundle = await fetch(`http://127.0.0.1:${port}/api/import-bundle`, { method: "POST" }).then((response) => response.json());
    assert.equal(bundle.ok, true);
    assert.equal(called, 1);
    assert.equal(bundle.update.updated, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("web server analyze endpoint defaults omitted trials to auto", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-web-server-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[]}
    ];
  `);
  const saveText = Buffer.from(JSON.stringify({
    version: 52,
    state: {
      playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: {},
      sketchVictories: {},
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50, timeAcceleration: 2 },
    },
  }), "utf8").toString("base64");

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        saveText,
        targetId: "duct",
        maxSeconds: 20,
        seed: "web-server-default-auto",
      }),
    }).then((res) => res.json());

    assert.equal(response.ok, true, response.error);
    assert.equal(response.analysis.result.autoTrials.mode, "auto");
    assert.ok(response.analysis.result.trials >= 200);
    assert.ok(response.analysis.result.trials <= 4000);

    const missingTargetResponse = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        saveText,
        targetId: "",
        maxSeconds: 20,
      }),
    });
    const missingTarget = await missingTargetResponse.json();
    assert.equal(missingTargetResponse.status, 400);
    assert.equal(missingTarget.ok, false);
    assert.match(missingTarget.error, /targetId/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("web server companion endpoint analyzes raw game localStorage save and allows the game origin", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-companion-server-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"stick man",name:"Stick Man",rarity:"scrap",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[{stat:"attack",amount:1}]},
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10000,attack:100,attackSpeed:1000},rewards:[]}
    ];
  `);
  const saveText = JSON.stringify({
    version: 52,
    state: {
      playerStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 1000, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["stick man", "duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: {},
      sketchVictories: {},
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50, timeAcceleration: 2 },
    },
  });

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const preflight = await fetch(`http://127.0.0.1:${port}/api/companion/analyze`, {
      method: "OPTIONS",
      headers: {
        origin: "https://kuzzigames.com",
        "access-control-request-method": "POST",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://kuzzigames.com");
    assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);

    const response = await fetch(`http://127.0.0.1:${port}/api/companion/analyze`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://kuzzigames.com",
      },
      body: JSON.stringify({
        saveText,
        trials: 50,
        maxSeconds: 20,
        seed: "companion-test",
      }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://kuzzigames.com");
    assert.equal(payload.ok, true, payload.error);
    assert.equal(payload.companion.summary.targetId, "stick man");
    assert.equal(payload.companion.summary.targetName, "Stick Man");
    assert.equal(typeof payload.companion.summary.nextAction.title, "string");
    assert.ok(payload.companion.summary.nextAction.title.length > 0);
    assert.ok(Array.isArray(payload.companion.activeSketches));
    assert.ok(Array.isArray(payload.companion.warnings));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("web server companion endpoint captures and compares a fight fixture", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-companion-fixture-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[]}
    ];
  `);
  const saveText = JSON.stringify({
    version: 52,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: {},
      sketchVictories: {},
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
    },
  });

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://kuzzigames.com",
      },
      body: JSON.stringify({
        saveText,
        targetId: "duct",
        seed: "companion-fixture-test",
        maxSeconds: 5,
        traceSeconds: 3,
        observed: {
          result: "enemy_hp_zero",
          seconds: 1.001,
          playerHp: 1000,
          enemyHp: 0,
          damageBreakdown: {
            player: { total: 0 },
            enemy: { direct: 10, total: 10 },
          },
        },
      }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://kuzzigames.com");
    assert.equal(payload.ok, true, payload.error);
    assert.equal(payload.fixtureCapture.source, "provided_observation");
    assert.equal(payload.fixtureCapture.fixture.targetId, "duct_taped_banana");
    assert.equal(payload.fixtureCapture.fixture.observed.outcome, "win");
    assert.equal(payload.fixtureCapture.parity.ok, true);
    assert.equal(payload.fixtureCapture.parity.trace.seed, "companion-fixture-test");
    // CLI defaults differ from the capture settings. The downloaded JSON must reproduce the entire trace.
    const replay = compareFightParityFixture({ fixture: JSON.parse(JSON.stringify(payload.fixtureCapture.fixture)),
      seed: "cli-default", maxSeconds: 300, traceSeconds: 60, includeRng: false });
    assert.deepEqual(replay, payload.fixtureCapture.parity);
    assert.match(payload.fixtureCapture.filename, /duct_taped_banana.*\.json/);
    assert.match(payload.fixtureCapture.cliEquivalent, /--fight-fixture/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("web server companion endpoint infers observed wins from browser save history", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-companion-history-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[]}
    ];
  `);
  const beforeSave = {
    version: 52,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: { duct_taped_banana: 0 },
      sketchVictories: { duct_taped_banana: 0 },
      combatState: { isFighting: true, enemyId: "duct_taped_banana" },
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50 },
    },
  };
  const afterSave = {
    version: 52,
    state: {
      ...beforeSave.state,
      playerStats: { ...beforeSave.state.playerStats, attack: 200 },
      battleStats: { ...beforeSave.state.battleStats, attack: 200 },
      fundamentals: { ...beforeSave.state.fundamentals, timeAcceleration: 2 },
      sketchRunVictories: { duct_taped_banana: 1 },
      sketchVictories: { duct_taped_banana: 1 },
      combatState: { isFighting: false, enemyId: null },
    },
  };

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://kuzzigames.com",
      },
      body: JSON.stringify({
        saveText: JSON.stringify(afterSave),
        targetId: "duct",
        seed: "companion-history-test",
        maxSeconds: 5,
        traceSeconds: 3,
        browserSnapshot: {
          companionVersion: "test-version",
          saveHistory: [
            { capturedAt: "2026-05-23T19:05:00.000Z", saveText: JSON.stringify(beforeSave) },
            { capturedAt: "2026-05-23T19:05:03.500Z", saveText: JSON.stringify(afterSave) },
          ],
        },
      }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, payload.error);
    assert.equal(payload.fixtureCapture.source, "browser_save_history");
    assert.equal(payload.fixtureCapture.fixture.observed.outcome, "win");
    assert.equal(payload.fixtureCapture.fixture.observed.targetId, "duct_taped_banana");
    assert.equal(payload.fixtureCapture.fixture.observed.approximateSeconds, 3.5);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.companionVersion, "test-version");
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.saveHistoryCount, 2);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.combatLoggingEnabled, null);
    assert.equal(payload.fixtureCapture.fixture.setupSource, "browser_save_history");
    assert.equal(payload.fixtureCapture.fixture.player.attack, 10);
    assert.equal(payload.fixtureCapture.fixture.assumptions.combatSpeedMultiplier, 1);
    assert.equal(payload.fixtureCapture.parity.ok, true);

    const ambiguous = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId: "duct", saveText: JSON.stringify(afterSave),
        browserSnapshot: { saveHistory: [{ save: { ...beforeSave,
          state: { ...beforeSave.state, combatState: { isFighting: false } },
        } }, { save: afterSave }] } }),
    });
    const { fixtureCapture: ambiguousCapture } = await ambiguous.json();
    assert.equal(ambiguous.status, 200);
    assert.equal(ambiguousCapture.fixture.setupSource, "unverified");
    assert.equal(ambiguousCapture.fixture.observed.outcome, "win");
    assert.equal(ambiguousCapture.fixture.player, null);
    assert.equal(ambiguousCapture.parity.status, "unverified_setup");
    assert.equal(ambiguousCapture.parity.simulated, null);
    assert.ok(ambiguousCapture.warnings.some((warning) => warning.title === "fight setup unverified"));
    for (const delta of [{ redrawCount: 1 }, { totalDeaths: 1 }]) {
      const changed = { ...afterSave, state: { ...afterSave.state, ...delta } };
      const response = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetId: "duct", saveText: JSON.stringify(changed),
          browserSnapshot: { saveHistory: [{ save: beforeSave }, { save: changed }] } }),
      });
      const { fixtureCapture } = await response.json();
      assert.equal(response.status, 200);
      assert.equal(fixtureCapture.fixture.observed.outcome, "win");
      assert.equal(fixtureCapture.parity.status, "unverified_setup");
    }
    afterSave.state.sketchVictories = { other: 1 };
    afterSave.state.sketchRunVictories = { other: 1 };
    for (const [targetId, expectedStatus] of [["Duct-Taped Banana", 200], ["missing", 400]]) {
      const retry = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetId, saveText: JSON.stringify(afterSave),
          browserSnapshot: { saveHistory: [{ save: beforeSave }, { save: afterSave }] } }),
      });
      assert.equal(retry.status, expectedStatus);
      const result = await retry.json();
      if (expectedStatus === 200) {
        assert.equal(result.fixtureCapture.source, "no_observed_fight");
        assert.equal(result.fixtureCapture.parity, null);
      } else assert.match(result.error, /Unknown target sketch/);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("web server companion fixture includes diagnostics when no observed fight is available", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-companion-diagnostics-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[]}
    ];
  `);
  const saveText = JSON.stringify({
    version: 52,
    state: {
      combatLoggingEnabled: true,
      combatLogs: [],
      playerStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 1, maxDamage: 1 },
      battleStats: { maxHp: 1000, attack: 1, attackSpeed: 1000, accuracy: 100, minDamage: 1, maxDamage: 1 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: { duct_taped_banana: 0 },
      sketchVictories: { duct_taped_banana: 0 },
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50, timeAcceleration: 2 },
    },
  });

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://kuzzigames.com",
      },
      body: JSON.stringify({
        saveText,
        targetId: "duct",
        browserSnapshot: {
          companionVersion: "test-version",
          saveHistory: [{ capturedAt: "2026-05-23T19:05:00.000Z", saveText }],
          localStorageCandidates: [
            { key: "some-combat-key", value: JSON.stringify({ outcome: "loss", seconds: 4 }) },
          ],
        },
      }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, payload.error);
    assert.equal(payload.fixtureCapture.source, "no_observed_fight");
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.companionVersion, "test-version");
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.combatLoggingEnabled, true);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.saveCombatLogCount, 0);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.saveHistoryCount, 1);
    assert.deepEqual(payload.fixtureCapture.fixture.captureDiagnostics.localStorageCandidateKeys, ["some-combat-key"]);
    const identified = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ saveText, targetId: "duct", browserSnapshot: {
        localStorageCandidates: [{ value: JSON.stringify({ enemyName: "Duct-Taped Banana", result: { outcome: "loss" } }) }],
      } }),
    });
    const captured = (await identified.json()).fixtureCapture;
    assert.equal(captured.source, "browser_local_storage");
    assert.equal(captured.fixture.observed.targetId, "duct_taped_banana");
    assert.equal(captured.parity.status, "unverified_setup");

    const logged = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ saveText, targetId: "duct", browserSnapshot: {
        localStorageCandidates: [{ value: JSON.stringify({
          enemyName: "Duct-Taped Banana",
          playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
          targetStats: { maxHp: 10, attack: 0, attackSpeed: 10000 },
          combatAssumptions: { flowStateActive: false, combatSpeedMultiplier: 1 },
          result: { outcome: "win", seconds: 1.001 },
        }) }],
      } }),
    });
    const { fixtureCapture: recorded } = await logged.json();
    assert.equal(logged.status, 200);
    assert.equal(recorded.fixture.setupSource, "fight_log");
    assert.equal(recorded.fixture.player.attack, 10);
    assert.equal(recorded.fixture.assumptions.combatSpeedMultiplier, 1);
    assert.equal(recorded.parity.ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Companion accepts Steam logs only with complete recorded Steam encounter settings", async (t) => {
  const server = createWebServer({ updateDataOnImport: false, dataPath: path.resolve(import.meta.dirname, "../fixtures/steam-26933131.json") });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const targetId = "little_stapler";
  const playerStats = { maxHp: 1000, attack: 10, attackSpeed: 1000 };
  const save = { version: 87, meta: { profile: "steam" }, state: { playerStats } };
  const capture = async (combatAssumptions) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/companion/fight-fixture`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId, saveText: JSON.stringify(save), maxSeconds: 2,
        browserSnapshot: { lastFight: { targetId, outcome: "loss", playerStats, combatAssumptions, gameVersion: "v0.9773" } } }),
    });
    const data = await response.json();
    assert.equal(response.status, 200, data.error);
    return data.fixtureCapture;
  };
  const legacy = { combatSpeedMultiplier: 1, flowStateActive: false };
  for (const assumptions of [legacy, { ...legacy, steam: { universeId: "mv-original" } }]) {
    const result = await capture(assumptions);
    assert.equal(result.fixture.observed.outcome, "loss");
    assert.equal(result.parity.status, "unverified_setup");
    assert.equal(result.parity.simulated, null);
  }
  const recorded = combatAssumptionsFromSave({ ...save, state: { ...save.state, erasedSketchIds: [targetId] } });
  const result = await capture(recorded);
  assert.equal(result.fixture.setupSource, "fight_log");
  assert.deepEqual(result.fixture.assumptions.steam, recorded.steam);
  assert.equal(result.fixture.enemy.source, "catalog");
  assert.ok(result.parity.simulated);
});

test("web server companion endpoint reads a visible combat log snapshot", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-companion-visible-log-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[]}
    ];
  `);
  const saveText = JSON.stringify({
    version: 52,
    state: {
      combatLoggingEnabled: true,
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: { duct_taped_banana: 0 },
      sketchVictories: { duct_taped_banana: 0 },
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50, timeAcceleration: 2 },
    },
  });

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/companion/fight-fixture`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://kuzzigames.com",
      },
      body: JSON.stringify({
        saveText,
        targetId: "duct",
        browserSnapshot: {
          companionVersion: "test-version",
          visibleCombatLog: {
            text: [
              "Combat Log",
              "History:",
              "Duct-Taped Banana (VICTORY)",
              "Enemy: Duct-Taped Banana",
              "Events: 23",
              "Time: 4.2s",
              "VICTORY",
            ].join("\n"),
          },
        },
      }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, payload.error);
    assert.equal(payload.fixtureCapture.source, "browser_visible_combat_log");
    assert.equal(payload.fixtureCapture.fixture.observed.outcome, "win");
    assert.equal(payload.fixtureCapture.fixture.observed.targetName, "Duct-Taped Banana");
    assert.equal(payload.fixtureCapture.fixture.observed.approximateSeconds, 4.2);
    assert.equal(payload.fixtureCapture.fixture.observed.eventCount, 23);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.visibleCombatLogPresent, true);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.visibleCombatLogCharacters > 20, true);
    assert.equal(payload.fixtureCapture.fixture.captureDiagnostics.combatSpeedMultiplier, null);
    assert.equal(payload.fixtureCapture.fixture.assumptions, null);
    assert.equal(payload.fixtureCapture.fixture.setupSource, "unverified");
    assert.equal(payload.fixtureCapture.parity.status, "unverified_setup");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("web server logs significant operations and 5xx errors without noisy polling logs", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-web-logger-"));
  const dataPath = path.join(dir, "artistLinks.js");
  fs.writeFileSync(dataPath, `
    export const sketches = [
      {id:"duct_taped_banana",name:"Duct-Taped Banana",rarity:"masterpiece",stats:{maxHp:10,attack:0,attackSpeed:10000},rewards:[]}
    ];
  `);
  const saveText = JSON.stringify({
    version: 52,
    state: {
      playerStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      battleStats: { maxHp: 1000, attack: 10, attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 },
      availableSketches: ["duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: { duct_taped_banana: 0 },
      sketchVictories: { duct_taped_banana: 0 },
      fundamentals: { maxVictories: 2, rewardDecay: 1, rewardBoosterEffect: 50, timeAcceleration: 2 },
    },
  });

  const events = [];
  const logger = {
    verbose: false,
    info: (message) => events.push({ level: "info", message }),
    warn: (message) => events.push({ level: "warn", message }),
    error: (message, error) => events.push({ level: "error", message, error }),
    debug: (message) => events.push({ level: "debug", message }),
  };

  let failImport = false;
  const server = createWebServer({
    dataPath,
    updateDataOnImport: true,
    updateGameDataImpl: async () => {
      if (failImport) throw new Error("Simulated catalog failure");
      return { updated: true, offline: false };
    },
    logger,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();

  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(health.status, 200);
  assert.equal(events.length, 0);

  const analyzed = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ saveText, targetId: "duct_taped_banana", trials: 10, maxSeconds: 10 }),
  });
  assert.equal(analyzed.status, 200);
  assert.ok(events.some((entry) => entry.level === "info" && /^POST \/api\/analyze target=duct_taped_banana ok /.test(entry.message)));

  const imported = await fetch(`http://127.0.0.1:${port}/api/import-bundle`, { method: "POST" });
  assert.equal(imported.status, 200);
  assert.ok(events.some((entry) => entry.level === "info" && /^POST \/api\/import-bundle updated /.test(entry.message)));

  failImport = true;
  const failed = await fetch(`http://127.0.0.1:${port}/api/import-bundle`, { method: "POST" });
  assert.equal(failed.status, 500);
  const errorEntry = events.find((entry) => entry.level === "error");
  assert.ok(errorEntry);
  assert.match(errorEntry.message, /POST \/api\/import-bundle failed \(500\): Simulated catalog failure/);
  assert.ok(errorEntry.error instanceof Error);

  logger.verbose = true;
  const verboseHealth = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(verboseHealth.status, 200);
  assert.ok(events.some((entry) => entry.level === "debug" && /^GET \/api\/health 200 /.test(entry.message)));
});

test("web server serves Q presets, preset generator, batch loadouts and extension CORS headers", async (t) => {
  const { redrawQPresetsFixture } = await import("../fixtures/redraw-q-presets.js");
  const { sketches, state } = redrawQPresetsFixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-new-api-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataPath = path.join(dir, "steam-catalog.json");
  fs.writeFileSync(dataPath, JSON.stringify({
    metadata: { platform: "steam", gameVersion: "v0.9782", buildId: "27222381" },
    sketches,
    shopUpgrades: {},
  }));
  const saveText = JSON.stringify({ meta: { profile: "steam" }, state });

  const server = createWebServer({ dataPath, updateDataOnImport: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const preflight = await fetch(`${base}/api/companion/analyze`, {
    method: "OPTIONS",
    headers: { origin: "chrome-extension://abcdefghijklmnop" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnop");

  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.ok(health.lastNativeValidatedModel);

  const generatedRes = await fetch(`${base}/api/generate-preset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ saveText, goal: "most_q" }),
  });
  assert.equal(generatedRes.status, 200);
  const generatedBody = await generatedRes.json();
  assert.equal(generatedBody.ok, true);
  assert.ok(generatedBody.generated.preset.guaranteedSketchSelections);

  const badPreset = await fetch(`${base}/api/q-presets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ saveText, boards: 1, presets: [{ name: "x", loadout: "abc" }] }),
  });
  assert.equal(badPreset.status, 400);
  assert.match((await badPreset.json()).error, /expected a JSON object/);

  const qRes = await fetch(`${base}/api/q-presets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      saveText,
      boards: 4,
      maxSeconds: 5,
      qHorizonHours: 12,
      candidates: "2/1/0/0",
      presets: [{ name: "save", loadout: {} }],
    }),
  });
  assert.equal(qRes.status, 200);
  const qBody = await qRes.json();
  assert.equal(qBody.ok, true);
  assert.equal(qBody.plan.status, "ranked");
  assert.equal(qBody.plan.rows[0].minimums, "2/1/0/0");

  const optimize = (body, signal) => fetch(`${base}/api/optimize-preset`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ saveText, ...body }), signal,
  });
  for (const [body, message] of [
    [{ minutes: 0 }, /1 to 60 minutes/], [{ qHorizonHours: 500 }, /Q horizon/],
    [{ preset: "abc" }, /expected a JSON object/], [{ minimums: "1/0/0/0~2/0/0/0" }, /one starting setting/],
  ]) {
    const rejected = await optimize(body);
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, message);
  }
  const search = new AbortController();
  const running = await optimize({ minutes: 1 }, search.signal);
  assert.equal(running.status, 200);
  assert.match(running.headers.get("content-type"), /ndjson/);
  const first = new TextDecoder().decode((await running.body.getReader().read()).value).split("\n")[0];
  assert.ok(JSON.parse(first).progress.stage);
  assert.equal((await optimize({ minutes: 1 })).status, 409);
  // Closing the page's request stops the workers and frees the single search slot.
  search.abort();
  const deadline = Date.now() + 20_000;
  let retry;
  do {
    const again = new AbortController();
    retry = await optimize({ minutes: 1 }, again.signal);
    again.abort();
  } while (retry.status === 409 && Date.now() < deadline);
  assert.equal(retry.status, 200);

  const batchRes = await fetch(`${base}/api/batch-loadouts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      saveText,
      targetId: "f1",
      seconds: 10,
      replicates: 2,
      trials: 16,
      redrawTrials: 50,
      maxSeconds: 5,
      config: { loadouts: [{ name: "Alt", routeIds: ["r1"] }] },
    }),
  });
  assert.equal(batchRes.status, 200);
  const batchBody = await batchRes.json();
  assert.equal(batchBody.ok, true);
  assert.equal(batchBody.batch.targetId, "f1");
  assert.equal(batchBody.batch.coverage.combinations, 1);

  const badGoal = await fetch(`${base}/api/generate-preset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ saveText, goal: "artist" }),
  });
  assert.equal(badGoal.status, 400);
  assert.match((await badGoal.json()).error, /most_q.*target/);

  const foreignArt = await fetch(`${base}/api/sketch-art`, {
    headers: { origin: "https://example.com" },
  });
  assert.equal(foreignArt.status, 403);

  const serverPort = new URL(base).port;
  const upperHost = await fetch(`http://localhost:${serverPort}/api/health`, {
    headers: { host: `LOCALHOST:${serverPort}`, origin: `http://localhost:${serverPort}` },
  });
  assert.equal(upperHost.status, 200);
});
