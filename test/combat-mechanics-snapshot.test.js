import assert from "node:assert/strict";
import test from "node:test";
import { captureSteamCombatMechanics, diffSteamCombatMechanics } from "../src/combat-mechanics-snapshot.js";

const renderer = {
  storeSource: `
    import {a as turn} from "./data-skill-tree-test.js";
    const regen=(state)=>{return {combatState:state}};
    const status=(state)=>{return {combatState:state}};
    const store={consolidateCombatTick:(e)=>{const a=1001/k,b=1002/k;
      const delay=attackSpeed/k*(1+slow*.001)*(1/(1+haste*.001))*(slip>0?2:1);
      const R=Math.max(p,s.lastRegenTick+a),T=Math.max(p,s.lastStatusTick+b);
      const j=turn(s);p(),s.featBattleFlags=j.featBattleFlags;
      const W=200/k;s.pendingCombatEffects.push({id:"test",type:"counter"});
      s=regen(s).combatState,s.lastRegenTick=R;
      const n=status(s);s=n.combatState,s.lastStatusTick=T;
    },startTrainingDummy:()=>{}};
  `,
  skillSource: 'const core=(state,extra={})=>{return {featBattleFlags:state.flags}};const attack=(...args)=>{return core(...args)};export{attack as a};',
  sketchSource: 'const stats={attackSpeed:{key:"attackSpeed",label:"SPD",baseValue:new e(3e3),format:{decimals:0,suffix:""}},' +
    'accuracy:{key:"accuracy",label:"ACC",baseValue:new e(0),format:{decimals:2,suffix:"%"}}};',
  sketches: { hyena_hulk: { stats: { attackSpeed: 650, maxHp: 1e5 }, immunities: [], vulnerability: null } },
};

test("replays combat fingerprints and identifies mechanics changes across catalog captures", () => {
  const baseline = captureSteamCombatMechanics(renderer);
  assert.deepEqual(baseline.constants, {
    regenTickMilliseconds: 1001, statusTickMilliseconds: 1002, counterDelayMilliseconds: 200,
    slowPerStack: 0.001, hastePerStack: 0.001, bananaSlipAttackDelayMultiplier: 2,
  });
  assert.ok(Object.values(baseline.functions).every(hash => /^[a-f0-9]{64}$/.test(hash)));
  assert.deepEqual(baseline.fields.attackSpeed, { base: 3000, decimals: 0, suffix: "" });
  const next = captureSteamCombatMechanics({
    ...renderer,
    storeSource: renderer.storeSource.replace("1002/k", "1010/k").replace("1+slow*.001", "1+slow*.002"),
    skillSource: renderer.skillSource.replace("state.flags", "state.nextFlags"),
    sketchSource: renderer.sketchSource.replace('suffix:"%"', 'suffix:"×"'),
  });
  const archived = JSON.parse(JSON.stringify(baseline));
  assert.deepEqual(diffSteamCombatMechanics(archived, captureSteamCombatMechanics(renderer)), { status: "compared", changes: [] });
  assert.deepEqual(diffSteamCombatMechanics(archived, next).changes.map(({ field }) => field), [
    "constants.slowPerStack", "constants.statusTickMilliseconds", "fields.accuracy.suffix",
    "functions.attackImplementation", "functions.consolidateCombatTick",
    "fixtures.hyena_hulk.timing.attackDelayWith10Slow5HasteAndSlipMilliseconds",
    "fixtures.hyena_hulk.timing.statusTickAtDoubleSpeedMilliseconds",
  ]);
  assert.deepEqual(diffSteamCombatMechanics(archived, next).changes.find(({ field }) => field === "constants.statusTickMilliseconds"),
    { field: "constants.statusTickMilliseconds", before: 1002, after: 1010 });
});

test("compares Steam Battle Speedup capacity and its unit across releases", () => {
  const skill = (value, unit) => `const base={maxBattleSpeedup:${value}},fields=[{key:"maxBattleSpeedup",format:"${unit}",category:"Core"}];`;
  const capture = skillSource => captureSteamCombatMechanics({ skillSource });
  const old = capture(skill(10, "minutes"));
  const current = capture(skill(15, "minutes"));
  assert.deepEqual(current.fundamentals.maxBattleSpeedup, { base: 15, unit: "minutes" });
  assert.deepEqual(diffSteamCombatMechanics(old, current).changes, [
    { field: "fundamentals.maxBattleSpeedup.base", before: 10, after: 15 },
  ]);
  assert.deepEqual(diffSteamCombatMechanics(current, capture(skill(15, "seconds"))).changes, [
    { field: "fundamentals.maxBattleSpeedup.unit", before: "minutes", after: "seconds" },
  ]);
  const { fundamentals, ...olderSnapshot } = current;
  assert.deepEqual(diffSteamCombatMechanics(olderSnapshot, current).changes, [
    { field: "fundamentals.maxBattleSpeedup", before: null, after: fundamentals.maxBattleSpeedup },
  ]);
  assert.equal(capture(skill("10 * rate", "minutes")).fundamentals.maxBattleSpeedup.base, null);
  assert.deepEqual(capture(skill(10, "hours") + skill(15, "minutes")).fundamentals.maxBattleSpeedup, { base: null, unit: null });
});

test("reports missing historical data and keeps unrecognized source values unknown", () => {
  const baseline = captureSteamCombatMechanics(renderer);
  const unrecognized = captureSteamCombatMechanics({ sketches: renderer.sketches });
  assert.equal(unrecognized.constants.statusTickMilliseconds, null);
  assert.equal(unrecognized.functions.resolveAttack, null);
  assert.equal(unrecognized.fixtures.hyena_hulk.timing.attackDelayWith10Slow5HasteAndSlipMilliseconds, null);
  assert.equal(diffSteamCombatMechanics(undefined, baseline).status, "baseline-missing");
  assert.equal(diffSteamCombatMechanics({ ...baseline, schemaVersion: 0 }, baseline).status, "incompatible");
});
