import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createFightJournal } from "../src/fight-journal.js";
import { chanceAtMost, judgeFights, orderFights, summarizeCalibration, summarizeFights } from "../src/fight-journal-model.js";
import { runSimulationJob } from "../src/simulation-job-worker.js";
import { readFightResults } from "../src/steam-fight-notifications.js";
import { createWebServer } from "../src/web-server.js";
import { calibrationSummary, fightJournalStatus, fightVerdict, forecastWins } from "../web/fight-journal-text.js";

const T0 = 1_798_000_000_000;
const player = { maxHp: 100, attack: 10, attackSpeed: 1000, accuracy: 100 };
// Each fight costs 40 of 100 health, so a fresh player wins two in a row and loses the third.
const wall = { id: "stick man", name: "Stick Man", rarity: "scrap", stats: { maxHp: 45, attack: 10, attackSpeed: 1000, accuracy: 100 } };
const sketches = { "stick man": wall };

function notice(number, type, start, end, message = type === "VICTORY" ? "Stick Man defeated!" : "Defeated by Stick Man! 9.3 second cooldown.") {
  return { id: `n${number}`, type, message, timestamp: T0 + end, action: { kind: "combat-log", encounterId: `combat-${number}`, startTime: T0 + start } };
}
function save(savedAt, notices, extra = {}) {
  return { meta: { profile: "steam", slot: 1, savedAt: T0 + savedAt, gameVersion: "v0.9782" }, version: 88, state: {
    saveProfile: "steam", redrawCount: 3, lastRedrawTime: 1, playerStats: player, fundamentals: {}, glossaryUnlocks: ["stick man"],
    multiverse: { currentUniverseId: "mv-original" }, combatLogUnlocked: true, notificationHistory: notices,
    autoChallengeActive: true, autoChallengeUnlocked: true, ...extra } };
}
const chain = [notice(8, "DEFEAT", 0, 900), notice(9, "VICTORY", 10_000, 15_000), notice(10, "VICTORY", 15_000, 20_000),
  notice(11, "DEFEAT", 20_001, 23_000)];

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-fights-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("results come from notifications, oldest first, with reward lines ignored", () => {
  const results = readFightResults(save(30_000, [notice(3, "DEFEAT", 5000, 6000), notice(2, "VICTORY", 1000, 5000, "Stick Man defeated!\n+38 Victories (Overkill)"),
    notice(4, "VICTORY", 7000, 8000, "Nobody defeated!"), { type: "GLOSSARY", message: "x", timestamp: T0 }, { type: "VICTORY", message: "Stick Man defeated!", timestamp: T0 }]));
  assert.deepEqual(results.map(({ encounterId, targetId, outcome }) => [encounterId, targetId, outcome]),
    [["combat-2", "stick man", "win"], ["combat-3", "stick man", "loss"], ["combat-4", null, "win"]]);
});

test("a fight starts fresh after a loss and continues after a win, unless a fight is missing", () => {
  const results = readFightResults(save(0, [...chain, notice(13, "VICTORY", 40_000, 41_000), notice(14, "VICTORY", 45_000, 46_000)]));
  const { fights, last } = orderFights(results, null);
  assert.deepEqual(fights.map(({ start }) => start), ["unknown", "fresh", "continued", "continued", "unknown", "unknown"]);
  assert.deepEqual(fights.map(({ flow }) => flow), [false, false, true, true, false, true]);
  assert.deepEqual(orderFights(results, last).fights, []);
});

test("the forecast follows the health carried from fight to fight, also across two reads", () => {
  const before = save(5000, []);
  const after = save(30_000, chain);
  const { fights } = orderFights(readFightResults(after), null);
  const { judged } = judgeFights({ before, after, sketches, fights });
  assert.equal(judged.length, 3);
  assert.ok(judged[0].low > 0.99 && judged[1].low > 0.99, JSON.stringify(judged));
  assert.equal(judged[2].low, 0);
  assert.ok(judged[2].high < 0.01);
  const first = judgeFights({ before, after, sketches, fights: fights.slice(0, 2) });
  const second = judgeFights({ before, after, sketches, fights: fights.slice(2), carried: first.carried });
  assert.deepEqual([...first.judged, ...second.judged].map(({ outcome, high }) => [outcome, high > 0.5]), judged.map(({ outcome, high }) => [outcome, high > 0.5]));
  // Without the earlier health the later fights have no forecast.
  assert.deepEqual(judgeFights({ before, after, sketches, fights: fights.slice(2) }), { judged: [], carried: null });
});

test("without an automatic mode in both saves a quick fight after a win is not judged", () => {
  const manual = { autoChallengeActive: false };
  const { fights } = orderFights(readFightResults(save(30_000, chain)), null);
  for (const [first, second] of [[manual, manual], [{}, manual], [manual, {}]]) {
    const { judged } = judgeFights({ before: save(5000, [], first), after: save(30_000, chain, second), sketches, fights });
    assert.deepEqual(judged.map(({ at }) => at - T0), [15_000]);
  }
  const { judged } = judgeFights({ before: save(5000, [], { ...manual, autoRetryActive: true, autoRetryUnlocked: true }),
    after: save(30_000, chain, { ...manual, autoRetryActive: true, autoRetryUnlocked: true }), sketches, fights });
  assert.equal(judged.length, 3);
});

test("a fight keeps its Battle Speedup, and is skipped when the speedup changed around it", () => {
  // Winning takes five seconds at normal speed. Seppuku ends the fight after three.
  const build = { playerStats: { ...player, maxHp: 1e6 }, fundamentals: { battleSpeedupRate: 10 },
    skillLevels: { "fund-seppuku": 1 }, seppukuConfig: { enabled: true, rules: [{ conditions: [{ stat: "timeInBattle", threshold: 3 }] }] } };
  const at = (time, remaining, stored = 100) => save(time, [], { ...build, activeBattleSpeedupRemainingSeconds: remaining, battleSpeedupSeconds: stored });
  const fight = { encounterId: "combat-9", targetId: "stick man", outcome: "win", startedAt: T0 + 12_000, endedAt: T0 + 12_500, start: "fresh", flow: false };
  const judge = (before, after, extra) => judgeFights({ before, after, sketches, fights: [fight], ...extra }).judged;
  assert.equal(judge(at(10_000, 60), at(20_000, 50))[0].low > 0.99, true);
  assert.equal(judge(at(10_000, 1), at(20_000, 0)).length, 1);
  assert.equal(judge(at(10_000, 0), at(20_000, 55)).length, 0);
  assert.equal(judge(at(10_000, 60), at(20_000, 0)).length, 0);
  assert.equal(judge(at(10_000, 0, 100), at(20_000, 0, 40)).length, 0);
  assert.equal(judge(at(13_000, 0), at(20_000, 0), { speedupEnd: T0 + 12_200 }).length, 0);
  assert.equal(judge(at(13_000, 0), at(20_000, 0), { speedupEnd: T0 + 11_000 }).length, 1);
});

test("the range covers the builds of both saves", () => {
  const stronger = { ...player, maxHp: 1000 };
  const before = save(0, [], { playerStats: { ...player, attack: 0, maxHp: 10 } });
  const { judged: [fight] } = judgeFights({ before, after: save(9000, [], { playerStats: stronger }), sketches,
    fights: [{ encounterId: "combat-1", targetId: "stick man", outcome: "win", startedAt: 1, endedAt: 2, start: "fresh", flow: false }] });
  assert.deepEqual([fight.low, fight.high], [0, 1]);
});

test("the tail probability matches the binomial distribution", () => {
  assert.ok(Math.abs(chanceAtMost(Array(10).fill(0.5), 2) - 56 / 1024) < 1e-12);
  assert.ok(Math.abs(chanceAtMost([0.2, 0.5, 0.9], 0) - 0.8 * 0.5 * 0.1) < 1e-12);
  assert.deepEqual([chanceAtMost([0.5], -1), chanceAtMost([0.5], 1)], [0, 1]);
});

test("a full journal keeps its tail probability exact without slowing down", () => {
  // The plain calculation over every win count, as a reference.
  const reference = (chances, count) => {
    const totals = [1, ...Array(count).fill(0)];
    for (const chance of chances) {
      for (let wins = count; wins > 0; wins -= 1) totals[wins] = totals[wins] * (1 - chance) + totals[wins - 1] * chance;
      totals[0] *= 1 - chance;
    }
    return totals.reduce((sum, value) => sum + value, 0);
  };
  const mixed = Array.from({ length: 2000 }, (_, index) => (index * 37 % 101) / 100);
  for (const count of [0, 850, 920, 990, 1100, 1999]) assert.ok(Math.abs(chanceAtMost(mixed, count) - reference(mixed, count)) < 1e-12, `count ${count}`);
  assert.ok(Math.abs(chanceAtMost([0, 1, 1, 0.5], 2) - 0.5) < 1e-12);
  assert.equal(chanceAtMost([1, 1, 1], 2), 0);
  const started = performance.now();
  const half = chanceAtMost(Array(24_000).fill(0.51), 12_000);
  assert.ok(half > 0.0005 && half < 0.0015);
  // The quadratic version needed seconds here.
  assert.ok(performance.now() - started < 1000);
});

test("only a gap that luck cannot explain is marked", () => {
  const fights = (targetId, count, wins, low, high = low) => Array.from({ length: count }, (_, index) => ({ at: index, targetId, outcome: index < wins ? "win" : "loss", seconds: 1, low, high }));
  const { rows, total } = summarizeFights([...fights("even", 40, 22, 0.5), ...fights("worse", 40, 5, 0.5), ...fights("better", 40, 38, 0.4),
    ...fights("wide", 40, 5, 0.1, 0.9), ...fights("sure", 3000, 3000, 0.998, 1), ...fights("few", 3, 0, 0.99)]);
  assert.deepEqual(rows.filter(row => row.differs).map(row => row.targetId).sort(), ["better", "worse"]);
  assert.equal(total.fights, 3163);
  assert.equal(fightVerdict(rows.find(row => row.targetId === "worse")), "Fewer wins than forecast");
  assert.equal(fightVerdict(rows.find(row => row.targetId === "better")), "More wins than forecast");
  assert.equal(fightVerdict(rows.find(row => row.targetId === "few")), "Too few fights");
  assert.equal(forecastWins(rows.find(row => row.targetId === "wide")), "4.0–36.0");
});

test("calibration groups every opponent by forecast and finds a shared error", () => {
  const fights = (count, wins, low, high = low) => Array.from({ length: count }, (_, index) => ({ at: index, targetId: `t${index}`, outcome: index < wins ? "win" : "loss", seconds: 1, low, high }));
  const bands = summarizeCalibration([...fights(100, 40, 0.65), ...fights(50, 22, 0.4, 0.48), ...fights(20, 20, 1), ...fights(2, 0, 0)]);
  assert.deepEqual(bands.map(({ from, fights: count, wins, differs }) => [from, count, wins, differs]),
    [[0, 2, 0, false], [0.4, 50, 22, false], [0.6, 100, 40, true], [0.9, 20, 20, false]]);
  assert.ok(bands[2].lower < 0.4 && bands[2].upper > 0.4);
  assert.match(calibrationSummary(bands), /60–70%: fewer wins than forecast/);
  assert.match(calibrationSummary(bands.filter(band => !band.differs)), /agrees/);
  assert.match(calibrationSummary(bands.slice(0, 1)), /at least 5 fights/);
  assert.deepEqual(summarizeCalibration([]), []);
});

test("the journal records each fight once and survives a restart, a redraw and a cut line", async t => {
  const root = tempDir(t);
  const options = { root, getSketches: () => sketches, judge: (input, { signal }) => runSimulationJob("judge-fights", input, { signal }) };
  const journal = createFightJournal(options);
  assert.deepEqual(await journal.observe(save(9000, chain.slice(0, 1))), []);
  assert.equal((await journal.observe(save(16_000, chain.slice(0, 2)))).length, 1);
  assert.equal((await journal.observe(save(16_000, chain.slice(0, 2)))).length, 0);
  assert.equal((await journal.observe(save(24_000, chain))).length, 2);
  fs.appendFileSync(path.join(root, "fights.jsonl"), '\n{"targetId":"stick m');
  const again = createFightJournal(options);
  // The first save after a restart has no earlier build to compare with.
  assert.deepEqual(await again.observe(save(24_000, chain)), []);
  const redrawn = [...chain, notice(12, "VICTORY", 33_000, 38_000)];
  assert.deepEqual(await again.observe(save(39_000, redrawn, { redrawCount: 4 })), []);
  const { rows, total, notifications } = again.overview();
  assert.deepEqual([total.fights, total.wins, rows[0].name, notifications], [3, 2, "Stick Man", true]);
  const newer = createFightJournal({ ...options, model: "next" }).overview();
  assert.deepEqual([newer.total.fights, newer.other], [0, 3]);
});

test("a failed forecast is reported and the next save goes on", async t => {
  const errors = [];
  const saves = [save(9000, chain.slice(0, 1)), save(16_000, chain.slice(0, 2)), save(24_000, chain)];
  let calls = 0;
  const journal = createFightJournal({ root: tempDir(t), getSketches: () => sketches, changed: () => true, readSave: () => saves.shift() ?? null,
    onError: error => errors.push(error.message), judge: input => { if (!calls++) throw Error("worker failed"); return judgeFights(input); } });
  for (let read = 0; read < 3; read += 1) await journal.poll();
  assert.deepEqual(errors, ["worker failed"]);
  // The lost fight leaves the next start unknown.
  assert.equal(journal.overview().total.fights, 0);
});

test("the status says what stops the recording", () => {
  const empty = { total: { fights: 0 }, rows: [], watching: true, notifications: true, other: 0, model: "37", game: "v1" };
  assert.match(fightJournalStatus(empty).join(" "), /after your next defeat/);
  assert.match(fightJournalStatus({ ...empty, notifications: false }).join(" "), /Unlock the Combat Log/);
  assert.match(fightJournalStatus({ ...empty, watching: false, other: 2 }).join(" "), /launcher.*2 older fights are left out/);
});

test("the server returns the comparison", async t => {
  const dir = tempDir(t);
  const server = createWebServer({ steamSaveDir: dir, fightJournalDir: path.join(dir, "journal") });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/fight-journal`);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual([body.ok, body.watching, body.rows, body.since], [true, false, [], null]);
});
