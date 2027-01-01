import assert from "node:assert/strict";
import test from "node:test";

import { artistFromState, currentArtistOdds, planArtist, scaleArtist, universeProgress } from "../src/artist-plan.js";
import { planArtistGoal } from "../src/artist-goal.js";
import { rankArtistGains } from "../src/artist-gains.js";
import { projectVictories } from "../src/route.js";
import { STEAM_ARTISTS } from "../src/combat/steam-artists.js";
import { STEAM_UNIVERSES } from "../src/combat/steam-universes.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { runSimulationJob } from "../src/simulation-job-worker.js";
import { nextSkillRanks } from "../src/steam-skill-tree.js";
import { createCompanionAnalysis, createWebAnalysis } from "../src/web-core.js";
import { describeNextMove } from "../web/next-move.js";
import { artistGains, artistGoalNote, artistKeeps, artistSummary, universeChecklist } from "../web/artist-text.js";

function state({ universe = "mv-original", multiverse = {}, ...extra } = {}) {
  return { saveProfile: "steam", gameMode: "standard", fundamentals: {}, currencies: {}, skillLevels: {},
    multiverse: { currentUniverseId: universe, completedUniverseIds: [], homeArtistDifficulty: 0, ...multiverse }, ...extra };
}
const weak = { maxHp: 1e8, attack: 1.5e7, attackSpeed: 1500, accuracy: 60 };
const options = { trials: 60, maxSeconds: 120 };

test("every universe has its own Artist, unscaled by that universe", () => {
  assert.deepEqual(Object.keys(STEAM_ARTISTS), Object.keys(STEAM_UNIVERSES));
  // This universe multiplies ordinary enemies' health by 20.
  assert.equal(artistFromState(state({ universe: "mv-brutal-3" })).enemy.maxHp, 4e16);
  assert.equal(artistFromState(state({ universe: "mv-unknown" })), null);
});

test("earlier wins scale the Artist as in the game", () => {
  const stats = { maxHp: 1000, attack: 100, attackSpeed: 101, armor: 10, blockChance: 98.9, blockAmount: 10, accuracy: 50 };
  assert.deepEqual(scaleArtist(stats, 0), stats);
  const scaled = scaleArtist(stats, 20);
  assert.ok(Math.abs(scaled.maxHp - 1000 * 1.03 ** 20) < 1e-9 && Math.abs(scaled.attack - 100 * 1.02 ** 20) < 1e-9);
  assert.ok(Math.abs(scaled.armor - 10 * 1.025 ** 20) < 1e-9);
  assert.deepEqual([scaled.attackSpeed, scaled.blockChance, scaled.accuracy], [100, 99, 50]);
  assert.equal(artistFromState(state({ multiverse: { homeArtistDifficulty: 3 } })).level, 3);
  assert.equal(artistFromState(state({ gameMode: "easy", easyArtistDefeats: 2, multiverse: { homeArtistDifficulty: 3 } })).level, 2);
});

test("the suggested boost reaches the goal and a smaller one does not", () => {
  const saved = state({ multiverse: { currentUniverseArtistUnlocked: true } });
  const plan = planArtist({ state: saved, baseStats: weak, ...options });
  assert.equal(plan.status, "ok");
  assert.ok(plan.winRate < plan.goal && plan.unlock === undefined);
  assert.ok(plan.boosts.both < plan.boosts.attack && plan.boosts.both < (plan.boosts.maxHp ?? Infinity));
  const boosted = factor => planArtist({ state: saved, baseStats: { ...weak, attack: weak.attack * factor, maxHp: weak.maxHp * factor }, ...options, trials: 400 }).winRate;
  assert.ok(boosted(plan.boosts.both * 1.15) >= plan.goal);
  assert.ok(boosted(plan.boosts.both / 1.15) < plan.goal);
  const strong = planArtist({ state: saved, baseStats: { ...weak, maxHp: 1e13, attack: 1e12 }, ...options });
  assert.equal(strong.boosts, null);
  assert.match(artistSummary(strong)[0], /^Ready: /);
});

test("a very weak build still gets the largest boosts checked", () => {
  const saved = state({ multiverse: { currentUniverseArtistUnlocked: true } });
  const { boosts } = planArtist({ state: saved, baseStats: { maxHp: 1000, attack: 150, attackSpeed: 1500, accuracy: 60 }, trials: 60 });
  assert.ok(boosts.both > 65536 && boosts.both <= 1e6, String(boosts.both));
});

test("the unlock price follows discounts and the wallet", () => {
  const saved = state({ fundamentals: { graphiteUpgradeCost: 50 }, currencies: { Graphite: "1.25e14" }, multiverse: { resolvedEffects: { toolCostMultiplier: 1 } } });
  const plan = planArtist({ state: saved, baseStats: weak, ...options });
  assert.equal(Number(plan.unlock.price), 6.25e14);
  assert.ok(Math.abs(plan.unlock.share - 0.2) < 1e-9);
  assert.ok(artistSummary(plan).some(line => /costs 6\.25e14 Graphite\. You have 20% of it/.test(line)));
  const rich = planArtist({ state: { ...saved, currencies: { Graphite: "1e400" } }, baseStats: weak, ...options });
  assert.equal(rich.unlock.share, 1);
});

test("kept skills name their level and stay listed after the win", async () => {
  const skillTree = { "fund-time-accel": { name: "Time Dilation" } };
  const saved = state({ skillLevels: { "fund-time-accel": 5 }, multiverse: { currentUniverseArtistUnlocked: true } });
  const plan = await runSimulationJob("artist", { state: saved, baseStats: weak, skillTree, ...options });
  assert.ok(artistKeeps(plan).includes("Time Dilation: level 5"));
  assert.ok(artistKeeps(plan).includes("fund-buy-max: not bought"));
  const again = planArtist({ state: state({ [STEAM_SKILL_CATALOG]: skillTree, multiverse: { completedUniverseIds: ["mv-original"], currentUniverseArtistDefeated: true } }), baseStats: weak });
  assert.equal(again.status, "defeated");
  // The game completes the universe at the win, and levels bought before reincarnating still count.
  assert.ok(artistKeeps(again).includes("Time Dilation: not bought"));
  assert.deepEqual(planArtist({ state: { ...saved, gameMode: "easy" }, baseStats: weak, ...options }).keeps, []);
  assert.equal(planArtist({ state: {}, baseStats: weak }).status, "unavailable");
});

test("the universe checklist names the next step from the save alone", () => {
  const node = { effectType: "TIME", effectPerLevel: 1, maxLevel: 3, costMultiplier: "10", parentId: null };
  // This universe keeps two skills.
  const skillTree = { "fund-2": { ...node, id: "fund-2", name: "Second", baseCost: "1e3" }, "fund-3": { ...node, id: "fund-3", name: "Third", baseCost: "1e2" } };
  const saved = (multiverse = {}, extra = {}) => state({ universe: "mv-easy-1", multiverse, quintessence: "1e2", pendingQuintessence: "0",
    currencies: { Ink: "1e5" }, [STEAM_SKILL_CATALOG]: skillTree, ...extra });
  const list = (...args) => universeChecklist(universeProgress(saved(...args)));

  const locked = list();
  assert.equal(locked.hint, "0 of 3 done. Next: unlock the Artist, 40% of the Ink");
  assert.match(locked.steps[0].detail, /costs 250000 Ink\. You have 40% of it/);
  assert.equal(locked.steps[2].detail, "0 of 2 at the highest level. Cheapest: Third, not bought. Next level: 100 Q, you can buy it now.");
  assert.match(list({}, { currencies: { Ink: "1e400" } }).hint, /buy the tool that unlocks the Artist$/);

  assert.equal(list({ currentUniverseArtistUnlocked: true }).hint, "1 of 3 done. Next: beat the Artist");
  const won = { currentUniverseArtistUnlocked: true, currentUniverseArtistDefeated: true, completedUniverseIds: ["mv-easy-1"] };
  assert.equal(list(won).hint, "2 of 3 done. Next: buy kept skill levels before you reincarnate");
  const costly = Object.fromEntries(Object.entries(skillTree).map(([id, skill]) => [id, { ...skill, baseCost: "1e90" }]));
  assert.equal(list(won, { [STEAM_SKILL_CATALOG]: costly }).hint, "2 of 3 done. Reincarnate when you are ready");
  const maxed = list(won, { skillLevels: { "fund-2": 3, "fund-3": 3 } });
  assert.equal(maxed.hint, "3 of 3 done. Reincarnate when you are ready");
  assert.deepEqual(maxed.steps.map(step => step.detail), ["", "", ""]);
  const chained = { ...skillTree, "fund-2": { ...skillTree["fund-2"], rarityLock: { rarity: "opus", count: 9 } } };
  assert.match(list({}, { skillLevels: { "fund-3": 3 }, [STEAM_SKILL_CATALOG]: chained }).steps[2].detail, /^1 of 2 at the highest level\. The rest is still locked\.$/);
});

test("the universe checklist leaves out what does not apply", () => {
  const list = saved => universeChecklist(universeProgress(saved));
  // An Easy mode win does not complete the universe, so nothing is kept.
  const easy = list(state({ gameMode: "easy", easyArtistDefeats: 2, multiverse: { currentUniverseArtistUnlocked: true } }));
  assert.deepEqual([easy.hint, easy.steps.length], ["2 of 2 done. You can fight the Artist again", 2]);
  assert.equal(list(state()).steps.length, 2, "no skill data");
  assert.equal(list(state({ universe: "mv-unknown" })), null);
  assert.equal(list({}), null);
});

test("the ranking measures how much each farm cuts the boost still needed", () => {
  const enemy = { maxHp: 1e6, attack: 1000, attackSpeed: 1500, accuracy: 50 };
  const sketches = {
    strong: { id: "strong", name: "Strong", rarity: "scrap", stats: enemy, rewards: [{ statName: "attack", amount: 1e6 }, { statName: "maxHp", amount: 1e7 }] },
    useless: { id: "useless", name: "Useless", rarity: "scrap", stats: enemy, rewards: [{ statName: "goldenLuckChance", amount: 0 }] },
    deadly: { id: "deadly", name: "Deadly", rarity: "scrap", stats: { ...enemy, maxHp: 1e13, attack: 1e12 }, rewards: [{ statName: "attack", amount: 1e12 }] },
    absent: { id: "absent", name: "Absent", rarity: "scrap", stats: enemy, rewards: [{ statName: "attack", amount: 1e12 }] },
  };
  const saved = state({ multiverse: { currentUniverseArtistUnlocked: true }, fundamentals: { maxVictories: 50, rewardDecay: 1 }, availableSketches: ["strong", "useless", "deadly"],
    sketchVictories: {}, sketchRunVictories: {}, battleStats: { attack: weak.attack, maxHp: weak.maxHp, attackSpeed: 0 }, playerStats: weak, shopLevels: {}, glossaryUnlocks: ["strong", "useless", "deadly"], glossaryMultiplier: 1 });
  const { gains, boosts } = planArtist({ state: saved, baseStats: weak, sketches, ...options });
  assert.deepEqual(gains.options.map(({ id, wins }) => [id, wins]), [["strong", 50]]);
  assert.ok(gains.options[0].needed < gains.from && gains.options[0].seconds > 0);
  assert.ok(Math.abs(Math.log(gains.from / boosts.both)) < 0.2);
  assert.deepEqual([gains.board.count, gains.board.needed <= gains.options[0].needed * 1.02], [2, true]);
  const text = artistGains({ gains });
  assert.match(text.rows[0].action, /^Beat Strong, 50 victories left$/);
  assert.equal(planArtist({ state: saved, baseStats: weak, ...options }).gains, null);
  assert.match(artistGains({ gains: { from: 3, options: [], board: null } }).intro, /Nothing on this board/);
});

test("kept skills show the next price and what locks it", () => {
  const node = { effectType: "TIME", effectPerLevel: 1, maxLevel: 3, baseCost: "1e3", costMultiplier: "10", parentId: null };
  const saved = state({ skillLevels: { root: 1, a: 2, b: 3 }, quintessence: "1e6", pendingQuintessence: "0", glossaryUnlocks: ["x"],
    [STEAM_SKILL_CATALOG]: { root: { ...node, id: "root", name: "Root" }, a: { ...node, id: "a", name: "A", parentId: "root" }, b: { ...node, id: "b", name: "B" },
      c: { ...node, id: "c", name: "C", parentId: "d" }, d: { ...node, id: "d", name: "D", baseCost: "1e9" }, e: { ...node, id: "e", name: "E", rarityLock: { rarity: "rough", count: 2 } } } });
  const ranks = nextSkillRanks(saved, ["a", "b", "c", "d", "e", "missing"], { x: { rarity: "rough" } });
  assert.deepEqual(ranks.map(({ id, maxed, affordable, lock }) => [id, maxed, affordable, lock]), [["a", false, "now", null], ["b", true, null, null],
    ["c", false, "now", { skill: "D" }], ["d", false, null, null], ["e", false, "now", { rarity: "rough", count: 2 }]]);
  assert.equal(Number(ranks[0].cost), 1e5);
  assert.deepEqual(artistKeeps({ keeps: ranks.map(next => ({ name: next.id.toUpperCase(), level: next.maxed ? 3 : 0, next })) }), [
    "A: not bought. Next level: 100000 Q, you can buy it now", "B: level 3, the highest level", "C: not bought. Next level: 1000 Q, needs D first",
    "D: not bought. Next level: 1.00e9 Q, not affordable yet", "E: not bought. Next level: 1000 Q, needs 2 Rough sketches in the Glossary"]);
});

test("a universe that pays less after the first win lowers the farm's gain", () => {
  const enemy = { maxHp: 1, attack: 1, attackSpeed: 1500, accuracy: 50 };
  const sketches = { strong: { id: "strong", name: "Strong", rarity: "scrap", stats: enemy, rewards: [{ statName: "attack", amount: 1e12 }, { statName: "maxHp", amount: 1e13 }] } };
  const saved = state({ universe: "mv-hard-4", multiverse: { currentUniverseArtistUnlocked: true }, fundamentals: { maxVictories: 50, rewardDecay: 1 },
    availableSketches: ["strong"], sketchVictories: {}, sketchRunVictories: {}, battleStats: { attack: weak.attack, maxHp: weak.maxHp, attackSpeed: 0 },
    playerStats: weak, shopLevels: {}, glossaryUnlocks: ["strong"], glossaryMultiplier: 1 });
  const rank = baseStats => rankArtistGains({ state: saved, baseStats, sketches, assumptions: {}, needed: 1000, goal: 0.9,
    fight: { enemy: { ...enemy, maxHp: weak.attack * 2000, attack: weak.maxHp * 10, accuracy: 100 }, assumptions: {}, maxSeconds: 60, seed: "x" } });
  const spread = projectVictories({ state: saved, baseStats: weak, sketches, ids: Array(50).fill("strong"), requireAvailability: true }).stats;
  const lump = projectVictories({ state: saved, baseStats: weak, sketches, ids: ["strong"], requireAvailability: true, steamVictoriesPerFight: 50 }).stats;
  const { from, options: [{ needed }] } = rank(weak);
  const close = (one, other) => Math.abs(Math.log(one / other)) < 0.03;
  assert.ok(needed < from && close(needed, rank(spread).from), `${needed} of ${from}`);
  assert.ok(!close(needed, rank(lump).from));
});

test("a boost that never reaches the goal leaves the ranking out and keeps the plan", () => {
  const player = { maxHp: 1e6, attack: 1e10, attackSpeed: 500, accuracy: 18, surrealism: 3, minDamage: 100, maxDamage: 100 };
  const saved = state({ universe: "mv-easy-2", availableSketches: [], sketchVictories: {} });
  const plan = planArtist({ state: saved, baseStats: player, sketches: {} });
  assert.equal(plan.status, "ok");
  assert.equal(plan.gains, null);
});

test("quick Artist odds cover only a fight the player can start and has not won", () => {
  const strong = { ...weak, maxHp: 1e13, attack: 1e12 };
  const unlocked = { currentUniverseArtistUnlocked: true };
  const odds = (multiverse, baseStats = strong, extra = {}) => currentArtistOdds({ state: state({ multiverse, ...extra }), baseStats });
  assert.equal(odds({}), null);
  assert.equal(odds({ ...unlocked, currentUniverseArtistDefeated: true }), null);
  assert.equal(odds(unlocked, strong, { gameMode: "easy", easyArtistDefeats: 1 }), null);
  assert.equal(currentArtistOdds({ state: {}, baseStats: strong }), null);
  assert.deepEqual([odds(unlocked).ready, odds(unlocked).winRate, odds(unlocked).trials], [true, 1, 200]);
  assert.equal(odds(unlocked, { ...weak, maxHp: 10, attack: 1 }).ready, false);
});

test("Next move recommends the Artist only when ready and only for the board goal", () => {
  const sketches = { easy: { id: "easy", name: "Easy", rarity: "scrap", stats: { maxHp: 1, attack: 0, attackSpeed: 3000 }, rewards: [], currencyRewards: [{ name: "Graphite", amount: 10 }] } };
  const analyze = (playerStats, extra = {}) => createWebAnalysis({ sketches, targetId: "easy", trials: 4, maxSeconds: 5, nextMoveGoal: "board", ...extra,
    save: { meta: { profile: "steam" }, version: 88, state: { ...state({ multiverse: { currentUniverseArtistUnlocked: true } }), playerStats, redrawCount: 1,
      availableSketches: ["easy"], sketchVictories: {}, fundamentals: { maxVictories: 5 } } } }, extra.onPrimary, extra.onBoard);
  const strong = { ...weak, maxHp: 1e13, attack: 1e12 };
  const streamed = [];
  const ready = analyze(strong, { onPrimary: primary => streamed.push(primary.nextAction.title), onBoard: (_board, decision) => streamed.push(decision?.nextAction.title) });
  assert.equal(ready.recommendation.action, "fight_artist");
  const move = describeNextMove(ready);
  assert.deepEqual([move.title, move.tone, move.subject], ["Fight the Artist", "go", null]);
  assert.match(move.reasoning, /^Win chance 100\.0% in 200 simulated fights\. .+ Fight before you redraw/);
  assert.deepEqual(streamed, [undefined, "Fight the Artist", "Fight the Artist"], "the board odds come before the Artist fights");
  assert.match(universeChecklist(ready.universe).hint, /Next: beat the Artist, 100\.0% win chance now$/);

  assert.notEqual(analyze(strong, { nextMoveGoal: "target" }).recommendation.action, "fight_artist");
  assert.notEqual(analyze(strong, { nextMoveGoal: "pending_q" }).recommendation.action, "fight_artist");
  const early = analyze({ maxHp: 1000, attack: 100, attackSpeed: 500 });
  assert.notEqual(early.recommendation.action, "fight_artist");
  assert.match(universeChecklist(early.universe).hint, /Next: beat the Artist, no win in 20 simulated fights yet$/);
});

test("the Artist goal weighs a try by the time until a win", () => {
  const unlocked = state({ multiverse: { currentUniverseArtistUnlocked: true }, availableSketches: [] });
  const plan = (baseStats, saved = unlocked) => planArtistGoal({ state: saved, baseStats, sketches: {}, seed: "x" });
  const close = factor => plan({ ...weak, maxHp: 1e8 * factor, attack: 1.4e7 * factor });
  // These fights take over 5 minutes. At about 85% a win still comes soon enough, at about 30% it does not.
  const likely = close(5.7);
  assert.equal(likely.status, "fight");
  assert.ok(!likely.odds.ready && likely.secondsPerWin <= 600);
  const rare = close(5.6);
  assert.ok(rare.odds.winRate > 0.1 && rare.status !== "fight");
  // Good odds alone do not end the outlook while the long wait after a loss still makes a win take too long.
  const strong = { ...weak, maxHp: 5.7e8, attack: 7.98e7 };
  const slow = plan(weak, { ...unlocked, saveProfile: undefined, playerStats: strong, fundamentals: { deathRecovery: 5000 } });
  assert.deepEqual([slow.status, slow.outlook.length], ["build", 4]);
  assert.ok(slow.outlook.every(point => point.winRate > 0.5 && !point.worthwhile));
  const hopeless = plan({ ...weak, maxHp: 10, attack: 1 }, { ...unlocked, playerStats: { ...weak, maxHp: 10, attack: 1 } });
  assert.equal(hopeless.status, "build");
  assert.deepEqual([hopeless.outlook.length, hopeless.outlook.at(-1).winRate], [4, 0]);
  assert.match(artistGoalNote(hopeless), /^This run is not expected to beat the Artist, even after 4(\.0)? h more\. Play for Q/);
  assert.equal(plan(weak, state({ multiverse: { currentUniverseArtistUnlocked: true, currentUniverseArtistDefeated: true } })).status, "beaten");
  assert.equal(plan(weak, state({})).status, "locked");
  assert.equal(plan(weak, state({ universe: "mv-unknown" })), null);
  const note = artistGoalNote({ status: "farm", odds: { winRate: 0 }, outlook: [{ seconds: 3600, winRate: 0, worthwhile: false }, { seconds: 7200, winRate: 0.55, worthwhile: true }] });
  assert.match(note, /^Do not redraw: if this run goes on for 2(\.0)? h, you would win about 55% of fights against the Artist\. Now: 0%\.$/);
});

test("the Artist goal leads the next move, or says why it follows Q for now", () => {
  const sketches = { easy: { id: "easy", name: "Easy", rarity: "scrap", stats: { maxHp: 1, attack: 0, attackSpeed: 3000 }, rewards: [], currencyRewards: [{ name: "Graphite", amount: 10 }] } };
  const analyze = (playerStats, multiverse = { currentUniverseArtistUnlocked: true }, nextMoveGoal = "artist") => createWebAnalysis({ sketches, targetId: "easy", trials: 4, maxSeconds: 5, nextMoveGoal,
    save: { meta: { profile: "steam" }, version: 88, state: { ...state({ multiverse }), playerStats, redrawCount: 1,
      availableSketches: ["easy"], sketchVictories: {}, fundamentals: { maxVictories: 5 } } } });
  const fight = analyze({ ...weak, maxHp: 1e13, attack: 1e12 });
  assert.deepEqual([fight.nextMoveGoal, fight.nextAction.title], ["artist", "Fight the Artist"]);
  const young = { maxHp: 1000, attack: 100, attackSpeed: 500 };
  const early = analyze(young);
  const board = analyze(young, undefined, "board");
  assert.equal(early.nextMoveGoal, "artist");
  assert.equal(early.nextAction.title, board.nextAction.title);
  assert.match(describeNextMove(early).goalNote, /^This run is not expected to beat the Artist/);
  assert.equal(describeNextMove(board).goalNote, "");
  assert.match(describeNextMove(analyze(young, {})).goalNote, /^The Artist is still locked\. The tool costs /);
  assert.match(describeNextMove(analyze(young, { currentUniverseArtistUnlocked: true, currentUniverseArtistDefeated: true })).goalNote, /^You have beaten this universe's Artist/);
});

test("quick Artist odds near the goal grow until they agree with the full check", () => {
  const saved = state({ multiverse: { currentUniverseArtistUnlocked: true } });
  const trials = [];
  for (const factor of [1, 5.7, 5.7151, 10]) {
    const baseStats = { ...weak, maxHp: 1e8 * factor, attack: 1.4e7 * factor };
    const quick = currentArtistOdds({ state: saved, baseStats });
    const full = planArtist({ state: saved, baseStats });
    assert.equal(quick.ready, full.winRate >= full.goal, `factor ${factor}`);
    trials.push(quick.trials);
  }
  assert.equal(trials[0], 20, "no early win");
  assert.equal(trials.at(-1), 200, "a clear win");
  assert.ok(trials.some(count => count > 200), "a close call gets more fights");
});

test("the Universe row shows Artist odds as precisely as Next move", () => {
  const universe = { typeCode: "A", easy: false, beaten: false, unlocked: true, unlock: null, skills: null };
  const hint = winRate => universeChecklist({ ...universe, artistOdds: { winRate, trials: 200 } }).hint;
  assert.match(hint(0.895), /89\.5% win chance now$/);
  assert.match(hint(0.995), /99\.5% win chance now$/);
});

test("a ready Artist keeps the board tools on the board plan, and a pending Q goal comes first", () => {
  const sketch = (id, maxHp, currencyRewards) => ({ id, name: id, rarity: "framed", stats: { maxHp, attack: 0, attackSpeed: 3000 }, rewards: [], currencyRewards });
  const sketches = {
    crate_toss: sketch("crate_toss", 1, [{ name: "Graphite", amount: 3.2e9 }, { name: "Ink", amount: 1e7 }]),
    charry_czar: sketch("charry_czar", 1, [{ name: "Graphite", amount: 1 }]),
  };
  const saveWith = currentUniverseArtistUnlocked => ({ meta: { profile: "steam" }, version: 88, state: {
    ...state({ multiverse: { currentUniverseArtistUnlocked } }), playerStats: { ...weak, maxHp: 1e13, attack: 1e12 },
    lastOpenedGameVersion: "v0.9773", redrawCount: 1, pendingQuintessence: "0", totalQuintessenceGained: "1000",
    concepts: { Graphite: "1", Ink: "1" }, conceptMilestones: { Graphite: 1, Ink: 1 }, sketchVictories: {},
    availableSketches: ["crate_toss"], sketchSwapperUnlocked: true, preSelectedPivotSketches: { framed: ["charry_czar"] },
    fundamentals: { maxVictories: 2, quintessencePinnacle: 1 } } });
  const options = { sketches, targetId: "crate_toss", trials: 4, maxSeconds: 8, nextMoveGoal: "board", redrawInSeconds: 10 };
  const ready = createWebAnalysis({ ...options, save: saveWith(true) });
  const locked = createWebAnalysis({ ...options, save: saveWith(false) });
  assert.equal(ready.recommendation.action, "fight_artist");
  assert.equal(locked.recommendation.action, "farm_for_q");
  assert.ok(ready.boardTools.creativePivot.best.qComparison);
  assert.deepEqual(ready.boardTools, locked.boardTools);

  const goal = createWebAnalysis({ ...options, save: saveWith(true), pendingQGoal: "1e3" });
  assert.notEqual(goal.recommendation.action, "fight_artist");
  assert.match(universeChecklist(goal.universe).steps[1].detail, /100\.0% win chance now\. Next move follows your pending Q goal first\.$/);
  assert.equal(createCompanionAnalysis({ save: saveWith(true), sketches, targetId: "crate_toss", trials: 4, maxSeconds: 8 }).summary.targetId, "crate_toss");
});
