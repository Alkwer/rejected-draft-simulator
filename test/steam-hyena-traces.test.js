import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../scripts/check-hyena-hulk-traces.js", import.meta.url));

test("the stored Steam event streams reproduce the seed-3 historical signatures and crossover", () => {
  execFileSync(process.execPath, [checker], { stdio: "pipe" });
});

test("the evidence reader exports the complete short fight in native event order", () => {
  const output = execFileSync(process.execPath, [checker, "--events", "early-medal/early", "26933131"], { encoding: "utf8" });
  const events = output.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.length, 1043);
  assert.equal(events[29].sub, "Inspiration");
  assert.deepEqual(events.slice(-2).map(event => event.sub), ["Bleed Recoil", "EncounterEnd"]);
});
