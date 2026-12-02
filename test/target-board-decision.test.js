import assert from "node:assert/strict";
import test from "node:test";
import { describeBoardDecision } from "../web/long-farm.js";

const target = "Crate Toss";
const limited = { status: "limited", reason: "no_reachable_checkpoint", requestedTargetWinRate: 0.5,
  baseline: { wins: 0, trials: 96 }, forecast: { wins: 0, trials: 96 }, stages: [] };

test("the redraw recommendation requires a completed search with no sampled target wins", () => {
  const decide = (plan, farm) => describeBoardDecision({ ...limited, ...plan }, target, farm);
  assert.equal(decide({}).title, "Redraw for Crate Toss");
  assert.match(decide({ glossaryOpportunity: { name: "Fabulous Twig", wins: 16, trials: 16 } }).detail, /beat Fabulous Twig once/);
  for (const reason of ["search_budget", "reward_range", "target_confidence_limit", "target_hidden"]) {
    assert.equal(decide({ reason }).title, "Board decision still open");
  }
  for (const [plan, farm] of [[{ targetWinObserved: true }], [{ forecast: { wins: 1 } }], [{}, { currentWinRate: 0.01 }],
    [{}, { best: { afterWinRate: 0.02 } }]]) assert.match(decide(plan, farm).title, /first-win/);
  assert.match(decide({ beatenThisRun: true }).title, /already beaten/);
  assert.match(decide({ patchWarning: "Catalog differs." }).title, /Refresh Steam data/);
  assert.equal(decide({ status: "ready" }).title, "Fight Crate Toss now");
  assert.equal(decide({ status: "found" }).title, "Keep this board for Crate Toss");
  assert.match(decide({ status: "found", stages: [{ name: "First Draft" }] }).detail, /first helper is First Draft/);
});
