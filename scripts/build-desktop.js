// Builds the Windows installer of the desktop app: node scripts/build-desktop.js [--dir] [--output <folder>] [--app-version <version>]
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const desktop = path.join(root, "desktop");
const { values } = parseArgs({ options: { dir: { type: "boolean" }, output: { type: "string" }, "app-version": { type: "string" } } });
const version = values["app-version"] ?? JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const output = path.resolve(values.output ?? path.join(root, ".local", "packages", "desktop"));
const { build, Platform } = createRequire(path.join(desktop, "package.json"))("electron-builder");
const files = await build({
  projectDir: desktop, publish: "never",
  targets: Platform.WINDOWS.createTarget(values.dir ? "dir" : "nsis"),
  config: { extraMetadata: { version }, directories: { output } },
});
console.log(files.join("\n") || path.join(output, "win-unpacked"));
