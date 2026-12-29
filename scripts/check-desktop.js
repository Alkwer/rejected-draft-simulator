// Runs the desktop window against a pretend Steam slot: node scripts/check-desktop.js [--app <packaged exe>]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";
import { SERVER_ENV } from "../desktop/simulator.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { createWebServer } from "../src/web-server.js";

const { values: { app: packaged } } = parseArgs({ options: { app: { type: "string" } } });
const desktop = fileURLToPath(new URL("../desktop", import.meta.url));
const executablePath = packaged ? path.resolve(packaged) : createRequire(path.join(desktop, "package.json"))("electron");
const dir = await mkdtemp(path.join(os.tmpdir(), "rd-desktop-"));
// Where the server looks for saves on Windows and Linux when it is started by the app.
const slots = path.join(dir, "Rejected Draft", "saves", "steam");
await mkdir(slots, { recursive: true });
const slot = attack => writeFile(path.join(slots, "slot-1.json"), JSON.stringify({ meta: { profile: "steam", slot: 1 }, state: { redrawCount: 5,
  availableSketches: ["little_stapler", "rorschach_bat"], playerStats: { maxHp: attack * 450, attack, attackSpeed: 800 } } }));
await slot(100);
await writeFile(path.join(slots, "last-slot.txt"), "1");

const launch = (profile, port) => _electron.launch({ executablePath, args: [...(packaged ? [] : [desktop]), `--user-data-dir=${path.join(dir, profile)}`],
  env: { ...process.env, PORT: String(port), APPDATA: dir, XDG_CONFIG_HOME: dir, SIMULATOR_UPDATE_CHECK: "off",
    ...(!packaged && { REJECTED_DRAFT_DATA_DIR: path.join(dir, profile, "data") }) } });

async function checkWindow() {
  const server = createWebServer({ dataPath: DEFAULT_DATA_PATH, updateDataOnImport: false, steamDir: dir, steamSaveDir: slots,
    fightLogDir: path.join(dir, "fights"), journalDir: path.join(dir, "journal"), fightJournalDir: path.join(dir, "fight-journal"),
    notificationsPath: path.join(dir, "notifications.json"), libraryDir: path.join(dir, "library"), slotFeedTiming: { pollMs: 100, gapMs: 0 } });
  let app;
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    app = await launch("profile", server.address().port);
    const page = await app.firstWindow();
    await page.locator("#title").getByText(/Rorschach Bat$/).waitFor();
    const state = () => app.evaluate(({ BrowserWindow }) => {
      const [window] = BrowserWindow.getAllWindows();
      return { visible: window.isVisible(), top: window.isAlwaysOnTop(), focused: window.isFocused(), bounds: window.getBounds() };
    });
    // The window stays above the game, leaves it the keyboard and is as tall as its contents.
    await page.waitForFunction(() => Math.abs(document.body.getBoundingClientRect().height - window.innerHeight) <= 1);
    const shown = await state();
    assert.deepEqual([shown.visible, shown.top, shown.focused], [true, true, false]);
    assert.ok(shown.bounds.height < 260, `height ${shown.bounds.height}`);
    if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "desktop.png") });
    // A build without a good fight has other contents, and the window follows them.
    await slot(0.1);
    await page.waitForFunction(() => document.querySelector("#title").dataset.tone !== "go");
    await page.waitForFunction(() => Math.abs(document.body.getBoundingClientRect().height - window.innerHeight) <= 1);
    if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "desktop-stop.png") });
    // A goal from the tray menu reaches the simulator and comes back with the next plan.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("goal", { goal: "target", targetId: "little_stapler" }));
    await page.locator("#goal").getByText("Goal: beat Little Stapler").waitFor();
    if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "desktop-goal.png") });
    // Closing hides the window and the app goes on.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal((await state()).visible, false);
    assert.equal(JSON.parse(await readFile(path.join(dir, "profile", "overlay.json"), "utf8")).introduced, true);
  } finally {
    await app?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

async function freePort() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

/** Without a running simulator, the app starts its own and stops it on quit. */
async function checkOwnServer() {
  await slot(100);
  const app = await launch("own", await freePort());
  let origin;
  try {
    const page = await app.firstWindow();
    await page.waitForURL(/\/overlay$/);
    origin = new URL(page.url()).origin;
    await page.locator("#title").getByText(/Rorschach Bat$/).waitFor();
    assert.match((await (await fetch(origin + "/api/health")).json()).runtime, /Node/);
    assert.ok(existsSync(path.join(dir, "own", "data", "steam-catalog.json")), "The app keeps its data in the profile.");
  } finally {
    await app.close();
  }
  await assert.rejects(fetch(origin + "/api/health"), "The simulator stopped with the app.");
}

try {
  // The server reads the game's archive as a file, also when Electron runs it.
  const archive = path.join(dir, "app.asar");
  await writeFile(archive, "archive");
  assert.equal(execFileSync(executablePath, ["-p", "fs.readFileSync(process.argv[1], 'utf8')", archive],
    { env: { ...process.env, ...SERVER_ENV }, encoding: "utf8" }).trim(), "archive");
  await checkWindow();
  await checkOwnServer();
  console.log(`PASS desktop window${packaged ? " (packaged)" : ""}`);
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
