import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { redrawQPresetsFixture, synthesisFixture } from "../fixtures/redraw-q-presets.js";
import { startSimulator } from "../desktop/simulator.js";
import { monitorAudit } from "../src/adaptive-audit.js";
import { renameFileWithRetry, writeJsonFileAtomic, writeTextFileAtomic } from "../src/atomic-file.js";
import { runBatchLoadouts } from "../src/batch-loadouts.js";
import { createBoardQPool } from "../src/board-q-worker.js";
import { predictedOutcome } from "../src/calibration.js";
import { combatAssumptionsFromSave } from "../src/combat-assumptions.js";
import { confidenceInterval95, rollStacks } from "../src/combat/math.js";
import { stat } from "../src/combat/stats.js";
import { addStatus } from "../src/combat/statuses.js";
import { rollSteamBuffConversion } from "../src/combat/steam-statuses.js";
import { vulnerabilityMultiplier } from "../src/combat/vulnerability.js";
import { getOpenCommand } from "../src/dev-server-runtime.js";
import { compareBoardQ, compareFramedQ } from "../src/framed-q-plan.js";
import { checkInstalledProduction } from "../src/game-check.js";
import { updateGameData } from "../src/game-data-update.js";
import { createHeavyJobLimiter } from "../src/heavy-job-limiter.js";
import { planLongFarm } from "../src/long-farm-plan.js";
import { createNotifier } from "../src/notifications.js";
import { createRedrawBoardSampler } from "../src/redraw-boards.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { findRedrawFarmRoutes } from "../src/redraw-farm-routes.js";
import { allowedMinimumFrontier, estimateFarmQuintessence, farmFreshBoard } from "../src/redraw-q-presets.js";
import { parseObservationCsv } from "../src/research-library-csv.js";
import { createObservationImporter } from "../src/research-library-import-worker.js";
import { lossPenaltiesPerWin } from "../src/reward-amounts.js";
import { projectFightLoss, projectVictories } from "../src/route.js";
import { createRunJournal, observeRun } from "../src/run-journal.js";
import { evaluateRedrawnBoardQ } from "../src/simulation-job-worker.js";
import { rankSkillRows } from "../src/skill-ranking.js";
import { withAsarFile } from "../src/steam-install.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { projectPostRedrawSkillPurchases, redrawCollectedQuintessence } from "../src/steam-skill-tree.js";
import { createSteamStatProjection, steamStartingPlayerStats } from "../src/steam-stat-projection.js";
import { createWebServer } from "../src/web-server.js";
import { readAnalysisResponse } from "../web/analysis-response.js";
import { readJsonResponse } from "../web/http-json.js";

function tempDir(t, prefix = "rd-critical-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("atomic file writes retry transient Windows rename locks and never leave .tmp files", t => {
  const dir = tempDir(t);
  const file = path.join(dir, "state.json");
  let attempts = 0;
  const slept = [];
  writeJsonFileAtomic(file, { ok: true, count: 1 }, {
    renameSync(src, dest) {
      attempts += 1;
      if (attempts < 3) {
        const error = Object.assign(new Error("busy"), { code: attempts === 1 ? "EPERM" : "EBUSY" });
        throw error;
      }
      fs.renameSync(src, dest);
    },
    sleepMs(ms) { slept.push(ms); },
  });
  assert.equal(attempts, 3);
  assert.deepEqual(slept, [15, 45]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ok: true, count: 1 });
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);

  // A permanent rename failure still removes the staged temp file.
  assert.throws(() => writeTextFileAtomic(file, "broken", {
    renameSync() { throw Object.assign(new Error("locked"), { code: "EPERM" }); },
    sleepMs() {},
  }), /locked/);
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ok: true, count: 1 });
});

test("heavy job limiter serializes work, rejects overflow with 503, and aborts active/queued jobs on close", async () => {
  const limiter = createHeavyJobLimiter({ maxConcurrent: 1, maxQueued: 1 });
  let releaseFirst;
  let firstSignal;
  const firstStarted = new Promise(resolve => {
    void limiter.run(signal => {
      firstSignal = signal;
      resolve();
      return new Promise(done => { releaseFirst = done; });
    });
  });
  await firstStarted;

  let secondRan = false;
  const secondController = new AbortController();
  const second = limiter.run(() => { secondRan = true; return "second"; }, { signal: secondController.signal });

  await assert.rejects(
    () => limiter.run(() => "third"),
    error => error.status === 503,
  );

  secondController.abort(new Error("client gone"));
  await assert.rejects(() => second, /client gone/);
  assert.equal(secondRan, false);

  const queuedForClose = limiter.run(() => "queued");
  limiter.close();
  assert.equal(firstSignal.aborted, true);
  await assert.rejects(() => queuedForClose, /Simulator server closed/);
  releaseFirst();
});

test("board-q worker pool falls back cleanly on helper timeout without hanging", t => {
  const sketches = Object.fromEntries(["scrap", "rough", "framed", "opus", "masterpiece"].map((rarity, index) => [rarity, {
    id: rarity, name: rarity, rarity, stats: { maxHp: 60 + 90 * index, attack: 12 + 4 * index, attackSpeed: 1500 },
    rewards: [{ stat: "attack", amount: 5 }], currencyRewards: [{ name: "Graphite", amount: 1e6 * (index + 1) }],
  }]));
  const state = {
    saveProfile: "steam", lastOpenedGameVersion: "v0.9782", redrawCount: 0, pendingQuintessence: "0",
    concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 }, availableSketches: Object.keys(sketches),
    playerStats: { maxHp: 100, attack: 40, attackSpeed: 800, minDamage: 60, maxDamage: 140, critChance: 10 },
    fundamentals: { maxVictories: 6 }, [STEAM_SHOP_CATALOG]: {}, [STEAM_SKILL_CATALOG]: {},
  };
  const options = { state, sketches, farmSeconds: 90, trials: 12, maxSeconds: 30, seed: "timeout-fallback" };
  const expected = compareBoardQ(options);
  const pool = createBoardQPool({ concurrency: 2, startupThresholdMs: 0, helperTimeoutMs: 1 });
  t.after(() => pool.close());
  assert.deepEqual(pool.compare(options), expected);
});

test("run journal and redrawn-board Q evaluation accept custom Steam skillTree catalogs", t => {
  const { sketches, state } = synthesisFixture();
  const customSkillTree = {
    "test-custom-node": { id: "test-custom-node", name: "Custom Node", effectType: "none", maxLevel: 1, effectPerLevel: 1, baseCost: "10", costMultiplier: "2", parentId: null },
  };
  const save = {
    meta: { profile: "steam", slot: 1, savedAt: Date.UTC(2026, 0, 1) + 60_000, gameVersion: "0.9782" },
    state: {
      ...state,
      redrawCount: 5,
      lastRedrawTime: Date.UTC(2026, 0, 1),
      pendingQuintessence: "1e50",
      totalQuintessenceGained: "1e50",
      redrawVictories: 20,
      maxedSketchesThisRedraw: 0,
    },
  };
  const observed = observeRun(save, sketches, { shopUpgrades: {}, skillTree: customSkillTree });
  assert.ok(observed && observed.payoutQ);

  let skillTreeRequested = 0;
  const journal = createRunJournal({
    root: tempDir(t),
    getSketches: () => sketches,
    getShopUpgrades: () => ({}),
    getSkillTree: () => { skillTreeRequested += 1; return customSkillTree; },
  });
  journal.observe(save);
  assert.ok(skillTreeRequested >= 1);

  const projectedQ = evaluateRedrawnBoardQ({
    sketches, shopUpgrades: {}, skillTree: customSkillTree, save, board: ["r1", "f1"], seed: "skill-tree-prop",
  });
  assert.equal(typeof projectedQ, "string");
});

test("web server rejects overflowing heavy-job requests with 503 and aborts active jobs on close", async t => {
  const { sketches, state } = synthesisFixture();
  const dir = tempDir(t);
  const catalogPath = path.join(dir, "steam-catalog.json");
  fs.writeFileSync(catalogPath, JSON.stringify({
    metadata: { platform: "steam", gameVersion: "v0.9782", saveVersion: 87, buildId: "27222381" },
    sketches,
    shopUpgrades: {},
    skillTree: {},
  }));
  const saveText = JSON.stringify({ meta: { profile: "steam", gameVersion: "0.9782" }, state });

  const server = createWebServer({ dataPath: catalogPath, maxQueuedHeavyJobs: 0 });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let closed = false;
  const closeServer = () => {
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise(resolve => server.close(resolve));
  };
  t.after(closeServer);
  const { port } = server.address();

  const post = (pathname, payload) => new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      hostname: "127.0.0.1", port, path: pathname, method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });

  // Start a streaming preset optimization and wait until its first NDJSON chunk confirms the limiter slot is held.
  const firstBody = JSON.stringify({ saveText, minutes: 1, qHorizonHours: 1 });
  let firstDone;
  const firstStarted = new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port, path: "/api/optimize-preset", method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(firstBody) },
    }, res => {
      let buffer = "";
      let signaled = false;
      res.setEncoding("utf8");
      res.on("data", chunk => {
        buffer += chunk;
        if (!signaled && buffer.includes("\n")) {
          signaled = true;
          resolve(res);
        }
      });
      firstDone = new Promise(done => {
        res.on("end", () => done(buffer));
        res.on("close", () => done(buffer));
      });
    });
    req.on("error", reject);
    req.end(firstBody);
  });
  await firstStarted;

  const overflow = await post("/api/q-presets", { saveText, boards: 2, trials: 4, maxSeconds: 15 });
  assert.equal(overflow.status, 503);
  assert.equal(overflow.headers["retry-after"], "1");

  // server.close() must abort the active heavy job promptly instead of waiting for the 1-minute budget.
  const beforeClose = performance.now();
  await closeServer();
  await firstDone;
  assert.ok(performance.now() - beforeClose < 10_000);
});

test("checkInstalledProduction signals coordinator shutdown via IPC disconnect so it can clean up", async t => {
  const dir = tempDir(t);
  const ready = path.join(dir, "ready.txt");
  const marker = path.join(dir, "cleaned.txt");
  const coordinator = path.join(dir, "coordinator.mjs");
  fs.writeFileSync(coordinator, [
    "import fs from 'node:fs';",
    `process.once('disconnect', () => { fs.writeFileSync(${JSON.stringify(marker)}, 'cleaned'); process.exit(1); });`,
    `fs.writeFileSync(${JSON.stringify(ready)}, 'ready');`,
    "setTimeout(() => {}, 60000);",
  ].join("\n"));
  const controller = new AbortController();
  const promise = checkInstalledProduction({ dataPath: "d", save: "s", script: coordinator, signal: controller.signal });
  const readyDeadline = performance.now() + 5000;
  while (!fs.existsSync(ready) && performance.now() < readyDeadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(fs.existsSync(ready), true);
  const started = performance.now();
  controller.abort(new Error("stopped"));
  await assert.rejects(() => promise, /stopped/);
  assert.ok(performance.now() - started < 5000);
  // Wait briefly for the coordinator's disconnect handler to finish writing the cleanup marker.
  const deadline = performance.now() + 2000;
  while (!fs.existsSync(marker) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(fs.readFileSync(marker, "utf8"), "cleaned");
});

test("createObservationImporter releases queued capacity on abort and rejects after close", async t => {
  const importer = createObservationImporter(tempDir(t));
  const first = importer({ format: "json", text: "[]" });
  const queuedA = new AbortController();
  const queuedB = new AbortController();
  const second = importer({ format: "json", text: "[]" }, { signal: queuedA.signal });
  const third = importer({ format: "json", text: "[]" }, { signal: queuedB.signal });
  // Queue is now full (1 active + 2 queued): a 4th request must be rejected with 503.
  await assert.rejects(() => importer({ format: "json", text: "[]" }), error => error.status === 503);
  // Aborting both queued requests must settle them promptly and free queue capacity immediately.
  queuedA.abort(new Error("cancelled-a"));
  queuedB.abort(new Error("cancelled-b"));
  await assert.rejects(() => second, /cancelled-a/);
  await assert.rejects(() => third, /cancelled-b/);
  const replacement = importer({ format: "json", text: "[]" });
  await Promise.allSettled([first, replacement]);
  importer.close();
  await assert.rejects(() => importer({ format: "json", text: "[]" }), /Simulator server closed/);
});

test("rollSteamBuffConversion handles edge probabilities and RNG bounds without looping", () => {
  const constant = value => () => value;
  assert.equal(rollSteamBuffConversion(constant(0.5), 100, 0, "zero"), 0);
  assert.equal(rollSteamBuffConversion(constant(0.5), 100, -0.5, "neg"), 0);
  assert.equal(rollSteamBuffConversion(constant(0.5), 100, Number.NaN, "nan"), 0);
  assert.equal(rollSteamBuffConversion(constant(0.5), 0, 0.5, "empty"), 0);
  assert.equal(rollSteamBuffConversion(constant(0.5), 25, 1, "one"), 25);
  assert.equal(rollSteamBuffConversion(constant(0.5), 25, 1.5, "gt-one"), 25);
  assert.equal(rollSteamBuffConversion(constant(1), 10, 0.5, "rng-one"), 0);
});

test("getOpenCommand validates HTTP(S) URLs and avoids cmd.exe on Windows", () => {
  const win = getOpenCommand("http://127.0.0.1:5173/", "win32");
  assert.equal(win.command, "rundll32.exe");
  assert.deepEqual(win.args, ["url.dll,FileProtocolHandler", "http://127.0.0.1:5173/"]);
  assert.deepEqual(getOpenCommand("https://example.com/a", "darwin"), { command: "open", args: ["https://example.com/a"] });
  assert.deepEqual(getOpenCommand("https://example.com/a", "linux"), { command: "xdg-open", args: ["https://example.com/a"] });
  assert.throws(() => getOpenCommand("file:///C:/Windows/calc.exe", "win32"), /Only http and https/);
  assert.throws(() => getOpenCommand("not a url", "win32"), /Invalid browser URL/);
});

test("readJsonResponse turns non-JSON HTTP errors into readable errors instead of SyntaxError", async () => {
  const ok = await readJsonResponse(new Response(JSON.stringify({ ok: true, value: 42 }), { status: 200 }));
  assert.deepEqual(ok, { ok: true, value: 42 });

  await assert.rejects(
    () => readJsonResponse(new Response(JSON.stringify({ error: "Custom failure" }), { status: 409 }), "Fallback"),
    error => error.message === "Custom failure" && error.status === 409,
  );
  await assert.rejects(
    () => readJsonResponse(new Response("<html>Bad Gateway</html>", { status: 502 }), "Server failed."),
    error => !(error instanceof SyntaxError) && error.message === "Server failed. (HTTP 502)" && error.status === 502,
  );
  await assert.rejects(
    () => readJsonResponse(new Response("plain text", { status: 200 }), "Bad payload."),
    error => !(error instanceof SyntaxError) && error.message === "Bad payload.",
  );
});

test("monitorAudit tolerates transient save read errors within the stale-save window", async () => {
  const sketches = { s1: { id: "s1", name: "Sketch 1", rarity: "scrap" } };
  const makeBoard = (savedAt, victories) => ({
    scope: "slot1", number: 10, since: 1000, savedAt, minimums: [0, 0, 0, 0, 0], nativeAuto: false,
    save: {
      state: {
        reviewAuditUnlocked: true, autoAdvanceActive: true, autoChallengeActive: true, randomizerActive: false,
        targetedRedrawActive: false, reviewAuditLimit: 50, fundamentals: { maxVictories: 50 },
        availableSketches: ["s1"], sketchVictories: { s1: victories }, sketchRunVictories: { s1: victories },
      },
    },
  });
  let clock = 10_000;
  let reads = 0;
  const reports = [];
  await monitorAudit({
    initial: makeBoard(clock - 1000, 10),
    settings: { opening: 25, opus: 5, max: 50 },
    sketches,
    read() {
      reads += 1;
      if (reads <= 2) throw new SyntaxError("Unexpected end of JSON input");
      return makeBoard(clock, 50);
    },
    async input() { return { ready: true, pid: 123, threshold: 50, max: 50 }; },
    signal: new AbortController().signal,
    now: () => clock,
    async pause() { clock += 1000; },
    report(progress) { reports.push(progress.stage); },
    pid: 123,
  });
  assert.equal(reads, 3);
  assert.equal(reports.at(-1), "complete");
});

test("startSimulator().stop() kills a stalled server child after the grace timeout", async t => {
  const dir = tempDir(t);
  const stalled = path.join(dir, "stalled-server.mjs");
  fs.writeFileSync(stalled, [
    "process.send({ url: 'http://127.0.0.1:59999' });",
    "process.on('disconnect', () => {});",
    "setInterval(() => {}, 60_000);",
  ].join("\n"));
  const server = await startSimulator({ script: stalled, stopGraceMs: 100 });
  const started = performance.now();
  await server.stop();
  assert.ok(performance.now() - started < 5000);
});

test("web server sets security headers on API and HTML responses", async t => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("referrer-policy"), "no-referrer");

  const html = await fetch(`${base}/`);
  assert.equal(html.headers.get("x-content-type-options"), "nosniff");
  assert.equal(html.headers.get("referrer-policy"), "no-referrer");
  assert.match(html.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.match(html.headers.get("content-security-policy") ?? "", /object-src 'none'/);
});

test("combat math and stat helpers guard Infinity and NaN inputs", () => {
  assert.equal(stat({ stats: { attack: Number.POSITIVE_INFINITY } }, "attack", 7), 7);
  assert.equal(stat({ stats: { attack: Number.NEGATIVE_INFINITY } }, "attack", 7), 7);
  assert.equal(stat({ stats: { attack: Number.NaN } }, "attack", 7), 7);
  assert.equal(rollStacks(() => 0.5, Number.POSITIVE_INFINITY), 0);
  assert.equal(rollStacks(() => 0.5, Number.NaN), 0);
  assert.deepEqual(confidenceInterval95(Number.NaN, 100), { lower: 0, upper: 0, halfWidth: 0 });
  const over = confidenceInterval95(1.5, 100);
  assert.ok(Number.isFinite(over.lower) && Number.isFinite(over.upper) && Number.isFinite(over.halfWidth));
  const under = confidenceInterval95(-0.2, 100);
  assert.ok(Number.isFinite(under.lower) && Number.isFinite(under.upper) && Number.isFinite(under.halfWidth));
});

test("readAnalysisResponse handles non-JSON error responses and malformed NDJSON cleanly", async () => {
  await assert.rejects(
    () => readAnalysisResponse(new Response("<html>502</html>", { status: 502, headers: { "content-type": "text/html" } })),
    error => !(error instanceof SyntaxError) && error.message === "Analysis failed. (HTTP 502)" && error.status === 502,
  );
  await assert.rejects(
    () => readAnalysisResponse(new Response("not-json\n", { status: 200, headers: { "content-type": "application/x-ndjson" } })),
    error => !(error instanceof SyntaxError) && /malformed analysis record/i.test(error.message),
  );
});

test("updateGameData passes a timeout AbortSignal and rejects oversized web assets", async t => {
  const dir = tempDir(t);
  let receivedSignal = null;
  await assert.rejects(
    () => updateGameData({
      gameUrl: "https://example.com/game/",
      dataPath: path.join(dir, "artistLinks.js"),
      offlineFallback: false,
      fetchImpl: async (_url, options) => {
        receivedSignal = options?.signal ?? null;
        return new Response("tiny", { status: 200, headers: { "content-length": String(20 * 1024 * 1024) } });
      },
    }),
    /exceeds the .* byte size limit/,
  );
  assert.ok(receivedSignal instanceof AbortSignal);
});

test("web server closes idle keep-alive connections promptly on server.close()", async () => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const agent = new http.Agent({ keepAlive: true });
  await new Promise((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port, path: "/api/health", agent }, res => {
      res.resume();
      res.once("end", resolve);
    }).on("error", reject);
  });
  const started = performance.now();
  await new Promise(resolve => server.close(resolve));
  agent.destroy();
  assert.ok(performance.now() - started < 2000);
});

test("createNotifier treats a malformed stored webhook URL as unconfigured instead of throwing", t => {
  const file = path.join(tempDir(t), "notifications.json");
  fs.writeFileSync(file, JSON.stringify({ type: "json", url: "not-a-valid-url", events: ["matched"] }));
  const notifier = createNotifier({ file });
  assert.deepEqual(notifier.get(), { configured: false, last: null });
});

test("renameFileWithRetry retries transient EBUSY locks", t => {
  const dir = tempDir(t);
  const src = path.join(dir, "a.tmp");
  const dest = path.join(dir, "a.json");
  fs.writeFileSync(src, "ok");
  let attempts = 0;
  renameFileWithRetry(src, dest, {
    renameSync(from, to) {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      fs.renameSync(from, to);
    },
    sleepMs() {},
  });
  assert.equal(attempts, 2);
  assert.equal(fs.readFileSync(dest, "utf8"), "ok");
});

test("vulnerabilityMultiplier and addStatus reject non-finite and non-positive values", () => {
  assert.equal(vulnerabilityMultiplier({ vulnerability: ["poisonChance", Number.POSITIVE_INFINITY] }, "poisonChance"), 1);
  assert.equal(vulnerabilityMultiplier({ vulnerability: ["poisonChance", -3] }, "poisonChance"), 1);
  assert.equal(vulnerabilityMultiplier({ vulnerability: ["poisonChance", Number.NaN] }, "poisonChance"), 1);
  assert.equal(vulnerabilityMultiplier({ vulnerability: ["poisonChance", 2.5] }, "poisonChance"), 2.5);

  const statuses = { Burn: 5 };
  addStatus(statuses, "Burn", Number.NaN);
  addStatus(statuses, "Burn", Number.POSITIVE_INFINITY);
  addStatus(statuses, "Burn", -10);
  addStatus(statuses, "Burn", 0);
  assert.equal(statuses.Burn, 5);
  addStatus(statuses, "Burn", 3);
  assert.equal(statuses.Burn, 8);
});

test("parseObservationCsv ignores prototype-polluting headers safely", () => {
  const csv = "targetId,outcome,__proto__,constructor,prototype\nduct_taped_banana,win,polluted,bad,bad\n";
  const parsed = parseObservationCsv(csv);
  assert.equal(parsed.logs.length, 1);
  assert.equal(parsed.logs[0].targetId, "duct_taped_banana");
  assert.equal(({}).polluted, undefined);
});

test("runBatchLoadouts removes its abort listener and rejects cleanly if onProgress throws", async () => {
  const { sketches, state } = synthesisFixture();
  const save = { meta: { profile: "steam", gameVersion: "0.9782" }, state };
  const bundle = { sketches, shopUpgrades: {}, skillTree: {} };
  let added = 0;
  let removed = 0;
  const controller = new AbortController();
  const signal = controller.signal;
  const origAdd = signal.addEventListener.bind(signal);
  const origRemove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => { added += 1; return origAdd(...args); };
  signal.removeEventListener = (...args) => { removed += 1; return origRemove(...args); };

  await assert.rejects(
    () => runBatchLoadouts({
      save, bundle, targetId: "r1", config: { loadouts: [{ name: "L1" }] },
      seconds: 5, workers: 1, replicates: 2, trials: 4, redrawTrials: 10, maxSeconds: 15,
      signal,
      onProgress() { throw new Error("progress sink failed"); },
    }),
    /progress sink failed/,
  );
  assert.equal(added, 1);
  assert.equal(removed, 1);
});

test("renameFileWithRetry stops immediately when stopIfDestinationExists is set and destination already exists", t => {
  const dir = tempDir(t);
  const src = path.join(dir, "a.tmp");
  const dest = path.join(dir, "a.dir");
  fs.mkdirSync(src);
  fs.mkdirSync(dest);
  let attempts = 0;
  let sleeps = 0;
  assert.throws(
    () => renameFileWithRetry(src, dest, {
      stopIfDestinationExists: true,
      renameSync() {
        attempts += 1;
        throw Object.assign(new Error("exists"), { code: "EPERM" });
      },
      sleepMs() { sleeps += 1; },
    }),
    /exists/,
  );
  assert.equal(attempts, 1);
  assert.equal(sleeps, 0);
});

test("withAsarFile rejects prototype keys and non-numeric offsets instead of reading byte 0", t => {
  const dir = tempDir(t);
  const archive = path.join(dir, "test.asar");
  const payload = Buffer.from("hello-asar", "utf8");
  const index = Buffer.from(JSON.stringify({
    files: {
      "ok.txt": { offset: "0", size: payload.length },
      "empty-offset.txt": { offset: "", size: 5 },
      "bad-offset.txt": { offset: "12abc", size: 5 },
      "bad-size.txt": { offset: "0", size: "5" },
    },
  }), "utf8");
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + index.length, 4);
  header.writeUInt32LE(4 + index.length, 8);
  header.writeUInt32LE(index.length, 12);
  fs.writeFileSync(archive, Buffer.concat([header, index, payload]));

  withAsarFile(archive, (readAsset, listDir) => {
    assert.equal(readAsset("ok.txt"), "hello-asar");
    assert.throws(() => readAsset("toString"), /Missing packed Steam asset/);
    assert.throws(() => readAsset("constructor/ok.txt"), /Missing packed Steam asset/);
    assert.throws(() => readAsset("empty-offset.txt"), /Missing packed Steam asset/);
    assert.throws(() => readAsset("bad-offset.txt"), /Missing packed Steam asset/);
    assert.throws(() => readAsset("bad-size.txt"), /Missing packed Steam asset/);
    assert.deepEqual(listDir("toString"), []);
  });
});

test("steam stat projection keeps the 500 ms attack interval floor through rewards and meditation", () => {
  const state = {
    meta: { profile: "steam", gameVersion: "0.9782" },
    battleStats: { attackSpeed: -2450 },
    playerStats: { attackSpeed: 550 },
    shopLevels: {},
    fundamentals: {},
    glossaryMultiplier: 1,
    activeMeditationBuffs: [],
  };
  assert.equal(steamStartingPlayerStats({ ...state, activeMeditationBuffs: [{ stat: "attackSpeed", multiplier: 2 }] }).attackSpeed, 500);
  const stats = { ...state.playerStats };
  const projection = createSteamStatProjection(state, stats);
  projection.applyReward("attackSpeed", -100);
  assert.equal(stats.attackSpeed, 500);
  projection.addMeditation("attackSpeed", 2);
  assert.equal(stats.attackSpeed, 500);

  const imported = { attackSpeed: 400 };
  createSteamStatProjection({ ...state, playerStats: imported }, imported).applyReward("attackSpeed", -100);
  assert.equal(imported.attackSpeed, 400);
});

test("predictedOutcome accounts for timeoutRate instead of classifying low lossRate as a loss", () => {
  assert.equal(predictedOutcome({ winRate: 0.35, timeoutRate: 0.49, lossRate: 0.16 }), "uncertain");
  assert.equal(predictedOutcome({ winRate: 0.35, timeoutRate: 0.49 }), "uncertain");
  assert.equal(predictedOutcome({ winRate: 0.30, timeoutRate: 0, lossRate: 0.70 }), "loss");
  assert.equal(predictedOutcome({ winRate: 0.20, timeoutRate: 0.55, lossRate: 0.25 }), "timeout");
  assert.equal(predictedOutcome({ winRate: 0.70, timeoutRate: 0.10, lossRate: 0.20 }), "win");
});

test("rankSkillRows keeps ordering by value when budgetQ is zero or costShare overflows Infinity", () => {
  const skills = [
    { id: "expensive", cost: "1e405" },
    { id: "cheap", cost: "1e400" },
  ];
  const base = { q: [1, 1, 1, 1, 1, 1], gaps: [] };
  const results = [
    { q: [2, 2, 2, 2, 2, 2], gaps: [] },
    { q: [2, 2, 2, 2, 2, 2], gaps: [] },
  ];

  const zeroBudget = rankSkillRows({ skills, budgetQ: "0" }, [base, ...results]);
  assert.deepEqual(zeroBudget.forQ, ["cheap", "expensive"]);

  const hugeGap = rankSkillRows({ skills, budgetQ: "1e10" }, [base, ...results]);
  assert.deepEqual(hugeGap.forQ, ["cheap", "expensive"]);
});

test("allowedMinimumFrontier finds rough=1 when higher rarities are unavailable and 0/0/0/0 is disabled", () => {
  const sketches = {
    r1: { id: "r1", name: "Rough 1", rarity: "rough" },
  };
  const state = {
    meta: { profile: "steam", gameVersion: "0.9782" },
    rarityChances: { rough: 50, framed: 0, opus: 0, masterpiece: 0 },
    fundamentals: { targetedRedraw: 1 },
    targetedRedrawMinChance: 40,
  };
  assert.deepEqual(
    allowedMinimumFrontier({ sketches, state }),
    [{ rough: 1, framed: 0, opus: 0, masterpiece: 0 }],
  );
});

test("unscrambled sketches can be guaranteed without a skill", () => {
  const sketches = { r1: { id: "r1", name: "Rough 1", rarity: "rough" } };
  const state = {
    meta: { profile: "steam", gameVersion: "0.9782" },
    rarityChances: { rough: 10, framed: 0, opus: 0, masterpiece: 0 },
    glossaryUnlocks: [],
    unscrambledGlossaryItems: ["r1"],
    guaranteedSketchSelections: { rough: ["r1"] },
    fundamentals: {},
  };
  assert.equal(createRedrawBoardSampler(sketches, state).sample(() => 0.999999).includes("r1"), true);
  assert.equal(createRedrawBoardSampler(sketches, { ...state, unscrambledGlossaryItems: [] }).sample(() => 0.999999).includes("r1"), false);
});

test("a Madman redraw pays Q per minute of the run", () => {
  const run = gameMode => redrawCollectedQuintessence({ gameMode, pendingQuintessence: "6e6", activeTime: 3000, offlineTime: 600,
    redrawCount: 3, totalQuintessenceGained: "1e3" });
  assert.equal(run("standard").collectedQuintessence.toString(), "6e6");
  assert.equal(run("madman").collectedQuintessence.toString(), "1e5");
  assert.equal(run("madman").nextLifetimeQuintessence.toString(), "1.01e5");
});

test("the next run's Q threshold follows the Q the redraw actually pays", () => {
  const { sketches, state } = synthesisFixture();
  const threshold = extra => {
    const saved = { ...state, redrawCount: 3, totalQuintessenceGained: "0", pendingQuintessence: "1e9",
      activeTime: 60_000, offlineTime: 0, ...extra };
    return Number(estimateFarmQuintessence(saved, { maxed: [], phases: [], board: ["r1"] }, { sketches, horizonSeconds: 60 }).threshold);
  };
  assert.ok(threshold({ gameMode: "speedrun" }) < threshold({ gameMode: "standard" }));
  assert.equal(threshold({ gameMode: "speedrun" }),
    threshold({ gameMode: "standard", pendingQuintessence: "1e6" }));
});

test("redraw perks carry the chosen currency and the generators into the next run", () => {
  const saved = {
    saveProfile: "steam", lastOpenedGameVersion: "0.9782", fundamentals: {}, battleStats: {}, glossaryMultiplier: 1, redrawCount: 2,
    currencies: { Graphite: 7, Ink: 9 }, inkGeneratorUnlocked: true, photonGeneratorUnlocked: true, waxGeneratorUnlocked: false,
    multiverse: { currentUniverseId: "mv-original", firstClearPerkIds: ["preserve-redraw-currency", "preserve-generator-tools"] },
  };
  const next = extra => nextRedrawStart({ ...saved, ...extra }, {}).state;
  assert.deepEqual(next().currencies, { Graphite: 7 });
  assert.deepEqual(next({ hasChosenRedrawCarryCurrency: true, redrawCarryCurrency: "Ink" }).currencies, { Ink: 9 });
  assert.deepEqual(next({ hasChosenRedrawCarryCurrency: true, redrawCarryCurrency: null }).currencies, {});
  assert.equal(next().inkGeneratorUnlocked, true);
  assert.equal(next().photonGeneratorUnlocked, undefined);
  assert.equal(next().waxGeneratorUnlocked, undefined);
  assert.equal(next({ multiverse: { ...saved.multiverse, currentUniverseId: "mv-hard-2" } }).inkGeneratorUnlocked, undefined);
  const plain = next({ multiverse: { currentUniverseId: "mv-original", firstClearPerkIds: [] } });
  assert.deepEqual(plain.currencies, {});
  assert.equal(plain.inkGeneratorUnlocked, undefined);
});

test("redraw routes can spend a carried currency before the first fight", () => {
  const stats = (maxHp, attack) => ({ maxHp, attack, attackSpeed: 1000, minDamage: 100, maxDamage: 100 });
  const result = findRedrawFarmRoutes({
    sketches: { target: { id: "target", rarity: "masterpiece", stats: stats(11, 0), rewards: [] } },
    state: { fundamentals: { maxVictories: 1 }, currencies: { Graphite: 1e6 }, shopLevels: {} },
    baseStats: stats(100, 10), targetId: "target", targetWinRate: 0.5, trials: 64, maxSeconds: 1.5, seed: "carried", boards: [["target"]],
  });
  assert.equal(result.status, "found");
  assert.equal(result.plans[0].purchases[0].afterFight, 0);
  assert.deepEqual(result.plans[0].routeIds, []);
});

test("farm projections pay for the defeats expected before each win in Madman and mv-brutal-2", () => {
  const sketches = { r1: { id: "r1", rarity: "rough", stats: { maxHp: 5 }, rewards: [{ statName: "attack", amount: 8 }],
    currencyRewards: [{ name: "Graphite", amount: 10 }] } };
  const state = extra => ({ saveProfile: "steam", lastOpenedGameVersion: "0.9782", fundamentals: { rewardDecay: 1, maxVictories: 10 },
    battleStats: { attack: 100 }, playerStats: { attack: 101 }, shopLevels: {}, glossaryMultiplier: 1, activeMeditationBuffs: [],
    glossaryUnlocks: ["r1"], currencies: { Graphite: 100 }, totalEarnedCurrencies: { Graphite: 100 }, sketchVictories: { r1: 1 },
    multiverse: { currentUniverseId: "mv-original" }, ...extra });
  const farm = (saved, fight) => projectVictories({ state: saved, baseStats: saved.playerStats, sketches, ids: ["r1"],
    fights: fight ? { r1: fight } : {} });
  const row = { winRate: 0.5, timeoutRate: 0.25 };
  assert.equal(lossPenaltiesPerWin(row), 0.75);
  assert.equal(lossPenaltiesPerWin({ winRate: 0.5, chained: { winRate: 1, timeoutRate: 0 } }), 0);

  // Second win: half of the listed rewards, less three quarters of the same as the penalty.
  const madman = farm(state({ gameMode: "madman" }), row);
  assert.equal(madman.stats.attack, 102);
  assert.equal(madman.state.currencies.Graphite, 101.25);
  assert.equal(madman.state.totalEarnedCurrencies.Graphite, 105);
  assert.equal(farm(state({ gameMode: "madman" })).stats.attack, 105);
  assert.equal(farm(state(), row).stats.attack, 105);

  const brutal = state({ multiverse: { currentUniverseId: "mv-brutal-2" } });
  assert.ok(Math.abs(farm(brutal).stats.attack - farm(brutal, row).stats.attack - 0.9) < 1e-9);

  const poor = projectFightLoss({ state: state({ gameMode: "madman", battleStats: { attack: 1 }, playerStats: { attack: 2 },
    currencies: { Graphite: 2 } }), baseStats: { attack: 2 }, sketches, id: "r1" });
  assert.equal(poor.stats.attack, 1);
  assert.equal(poor.state.currencies.Graphite, 0);
});

test("a fresh farm spends the carried currency and starts with the kept generators", () => {
  const { sketches, state } = redrawQPresetsFixture();
  const farm = firstClearPerkIds => {
    const saved = { ...state, currencies: { Graphite: 1e30 }, graphiteGeneratorUnlocked: true,
      multiverse: { currentUniverseId: "mv-original", firstClearPerkIds } };
    return farmFreshBoard({ sketches, start: nextRedrawStart(saved, saved.playerStats), saved, board: ["r1"], maxSeconds: 5, waitSeconds: 0 });
  };
  const plain = farm([]);
  const carried = farm(["preserve-redraw-currency", "preserve-generator-tools"]);
  assert.ok(carried.stats.attack > plain.stats.attack);
  assert.ok(carried.seconds < plain.seconds);
  assert.equal(carried.phases.some(phase => phase.generatorUnlocks?.graphiteGeneratorUnlocked), false);
});

test("a long farm in Madman needs more wins once defeats take rewards back", () => {
  const playerStats = { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 50, maxDamage: 150, accuracy: 100 };
  const enemy = (id, maxHp, attack, rewards = []) => ({ id, name: id, rarity: "rough", rewards, currencyRewards: [],
    stats: { ...playerStats, maxHp, attack } });
  const sketches = { boss: enemy("boss", 200, 25), helper: enemy("helper", 95, 10, [{ statName: "attack", amount: 1 }]) };
  const plan = gameMode => planLongFarm({ sketches, targetId: "boss", maxSeconds: 30, waitSeconds: 0, seed: "x", state: {
    saveProfile: "steam", lastOpenedGameVersion: "0.9782", gameMode, playerStats, battleStats: { attack: 9, maxHp: 90 },
    glossaryMultiplier: 1, glossaryUnlocks: ["boss", "helper"], availableSketches: ["boss", "helper"], sketchVictories: {},
    sketchRunVictories: {}, activeMeditationBuffs: [], fundamentals: { maxVictories: 60, rewardDecay: 0 },
  } });
  const [standard, madman] = [plan("standard"), plan("madman")];
  assert.deepEqual([standard.status, madman.status], ["found", "found"]);
  assert.ok(madman.totalWins > standard.totalWins);
});

test("skill purchases do not collect the first-redraw bonus a second time", () => {
  const { sketches, state } = synthesisFixture();
  const saved = { ...state, redrawCount: 0, quintessence: "0", totalQuintessenceGained: "0", pendingQuintessence: "1000", skillLevels: {},
    [STEAM_SKILL_CATALOG]: { pricey: { id: "pricey", baseCost: "1e9", costMultiplier: "2", maxLevel: 1, effects: [] } } };
  const purchased = projectPostRedrawSkillPurchases(saved, { sketches }).state;
  assert.equal(purchased.totalQuintessenceGained, "2e3");
  const threshold = from => estimateFarmQuintessence(structuredClone(from), { maxed: [], phases: [], board: ["r1"] },
    { sketches, horizonSeconds: 60 }).threshold;
  assert.equal(threshold(saved), "2e3");
  assert.equal(threshold(purchased), "2e3");
});

test("board Q samples fights again after a defeat weakens the build", () => {
  const playerStats = { maxHp: 100, attack: 10, attackSpeed: 1000, minDamage: 50, maxDamage: 150, accuracy: 100 };
  const helper = { id: "helper", name: "helper", rarity: "framed", rewards: [{ statName: "attack", amount: 9 }],
    currencyRewards: [{ name: "Graphite", amount: 10 }], stats: { ...playerStats, maxHp: 95 } };
  const victories = (gameMode, trials) => {
    const state = { saveProfile: "steam", lastOpenedGameVersion: "0.9782", gameMode, playerStats, battleStats: { attack: 9, maxHp: 90 },
      shopLevels: {}, activeMeditationBuffs: [], glossaryMultiplier: 1, glossaryUnlocks: ["helper"], availableSketches: ["helper"],
      sketchVictories: {}, sketchRunVictories: {}, redrawCount: 0, pendingQuintessence: "0", concepts: {}, conceptMilestones: {},
      fundamentals: { maxVictories: 1, rewardDecay: 0 } };
    return compareFramedQ({ state, sketches: { helper }, rows: [{ id: "helper", name: "helper", rarity: "framed", winRate: 0.5, p90Seconds: 20 }],
      baseStats: playerStats, assumptions: combatAssumptionsFromSave(state), farmSeconds: 600, trials, maxSeconds: 30, seed: "loss" })
      .route[0].victories;
  };
  // One defeat takes attack from 10 to 1, after which the helper cannot be beaten.
  assert.equal(victories("standard", 24), 1);
  const madman = victories("madman", 24);
  assert.ok(madman > 0.2 && madman < 0.8, `only first-attempt wins should count, got ${madman}`);
});
