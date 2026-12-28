// Runs the game's own combat code. The parent starts this file with Node's permission model:
// it can read the extracted modules and its job, and cannot write files, start programs or use the network.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
console.log = console.info = console.warn = () => {};

// The store needs a few browser objects while it loads. None of them affects combat.
const noop = () => {};
const element = () => new Proxy({ style: {}, classList: { add: noop, remove: noop, contains: () => false } },
  { get: (target, key) => key in target ? target[key] : noop });
const memory = new Map();
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define("window", globalThis);
define("localStorage", { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, String(value)), removeItem: key => memory.delete(key) });
define("document", { createElement: element, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  getElementsByTagName: () => [], addEventListener: noop, removeEventListener: noop, hasFocus: () => true,
  documentElement: element(), body: element(), head: element(), visibilityState: "visible", hidden: false });
for (const name of ["addEventListener", "removeEventListener", "requestAnimationFrame", "cancelAnimationFrame"]) define(name, noop);
// The presence of this bridge selects the Steam profile. Writes go nowhere.
const saveText = fs.readFileSync(job.save, "utf8");
define("electron", { saves: { readLastSlot: async () => 1, readSave: async () => saveText, writeSave: async () => true,
  deleteSave: async () => true, writeLastSlot: async () => true, writeSlotName: async () => true } });

const exported = Object.values(await import(pathToFileURL(job.store)));
const folder = new URL("./", pathToFileURL(job.store));
const dataExports = (await Promise.all(fs.readdirSync(folder).filter(name => name.startsWith("data-")).map(name => import(new URL(name, folder))))).flatMap(Object.values);
const store = exported.find(value => typeof value?.getState === "function" && value.getState().challengeSketch);
const selectSlot = exported.filter(value => typeof value === "function" && /\.readLastSlot\(/.test(String(value)));
if (!store?.persist || selectSlot.length !== 1) throw Error("The game's store or slot loader could not be identified.");
if (await selectSlot[0]() !== 1) throw Error("The game did not select the copied slot.");
await store.persist.rehydrate();
if (!store.persist.hasHydrated()) throw Error("The game did not load the copied save.");

// Same starting point for both engines: no speedup, training or fight in progress. The game checks Seppuku on
// every frame, and this runner jumps from event to event, so Seppuku would come one event late. Leave it out.
const loaded = store.getState();
store.setState({ activeBattleSpeedupRemainingSeconds: 0, challengeCooldownUntil: 0, combatDiscoveryAnimation: null, queuedChallenge: null,
  autoChallengeActive: false, autoRetryActive: false, randomizerActive: false, cleanSlateActive: false, erasedSketchIds: new Set(),
  seppukuConfig: { ...loaded.seppukuConfig, enabled: false },
  trainingState: { ...loaded.trainingState, isActive: false },
  combatState: { ...loaded.combatState, isFighting: false, isPlayerDefeated: false, lastVictory: null } });
const base = store.getState();
// The game's own loop interval. From one second up its tick takes another path, which leaves out Time Acceleration.
const TICK_MS = 33;
const ZERO_TIMES = { startTime: 0, processedCombatTime: 0, lastPlayerAttackTime: 0, lastEnemyAttackTime: 0, lastRegenTick: 0, lastStatusTick: 0 };

const run = job.capture ? captureState : () => job.scenarios.map(job.production ? produce : simulate);
process.stdout.write(JSON.stringify(run()), () => process.exit(0));

function captureState() {
  const keys = ["playerStats", "fundamentals", "multiverse", "combatState", "trainingState", "skillLevels", "seppukuConfig", "erasedSketchIds",
    "glossaryUnlocks", "activeBattleSpeedupRemainingSeconds", "autoRetryActive", "autoChallengeActive", "queuedChallenge", "lastOpenedGameVersion"];
  return Object.fromEntries(keys.map(key => [key, base[key] instanceof Set ? [...base[key]] : base[key]]));
}

function simulate(scenario) {
  const { targetId, chainLength = 1 } = scenario;
  const opening = startFight(scenario);
  // The game draws from Math.random. An unrelated seeded generator keeps runs repeatable.
  Math.random = sfc32(`${job.seed}:${scenario.name}`);
  const outcomes = [], seconds = [], margins = [];
  let end = null;
  for (let fight = 0; fight < job.fights * chainLength; fight++) {
    // Auto Challenge goes on after a win. A new chain, a loss and a timeout start from the opening state.
    const goesOn = fight % chainLength > 0 && end.currentEnemyHp.lte(0) && end.currentPlayerHp.gt(0);
    end = runFight(goesOn ? continueFight(targetId, end) : opening, scenario.maxSeconds * 1000);
    const player = share(end.currentPlayerHp, store.getState().playerStats.maxHp), enemy = share(end.currentEnemyHp, end.enemyMaxHp);
    outcomes.push(enemy <= 0 ? 0 : player <= 0 ? 1 : 2);
    seconds.push(outcomes.at(-1) === 2 ? scenario.maxSeconds : end.processedCombatTime / 1000);
    margins.push(player - enemy);
  }
  return { name: scenario.name, outcomes, seconds, margins };
}

// Concept synthesis, through a Temporal Skip or the tick that runs while the game is open.
function produce({ state: patch, save, settled, skips, seconds = 0, policy }) {
  store.setState({ ...base, ...(save ? { timeSkipCharges: 1, fundamentals: { ...base.fundamentals, timeSkipsUnlocked: 1 } } : productionState(patch, skips)),
    autoBuyUnlocked: false, targetedRedrawActive: false }, true);
  if (settled) settle(settled, skips);
  const start = synthesisState();
  // The game buys Bridge milestones in a timer after the tick. Keep its timers and run them when they are due.
  const timers = [], realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay = 0) => { if (!delay) timers.push(callback); return 0; };
  try {
    const runTimers = () => {
      if (policy === "bridge") while (timers.length) timers.shift()();
      timers.length = 0;
    };
    // A skip checks no milestones, so ask for them as the next tick does.
    const bridge = () => {
      if (policy !== "bridge") return;
      for (let before = ""; before !== (before = JSON.stringify(store.getState().conceptMilestones));) {
        const state = store.getState();
        state.batchAdvanceMilestones(Object.keys(state.concepts).filter(currency =>
          (state.conceptMilestones[currency] ?? 0) < (state.maxReachedConceptMilestones[currency] ?? 0)));
      }
    };
    if (skips) bridge();
    for (let skip = 0; skip < skips; skip++) {
      const charges = store.getState().timeSkipCharges;
      store.getState().useTimeSkip();
      if (!(store.getState().timeSkipCharges < charges)) throw Error("The game did not use a Temporal Skip.");
      timers.length = 0;
      bridge();
    }
    const opened = store.getState().lastSaveTime;
    for (let elapsed = 0; elapsed < seconds * 1000;) {
      elapsed = Math.min(seconds * 1000, elapsed + TICK_MS);
      store.getState().tick(opened + elapsed);
      runTimers();
    }
    if (store.getState().lastSaveTime !== opened + seconds * 1000) throw Error("The game's tick did not advance its clock.");
  } finally { globalThis.setTimeout = realTimeout; }
  const end = synthesisState();
  return { start, end: { pending: end.pendingQuintessence, concepts: end.concepts, earned: end.totalEarnedCurrencies, milestones: end.conceptMilestones } };
}

// Let pending Q catch up with production before the comparison, then reach another Graphite milestone if asked.
function settle({ graphiteLevel }, skips) {
  store.setState({ timeSkipCharges: 1 });
  store.getState().useTimeSkip();
  const { conceptMilestones } = store.getState();
  store.setState({ timeSkipCharges: skips, ...(graphiteLevel && { conceptMilestones: { ...conceptMilestones, Graphite: graphiteLevel } }) });
}

function productionState({ universeId, effects, equipped, recycled, fundamentals, ...patch }, skips) {
  const Decimal = base.pendingQuintessence.constructor;
  const amounts = Object.fromEntries(["concepts", "totalEarnedCurrencies", "totalBattleEarnedCurrencies"].map(key =>
    [key, Object.fromEntries(Object.entries(patch[key]).map(([currency, value]) => [currency, new Decimal(value)]))]));
  for (const key of ["pendingQuintessence", "totalQuintessenceGained", "quintessencePinnacleMultiplier", "glossaryMultiplier"]) amounts[key] = new Decimal(patch[key]);
  return { ...patch, ...amounts, timeSkipCharges: skips, fundamentals: { ...base.fundamentals, ...fundamentals },
    multiverse: { ...base.multiverse, currentUniverseId: universeId, resolvedEffects: effects,
      collectibles: { ...base.multiverse.collectibles, equippedEffects: equipped, recycled } } };
}

// Everything the save holds that the forecast may read, without the functions of the store.
function synthesisState() {
  return JSON.parse(JSON.stringify(store.getState(), (key, value) => value instanceof Set ? [...value] : value));
}

function share(hp, max) {
  return Math.min(1, Math.max(0, hp.div(max).toNumber()));
}

// The game's Challenge button builds the opening state, including universe and eraser effects.
function startFight({ targetId, playerStats, universeId, erased, flowStateLevel, artist, chainLength, cleanSlate }) {
  const stats = { ...base.playerStats };
  for (const [key, value] of Object.entries(playerStats)) {
    if (typeof stats[key]?.plus !== "function") throw Error(`The game has no player stat ${key}.`);
    stats[key] = new stats[key].constructor(value);
  }
  store.setState({ ...base, playerStats: stats, sketchVictories: { ...base.sketchVictories, [targetId]: 0 },
    glossaryUnlocks: new Set([...base.glossaryUnlocks, targetId]), erasedSketchIds: new Set(erased ? [targetId] : []),
    gameMode: "standard", cleanSlateActive: Boolean(cleanSlate),
    // An Artist scenario starts as if its tool were bought and the Artist not beaten yet.
    multiverse: { ...base.multiverse, currentUniverseId: universeId,
      ...(artist && { currentUniverseArtistUnlocked: true, currentUniverseArtistDefeated: false, homeArtistDifficulty: artist.level }) },
    fundamentals: { ...base.fundamentals, flowStateLevel: flowStateLevel ?? base.fundamentals.flowStateLevel, ...cleanSlate } });
  store.getState().challengeSketch(targetId);
  // A first encounter waits for its animation. Skip it as the game's timer does.
  if (store.getState().combatDiscoveryAnimation) {
    store.setState({ combatDiscoveryAnimation: { type: "encounter", sketchId: targetId, blocking: false } });
    store.getState().challengeSketch(targetId);
    store.setState({ combatDiscoveryAnimation: null });
  }
  const state = store.getState().combatState;
  if (!state.isFighting || state.enemyId !== targetId) throw Error(`The game did not start a fight with ${targetId}.`);
  if (artist) checkArtist(artist.stats);
  // A chain earns Flow State with its first win.
  return { ...state, isInFlowState: flowStateLevel != null && !chainLength, ...ZERO_TIMES };
}

// The game starts the fight after a win from the finished one, with the time of that win. Clean Slate acts first.
function continueFight(targetId, end) {
  store.setState({ combatState: { ...end, lastVictory: { enemyId: targetId, time: Date.now() } } });
  store.getState().applyCleanSlate();
  store.getState().challengeSketch(targetId, true);
  const state = store.getState().combatState;
  if (state.encounterId === end.encounterId || !state.isInFlowState) throw Error(`The game did not go on fighting ${targetId}.`);
  return { ...state, ...ZERO_TIMES };
}

// The game builds the Artist when the fight starts. Its stats must match our table, not just give similar fights.
function checkArtist(expected) {
  const catalogs = [...exported, ...dataExports].filter(value => value?.["mv-artist"]?.stats);
  if (!catalogs.length) throw Error("The game's Artist could not be identified.");
  const stats = catalogs[0]["mv-artist"].stats;
  for (const key of new Set([...Object.keys(stats), ...Object.keys(expected)])) {
    const actual = Number(stats[key] ?? 0), wanted = expected[key] ?? 0;
    if (Math.abs(actual - wanted) > 1e-9 * Math.max(1, Math.abs(wanted))) throw Error(`Artist ${key}: the game has ${actual}, the simulator ${wanted}.`);
  }
}

// The combat tick takes the time to advance to, so a whole fight resolves without waiting. It returns early
// after a number of events and asks to be called again.
function runFight(template, limit) {
  const state = store.getState();
  state.combatState = { ...template, statuses: { player: { ...template.statuses.player }, enemy: {} }, pendingCombatEffects: [] };
  for (let calls = 0; calls < 100_000; calls++) {
    const { combatState } = state.consolidateCombatTick(limit, false);
    if (combatState) state.combatState = combatState;
    const fight = state.combatState;
    if (fight.currentEnemyHp.lte(0) || fight.currentPlayerHp.lte(0) || !fight.combatCatchupPending) return fight;
  }
  throw Error("The game's combat loop made no progress.");
}

function sfc32(text) {
  const seed = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 1];
  for (let i = 0; i < text.length; i++) seed[i % 3] = Math.imul(seed[i % 3] ^ text.charCodeAt(i), 0x01000193);
  let [a, b, c, d] = seed;
  const next = () => {
    const sum = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + sum | 0;
    return (sum >>> 0) / 0x100000000;
  };
  for (let i = 0; i < 20; i++) next();
  return next;
}
