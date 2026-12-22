import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { runBenchmark } from "../src/benchmark.js";
import { ESLint } from "eslint";

test("benchmark reports simulations per second", () => {
  const result = runBenchmark({ trials: 5, seed: "benchmark-test" });

  assert.equal(result.trials, 5);
  assert.ok(result.elapsedMs > 0);
  assert.ok(result.simulationsPerSecond > 0);
  assert.ok(result.winRate >= 0 && result.winRate <= 1);
  assert.equal(result.scenario, "status");
  assert.equal(result.seed, "benchmark-test");
});

test("benchmark scenarios exercise direct victories and regeneration timeouts", () => {
  const direct = runBenchmark({ scenario: "direct", trials: 3 });
  assert.equal(direct.winRate, 1);
  assert.ok(direct.medianSeconds < direct.maxSeconds);
  const wall = runBenchmark({ scenario: "regen-wall", trials: 3, maxSeconds: 80 });
  assert.deepEqual(wall.timeoutDiagnoses, { regen_wall: 3 });
  assert.equal(wall.medianCensored, true);
  assert.equal(wall.medianSeconds, 80);
});

test("benchmark CLI rejects invalid settings before reporting throughput", () => {
  const file = fileURLToPath(new URL("../src/benchmark.js", import.meta.url));
  for (const args of [["--trials"], ["--trials", "1.5"], ["--trials", "0"], ["--max-seconds", "typo"],
    ["--max-seconds", "0"], ["--scenario", "unknown"]]) {
    const result = spawnSync(process.execPath, [file, "--json", ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(args[0]));
    assert.equal(result.stdout, "");
  }
});

test("update-data prints its options without touching the catalog", () => {
  const file = fileURLToPath(new URL("../src/update-data.js", import.meta.url));
  const result = spawnSync(process.execPath, [file, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  for (const option of ["check", "fail-if-stale", "no-offline", "json", "history", "game-url", "steam-dir", "data", "diff", "mechanics-diff"])
    assert.match(result.stdout, new RegExp(`--${option}\\b`));
});

test("lint reports syntax errors in every linted tree", async () => {
  const eslint = new ESLint();
  for (const filePath of ["src/sample.js", "test/sample.test.js", "web/sample.js", "companion/sample.user.js",
    "scripts/sample.js", "scripts/native-measurement/sample.mjs", "fixtures/sample.js"]) {
    const [result] = await eslint.lintText("const = 1;", { filePath });
    assert.equal(result.fatalErrorCount, 1, filePath);
    assert.match(result.messages[0].message, /^Parsing error/, filePath);
  }
});

test("lint applies the recommended rules and Node globals to .mjs scripts", async () => {
  const eslint = new ESLint();
  const [script] = await eslint.lintText("console.log(process.env.HOME);\n", { filePath: "scripts/sample.mjs" });
  assert.deepEqual(script.messages, []);
  const [empty] = await eslint.lintText("try { JSON.parse(\"\"); } catch {}\n", { filePath: "src/sample.js" });
  assert.deepEqual(empty.messages.map(({ ruleId }) => ruleId), ["no-empty"]);
});

test("lint reports undeclared identifiers in server and browser code", async () => {
  const eslint = new ESLint();
  for (const [filePath, global] of [["src/sample.js", "process"], ["web/sample.js", "document"]]) {
    const [result] = await eslint.lintText(`console.log(${global}, missingVariable)`, { filePath });
    assert.deepEqual(result.messages.map(({ ruleId, message }) => [ruleId, message]),
      [["no-undef", "'missingVariable' is not defined."]]);
  }
});
