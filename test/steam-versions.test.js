import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createReleaseCheck, isNewerRelease } from "../src/app-update.js";
import { checkInstalledProduction } from "../src/game-check.js";
import { ANALYSIS_MODEL_VERSION } from "../src/model-version.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { isVerifiedSteamVersion, readVerifiedGame, recordVerifiedGame, trustSteamVersion } from "../src/steam-versions.js";
import { createWebServer } from "../src/web-server.js";
import { gameCheckMessage } from "../web/game-build.js";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-versions-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a checked game version counts only for the model that checked it", t => {
  const file = path.join(tempDir(t), "nested", "verified.json");
  assert.equal(readVerifiedGame(file), null);
  recordVerifiedGame({ gameVersion: "v0.9783", scenarios: 169 }, file);
  assert.equal(readVerifiedGame(file), "0.9783");
  fs.writeFileSync(file, JSON.stringify({ gameVersion: "v0.9783", modelVersion: `${ANALYSIS_MODEL_VERSION}-older` }));
  assert.equal(readVerifiedGame(file), null);
  fs.writeFileSync(file, "{");
  assert.equal(readVerifiedGame(file), null);
});

test("bundled versions are verified, unknown ones only once trusted", () => {
  assert.equal(isVerifiedSteamVersion("v0.9782"), true);
  assert.equal(isVerifiedSteamVersion("0.978.0"), true);
  assert.equal(isVerifiedSteamVersion("v0.7777"), false);
  assert.equal(isVerifiedSteamVersion(undefined), false);
  trustSteamVersion("v0.7777");
  assert.equal(isVerifiedSteamVersion("0.7777"), true);
});

test("the production check maps the script's exit code and reports its error", async t => {
  const dir = tempDir(t);
  const run = async body => {
    const script = path.join(dir, `script-${Math.random()}.mjs`);
    fs.writeFileSync(script, body);
    return checkInstalledProduction({ dataPath: "d", save: "s", script });
  };
  assert.equal(await run("process.exit(0)"), true);
  assert.equal(await run("process.exit(2)"), false);
  await assert.rejects(run("throw Error('Rejected Draft was not found. Pass --steam-dir.')"), /^Error: Rejected Draft was not found/);
  await assert.rejects(run("process.exit(1)"), /could not run the game's code/);
});

test("the dashboard is told when Q forecasts are off, and one check serves every click", async t => {
  const dir = tempDir(t), dataPath = path.join(dir, "catalog.json");
  const catalog = JSON.parse(fs.readFileSync(DEFAULT_DATA_PATH, "utf8"));
  const setVersion = gameVersion => fs.writeFileSync(dataPath, JSON.stringify({ ...catalog, metadata: { ...catalog.metadata, gameVersion } }));
  setVersion("v0.6666");
  let checks = 0, finish;
  const server = createWebServer({ dataPath, steamDir: dir, steamSaveDir: dir,
    checkProductionImpl: () => { checks++; return new Promise(resolve => { finish = resolve; }); },
    releaseCheck: async () => ({ version: "9.0.0", url: "https://example.com" }) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/`;
  const build = await (await fetch(`${url}game-build`)).json();
  assert.equal(build.forecastsQ, false);
  assert.match(gameCheckMessage({ ...build, stale: false }), /forecasts are off: v0\.6666/);
  assert.equal(gameCheckMessage({ ...build, stale: true }), "");
  assert.equal(gameCheckMessage({ ...build, stale: false, forecastsQ: true }), "");

  assert.equal((await fetch(`${url}game-check`, { method: "POST" })).status, 404);
  fs.writeFileSync(path.join(dir, "slot-1.json"), JSON.stringify({ state: { playerStats: { maxHp: 1, attack: 1, attackSpeed: 1 } } }));
  assert.equal((await fetch(`${url}game-check`, { method: "POST", headers: { origin: "https://example.com" } })).status, 403);
  const clicks = [1, 2].map(() => fetch(`${url}game-check`, { method: "POST" }).then(response => response.json()));
  while (!finish) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 100));
  finish(false);
  assert.deepEqual(await Promise.all(clicks), [{ ok: true, matches: false }, { ok: true, matches: false }]);
  assert.equal(checks, 1);
  assert.equal((await (await fetch(`${url}app-update`)).json()).release.version, "9.0.0");
});

test("newer releases are recognized by number, and a release follows its pre-release", () => {
  assert.equal(isNewerRelease("0.10.0", "0.9.9"), true);
  assert.equal(isNewerRelease("0.1.0", "0.1.0"), false);
  assert.equal(isNewerRelease("0.1.0", "0.2.0"), false);
  assert.equal(isNewerRelease("0.2.0", "0.2.0-beta.1"), true);
  assert.equal(isNewerRelease("nightly", "0.1.0"), false);
});

test("the release check asks GitHub once a day and stays quiet when offline", async () => {
  let at = 0, calls = 0, reply = () => Response.json({ tag_name: "v0.2.0", html_url: "https://evil.example" });
  const check = createReleaseCheck({ current: "0.1.0", now: () => at, fetchImpl: async () => { calls++; return reply(); } });
  const expected = { version: "0.2.0", url: "https://github.com/Alkwer/rejected-draft-simulator/releases/tag/v0.2.0" };
  assert.deepEqual(await Promise.all([check(), check()]), [expected, expected]);
  assert.equal(calls, 1);
  at = 23 * 3600_000;
  await check();
  assert.equal(calls, 1);
  at = 25 * 3600_000;
  reply = () => { throw new Error("offline"); };
  assert.deepEqual(await check(), expected);
  await check();
  assert.equal(calls, 2);
  const offline = createReleaseCheck({ current: "0.1.0", fetchImpl: async () => new Response("", { status: 403 }) });
  assert.equal(await offline(), null);
});
