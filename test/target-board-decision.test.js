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

const noWins = { kind: "best_setup", wins: 0, trials: 4096, winRate: 0, winRateLower95: 0, stages: [] };
const verification = { status: "checked", samples: [noWins], targetWinObserved: false,
  firstWin: { status: "ok", sessions: 512, bestId: null, rows: [] } };
const verified = (check, changes, shortFarm) => describeBoardDecision({ ...limited,
  reason: "search_budget", verification: { ...verification, ...check }, ...changes }, target, shortFarm);

test("the extended check supports a redraw only with completed zero-win evidence", () => {
  assert.equal(verified({}).title, "Redraw for Crate Toss");
  assert.match(verified({}).detail, /0\/4096/);
  assert.match(verified({ status: "incomplete", reason: "search_budget" }).detail, /extended search also reached/);
  for (const reason of ["payout_budget", "shop_data_missing", "reward_range"]) {
    assert.equal(verified({ firstWin: { ...verification.firstWin, rows: [{ id: "farm", reason }] } }).title, "Farm check incomplete");
  }
  assert.equal(verified({ firstWin: { status: "unavailable" } }).title, "Farm check incomplete");
  for (const [check, changes, shortFarm] of [
    [{ targetWinObserved: true }], [{}, { forecast: { wins: 1 } }], [{}, {}, { currentWinRate: .01 }],
    [{ firstWin: { ...verification.firstWin, rows: [{ id: "farm", fightSamples: [{ kind: "target", wins: 1 }] }] } }],
  ]) assert.match(verified(check, changes, shortFarm).title, /rare win/);
  assert.match(verified({}, { patchWarning: "Catalog differs." }).title, /Refresh Steam/);
  assert.match(verified({}, { beatenThisRun: true }).title, /already beaten/);
});

test("the extended check gives the first farm step or a shorter first-win route", () => {
  const farm = { ...noWins, wins: 3072, winRate: .75, winRateLower95: .73, stages: [{ name: "Blunt Pencil", to: 150 }] };
  const route = verified({ samples: [noWins, farm] });
  assert.equal(route.title, "Farm Blunt Pencil for Crate Toss");
  assert.match(route.detail, /150 credited victories.*3072\/4096/);
  const assisted = { ...farm, stages: [{ ...farm.stages[0], opening: { meditation: { name: "Wally" } } }] };
  assert.match(verified({ samples: [assisted] }).detail, /Hit gold on Wally, then take Blunt Pencil to 150/);
  assert.match(verified({ samples: [{ ...farm, purchaseSteps: [{ afterStage: 0 }] }] }).detail, /^Buy the starting upgrades/);
  for (const [id, title] of [["direct", "Try Crate Toss now"], ["shop", "Buy upgrades, then fight"],
    ["farm", "Win once against Wally, then fight"]]) {
    const helperId = id === "farm" ? "wolly" : undefined;
    const firstWin = { status: "ok", sessions: 512, bestId: id, bestHelperId: helperId,
      rows: [{ id, helperId, helperName: "Wally", wins: 384, chance: .75 }] };
    const choice = verified({ samples: [farm], firstWin });
    assert.equal(choice.title, title);
    assert.match(choice.detail, /within an hour in 384\/512 simulated sessions/);
    const rare = { ...firstWin, rows: [{ ...firstWin.rows[0], wins: 1, chance: 1 / 512 }] };
    assert.equal(verified({ samples: [farm], firstWin: rare }).title, route.title);
  }
});
