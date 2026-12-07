import test from "node:test";
import assert from "node:assert/strict";
import { planMeditation } from "../src/meditation-plan.js";
import { formatZeroBuffNote } from "../web/board-tools.js";

function example(state = {}) {
  const sketches = {
    boss: { id: "boss", name: "Boss", rarity: "opus", stats: { maxHp: 20, attack: 1000, attackSpeed: 1400 } },
    study: { id: "study", name: "Study", rarity: "rough", stats: { critDmg: 150 } },
    mixed: { id: "mixed", name: "Mixed", rarity: "framed", stats: { critDmg: 150, regen: 5 } },
  };
  return { sketches, targetId: "boss", maxSeconds: 5, trials: 128, save: { meta: { profile: "steam", savedAt: 100000 }, state: {
    availableSketches: ["boss", "mixed", "study"], preBattleMeditationUnlocked: true, sketchVictories: {},
    fundamentals: { maxVictories: 200 }, playerStats: { maxHp: 50, attack: 10, attackSpeed: 1000,
      minDamage: 100, maxDamage: 100, critChance: 100, critDmg: 180 }, ...state,
  } } };
}

test("ranks actual fight outcomes and includes zero-value draws in the expected win chance", () => {
  const options = example();
  const plan = planMeditation(options);
  assert.deepEqual(plan, planMeditation(options));
  assert.equal(plan.baselineWinRate, 0);
  assert.deepEqual(plan.candidates.map(x => x.id), ["study", "mixed"]);
  assert.equal(plan.candidates[0].winRate, 1);
  assert.equal(plan.candidates[0].clearGain, true);
  assert.ok(plan.candidates[1].winRate > 0.3 && plan.candidates[1].winRate < 0.7);
  assert.equal(plan.candidates[1].drawCount, 1);
  assert.equal(planMeditation(example({ fundamentals: { maxVictories: 200, meditationPrimeUnlocked: 1 } }))
    .candidates.find(x => x.id === "mixed").winRate, 1);
});

test("compares keeping saved buffs with replacing them and leaves the snapshot intact", () => {
  const options = example();
  const state = options.save.state;
  state.playerStats.critDmg = 216;
  state.battleStats = { critDmg: 30 };
  state.activeMeditationBuffs = [{ stat: "critDmg", multiplier: 1.2 }];
  state.meditationCooldownStart = 95000;
  state.fundamentals.meditationCooldownMax = 60;
  options.sketches.study.stats = { regen: 5 };
  const before = structuredClone(state);
  const plan = planMeditation(options);
  assert.equal(plan.baselineWinRate, 1);
  assert.equal(plan.candidates.find(x => x.id === "study").winRate, 0);
  assert.equal(plan.cooldownSeconds, 55);
  assert.deepEqual(state, before);
});

test("respects board visibility, victory caps, retirements, live combat and stat unlocks", () => {
  const options = example({ hiddenSketches: ["study"], sketchVictories: { mixed: 200 } });
  options.sketches.boss.stats.blockChance = 30;
  options.sketches.boss.stats.woundChance = 5;
  assert.equal(planMeditation(options).reason, "no_candidates");
  Object.assign(options.save.state.fundamentals, { meditationDefenseUnlocked: 1, beyondMaxVictories: 1 });
  options.save.state.multiverse = { retiredSketchIds: ["mixed"] };
  const plan = planMeditation(options);
  assert.deepEqual(plan.candidates.map(x => [x.id, x.stats]), [["boss", ["blockChance"]]]);
  options.save.state.combatState = { isFighting: true, enemyId: "boss" };
  assert.equal(planMeditation(options).reason, "no_candidates");
});

test("identifies locked, incomplete, in-progress and permanent meditation", () => {
  assert.equal(planMeditation(example({ preBattleMeditationUnlocked: false })).reason, "locked");
  assert.equal(planMeditation(example({ fundamentals: {} })).reason, "incomplete");
  assert.equal(planMeditation(example({ isMeditationModalOpen: true })).reason, "in_progress");
  assert.equal(planMeditation(example({ multiverse: { currentUniverseId: "mv-easy-2", currentUniverseArtistDefeated: true } })).reason, "permanent");
  const demo = example();
  demo.save.meta.profile = "steam-demo";
  assert.equal(planMeditation(demo).reason, "steam_demo");
});

test("planMeditation excludes sketches outside lookahead", () => {
  const input = example({
    fundamentals: { maxVictories: 2, lookahead: 2 },
    sketchVictories: {},
  });
  const plan = planMeditation(input);
  assert.equal(plan.status, "ranked");
  assert.deepEqual(plan.candidates.map(c => c.id), ["study"]);
});

test("reports active meditation buffs, zero stats, and best rolls for partial draws", () => {
  const options = example({
    meditationSketchId: "study",
    battleStats: { armor: 10, critDmg: 30 },
    activeMeditationBuffs: [{ stat: "armor", multiplier: 1.15 }],
  });
  options.save.state.playerStats.armor = 11.5;
  options.sketches.study.stats = { regen: 5 };
  const plan = planMeditation({ ...options, maxTotalFights: 300 });
  assert.equal(plan.status, "ranked");
  assert.equal(plan.activeSketch.id, "study");
  assert.deepEqual(plan.activeBuffs, [{ stat: "armor", multiplier: 1.15 }]);
  const mixed = plan.candidates.find(c => c.id === "mixed");
  assert.deepEqual(mixed.zeroStats, ["regen"]);
  assert.ok(mixed.bestRolls.some(roll => roll.stats.includes("critDmg")));
  assert.ok(plan.trials <= 100);
});

test("flags active meditation buffs on stats that are zero in the build", () => {
  const options = example({
    battleStats: { armor: 10, leapChance: 0, critDmg: 30 },
    activeMeditationBuffs: [{ stat: "armor", multiplier: 1.21 }, { stat: "leapChance", multiplier: 1.21 },
      { stat: "critDmg", multiplier: 1.21 }],
  });
  Object.assign(options.save.state.playerStats, { armor: 12.1, leapChance: "0" });
  const plan = planMeditation({ ...options, maxTotalFights: 300 });
  assert.equal(plan.status, "ranked");
  assert.deepEqual(plan.activeZeroStats, ["leapChance"]);
  const unavailable = planMeditation({ ...options, save: { ...options.save, state: { ...options.save.state, isMeditationModalOpen: true } } });
  assert.equal(unavailable.reason, "in_progress");
  assert.deepEqual(unavailable.activeZeroStats, ["leapChance"]);
  assert.equal(formatZeroBuffNote([]), "");
  assert.equal(formatZeroBuffNote(["leapChance"]), " Leap chance is 0 in your build, so that buff has no effect.");
  assert.equal(formatZeroBuffNote(["leapChance", "curseChance", "maxHp"]),
    " Leap chance, curse chance and max HP are 0 in your build, so those buffs have no effect.");
});

test("planMeditation extends timeout-censored long-fight windows when maxSeconds is at least 60", () => {
  const sketches = {
    boss: { id: "boss", name: "Long Boss", rarity: "opus", stats: { maxHp: 7500, attack: 0, attackSpeed: 10000 } },
    study: { id: "study", name: "Study", rarity: "rough", stats: { critDmg: 150 } },
  };
  const save = {
    meta: { profile: "steam", savedAt: 100000 },
    state: {
      availableSketches: ["boss", "study"],
      preBattleMeditationUnlocked: true,
      sketchVictories: {},
      fundamentals: { maxVictories: 200 },
      battleStats: { critDmg: 30 },
      playerStats: {
        maxHp: 1000, attack: 10, attackSpeed: 1000,
        minDamage: 100, maxDamage: 100, critChance: 100, critDmg: 180,
      },
    },
  };
  // At 300s (max 5400 dmg without med), baseline times out 100%; extending reaches 1200s where both finish or win.
  const plan = planMeditation({ save, sketches, targetId: "boss", maxSeconds: 300, trials: 32, seed: "long-med" });
  assert.equal(plan.status, "ranked");
  assert.equal(plan.horizonExtended, true);
  assert.equal(plan.configuredMaxSeconds, 300);
  assert.ok(plan.maxSeconds >= 600);
  assert.equal(plan.candidates[0].id, "study");
  assert.equal(plan.candidates[0].winRate, 1);

  // Short explicit cutoffs (< 60s) are preserved without extending.
  const shortPlan = planMeditation({ save, sketches, targetId: "boss", maxSeconds: 10, trials: 16, seed: "short-med" });
  assert.equal(shortPlan.horizonExtended, undefined);
  assert.equal(shortPlan.maxSeconds, 10);
  assert.equal(shortPlan.baselineWinRate, 0);
  assert.equal(shortPlan.candidates[0].winRate, 0);
});
