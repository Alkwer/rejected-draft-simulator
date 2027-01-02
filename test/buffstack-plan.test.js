import assert from "node:assert/strict";
import test from "node:test";
import { buildMaxCappedBuffs, planBuffstack, playerBuffSources } from "../src/buffstack-plan.js";
import { buffstackRows, buffstackSummary, formatCarriedBuffs } from "../web/buffstack.js";
import { startBuffLimits } from "../web/start-buffs.js";

const sketch = (id, stats, extra = {}) => ({
  id,
  name: id.toUpperCase(),
  rarity: extra.rarity ?? "rough",
  rewards: [],
  stats: { attackSpeed: 1000, minDamage: 100, maxDamage: 100, ...stats },
  ...extra,
});

const saveState = (sketches, player, extra = {}) => ({
  state: {
    meta: { profile: "steam" },
    steamProfile: "steam",
    availableSketches: Object.keys(sketches),
    sketchVictories: {},
    glossaryUnlocks: Object.keys(sketches),
    fundamentals: { maxVictories: 20, portfolioPriorityMax: 3, lookahead: 20, cleanSlateProcChance: 50, cleanSlateBuffLoss: 25, cleanSlateDebuffRemoval: 50 },
    portfolioPriorityUnlocked: true,
    autoChallengeUnlocked: true,
    autoChallengeActive: true,
    autoAdvanceUnlocked: true,
    autoAdvanceActive: true,
    victoryLapActive: false,
    cleanSlateActive: false,
    randomizerActive: false,
    sketchPriorities: {},
    playerStats: player,
    ...extra,
  },
  baseStats: player,
  sketches,
  maxSeconds: 120,
});

test("playerBuffSources and buildMaxCappedBuffs reflect the build's buff stats", () => {
  const limits = startBuffLimits({ Haste: 200 });
  assert.equal(limits.Haste, 1200);
  assert.equal(limits.Thorns, 1_000_000);

  const sources = playerBuffSources({ hasteChance: 50, thornsChance: 25 });
  assert.deepEqual(sources.available, ["Haste", "Thorns"]);
  assert.deepEqual(sources.missingCore, ["Inspiration"]);

  const capped = buildMaxCappedBuffs({ hasteChance: 50, inspirationChance: 25, thornsChance: 100 }, limits);
  assert.deepEqual(capped, { Haste: 1200, Inspiration: 100 });
});

test("planBuffstack builds a safe ramp chain, lifts target odds and exports a priority preset", () => {
  const player = {
    maxHp: 500,
    attack: 10,
    attackSpeed: 1000,
    minDamage: 100,
    maxDamage: 100,
    lifesteal: 20,
    hasteChance: 400,
    inspirationChance: 100,
  };
  const sketches = {
    debuffer: sketch("debuffer", { maxHp: 40, attack: 1, poisonChance: 100 }),
    safe_ramp: sketch("safe_ramp", { maxHp: 250, attack: 1 }),
    blocker: sketch("blocker", { maxHp: 1e9, attack: 1e6 }),
    boss: sketch("boss", { maxHp: 900, attack: 20 }),
  };

  const plan = planBuffstack({ ...saveState(sketches, player), targetId: "boss" });
  assert.equal(plan.status, "ok");
  assert.equal(plan.rampCount, 1);
  assert.equal(plan.clearFirstCount, 1);
  assert.equal(plan.preset.debuffer, 1);
  assert.equal(plan.preset.safe_ramp, 2);
  assert.equal(plan.preset.boss, 3);
  assert.equal(plan.preset.blocker, 0);
  assert.ok(plan.recommended);
  assert.ok(plan.recommended.carriedBuffs.Haste > 0);
  assert.ok(plan.recommended.carriedBuffs.Inspiration > 0);
  assert.ok(plan.recommended.winRate > plan.freshTarget.winRate);

  const summary = buffstackSummary(plan);
  assert.match(summary[0], /Stacking through 1 safe sketch \(Victory Lap off\)/);
  assert.match(summary[1], /Haste/);
  const rows = buffstackRows(plan);
  assert.deepEqual(rows.map(r => [r.name, r.role, r.next]), [
    ["DEBUFFER", "Clear first", "1"],
    ["SAFE_RAMP", "Safe ramp", "2"],
    ["BOSS", "Target", "3"],
    ["BLOCKER", "Skip", "Skip"],
  ]);
});

test("planBuffstack compares Victory Lap on vs off and emits actionable warnings", () => {
  const player = {
    maxHp: 500,
    attack: 20,
    attackSpeed: 1000,
    minDamage: 100,
    maxDamage: 100,
    hasteChance: 100,
  };
  const sketches = {
    safe_ramp: sketch("safe_ramp", { maxHp: 100, attack: 1 }),
    unknown_wall: sketch("unknown_wall", { maxHp: 1e9, attack: 1e6 }),
    boss: sketch("boss", { maxHp: 400, attack: 10 }),
  };

  const plan = planBuffstack({
    ...saveState(sketches, player, {
      glossaryUnlocks: ["safe_ramp", "boss"],
      victoryLapActive: true,
      cleanSlateActive: true,
      autoChallengeActive: false,
      autoAdvanceActive: false,
      randomizerActive: true,
    }),
    targetId: "boss",
  });
  assert.equal(plan.status, "ok");
  assert.ok(plan.withVictoryLap, "compares leaving Victory Lap on when active in the save");
  assert.ok(!Object.hasOwn(plan.preset, "unknown_wall"), "unknown sketches cannot be set in the preset");
  assert.ok(plan.warnings.some(w => w.includes("Inspiration")));
  assert.ok(plan.warnings.some(w => w.includes("Victory Lap")));
  assert.ok(plan.warnings.some(w => w.includes("Clean Slate")));
  assert.ok(plan.warnings.some(w => w.includes("Auto Challenge")));
  assert.ok(plan.warnings.some(w => w.includes("Auto-Advance")));
  assert.ok(plan.warnings.some(w => w.includes("Randomizer")));
  assert.ok(plan.warnings.some(w => w.includes("UNKNOWN_WALL")));

  const summary = buffstackSummary(plan);
  assert.ok(summary.some(line => line.startsWith("With Victory Lap left on:")));
});

test("planBuffstack reports unavailable reasons and formats carried buffs", () => {
  const player = { maxHp: 500, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100 };
  const sketches = { boss: sketch("boss", { maxHp: 100, attack: 1 }) };

  assert.equal(planBuffstack({ ...saveState(sketches, player, { portfolioPriorityUnlocked: false }), targetId: "boss" }).reason, "priorities_locked");
  assert.equal(planBuffstack({ ...saveState(sketches, player, { fundamentals: { maxVictories: 20, portfolioPriorityMax: 1 } }), targetId: "boss" }).reason, "need_two_priorities");
  assert.equal(planBuffstack({ ...saveState(sketches, player), targetId: "missing" }).reason, "target_missing");
  assert.equal(planBuffstack({ ...saveState(sketches, player, { sketchVictories: { boss: 20 } }), targetId: "boss" }).reason, "target_finished");
  assert.equal(formatCarriedBuffs({}), "no buffs");
  assert.equal(formatCarriedBuffs({ Haste: 1000, Thorns: 2500 }), "1,000 Haste, 2,500 Thorns");
});

test("planBuffstack excludes unsettable ramps from the executable chain and warns to unlock them", () => {
  const player = { maxHp: 500, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, hasteChance: 400 };
  const sketches = {
    unknown_ramp: sketch("unknown_ramp", { maxHp: 100, attack: 1 }),
    boss: sketch("boss", { maxHp: 400, attack: 10 }),
  };
  const plan = planBuffstack({
    ...saveState(sketches, player, { glossaryUnlocks: ["boss"] }),
    targetId: "boss",
  });
  assert.equal(plan.status, "ok");
  assert.equal(plan.rampCount, 0);
  assert.equal(plan.recommended, null);
  assert.ok(plan.warnings.some(w => w.includes("UNKNOWN_RAMP")));
});

test("planBuffstack respects Review Audit order and warns when the target is below the audit limit", () => {
  const player = { maxHp: 500, attack: 10, attackSpeed: 1000, minDamage: 100, maxDamage: 100, hasteChance: 400 };
  const sketches = {
    safe_ramp: sketch("safe_ramp", { maxHp: 100, attack: 1 }),
    boss: sketch("boss", { maxHp: 400, attack: 10 }),
  };
  const plan = planBuffstack({
    ...saveState(sketches, player, {
      reviewAuditUnlocked: true,
      reviewAuditLimit: 5,
      sketchVictories: { safe_ramp: 5, boss: 0 },
    }),
    targetId: "boss",
  });
  assert.equal(plan.status, "ok");
  assert.equal(plan.recommended.rampFights, 0, "Audit enters the target before a ramp already at the audit limit");
  assert.ok(plan.warnings.some(w => w.includes("Review Audit")));
});

test("planBuffstack does not count fresh target wins when the ramp chain breaks", () => {
  // Each individual fight against `chip` wins at full HP, but accumulated damage kills the player mid-chain.
  const player = { maxHp: 100, attack: 20, attackSpeed: 1000, minDamage: 100, maxDamage: 100, hasteChance: 100 };
  const sketches = {
    chip: sketch("chip", { maxHp: 80, attack: 15 }),
    easy_target: sketch("easy_target", { maxHp: 20, attack: 1 }),
  };
  const plan = planBuffstack({ ...saveState(sketches, player), targetId: "easy_target" });
  assert.equal(plan.status, "ok");
  assert.equal(plan.recommended.brokeRate, 1);
  assert.equal(plan.recommended.winRate, 0, "broken ramp trials must not count as target wins");
});

test("planBuffstack applies ramp stat rewards before fighting the target", () => {
  const player = { maxHp: 300, attack: 5, attackSpeed: 1000, minDamage: 100, maxDamage: 100, lifesteal: 10 };
  const sketches = {
    gift_ramp: { ...sketch("gift_ramp", { maxHp: 20, attack: 1 }), rewards: [{ statName: "attack", amount: 50 }] },
    boss: sketch("boss", { maxHp: 500, attack: 20 }),
  };
  const plan = planBuffstack({
    ...saveState(sketches, player, { fundamentals: { maxVictories: 5, portfolioPriorityMax: 3, lookahead: 20 } }),
    targetId: "boss",
  });
  assert.equal(plan.status, "ok");
  assert.equal(plan.freshTarget.winRate, 0);
  assert.equal(plan.recommended.winRate, 1, "attack rewards from the ramp make the target beatable");
});

test("planBuffstack continues advancing Thorns beyond 40 ramp fights", () => {
  const player = { maxHp: 5000, attack: 20, attackSpeed: 1000, minDamage: 100, maxDamage: 100, lifesteal: 20, thornsChance: 100 };
  const sketches = {
    safe_ramp: sketch("safe_ramp", { maxHp: 40, attack: 1 }),
    boss: sketch("boss", { maxHp: 100, attack: 1 }),
  };
  const shortPlan = planBuffstack({
    ...saveState(sketches, player, { fundamentals: { maxVictories: 20, portfolioPriorityMax: 3, lookahead: 20 } }),
    targetId: "boss",
  });
  const longPlan = planBuffstack({
    ...saveState(sketches, player, { fundamentals: { maxVictories: 60, portfolioPriorityMax: 3, lookahead: 20 } }),
    targetId: "boss",
  });
  assert.ok(longPlan.recommended.carriedBuffs.Thorns > shortPlan.recommended.carriedBuffs.Thorns);
});
