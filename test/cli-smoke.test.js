import { execFile } from "node:child_process";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { promisify } from "node:util";

const run = promisify(execFile);
const projectRoot = path.resolve(import.meta.dirname, "..");
const fixtureSave = path.join(projectRoot, "fixtures", "synthetic-save.txt");
const quick = ["--trials", "3", "--max-seconds", "5", "--seed", "smoke"];
const target = ["--save", fixtureSave, "--target", "tp"];
const broken = /undefined|NaN|\[object Object\]/;

// Human-readable printers are only reached without --json, so every mode is run
// once in text form (and in Markdown where supported) to catch crashes and
// placeholders leaking into the report.
const textModes = [
  ["help", ["--help"], /--generate-preset/],
  ["simulation", [...target, ...quick], /^Target: Transcendent Paragon/m],
  ["target explanation", [...target, "--explain"], /^Target: Transcendent Paragon/m],
  ["build advice", [...target, "--build-advice", ...quick], /^Target: Transcendent Paragon/m],
  ["strategy plan", [...target, "--strategy-plan", ...quick], /^Target: Transcendent Paragon/m],
  ["redraw plan", [...target, "--plan-redraw", ...quick], /^Target: Transcendent Paragon/m],
  ["calibration", [...target, "--calibrate", ...quick], /^Calibration report/m],
  ["route", [...target, "--route", "vinchy", ...quick], /Transcendent Paragon/],
  ["route comparison", [...target, "--compare-routes", "empty:~farm:vinchy", ...quick], /Transcendent Paragon/],
  ["save inspection", ["--save", fixtureSave, "--inspect-save"], /^Save version: 52/m],
  ["remaining targets", ["--save", fixtureSave, "--remaining", ...quick], /^Remaining active sketches/m],
  ["current run", ["--save", fixtureSave, "--current-run", ...quick], /^Current run simulation/m],
  ["run recommendation", [...target, "--recommend", ...quick], /^Run recommendation/m],
  ["patch sanity", ["--patch-sanity"], /\S/],
  ["target list", ["--list-targets", "--rarity", "masterpiece"], /\S/],
];

const markdownModes = [
  ["combat report", [...quick], /^# Combat Report: Transcendent Paragon/],
  ["target explanation", ["--explain"], /^# Target explanation — Transcendent Paragon/],
  ["build advice", ["--build-advice", ...quick], /^# Build advice — Transcendent Paragon/],
  ["strategy plan", ["--strategy-plan", ...quick], /^# Strategy plan — Transcendent Paragon/],
  ["redraw plan", ["--plan-redraw", ...quick], /^# Redraw plan — Transcendent Paragon/],
  ["calibration", ["--calibrate", ...quick], /^# Calibration report/],
  ["route comparison", ["--compare-routes", "empty:~farm:vinchy", ...quick], /^# Route comparison · Transcendent Paragon/],
];

async function cli(args) {
  const { stdout } = await run(process.execPath, ["src/cli.js", ...args], { cwd: projectRoot, encoding: "utf8" });
  return stdout;
}

for (const [name, args, expected] of textModes) {
  test(`CLI text mode renders a complete ${name} report`, async () => {
    const stdout = await cli(args);
    assert.match(stdout, expected);
    assert.doesNotMatch(stdout, broken);
  });
}

for (const [name, args, expected] of markdownModes) {
  test(`CLI Markdown mode renders a complete ${name} report`, async () => {
    const stdout = await cli([...target, ...args, "--markdown"]);
    assert.match(stdout, expected);
    assert.doesNotMatch(stdout, broken);
  });
}
