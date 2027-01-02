import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { redrawQPresetsFixture, synthesisFixture } from "../fixtures/redraw-q-presets.js";
import { createAnalysisRunner } from "../src/analysis-worker.js";
import { writeTextFileAtomic } from "../src/atomic-file.js";
import { updateGameData } from "../src/game-data-update.js";
import { planRedrawQPresetsParallel } from "../src/q-presets-worker.js";
import { createObservationImporter } from "../src/research-library-import-worker.js";
import { createRunJournal } from "../src/run-journal.js";
import { runSimulationJob } from "../src/simulation-job-worker.js";
import { readRedrawSlot } from "../src/steam-auto-redraw.js";
import { createWebServer } from "../src/web-server.js";

const T0 = Date.UTC(2026, 0, 1);
const { state: fixtureState } = synthesisFixture();

function tempDir(t, prefix = "rd-audit-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function steamSave(overrides = {}) {
  return {
    meta: { profile: "steam", slot: 1, savedAt: T0 + 60_000, gameVersion: "0.9782" },
    state: {
      ...fixtureState,
      redrawCount: 10,
      lastRedrawTime: T0,
      activeTime: 60,
      offlineTime: 0,
      pendingQuintessence: "1e100",
      totalQuintessenceGained: "1e100",
      redrawVictories: 100,
      maxedSketchesThisRedraw: 0,
      timeSkipCharges: 0,
      ...overrides,
    },
  };
}

test("[P1] server.close stops background controllers immediately without waiting for close event", async () => {
  let stopCalls = 0;
  const autoRedraw = {
    get: () => ({ phase: "idle", message: "", supported: false }),
    start: async () => ({ phase: "idle", message: "", supported: false }),
    stop: () => {
      stopCalls += 1;
      return { phase: "stopped", message: "", supported: false };
    },
  };
  const server = createWebServer({ autoRedraw });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let closeEventFired = false;
  server.once("close", () => { closeEventFired = true; });

  const closePromise = new Promise(resolve => server.close(resolve));
  // stop() must have been invoked synchronously inside server.close(), before "close" fires.
  assert.equal(stopCalls, 1);
  assert.equal(closeEventFired, false);
  await closePromise;
  // Idempotent guard: "close" event does not double-stop.
  assert.equal(stopCalls, 1);
});

test("[P2] research-library-import-worker recovers queue when Worker constructor throws", async t => {
  const root = tempDir(t, "rd-import-");
  const importer = createObservationImporter(root);
  t.after(() => importer.close());

  // Non-cloneable payload makes new Worker() throw DataCloneError synchronously.
  await assert.rejects(
    () => importer({ bad: () => {} }),
    err => err?.name === "DataCloneError" || /could not be cloned/i.test(String(err)),
  );

  // Queue must not stay wedged: a subsequent call runs normally (even if it fails validation inside the worker).
  await assert.rejects(
    () => importer({}),
    err => err?.status === 400 || err instanceof Error,
  );
});

test("[P2] q-presets-worker catches onProgress exceptions and rejects cleanly", async () => {
  const { sketches: qSketches, state: qState } = redrawQPresetsFixture();
  const boom = new Error("progress callback failed");
  await assert.rejects(
    () => planRedrawQPresetsParallel({
      sketches: qSketches,
      state: qState,
      baseStats: qState.playerStats,
      presets: [
        { name: "p1", loadout: {} },
        { name: "p2", loadout: {} },
      ],
      candidates: [
        { name: "a", minimums: { rough: 2, framed: 1 } },
        { name: "b", minimums: { rough: 3, framed: 1 } },
      ],
      boards: 1,
      trials: 1,
      maxSeconds: 5,
      waitSeconds: 0,
      workers: 2,
      onProgress: () => { throw boom; },
    }),
    err => err === boom,
  );
});

test("[P2] run-journal tolerates malformed labels.json/current.json and cleans orphan .tmp files on start", t => {
  const root = tempDir(t, "rd-journal-corrupt-");
  fs.writeFileSync(path.join(root, "labels.json"), "[]");
  fs.writeFileSync(path.join(root, "current.json"), JSON.stringify({ first: null, last: "bad" }));
  const orphanTmp = path.join(root, "current.json.12345.orphan.tmp");
  fs.writeFileSync(orphanTmp, "partial");

  const journal = createRunJournal({
    root,
    readSave: () => null,
    changed: () => false,
  });
  t.after(() => journal.stop());

  // Malformed labels.json and current.json should not throw TypeError.
  const overview = journal.overview();
  assert.deepEqual(overview.runs, []);
  assert.equal(journal.timingContext(steamSave())?.boardForecast, null);

  // observe() should overwrite bad current.json cleanly.
  assert.equal(journal.observe(steamSave()), null);

  // setLabel() should recover from array labels.json and write an object.
  journal.setLabel("abc123", "My setup");
  const savedLabels = JSON.parse(fs.readFileSync(path.join(root, "labels.json"), "utf8"));
  assert.deepEqual(savedLabels, { abc123: "My setup" });

  // start() cleans orphan *.tmp files without removing real journal files.
  journal.start();
  assert.equal(fs.existsSync(orphanTmp), false);
  assert.equal(fs.existsSync(path.join(root, "labels.json")), true);
  assert.equal(fs.existsSync(path.join(root, "current.json")), true);
});

test("[P2] writeTextFileAtomic does not mask original rename error when rmSync fails", t => {
  const dir = tempDir(t, "rd-atomic-");
  const target = path.join(dir, "state.json");
  const originalError = Object.assign(new Error("rename failed"), { code: "EIO" });
  const cleanupError = Object.assign(new Error("file locked"), { code: "EBUSY" });

  assert.throws(
    () => writeTextFileAtomic(target, "{\"ok\":true}", {
      renameSync: () => { throw originalError; },
      rmSync: () => { throw cleanupError; },
    }),
    err => err === originalError,
  );
});

test("[P2] POST /api/q-presets rejects oversized candidates text and >32 candidate settings with HTTP 400", async t => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const saveText = JSON.stringify(steamSave());

  const tooLong = await fetch(`${baseUrl}/api/q-presets`, {
    method: "POST",
    body: JSON.stringify({ saveText, candidates: "0/0/0/0\n".repeat(600) }),
  });
  assert.equal(tooLong.status, 400);
  assert.match((await tooLong.json()).error, /4,096/);

  const tooMany = await fetch(`${baseUrl}/api/q-presets`, {
    method: "POST",
    body: JSON.stringify({ saveText, candidates: Array.from({ length: 33 }, (_, i) => `${i}/0/0/0`).join("|") }),
  });
  assert.equal(tooMany.status, 400);
  assert.match((await tooMany.json()).error, /32/);
});

test("[P3] analysis-worker catches onPrimary callback exceptions and rejects the request", async t => {
  const runner = createAnalysisRunner();
  t.after(() => runner.close());
  const saveText = fs.readFileSync(new URL("../fixtures/synthetic-save.txt", import.meta.url), "utf8");
  const { decodeSaveText } = await import("../src/save.js");
  const save = decodeSaveText(saveText);
  const legacyDataPath = path.resolve("data", "artistLinks.js");
  const boom = new Error("onPrimary failed");

  await assert.rejects(
    () => runner.run(
      legacyDataPath,
      { save, targetId: "duct_taped_banana", trials: 1, maxSeconds: 5, seed: "test-primary-err" },
      false,
      () => { throw boom; },
    ),
    err => err === boom,
  );
});

test("[P3] POST /api/batch-loadouts validates config before heavyJobs.run and returns 400 only for input errors", async t => {
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const saveText = JSON.stringify(steamSave());

  const badConfig = await fetch(`${baseUrl}/api/batch-loadouts`, {
    method: "POST",
    body: JSON.stringify({ saveText, targetId: "duct_taped_banana", config: { unknownKey: 1 } }),
  });
  assert.equal(badConfig.status, 400);
  assert.match((await badConfig.json()).error, /loadouts/i);
});

test("[P3] runSimulationJob returns a rejected Promise on pre-aborted signal instead of throwing synchronously", async () => {
  const reason = new Error("already aborted");
  const signal = AbortSignal.abort(reason);
  let promise;
  assert.doesNotThrow(() => {
    promise = runSimulationJob("judge-fights", {}, { signal });
  });
  assert.ok(promise instanceof Promise);
  await assert.rejects(() => promise, err => err === reason);
});

test("[P3] readRedrawSlot returns 409 status for missing or incomplete Steam slot", t => {
  const dir = tempDir(t, "rd-slot-");
  assert.throws(
    () => readRedrawSlot(dir),
    err => err?.status === 409,
  );

  fs.writeFileSync(path.join(dir, "last-slot.txt"), "9");
  assert.throws(
    () => readRedrawSlot(dir),
    err => err?.status === 409,
  );

  fs.writeFileSync(path.join(dir, "last-slot.txt"), "1");
  fs.writeFileSync(path.join(dir, "slot-1.json"), JSON.stringify({ meta: { profile: "steam", slot: 1 }, state: {} }));
  assert.throws(
    () => readRedrawSlot(dir),
    err => err?.status === 409,
  );
});

test("[P3] updateGameData streams response.body and aborts before buffering past MAX_WEB_ASSET_BYTES", async t => {
  const dir = tempDir(t, "rd-web-update-");
  const dataPath = path.join(dir, "artistLinks.js");
  let chunksPulled = 0;
  let canceled = false;

  const stream = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      // 4 MiB per chunk: 5th chunk pushes total to 20 MiB (> 16 MiB limit).
      controller.enqueue(new Uint8Array(4 * 1024 * 1024));
    },
    cancel() {
      canceled = true;
    },
  });

  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: stream,
    text: async () => { throw new Error("should not call response.text() when body stream is available"); },
  });

  await assert.rejects(
    () => updateGameData({
      gameUrl: "https://example.test/game/",
      dataPath,
      fetchImpl,
      offlineFallback: false,
    }),
    /size limit/i,
  );
  assert.equal(canceled, true);
  assert.ok(chunksPulled <= 6, `Expected stream to cancel early, pulled ${chunksPulled} chunks`);
});
