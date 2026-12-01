import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";
import { Linter } from "eslint";
import { LEGACY_DATA_PATH } from "../src/game-data-update.js";
import { createRng } from "../src/rng.js";
import { readGameBundle } from "../src/sketch-data.js";

const REFERENCE = "main-B8xwsW5G.js";
const STORE_SHA256 = "1b5e218cac0ad1814416fde6dda961f4b9f2793a516461016e33c5eb36ca48e3";
const VENDOR_SHA256 = "6fabaabed98d508f462bc9a534e564e103fd57bf7b753851cbbaf926c53cbffb";
const TARGETS = ["duct_taped_banana", "rose_window", "mobius_strip", "abe_linkin", "vinchy", "joan_of_art",
  "free_draw_kahlo", "transcendent_paragon"];
const CONTROLLED_TARGET = "controlled_input";
const CONTROLLED_STATS = { maxHp: 1000, attack: 10, attackSpeed: 1000, regen: 5, minDamage: 100, maxDamage: 100, accuracy: 100 };
const USAGE = "Usage: node scripts/check-archived-web-combat.js --store <game-store-fxPIKm8H.js> --vendor <vendor-CVzstabW.js> [--seed <seed>] [--trace]";

try {
  const { values } = parseArgs({ options: {
    store: { type: "string" }, vendor: { type: "string" }, seed: { type: "string", default: "legacy-combat" },
    trace: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) console.log(USAGE);
  else {
    if (!values.store || !values.vendor) throw new Error(USAGE);
    const store = verifiedAsset(values.store, STORE_SHA256, "archived game store");
    const vendor = verifiedAsset(values.vendor, VENDOR_SHA256, "archived vendor bundle");
    const result = await checkCombat(store.toString("utf8"), vendor, values.seed, values.trace);
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

function verifiedAsset(file, expected, description) {
  const bytes = readFileSync(file);
  const content = bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes;
  assert.equal(createHash("sha256").update(content).digest("hex"), expected, `Unexpected SHA-256 for the ${description}.`);
  return content;
}

function parseStore(source) {
  let parsed;
  const linter = new Linter();
  const rules = {
    collect: {
      create(context) {
        return { Program() { parsed = context.sourceCode; } };
      },
    },
  };
  const messages = linter.verify(source, {
    languageOptions: { sourceType: "module", ecmaVersion: "latest" },
    plugins: { archive: { rules } },
    rules: { "archive/collect": "error" },
  });
  assert.ok(parsed && !messages.length, "Could not parse the archived combat store.");
  return parsed;
}

function extractCombat(source) {
  const { ast, scopeManager } = parseStore(source);
  const declarations = new Map();
  let tick;
  for (const statement of ast.body) {
    if (statement.type === "ImportDeclaration") {
      for (const { local } of statement.specifiers) declarations.set(local.name, { imported: true });
    } else if (statement.type === "FunctionDeclaration") {
      declarations.set(statement.id.name, { node: statement });
    } else if (statement.type === "VariableDeclaration") {
      for (const node of statement.declarations) {
        if (node.id.type !== "Identifier") continue;
        declarations.set(node.id.name, { node, kind: statement.kind });
        if (node.id.name === "Qe") {
          // The pinned store creates its state with two nested library calls.
          const factory = node.init.arguments[0].arguments[0];
          tick = factory.body.properties.find(property => property.key?.name === "consolidateCombatTick")?.value;
        }
      }
    }
  }
  assert.equal(tick?.type, "ArrowFunctionExpression", "The archived resolver entry point was not found.");
  const moduleScope = scopeManager.scopes.find(scope => scope.type === "module");
  const isModuleReference = reference => reference.resolved?.scope === moduleScope;
  const references = scopeManager.scopes.flatMap(scope => scope.references.filter(isModuleReference));
  const pending = new Set(scopeManager.acquire(tick).through.filter(isModuleReference).map(reference => reference.identifier.name));
  const imports = new Set();
  const collected = [];
  for (const name of pending) {
    const declaration = declarations.get(name);
    assert.ok(declaration, `Missing archived declaration ${name}.`);
    if (declaration.imported) imports.add(name);
    else {
      collected.push(declaration);
      for (const { identifier } of references) {
        if (identifier.range[0] >= declaration.node.range[0] && identifier.range[1] <= declaration.node.range[1]) {
          pending.add(identifier.name);
        }
      }
    }
  }
  assert.deepEqual([...imports].sort(), ["V", "l"], "Unexpected imported dependencies in the archived resolver.");
  const declarationSource = collected.sort((a, b) => a.node.range[0] - b.node.range[0])
    .map(({ node, kind }) => (kind ? kind + " " : "") + source.slice(...node.range) + ";").join("\n");
  return `${declarationSource}\nconst originalTick = ${source.slice(...tick.range)};\n({ tick: originalTick, attack: pt });`;
}

async function checkCombat(source, vendor, seed, includeTrace) {
  const extract = extractCombat(source);
  const { a: Decimal } = await import("data:text/javascript;base64," + vendor.toString("base64"));
  assert.equal(new Decimal("1e1000").exponent, 1000);
  const { sketches, dataMetadata } = readGameBundle(LEGACY_DATA_PATH);
  const decimal = value => new Decimal(value);
  const combatStats = stats => Object.fromEntries(Object.entries({ regen: 0, ...stats }).map(([key, value]) =>
    [key, typeof value === "number" ? decimal(value) : value]));
  const catalog = Object.fromEntries(TARGETS.map(id => {
    assert.ok(sketches[id], `Missing controlled encounter input for ${id}.`);
    const { stats, immunities, vulnerability } = sketches[id];
    return [id, { stats: combatStats({ ...stats, immunities, vulnerability }) }];
  }));
  let state;
  let recordDraws = false;
  const calls = [];
  const rng = createRng(seed);
  const generatedLines = extract.split("\n");
  const instrumentedMath = Object.create(Math);
  instrumentedMath.random = () => {
    if (recordDraws) {
      const location = new Error().stack?.split("\n")[2]?.match(/archived-combat-check:(\d+):(\d+)\)?$/);
      if (location) {
        const [, line, column] = location.map(Number);
        calls.push(generatedLines[line - 1].slice(Math.max(0, column - 54), column - 1));
      }
    }
    return rng();
  };
  // Use only supplied frame timestamps. Host scheduling cannot consume the game's CPU budget during a check.
  const performance = { now: () => 0 };
  const { tick, attack } = runInNewContext(extract, { l: Decimal, V: catalog, s: () => state, performance, Math: instrumentedMath },
    { filename: "archived-combat-check" });

  function prepare(targetId, options = {}) {
    const target = catalog[targetId].stats;
    const playerStats = options.playerStats ?? {
      ...combatStats({ attackSpeed: 1000, accuracy: 100, minDamage: 100, maxDamage: 100 }),
      maxHp: Decimal.max(target.attack.times(30), decimal(1)), attack: target.maxHp.times(0.08),
      regen: Decimal.max(target.attack.times(0.1), decimal(0)),
    };
    state = {
      playerStats, fundamentals: { timeAcceleration: 1 }, trainingState: { isActive: false }, skillLevels: {},
      disabledSkills: {}, glossaryUnlocks: new Set(), playthroughStats: {},
      combatState: {
        isFighting: true, isPlayerDefeated: false, enemyId: targetId, currentPlayerHp: playerStats.maxHp,
        currentEnemyHp: target.maxHp, enemyMaxHp: target.maxHp, statuses: options.statuses ?? { player: {}, enemy: {} },
        pendingCombatEffects: [], lastPlayerAttackTime: 0, lastEnemyAttackTime: 0, lastRegenTick: 0, lastStatusTick: 0,
      },
    };
  }

  function step(now) {
    const result = tick(now, true);
    state = { ...state, ...result };
    return Array.from(result.activeBattleLog ?? []);
  }

  function setupControlled(enemyStats, playerStats, statuses) {
    catalog[CONTROLLED_TARGET] = { stats: combatStats({ ...CONTROLLED_STATS, ...enemyStats }) };
    prepare(CONTROLLED_TARGET, { playerStats: combatStats({ ...CONTROLLED_STATS, ...playerStats }), statuses });
  }

  function health() {
    return { p: state.combatState.currentPlayerHp, e: state.combatState.currentEnemyHp };
  }

  // The modal formats large numbers. Use the actual HP delta only when a
  // single damage event explains the change and nothing else targets that side.
  function attributeDamage(batch, before, totals, ambiguous = { p: 0, e: 0 }) {
    const after = health();
    for (const side of ["p", "e"]) {
      const events = batch.filter(event => event.tgt === side);
      if (!events.some(event => event.type === "dmg")) continue;
      if (events.length !== 1) {
        ambiguous[side] += 1;
        continue;
      }
      const applied = Decimal.max(0, before[side]).minus(Decimal.max(0, after[side]));
      if (applied.lte(0)) continue;
      const name = events[0].sub || "direct hit";
      totals[side].set(name, (totals[side].get(name) ?? decimal(0)).plus(applied));
    }
  }

  const targets = TARGETS.map(id => {
    prepare(id);
    let events = 0;
    let frame = 0;
    const totals = { p: new Map(), e: new Map() };
    const ambiguous = { p: 0, e: 0 };
    const frames = [];
    for (; frame <= 15_000; frame += 20) {
      const before = health();
      const batch = step(frame);
      events += batch.length;
      attributeDamage(batch, before, totals, ambiguous);
      if (includeTrace && batch.length) frames.push({ frameMs: frame, events: batch, hpAfter: health() });
      if (state.combatState.currentPlayerHp.lte(0) || state.combatState.currentEnemyHp.lte(0)) break;
    }
    assert.ok(events > 0, `The archived resolver produced no game events for ${id}.`);
    const damage = Object.fromEntries(Object.entries(totals).map(([side, bySource]) =>
      [side, Object.fromEntries([...bySource].map(([name, value]) => [name, value.toString()]))]));
    return { id, events, elapsedMilliseconds: Math.min(frame, 15_000),
      finalHp: { player: health().p.toString(), enemy: health().e.toString() },
      isolatedAppliedDamageReceived: { player: damage.p, enemy: damage.e },
      unattributedDamageFrames: { player: ambiguous.p, enemy: ambiguous.e }, ...(includeTrace && { frames }) };
  });

  setupControlled();
  state.combatState.currentPlayerHp = decimal(800);
  state.combatState.currentEnemyHp = decimal(800);
  const delayedFrame = step(3006);
  assert.deepEqual(delayedFrame.map(event => event.type), [...Array(6).fill("dmg"), ...Array(6).fill("heal")]);
  assert.equal(state.combatState.lastRegenTick, 3003);
  assert.equal(state.combatState.lastStatusTick, 3006);

  setupControlled();
  assert.deepEqual(step(1000).map(event => event.s), ["p", "e"]);
  setupControlled({ maxHp: 1 }, { maxHp: 1 });
  assert.deepEqual(step(1000).map(event => event.s), ["p"]);
  assert.equal(health().p.toString(), "1");
  assert.ok(health().e.lt(0));
  setupControlled({ attackSpeed: 5000 });
  state.combatState.pendingCombatEffects = [{ id: "controlled-tie", time: 1000, type: "counter", target: "player", amount: decimal(10) }];
  assert.deepEqual(step(1000).map(event => [event.s, event.sub]), [["e", "counter"], ["p", undefined]]);

  setupControlled({ attackSpeed: 10_000, burnDamage: 10 }, { attackSpeed: 10_000, burnDamage: 10 },
    { player: { Burn: 1, Plague: 1 }, enemy: { Burn: 1, Plague: 1 } });
  state.combatState.currentPlayerHp = decimal(1);
  state.combatState.currentEnemyHp = decimal(1);
  step(1001); // Sample the regen frame separately so that Burn has an isolated HP delta.
  const beforeBurn = health();
  const lethalBatch = step(1002);
  const lethal = lethalBatch.filter(event => event.type === "dmg");
  const isolated = { p: new Map(), e: new Map() };
  attributeDamage(lethalBatch, beforeBurn, isolated);
  assert.equal(isolated.p.get("Burn")?.toString(), beforeBurn.p.toString());
  assert.equal(isolated.e.get("Burn")?.toString(), beforeBurn.e.toString());
  assert.deepEqual(lethal.map(event => event.sub), ["Burn", "Burn"]);
  assert.ok(state.combatState.currentPlayerHp.lt(0) && state.combatState.currentEnemyHp.lt(0));

  setupControlled({ attackSpeed: 5000, counter: 100, thornsChance: 100 }, { counter: 100, bleedChance: 100 },
    { player: {}, enemy: { Thorns: 1 } });
  const thorns = step(1000);
  assert.ok(thorns.some(event => event.sub === "Bleed") && thorns.some(event => event.sub === "Thorns"));
  assert.equal(state.combatState.pendingCombatEffects[0].time, 1200);
  const counter = step(1200);
  assert.ok(counter.some(event => event.sub === "counter") && counter.some(event => event.sub === "Bleed Recoil"));
  assert.equal(state.combatState.pendingCombatEffects.length, 0);

  setupControlled({ attackSpeed: 10_000, inspirationChance: 300 }, { attackSpeed: 10_000, inspirationChance: 300 },
    { player: { Inspiration: 119 }, enemy: { Inspiration: 119 } });
  state.fundamentals.inspirationCapBonus = 20;
  step(1002);
  assert.equal(state.combatState.statuses.player.Inspiration, 120);
  assert.equal(state.combatState.statuses.enemy.Inspiration, 122);

  setupControlled({}, { multiStrikeChance: 100 }, { player: { HotPotato: 1 }, enemy: {} });
  recordDraws = true;
  attack(state.playerStats, catalog[CONTROLLED_TARGET].stats, decimal(1000), decimal(1000), decimal(1000), decimal(1000),
    decimal(10), [], "enemy", state.combatState.statuses.player, state.combatState.statuses.enemy, false, true);
  assert.ok(calls[0]?.endsWith("Math.floor(Math."), "Expected Multistrike count draw first.");
  assert.ok(calls[1]?.includes("O-I+1"), "Expected Multistrike fractional draw second.");
  assert.ok(calls[2]?.includes("f.HotPotato") && calls[2]?.endsWith("const H=Math."), "Expected Hot Potato draw third.");
  const presentationDraw = calls.findIndex(site => site.endsWith("{id:Math."));
  const counterDraw = calls.findIndex(site => site.includes("s.counter"));
  assert.ok(presentationDraw > 2 && counterDraw > presentationDraw, "The damage presentation ID consumes RNG before Counter.");
  assert.ok(calls.filter(site => site.endsWith("{id:Math.")).length >= 2, "Multistrike emits multiple random presentation IDs.");
  return { reference: REFERENCE, inputCatalog: dataMetadata.gameVersion, seed, targets,
    checks: ["delayed_frame", "rng_order", "presentation_rng", "simultaneous_events", "lethal_attack_tie",
      "lethal_periodic", "counter_thorns", "inspiration_caps"], ...(includeTrace && { rngCallSites: calls }) };
}
