import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const dir = new URL("../test/", import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith(".test.js")).sort()
  .map(name => fileURLToPath(new URL(name, dir)));
if (!files.length) throw new Error("No repository test suites found.");
const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...files], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
