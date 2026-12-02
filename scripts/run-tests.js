import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const dir = new URL("../test/", import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith(".test.js")).sort()
  .map(name => fileURLToPath(new URL(name, dir)));
if (!files.length) throw new Error("No repository test suites found.");
const sandbox = mkdtempSync(path.join(os.tmpdir(), "rd-test-catalog-"));
try {
  const catalog = path.join(sandbox, "steam-catalog.json");
  copyFileSync(new URL("../data/steam-catalog.json", import.meta.url), catalog);
  const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...files], {
    stdio: "inherit", env: { ...process.env, REJECTED_DRAFT_CATALOG_CACHE: catalog },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
