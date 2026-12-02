import { app, session } from "electron";
import path from "node:path";
import fs from "node:fs";

const profile = process.env.RD_TEST_PROFILE;
if (!path.isAbsolute(profile ?? "") || path.basename(profile) !== "rejected-draft-test-profile") throw Error("Isolated profile required.");
process.env.STEAM_APP_ID = "0";
process.env.STEAM_DEMO_APP_ID = "0";
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
app.commandLine.appendSwitch("remote-debugging-port", process.env.RD_TEST_PORT);
app.once("ready", () => session.defaultSession.webRequest.onBeforeRequest((request, done) =>
  done({ cancel: !/^(?:file|devtools|data|blob):/.test(request.url) })));
app.on("browser-window-created", (_, win) => win.on("show", () => win.hide()));
fs.writeFileSync(path.join(profile, "isolation.json"), JSON.stringify({ profile: app.getPath("userData") }));
try { await import("../game.asar/dist-electron/main.js"); }
catch (error) { fs.writeFileSync(path.join(profile, "boot-error"), String(error.stack)); app.exit(1); }
