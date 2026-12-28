// Runs the same scenarios on this simulator, after choosing player stats that give uncertain fights.
import fs from "node:fs";
import { artistFromState } from "../../src/artist-plan.js";
import { createFightSeries, createSeededFight, runFightSeries, runMonteCarloWinRate } from "../../src/combat.js";
import { buildSteamEnemy, enemyFromSketch } from "../../src/combat/steam-encounter.js";
import { cleanSlateRules } from "../../src/fight-chain.js";
import { readGameBundle } from "../../src/sketch-data.js";
import { steamFightSetup } from "../../src/steam-fight-forecast.js";
import { InvalidProjection, projectSynthesis } from "../../src/steam-quintessence.js";
import { trustSteamVersion } from "../../src/steam-versions.js";

const SCALED_STATS = ["maxHp", "attack", "armor", "armorPen", "regen", "blockAmount", "burnDamage"];
const CODES = { player: 0, enemy: 1, timeout: 2 };
const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { sketches } = readGameBundle(job.catalog);

process.stdout.write(JSON.stringify(job.production ? job.scenarios.map(produce) : job.scenarios.map(scenario => {
  const playerStats = scenario.balance ? balancedStats(scenario) : scenario.playerStats;
  const { player, enemy, assumptions } = setup({ ...scenario, playerStats });
  const { maxSeconds, chainLength } = scenario, cleanSlate = chainRules(scenario);
  const options = { player, enemy, assumptions, seed: `${job.seed}:${scenario.name}`, maxSeconds };
  const fight = chainLength ? createFightSeries({ ...options, seriesLength: chainLength, cleanSlate }) : createSeededFight(options);
  const outcomes = [], seconds = [], margins = [];
  for (let trial = 0; trial < job.fights * (chainLength ?? 1); trial++) {
    const result = fight(trial);
    outcomes.push(CODES[result.winner]);
    seconds.push(result.seconds);
    margins.push(Math.min(1, result.playerHp / player.maxHp) - Math.min(1, result.enemyHp / enemy.maxHp));
  }
  return { name: scenario.name, playerStats, outcomes, seconds, margins };
})));

// Start from the state the game itself started from.
function produce({ start, skips, seconds = 0, policy }) {
  // This check decides whether forecasts may use a new game version, so the version itself must not stop it.
  trustSteamVersion(start.lastOpenedGameVersion);
  try { return projectSynthesis(start, { seconds, timeSkips: skips > 0, milestonePolicy: policy }); }
  catch (error) {
    if (!(error instanceof InvalidProjection)) throw error;
    return { unsupported: error.message };
  }
}

function chainRules({ cleanSlate }) {
  return cleanSlate ? cleanSlateRules({ cleanSlateActive: true, fundamentals: cleanSlate }) : null;
}

function setup({ targetId, playerStats, universeId, erased, flowStateLevel, artist }) {
  const state = { ...job.capture, gameMode: "standard", playerStats: { ...job.capture.playerStats, ...playerStats },
    multiverse: { ...job.capture.multiverse, currentUniverseId: universeId, ...(artist && { homeArtistDifficulty: artist.level }) }, erasedSketchIds: erased ? [targetId] : [] };
  const { player, assumptions } = steamFightSetup({ ...job.envelope, state: { ...job.envelope.state, ...state } }, targetId);
  if (flowStateLevel != null) Object.assign(assumptions, { flowStateActive: true, flowStateLevel, flowStateKnownTargetIds: [targetId] });
  const enemy = artist ? artistFromState(state).enemy : enemyFromSketch(sketches[targetId], targetId);
  return { player, assumptions, enemy: buildSteamEnemy(enemy, assumptions.steam) };
}

// Certain results hide differences, so scale the player until the model wins about half of its fights.
// A chain is scaled as a whole, so that its wins leave enough health for the next fight.
function balancedStats(scenario) {
  const scaled = factor => ({ ...scenario.playerStats,
    ...Object.fromEntries(SCALED_STATS.map(key => [key, scenario.playerStats[key] * factor])) });
  let low = -10, high = 10;
  for (let step = 0; step < 14; step++) {
    const middle = (low + high) / 2;
    const { player, enemy, assumptions } = setup({ ...scenario, playerStats: scaled(10 ** middle) });
    const options = { player, enemy, assumptions, seed: `balance:${scenario.name}`, maxSeconds: scenario.maxSeconds };
    const winRate = scenario.chainLength
      ? runFightSeries({ ...options, trials: scenario.chainLength * (step < 8 ? 3 : 20), seriesLength: scenario.chainLength, cleanSlate: chainRules(scenario) }).winRate
      : runMonteCarloWinRate({ ...options, trials: step < 8 ? 9 : 60 });
    if (winRate < 0.5) low = middle; else high = middle;
  }
  return scaled(10 ** high);
}
