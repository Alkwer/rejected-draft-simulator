import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { synthesisFixture } from "../fixtures/redraw-q-presets.js";
import { writeJsonFileAtomic, writeTextFileAtomic } from "../src/atomic-file.js";
import { createBoardQPool } from "../src/board-q-worker.js";
import { compareBoardQ } from "../src/framed-q-plan.js";
import { createHeavyJobLimiter } from "../src/heavy-job-limiter.js";
import { createRunJournal, observeRun } from "../src/run-journal.js";
import { evaluateRedrawnBoardQ } from "../src/simulation-job-worker.js";
import { STEAM_SHOP_CATALOG } from "../src/steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { createWebServer } from "../src/web-server.js";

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
