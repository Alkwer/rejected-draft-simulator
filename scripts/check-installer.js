// Installs the app, lets it update itself and removes it again. For CI, because it changes the installed programs:
// node scripts/check-installer.js --old <folder of an older build> --new <folder of a newer build>
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";

const PRODUCT = "Rejected Draft Simulator";
if (process.platform !== "win32" || !process.env.CI) throw new Error("This check installs and removes the app, so it runs only on Windows CI.");
const { values } = parseArgs({ options: { old: { type: "string" }, new: { type: "string" } } });
const setup = folder => path.join(folder, fs.readdirSync(folder).find(name => /-Setup-.+\.exe$/.test(name)));
const programs = path.join(process.env.LOCALAPPDATA, "Programs");
const installed = () => (fs.existsSync(programs) ? fs.readdirSync(programs) : []).map(name => path.join(programs, name, `${PRODUCT}.exe`)).find(file => fs.existsSync(file));
const versionOf = file => execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Item -LiteralPath $env:RD_FILE).VersionInfo.ProductVersion"],
  { env: { ...process.env, RD_FILE: file }, encoding: "utf8" }).trim();

async function until(what, probe, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // Files are missing or locked while the installer replaces them.
    try { const value = await probe(); if (value) return value; } catch { /* Try again. */ }
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

assert.equal(installed(), undefined, "The app is already installed.");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "rd-installer-"));
const requested = [];
const feed = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(new URL(req.url, "http://feed").pathname));
  requested.push(name);
  const file = path.join(values.new, name);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-length": fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => feed.listen(0, "127.0.0.1", resolve));
let app;
try {
  assert.equal(spawnSync(setup(values.old), ["/S"]).status, 0);
  const exe = await until("installation", installed);
  const [oldVersion, newVersion] = [versionOf(exe), /-Setup-(.+)\.exe$/.exec(setup(values.new))[1]];
  // Windows keeps only the numbers of a prerelease version.
  const isNew = version => version.startsWith(newVersion.split("-")[0]);
  assert.ok(!isNew(oldVersion), `both builds are ${newVersion}`);
  const updateConfig = path.join(path.dirname(exe), "resources", "app-update.yml");
  assert.match(fs.readFileSync(updateConfig, "utf8"), /provider: github/);
  const cacheName = /updaterCacheDirName: (.+)/.exec(fs.readFileSync(updateConfig, "utf8"))[1].trim();
  // This copy asks the local feed in place of GitHub. A prerelease describes itself in a file named after its channel.
  const channel = path.basename(fs.readdirSync(values.new).find(name => name.endsWith(".yml") && name !== "builder-debug.yml"), ".yml");
  fs.writeFileSync(updateConfig, `provider: generic\nurl: http://127.0.0.1:${feed.address().port}\nchannel: ${channel}\nupdaterCacheDirName: ${cacheName}\n`);
  app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${profile}`], env: { ...process.env, APPDATA: profile, PORT: "5399" } });
  const catalog = path.join(profile, "data", "steam-catalog.json");
  await until("own simulator", () => fs.existsSync(catalog));
  const pending = path.join(process.env.LOCALAPPDATA, cacheName, "pending", "update-info.json");
  await until("download", () => fs.existsSync(pending));
  // The update installs itself after a normal quit.
  await app.close();
  app = undefined;
  await until("update", () => isNew(versionOf(installed())));
  assert.ok(requested.includes(path.basename(setup(values.new))));
  assert.ok(fs.existsSync(catalog), "The data survives an update.");
  // The installer can still hold files for a moment.
  await until("updated app", () => spawnSync(process.execPath, [fileURLToPath(new URL("check-desktop.js", import.meta.url)), "--app", installed()],
    { stdio: "inherit" }).status === 0);
  const uninstaller = path.join(path.dirname(exe), `Uninstall ${PRODUCT}.exe`);
  assert.equal(spawnSync(uninstaller, ["/S"]).status, 0);
  await until("removal", () => !installed());
  console.log(`PASS installer: ${oldVersion} updated itself to ${newVersion} and was removed`);
} finally {
  await app?.close().catch(() => {});
  feed.closeAllConnections();
  await new Promise(resolve => feed.close(resolve));
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
