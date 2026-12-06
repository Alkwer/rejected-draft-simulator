import assert from "node:assert/strict";
import test from "node:test";
import { describeBoardDecision, renderLongFarmRoute } from "../web/long-farm.js";
import { renderFarmVerification } from "../web/farm-verification.js";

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

test("the extended check surfaces assumed tools, time skips, and extended fight horizons", () => {
  const sample = {
    kind: "best_setup",
    wins: 461,
    trials: 4096,
    winRate: 461 / 4096,
    winRateLower95: 0.1,
    maxSeconds: 1800,
    horizonExtended: true,
    waitSeconds: 11520,
    timeSkipsUsed: 4,
    timeSkipSeconds: 7920,
    boosterIds: ["wolly"],
    erasedIds: ["wolly"],
    meditation: { id: "awakened_paragon", name: "Awakened Paragon", stats: ["armor", "regen"] },
    stages: [
      { id: "tockies", name: "Tockies", from: 0, to: 200, wins: 200 },
      { id: "awakened_paragon", name: "Awakened Paragon", from: 0, to: 200, wins: 200 },
    ],
    purchaseSteps: [
      { afterStage: 1, waited: 3600, purchases: [{ id: "upgrade_hp_graphite", from: 0, to: 10 }] },
      { afterStage: 2, waited: 7920, purchases: [{ id: "upgrade_armor_charcoal", from: 0, to: 12 }] },
    ],
  };
  const check = {
    status: "checked",
    samples: [sample],
    targetWinObserved: true,
    assumedTools: {
      unlocked: [{ id: "PRE_BATTLE_MEDITATION", name: "Pre-Battle Meditation" }],
      boosted: [{ id: "wolly", name: "Wally" }],
      erased: [{ id: "wolly", name: "Wally" }],
    },
  };
  const decision = verified(check, { requestedTargetWinRate: 0.5 });
  assert.equal(decision.title, "Farm Tockies for Crate Toss");
  assert.match(decision.detail, /using 4 time skips with a 30 min fight limit/);

  const makeNode = (tag) => {
    const node = {
      tag,
      textContent: "",
      children: [],
      get childElementCount() { return this.children.length; },
      append(...items) { this.children.push(...items); },
      appendChild(item) { this.children.push(item); return item; },
    };
    return node;
  };
  const prevDocument = globalThis.document;
  globalThis.document = { createElement: makeNode };
  try {
    const output = makeNode("div");
    renderFarmVerification(output, check);
    const lines = [];
    const walk = (node) => {
      if (node.textContent) lines.push(node.textContent);
      for (const child of node.children) walk(child);
    };
    walk(output);
    assert.ok(lines.some(line => /30 min limit/.test(line)));
    assert.ok(lines.some(line => /Unlock during run: Pre-Battle Meditation/.test(line)));
    assert.ok(lines.some(line => /Apply Precise Eraser to Wally/.test(line)));
    assert.ok(lines.some(line => /Apply Reward Booster to Wally/.test(line)));
    assert.ok(lines.some(line => /Allow 60 min for generators\./.test(line)));
    assert.ok(lines.some(line => /4 time skips \(132 min\)/.test(line)));
    const medIndex = lines.findIndex(line => /Hit gold on Awakened Paragon for armor, regen before capping Awakened Paragon/.test(line));
    const capIndex = lines.findIndex(line => /Awakened Paragon · 0 → 200/.test(line));
    assert.ok(medIndex >= 0 && capIndex > medIndex);
    assert.ok(lines.some(line => /extended 30 min limit/.test(line)));

    const waitedZeroOutput = makeNode("div");
    const waitedZeroSample = {
      kind: "best_setup",
      wins: 4096,
      trials: 4096,
      winRate: 1,
      winRateLower95: 0.99,
      waitSeconds: 3600,
      stages: [{ id: "heavy", name: "Heavy Helper", from: 0, to: 2, wins: 2 }],
      purchaseSteps: [{ afterStage: 0, waited: 3600, purchases: [{ id: "attack", from: 0, to: 1 }] }],
    };
    const waitedZeroDecision = verified({ status: "checked", samples: [waitedZeroSample], targetWinObserved: true });
    assert.match(waitedZeroDecision.detail, /^Wait for generators and buy the starting upgrades/);
    renderFarmVerification(waitedZeroOutput, { status: "checked", samples: [waitedZeroSample], targetWinObserved: true });
    const zLines = [];
    const walkZero = (node) => {
      if (node.textContent) zLines.push(node.textContent);
      for (const child of node.children) walkZero(child);
    };
    walkZero(waitedZeroOutput);
    const waitIdx = zLines.findIndex(line => /Allow 60 min for generators/.test(line));
    const buyIdx = zLines.findIndex(line => /Buy attack to level 1/.test(line));
    const stageIdx = zLines.findIndex(line => /Heavy Helper · 0 → 2/.test(line));
    assert.ok(waitIdx >= 0 && buyIdx > waitIdx && stageIdx > buyIdx);

    const perSampleOutput = makeNode("div");
    renderFarmVerification(perSampleOutput, {
      status: "checked",
      targetWinObserved: true,
      assumedTools: {
        unlocked: [{ id: "PHOTON_GENERATOR", name: "Photon Generator" }],
        boosted: [],
        erased: [],
      },
      samples: [
        { kind: "farm", wins: 0, trials: 2048, winRate: 0, winRateLower95: 0, stages: [] },
        {
          kind: "best_setup", wins: 4096, trials: 4096, winRate: 1, winRateLower95: 0.99, stages: [],
          unlockedTools: [{ id: "PHOTON_GENERATOR", name: "Photon Generator" }],
        },
      ],
    });
    const perSampleBlocks = perSampleOutput.children.map(block => {
      const texts = [];
      const collect = (node) => {
        if (node.textContent) texts.push(node.textContent);
        for (const child of node.children) collect(child);
      };
      collect(block);
      return texts.join("\n");
    });
    assert.equal(perSampleBlocks.length, 2);
    assert.doesNotMatch(perSampleBlocks[0], /Unlock during run: Photon Generator/);
    assert.match(perSampleBlocks[1], /Unlock during run: Photon Generator/);

    // A successful long-farm plan whose target started outside lookahead has baseline: null
    // and must still render the helper order, victory counts, purchases, and meditation details.
    const hiddenTargetDecision = describeBoardDecision(
      { ...limited, reason: "target_outside_lookahead", baseline: null, forecast: null },
      target,
    );
    assert.equal(hiddenTargetDecision.title, "Board decision still open");
    assert.match(hiddenTargetDecision.detail, /lookahead/);

    const lookaheadOutput = makeNode("div");
    renderLongFarmRoute(lookaheadOutput, {
      status: "found",
      requestedTargetWinRate: 0.5,
      baseline: null,
      beforeWait: { wins: 96, trials: 96, winRate: 1, winRateLower95: 0.96 },
      forecast: { wins: 96, trials: 96, winRate: 1, winRateLower95: 0.96 },
      totalWins: 3,
      waitSeconds: 0,
      finalMeditation: { id: "second", name: "Second Helper" },
      stages: [
        { id: "first", name: "First Helper", from: 0, to: 1, wins: 1, winRate: 1 },
        { id: "second", name: "Second Helper", from: 0, to: 2, wins: 2, winRate: 1 },
      ],
      upgradesPurchased: 1,
      purchaseSteps: [{ afterStage: 1, waited: 0, purchases: [{ id: "upgrade_atk_graphite", from: 0, to: 1 }] }],
    });
    const lLines = [];
    const walkLookahead = (node) => {
      if (node.textContent) lLines.push(node.textContent);
      for (const child of node.children) walkLookahead(child);
    };
    walkLookahead(lookaheadOutput);
    assert.ok(lLines.some(line => /Outside lookahead now → after 3 credited victories and gold meditation on Second Helper 100\.0%/.test(line)));
    assert.ok(lLines.some(line => /Farm First Helper first · reach 1 credited victories/.test(line)));
    assert.ok(lLines.some(line => /Second Helper · 0 → 2/.test(line)));
    assert.ok(lLines.some(line => /upgrade_atk_graphite to level 1/.test(line)));
  } finally {
    globalThis.document = prevDocument;
  }
});
