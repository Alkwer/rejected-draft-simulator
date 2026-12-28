import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeSteamArchive } from "../fixtures/steam-archive.js";
import { createSketchArt } from "../src/sketch-art.js";
import { createWebServer } from "../src/web-server.js";

const folder = "dist/assets/sketches/";

function install(t, members) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-art-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (members) writeSteamArchive(dir, members);
  return dir;
}

test("sketch art matches catalog IDs to the first drawing in the Steam archive", (t) => {
  const dir = install(t, {
    [`${folder}smudge_0.jpg`]: "first smudge",
    [`${folder}smudge_1.jpg`]: "second smudge",
    [`${folder}stickman_0.jpg`]: "stick man",
    [`${folder}chunky_norris.jpg`]: "norris",
    [`${folder}notes.txt`]: "ignored",
  });
  const art = createSketchArt({ steamDir: dir });
  assert.deepEqual(art.available(["smudge", "stick man", "chunk_norris", "rex", "notes"]), ["smudge", "stick man", "chunk_norris"]);
  assert.equal(art.read("smudge").toString(), "first smudge");
  assert.equal(art.read("stick man").toString(), "stick man");
  assert.equal(art.read("rex"), null);
  assert.equal(art.read("../../package.json"), null);
});

test("sketch art follows a game update and survives a missing install", (t) => {
  const dir = install(t, { [`${folder}smudge_0.jpg`]: "old" });
  const art = createSketchArt({ steamDir: dir });
  assert.equal(art.read("smudge").toString(), "old");
  writeSteamArchive(dir, { [`${folder}smudge_0.jpg`]: "updated drawing", [`${folder}rex.jpg`]: "rex" });
  assert.deepEqual(art.available(["smudge", "rex"]), ["smudge", "rex"]);
  assert.equal(art.read("smudge").toString(), "updated drawing");
  fs.writeFileSync(path.join(dir, "resources", "app.asar"), "damaged");
  assert.deepEqual(art.available(["smudge"]), []);
  fs.rmSync(path.join(dir, "resources"), { recursive: true });
  assert.deepEqual(art.available(["smudge"]), []);
  assert.equal(createSketchArt({ findInstall: () => null }).read("smudge"), null);
});

test("the server lists and serves drawings only from the player's install", async (t) => {
  const dir = install(t, { [`${folder}smudge_0.jpg`]: "drawing" });
  const start = async (steamDir) => {
    const server = createWebServer({ steamDir });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}/api/sketch-art`;
  };
  const url = await start(dir);
  assert.deepEqual(await (await fetch(url)).json(), { ok: true, ids: ["smudge"] });
  const image = await fetch(`${url}/smudge`);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.equal(await image.text(), "drawing");
  assert.equal((await fetch(`${url}/rex`)).status, 404);
  assert.equal((await fetch(`${url}/%E0`)).status, 400);
  assert.equal((await fetch(url, { headers: { origin: "https://example.com" } })).status, 403);

  const empty = await start(install(t));
  assert.deepEqual(await (await fetch(empty)).json(), { ok: true, ids: [] });
  assert.equal((await fetch(`${empty}/smudge`)).status, 404);
});
