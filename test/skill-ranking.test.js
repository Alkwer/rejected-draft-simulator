import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { synthesisFixture } from "../fixtures/redraw-q-presets.js";
import { rankSkillsParallel } from "../src/q-presets-worker.js";
import { nextRedrawStart } from "../src/redraw-farm-plan.js";
import { farmFreshBoard } from "../src/redraw-q-presets.js";
import { evaluateSkillRank, rankSkillRows } from "../src/skill-ranking.js";
import { STEAM_SKILL_CATALOG } from "../src/steam-skill-catalog.js";
import { buyableSkillRanks, projectPostRedrawSkillPurchases, withSkillRank } from "../src/steam-skill-tree.js";
import { createWebServer } from "../src/web-server.js";
import { skillRankingText } from "../web/skill-ranking-text.js";

const skill = (id, effectType, effectPerLevel, baseCost, extra = {}) =>
  ({ id, name: id, maxLevel: 10, effectPerLevel, effectType, baseCost, costMultiplier: "10", parentId: null, ...extra });

function fixture() {
  const { sketches, state } = synthesisFixture();
  const tree = Object.fromEntries([
    skill("gain", "QUINTESSENCE_GAIN", 500, "1e29"),
    skill("dear", "QUINTESSENCE_GAIN", 500, "4e31"),
    skill("attack", "ATK_PERCENT", 100, "1e29"),
    skill("faster-buying", "AUTOBUY_SPEED", 1, "1e28"),
    skill("later", "QUINTESSENCE_GAIN", 500, "1e35"),
    skill("maxed", "QUINTESSENCE_GAIN", 1, "1", { maxLevel: 1 }),
    skill("off", "QUINTESSENCE_GAIN", 1, "1"),
    skill("child", "QUINTESSENCE_GAIN", 1, "1", { parentId: "gain" }),
    skill("collector", "QUINTESSENCE_GAIN", 1, "1", { sketchLockId: "unseen" }),
  ].map(node => [node.id, node]));
  return { sketches, state: { ...state, quintessence: "0", pendingQuintessence: "5e31", skillLevels: { maxed: "1" }, disabledSkills: { off: true },
    fundamentals: { ...state.fundamentals, quintessenceGain: 0 },
    multiverse: { currentUniverseId: "mv-original", homeArtistDifficulty: 0, resolvedEffects: {} }, [STEAM_SKILL_CATALOG]: tree } };
}

test("only unlocked, active skills below their cap can be ranked", () => {
  const { state, sketches } = fixture();
  assert.deepEqual(buyableSkillRanks(state, sketches).map(({ id, affordable }) => [id, affordable]),
    [["gain", "redraw"], ["dear", "redraw"], ["attack", "redraw"], ["faster-buying", "redraw"], ["later", null]]);
});

test("one more rank matches a real purchase and leaves the save and its Q alone", () => {
  const { state, sketches } = fixture();
  const before = structuredClone(state.fundamentals);
  const next = withSkillRank(state, "gain");
  const bought = projectPostRedrawSkillPurchases({ ...state, [STEAM_SKILL_CATALOG]: { gain: state[STEAM_SKILL_CATALOG].gain } },
    { sketches, alreadyRedrawn: true, budgetQuintessence: "1e29" }).state;
  assert.equal(bought.skillLevels.gain, "1");
  assert.deepEqual(next.fundamentals, bought.fundamentals);
  assert.equal(next.pendingQuintessence, "5e31");
  assert.deepEqual(state.fundamentals, before);
});

test("an attack level brings the Artist closer, a Quintessence level does not", () => {
  const { state, sketches } = fixture();
  const [base, attack, gain] = [null, "attack", "gain"].map(skill => evaluateSkillRank({ state, sketches, skill, boards: 1, qHorizonSeconds: 3600, seed: "rank" }));
  assert.ok(base.gaps[0] > 0 && attack.gaps[0] < base.gaps[0]);
  assert.deepEqual(gain.gaps, base.gaps);
});

test("the ranking puts cheap Q first and does not depend on the thread count", async () => {
  const { state, sketches } = fixture();
  // A beaten Artist leaves only Quintessence to rank, which keeps the test short.
  state.multiverse.currentUniverseArtistDefeated = true;
  const rank = workers => rankSkillsParallel({ state, sketches, boards: 3, qHorizonSeconds: 3600, seed: "rank", workers });
  const [one, two] = await Promise.all([rank(1), rank(2)]);
  assert.deepEqual(one, two);
  // The same gain costs 400 times more in "dear", and "later" is out of reach.
  assert.deepEqual(one.forQ, ["gain", "dear", "later"]);
  assert.equal(one.artistBoost, null);
  const row = id => one.rows.find(item => item.id === id);
  assert.equal(row("faster-buying").q.verdict, "same");
  assert.equal(row("later").affordable, null);
  assert.equal(row("gain").q.gain, row("dear").q.gain);

  const text = skillRankingText(one);
  assert.equal(text.tables.length, 1);
  assert.equal(text.tables[0].rows[0].skill, "gain, level 1");
  assert.match(text.tables[0].rows[0].price, /, 0\.20% of your Q$/);
  assert.match(text.tables[0].rows[2].price, /1996× your Q|2000× your Q/);
  assert.match(text.notes.join(" "), /2 other skills show no clear gain/);
});

test("a run ends at the chosen length, and its Artist check uses the stats reached by then", () => {
  const { state, sketches } = fixture();
  const start = nextRedrawStart(state, state.playerStats);
  const farm = deadlineSeconds => farmFreshBoard({ sketches, start, saved: state, board: ["r1", "r2", "f1"], maxSeconds: 60, deadlineSeconds });
  const whole = farm(Infinity);
  assert.deepEqual(farm(whole.seconds), whole);
  for (const share of [0.001, 0.5]) {
    const cut = farm(whole.seconds * share);
    assert.ok(cut.seconds <= whole.seconds * share + 1e-9);
    assert.ok(cut.maxed.length <= whole.maxed.length);
  }
  assert.deepEqual(farm(0).maxed, []);
});

test("a skill or save whose redraws never meet the minimums is not ranked", () => {
  const { state, sketches } = fixture();
  const impossible = { ...state, fundamentals: { ...state.fundamentals, targetedRedraw: 1 }, targetedRedrawMins: { framed: 1 }, multiverse: { ...state.multiverse, currentUniverseArtistDefeated: true } };
  const roughOnly = Object.fromEntries(Object.entries(sketches).filter(([, { rarity }]) => rarity === "rough"));
  assert.equal(evaluateSkillRank({ state: impossible, sketches: roughOnly, skill: null, boards: 1, qHorizonSeconds: 3600, seed: "x" }).incomplete, true);
  const plan = { status: "ok", budgetQ: "100", boards: 2, qHorizonSeconds: 3600, skills: [{ id: "a", name: "a", level: 0, cost: "1", affordable: "now" }] };
  const missed = { incomplete: true, q: [], gaps: [] };
  assert.match(rankSkillRows(plan, [missed, missed]).message, /Targeted Redraw minimums/);
  assert.deepEqual(rankSkillRows(plan, [{ q: [1, 1], gaps: [] }, missed]).forQ, []);
});

test("noise is not a gain, and a missing forecast hides its table", () => {
  const skills = ["steady", "noisy"].map(id => ({ id, name: id, level: 0, cost: "1", affordable: "now" }));
  const plan = { status: "ok", budgetQ: "100", boards: 4, qHorizonSeconds: 86_400, skills };
  const base = { q: [10, 11, 12, 13], gaps: [] };
  const steady = { q: [10.1, 11.11, 12.1, 13.09], gaps: [] }, noisy = { q: [12, 9, 14, 12], gaps: [] };
  const ranked = rankSkillRows(plan, [base, steady, noisy]);
  assert.deepEqual(ranked.forQ, ["steady"]);
  assert.equal(ranked.rows[1].q.verdict, "unclear");
  assert.deepEqual(skillRankingText(ranked).tables.map(({ title }) => title), ["More Quintessence"]);
  const missing = rankSkillRows(plan, [{ q: [null], gaps: [1] }, { q: [null], gaps: [1] }, { q: [null], gaps: [1] }]);
  assert.equal(missing.hasQ, false);
  assert.match(skillRankingText(missing).notes[0], /no Quintessence forecast/);
});

test("the Artist table shows how much less ATK and HP is needed", () => {
  const skills = [{ id: "attack", name: "Attack", level: 0, cost: "1", affordable: "now" }];
  const plan = { status: "ok", budgetQ: "100", boards: 3, qHorizonSeconds: 3600, skills };
  const text = skillRankingText(rankSkillRows(plan, [{ q: [1, 1, 1], gaps: [0.5, 0.6, 0.55] }, { q: [1, 1, 1], gaps: [0.4, 0.5, 0.45] }]));
  assert.deepEqual(text.tables.map(({ rows }) => rows.map(({ gain }) => gain)), [[], ["-20.6%"]]);
  assert.match(text.notes[0], /about 3\.5× your ATK/);
});

test("the ranking needs a full save and says when nothing can be bought", async () => {
  const { state, sketches } = fixture();
  assert.equal((await rankSkillsParallel({ state: null, sketches })).status, "unavailable");
  assert.equal((await rankSkillsParallel({ state: { ...state, quintessence: "?" }, sketches })).status, "unavailable");
  const empty = await rankSkillsParallel({ state: { ...state, [STEAM_SKILL_CATALOG]: {} }, sketches });
  assert.match(skillRankingText(empty).message, /No skill is unlocked/);
});

test("the ranking endpoint checks the run length before it starts", async t => {
  const server = createWebServer({ updateDataOnImport: false });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { state } = fixture();
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/skill-ranking`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ saveText: JSON.stringify({ meta: { profile: "steam" }, state }), qHorizonHours: 1000 }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /run length/);
});
