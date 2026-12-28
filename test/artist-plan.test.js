import assert from "node:assert/strict";
import test from "node:test";

import { artistFromState, planArtist, scaleArtist } from "../src/artist-plan.js";
import { STEAM_ARTISTS } from "../src/combat/steam-artists.js";
import { STEAM_UNIVERSES } from "../src/combat/steam-universes.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { runSimulationJob } from "../src/simulation-job-worker.js";
import { artistKeeps, artistSummary } from "../web/artist-text.js";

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

test("kept skills name their level and skip the ones already kept", async () => {
  const skillTree = { "fund-time-accel": { name: "Time Dilation" } };
  const saved = state({ skillLevels: { "fund-time-accel": 5 }, multiverse: { currentUniverseArtistUnlocked: true } });
  const plan = await runSimulationJob("artist", { state: saved, baseStats: weak, skillTree, ...options });
  assert.ok(artistKeeps(plan).includes("Time Dilation: level 5"));
  assert.ok(artistKeeps(plan).includes("fund-buy-max: not bought"));
  const again = planArtist({ state: state({ [STEAM_SKILL_CATALOG]: skillTree, multiverse: { completedUniverseIds: ["mv-original"], currentUniverseArtistDefeated: true } }), baseStats: weak });
  assert.equal(again.status, "defeated");
  assert.deepEqual(again.keeps, []);
  assert.equal(planArtist({ state: {}, baseStats: weak }).status, "unavailable");
});
