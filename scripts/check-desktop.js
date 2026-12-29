// Runs the desktop window against a pretend Steam slot: node scripts/check-desktop.js
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import { SERVER_ENV } from "../desktop/simulator.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { createWebServer } from "../src/web-server.js";

const desktop = fileURLToPath(new URL("../desktop", import.meta.url));
const electron = createRequire(path.join(desktop, "package.json"))("electron");
const dir = await mkdtemp(path.join(os.tmpdir(), "rd-desktop-"));
const slot = attack => writeFile(path.join(dir, "slot-1.json"), JSON.stringify({ meta: { profile: "steam", slot: 1 }, state: { redrawCount: 5,
  availableSketches: ["little_stapler", "rorschach_bat"], playerStats: { maxHp: attack * 450, attack, attackSpeed: 800 } } }));
await slot(100);
await writeFile(path.join(dir, "last-slot.txt"), "1");
const server = createWebServer({ dataPath: DEFAULT_DATA_PATH, updateDataOnImport: false, steamDir: dir, steamSaveDir: dir,
  fightLogDir: path.join(dir, "fights"), journalDir: path.join(dir, "journal"), fightJournalDir: path.join(dir, "fight-journal"),
  notificationsPath: path.join(dir, "notifications.json"), libraryDir: path.join(dir, "library"), slotFeedTiming: { pollMs: 100, gapMs: 0 } });
// The server reads the game's archive as a file, also when Electron runs it.
const archive = path.join(dir, "app.asar");
await writeFile(archive, "archive");
assert.equal(execFileSync(electron, ["-p", "fs.readFileSync(process.argv[1], 'utf8')", archive], { env: { ...process.env, ...SERVER_ENV }, encoding: "utf8" }).trim(), "archive");
let app;
try {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  app = await _electron.launch({ executablePath: electron,
    args: [desktop, `--user-data-dir=${path.join(dir, "profile")}`], env: { ...process.env, PORT: String(server.address().port) } });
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
  // Closing hides the window and the app goes on.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  assert.equal((await state()).visible, false);
  const settings = JSON.parse(await readFile(path.join(dir, "profile", "overlay.json"), "utf8"));
  assert.equal(settings.introduced, true);
  await app.close();
  app = null;
  console.log("PASS desktop window");
} finally {
  await app?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
