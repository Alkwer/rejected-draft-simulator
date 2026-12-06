import test from "node:test";
import assert from "node:assert/strict";

import { analyzeBuildAdvice } from "../src/build-advisor.js";
import { explainTarget } from "../src/report.js";

test("advice and reports reserve the Transcendent profile for its exact catalog ID", () => {
  for (const id of ["nascent_paragon", "the_false_paragon", "training_dummy_3", "transcendent_paragon"]) {
    const target = { id, name: "Transcendent Paragon", stats: { maxHp: 100, armor: 0 } };
    const advice = analyzeBuildAdvice({ targetId: id, sketches: { [id]: target } });
    const { thresholds } = explainTarget({ target });
    const transcendent = id === "transcendent_paragon";
    const legacySketch = { name: target.name, stats: target.stats };
    const keyed = analyzeBuildAdvice({ targetId: id, sketches: { [id]: legacySketch } });
    assert.equal(keyed.targetPlan.priorityStats.some((row) => row.stat === "execute"), transcendent);
    assert.equal(advice.targetPlan.priorityStats.some((row) => row.stat === "execute"), transcendent);
    assert.equal(advice.targetPlan.priorityStats.some((row) => row.stat === "armorPen"), transcendent);
    assert.equal(thresholds.some((row) => row.stat === "execute"), transcendent);
  }
});

test("build advice keeps late-game HP in the exported priorities", () => {
  const { targetPlan } = analyzeBuildAdvice({ targetId: "duct_taped_banana", baseStats: { maxHp: 1e305 } });
  assert.equal(JSON.parse(JSON.stringify(targetPlan)).priorityStats.find(row => row.stat === "maxHp").current, 1e305);
});

test("Steam build advice uses the encounter's universe and Precise Eraser modifiers", () => {
  const target = { id: "hyena_hulk", name: "Hyena Hulk", rarity: "rough", stats: { maxHp: 1e9, attack: 4e5 } };
  const state = { saveProfile: "steam", playerStats: { attack: 3e6, maxHp: 3e6 }, erasedSketchIds: [target.id] };
  const advice = () => analyzeBuildAdvice({ sketches: { [target.id]: target }, targetId: target.id, state });
  assert.deepEqual(advice().biggestProblems, []);
  state.multiverse = { currentUniverseId: "mv-brutal-1" };
  const problems = advice().biggestProblems;
  assert.equal(problems.find(({ code }) => code === "damage_low").target, 1e9 * 12 / 2 / 200);
  assert.equal(problems.find(({ code }) => code === "sustain_low").target, 4e5 * 9 * 5);
  assert.equal(target.stats.maxHp, 1e9);
});

const sketches = {
  duct_taped_banana: {
    id: "duct_taped_banana",
    name: "Duct-Taped Banana",
    rarity: "masterpiece",
    stats: { maxHp: 10000, attack: 500, bananaPeelChance: 50, accuracy: 140 },
  },
  rose_window: {
    id: "rose_window",
    name: "Rose Window",
    rarity: "masterpiece",
    stats: { maxHp: 12000, regen: 900, armor: 600, remedy: 80, opacity: 30 },
  },
  mobius_strip: {
    id: "mobius_strip",
    name: "Mobius Strip",
    rarity: "masterpiece",
    stats: { maxHp: 14000, burnChance: 80, burnDamage: 400, remedy: 120 },
  },
  transcendent_paragon: {
    id: "transcendent_paragon",
    name: "Transcendent Paragon",
    rarity: "opus",
    stats: { maxHp: 20000, armor: 2000, regen: 1000 },
  },
  bleed_route: {
    id: "bleed_route",
    name: "Bleed Route",
    rarity: "opus",
    stats: { bleedChance: 20, leapChance: 5 },
    rewards: [{ statName: "bleedChance", amount: 10 }],
    currencyRewards: [{ name: "Ink", amount: 1e5 }],
  },
  sustain_route: {
    id: "sustain_route",
    name: "Sustain Route",
    rarity: "framed",
    stats: { maxHp: 5000, regen: 200 },
    rewards: [
      { statName: "maxHp", amount: 1000 },
      { statName: "regen", amount: 100 },
    ],
  },
  bad_route: {
    id: "bad_route",
    name: "Bad Route",
    rarity: "rough",
    stats: { attack: 10 },
    rewards: [{ statName: "maxHp", amount: -1000 }],
  },
  armor_pen_route: {
    id: "armor_pen_route",
    name: "Armor Pen Route",
    rarity: "opus",
    stats: { armorPen: 300 },
    rewards: [{ statName: "armorPen", amount: 300 }],
  },
  freeze_route: {
    id: "freeze_route",
    name: "Freeze Route",
    rarity: "opus",
    stats: { freezeChance: 50 },
    rewards: [{ statName: "freezeChance", amount: 12 }],
  },
  burn_route: {
    id: "burn_route",
    name: "Burn Route",
    rarity: "opus",
    stats: { burnChance: 40, burnDamage: 300 },
    rewards: [
      { statName: "burnChance", amount: 8 },
      { statName: "burnDamage", amount: 300 },
    ],
  },
  scrap_burn: {
    id: "scrap_burn",
    name: "Scrap Burn",
    rarity: "scrap",
    stats: { burnDamage: 1000 },
    rewards: [{ statName: "burnDamage", amount: 1000 }],
  },
};

test("analyzeBuildAdvice uses target-specific priorities", () => {
  const duct = analyzeBuildAdvice({ sketches, state: {}, targetId: "duct_taped_banana", baseStats: {} });
  const rose = analyzeBuildAdvice({ sketches, state: {}, targetId: "rose_window", baseStats: {} });
  const mobius = analyzeBuildAdvice({ sketches, state: {}, targetId: "mobius_strip", baseStats: {} });
  const paragon = analyzeBuildAdvice({ sketches, state: {}, targetId: "transcendent_paragon", baseStats: {} });

  assert.equal(duct.targetPlan.id, "duct_taped_banana");
  assert.ok(duct.targetPlan.priorityStats.some((item) => item.stat === "bleedChance"));
  assert.ok(duct.targetPlan.priorityStats.some((item) => item.stat === "accuracy"));
  assert.ok(rose.targetPlan.priorityStats.some((item) => item.stat === "freezeChance"));
  assert.ok(rose.targetPlan.priorityStats.some((item) => item.stat === "armorPen"));
  assert.ok(mobius.targetPlan.priorityStats.some((item) => item.stat === "burnChance"));
  assert.ok(mobius.targetPlan.priorityStats.some((item) => item.stat === "remedy"));
  assert.ok(paragon.targetPlan.priorityStats.some((item) => item.stat === "execute"));
  assert.ok(paragon.targetPlan.priorityStats.some((item) => item.stat === "armorPen"));
});

test("analyzeBuildAdvice recommends tools and active run actions", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "duct_taped_banana",
    baseStats: { maxHp: 1000, attack: 200, accuracy: 20, bleedChance: 1 },
    state: {
      availableSketches: ["bleed_route", "sustain_route", "bad_route", "duct_taped_banana"],
      hiddenSketches: [],
      sketchRunVictories: {},
      fundamentals: {
        maxVictories: 250,
        rewardBoosterUses: 1,
        preciseEraserUses: 1,
        meditationRewardMax: 0.1,
      },
      boostedSketchIds: [],
      erasedSketchIds: [],
      guaranteedSketchSelections: {
        rough: [],
        framed: [],
        opus: [],
        masterpiece: [],
      },
    },
  });

  assert.equal(advice.tools.eraser[0].id, "duct_taped_banana");
  assert.equal(advice.tools.booster[0].id, "bleed_route");
  assert.ok(advice.tools.guarantee.some((item) => item.id === "bleed_route"));
  assert.equal(advice.tools.meditation[0].id, "bleed_route");
  assert.equal(advice.activeRun.finish[0].id, "bleed_route");
  assert.ok(advice.activeRun.hide.some((item) => item.id === "bad_route"));
  assert.ok(advice.activeRun.bestNextRewards.some((item) => item.id === "bleed_route"));
});

test("analyzeBuildAdvice reserves remaining booster uses for new assignments", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "duct_taped_banana",
    currentRows: [{ id: "sustain_route", winRate: 0.9 }, { id: "freeze_route", winRate: 0.9 }],
    state: {
      availableSketches: ["bleed_route", "sustain_route", "freeze_route"],
      boostedSketchIds: ["bleed_route"],
      fundamentals: { rewardBoosterUses: 1 },
    },
  });

  assert.deepEqual(advice.tools.booster.map(({ id, action }) => [id, action]), [
    ["bleed_route", "already_boosted"],
    ["sustain_route", "boost"],
    ["freeze_route", "save_for_later"],
  ]);
});

test("booster advice does not reserve a use for an unmeasured fight", () => {
  const targetId = "duct_taped_banana";
  const options = {
    sketches: { ...sketches, measured: { ...sketches.bleed_route, id: "measured" } },
    targetId,
    state: { availableSketches: ["bleed_route", "measured"] },
  };
  const { booster } = analyzeBuildAdvice({ ...options,
    currentRows: [{ id: "bleed_route", winRate: null }, { id: "measured", winRate: 0.9 }] }).tools;
  assert.deepEqual(booster.map(({ id, action }) => [id, action]),
    [["measured", "boost"], ["bleed_route", "save_for_later"]]);
  assert.equal(analyzeBuildAdvice(options).tools.booster[0].action, "verify_win_rate");
});

test("the advisor uses legacy current-run stats and honors an explicit override", () => {
  const playerStats = { maxHp: 1000, attack: 10, attackSpeed: 1000 };
  const options = { sketches, targetId: "sustain_route", state: {
    playerStats, battleStats: playerStats, currentRunStats: { ...playerStats, attack: 200 },
    availableSketches: ["sustain_route"],
  } };
  const attack = advice => advice.targetPlan.priorityStats.find(row => row.stat === "attack").current;
  assert.equal(attack(analyzeBuildAdvice(options)), 200);
  assert.equal(attack(analyzeBuildAdvice({ ...options, baseStats: { attack: 77 } })), 77);
});

test("Steam advisor observes the locked eraser and booster on an otherwise eligible run", () => {
  const { tools } = analyzeBuildAdvice({ sketches, targetId: "sustain_route", state: {
    saveProfile: "steam", availableSketches: ["sustain_route", "bleed_route"],
    preciseEraserUnlocked: false, rewardBoosterUnlocked: false,
  } });
  assert.deepEqual(tools.booster, []);
  assert.equal(tools.eraser[0].reasonCode, "eraser_locked");
});

test("an explicitly empty run only offers future guarantees", () => {
  const { activeRun, tools } = analyzeBuildAdvice({
    sketches, targetId: "duct_taped_banana", state: { availableSketches: [] },
  });
  for (const rows of Object.values(activeRun)) assert.deepEqual(rows, []);
  assert.deepEqual(tools.booster, []);
  assert.deepEqual(tools.meditation, []);
  assert.deepEqual(tools.eraser, []);
  assert.ok(tools.guarantee.length > 0);
});

test("the build advisor never recommends erasing an unavailable, hidden, capped or unknown target", () => {
  const targetId = "bleed_route";
  for (const [state, reason] of [
    [{ availableSketches: ["sustain_route"] }, "sketch_not_available"],
    [{ availableSketches: [targetId], hiddenSketches: [targetId] }, "hidden_sketch"],
    [{ availableSketches: [targetId], sketchVictories: { [targetId]: 250 } }, "max_victories"],
  ]) {
    const { eraser } = analyzeBuildAdvice({ sketches, state, targetId }).tools;
    assert.equal(eraser[0].action, "not_eligible");
    assert.equal(eraser[0].reasonCode, reason);
  }
  assert.deepEqual(analyzeBuildAdvice({ sketches, targetId: "unknown" }).tools.eraser, []);
});

test("analyzeBuildAdvice filters capped fights by sketch victories", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "duct_taped_banana",
    baseStats: { maxHp: 1000, attack: 200, accuracy: 20, bleedChance: 1 },
    state: {
      availableSketches: ["bleed_route", "sustain_route"],
      sketchVictories: { bleed_route: 2, sustain_route: 1 },
      sketchRunVictories: { bleed_route: 0, sustain_route: 2 },
      fundamentals: { maxVictories: 2, beyondMaxVictories: 1 },
    },
  });

  assert.deepEqual(advice.activeRun.finish.map(({ id }) => id), ["sustain_route"]);
  assert.deepEqual(advice.activeRun.bestNextRewards.map(({ id }) => id), ["sustain_route"]);
});

test("analyzeBuildAdvice marks Masterpiece targets as ineligible for Precise Eraser", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "duct_taped_banana",
    baseStats: {},
    state: {
      fundamentals: { preciseEraserUses: 1 },
      erasedSketchIds: [],
    },
  });

  assert.equal(advice.tools.eraser[0].id, "duct_taped_banana");
  assert.equal(advice.tools.eraser[0].action, "not_eligible");
  assert.equal(advice.tools.eraser[0].reasonCode, "masterpiece_not_eligible");
  assert.match(advice.tools.eraser[0].reason, /Masterpiece/);
});

test("analyzeBuildAdvice marks Opus targets as ineligible until Opus Eraser is unlocked", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "transcendent_paragon",
    baseStats: {},
    state: {
      fundamentals: { preciseEraserUses: 1, opusEraser: 0 },
      erasedSketchIds: [],
    },
  });

  assert.equal(advice.tools.eraser[0].id, "transcendent_paragon");
  assert.equal(advice.tools.eraser[0].action, "not_eligible");
  assert.equal(advice.tools.eraser[0].reasonCode, "opus_eraser_not_unlocked");
});

test("analyzeBuildAdvice recommends Precise Eraser for Opus targets with Opus Eraser", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "transcendent_paragon",
    baseStats: {},
    state: {
      fundamentals: { preciseEraserUses: 1, opusEraser: 1 },
      erasedSketchIds: [],
    },
  });

  assert.equal(advice.tools.eraser[0].id, "transcendent_paragon");
  assert.equal(advice.tools.eraser[0].action, "erase_target");
});

test("analyzeBuildAdvice identifies the biggest build problem", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "rose_window",
    baseStats: { maxHp: 1000, attack: 100, armorPen: 0, freezeChance: 0, remedy: 0 },
    state: {},
  });

  const codes = advice.biggestProblems.map((item) => item.code);
  assert.ok(codes.includes("armor_pen_low"));
  assert.ok(codes.includes("damage_low"));
  assert.ok(codes.includes("freeze_low"));
});

test("analyzeBuildAdvice does not recommend scrap sketches for guarantee", () => {
  const advice = analyzeBuildAdvice({
    sketches,
    targetId: "mobius_strip",
    baseStats: {},
    state: {},
  });

  assert.ok(!advice.tools.guarantee.some((item) => item.rarity === "scrap"));
});

test("analyzeBuildAdvice skips armorPen advice on armorPen-immune targets and uses Steam meditation pool", () => {
  const steamSketches = {
    boss: {
      id: "boss", name: "Boss", rarity: "masterpiece",
      stats: { maxHp: 1000, attack: 10, armor: 1e6, attackSpeed: 1000 },
      immunities: ["armorPen"],
    },
    helper: {
      id: "helper", name: "Helper", rarity: "rough",
      stats: { maxHp: 10, attack: 1, attackSpeed: 1000, dodge: 50, accuracy: 50, bleedChance: 25 },
    },
  };
  const advice = analyzeBuildAdvice({
    sketches: steamSketches,
    targetId: "boss",
    baseStats: { maxHp: 1000, attack: 100, armorPen: 0, attackSpeed: 1000 },
    state: {
      saveProfile: "steam",
      availableSketches: ["boss", "helper"],
      sketchVictories: {},
      fundamentals: { maxVictories: 10, meditationOffenseUnlocked: 0, meditationDefenseUnlocked: 0 },
    },
  });
  assert.ok(!advice.biggestProblems.some(problem => problem.code === "armor_pen_low"));
  // Helper's accuracy requires meditationOffenseUnlocked and dodge is excluded from Steam meditation.
  assert.equal(advice.tools.meditation.length, 0);
});
