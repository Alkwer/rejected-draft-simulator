import assert from "node:assert/strict";
import test from "node:test";
import { inspectSteamFightHistory } from "../src/steam-fight-notifications.js";

const since = 1_000_000;
const win = { type: "VICTORY", message: "Pokonano Hyena Hulk!\n+2 zwycięstw", timestamp: since + 6200,
  action: { kind: "combat-log", encounterId: "combat-2", startTime: since + 35 } };
const loss = { type: "DEFEAT", message: "Defeated by Hyena Hulk! 7 second cooldown.", timestamp: since + 9000,
  action: { kind: "combat-log", encounterId: "combat-3", startTime: since + 7340 } };
function inspect(history, window = {}, state = {}) {
  return inspectSteamFightHistory({ meta: { savedAt: since + 10000 },
    state: { notificationHistory: history, ...state } }, { targetId: "hyena_hulk", since, ...window });
}

test("matches the first subsequent Hyena encounter by target, category, timing and slot window", () => {
  const history = [loss, win,
    { ...loss, message: "Defeated by Other Hyena Hulk! 8 second cooldown." },
    { ...win, action: { ...win.action, startTime: since - 10000 }, timestamp: since + 1 }];
  const match = inspect(history);
  assert.equal(match.outcome, "win");
  assert.equal(match.elapsedSeconds, 6.165);
  assert.deepEqual(match.evidence, { source: "steam-notification", encounterId: "combat-2",
    startedAt: win.action.startTime, notifiedAt: win.timestamp });
  assert.equal(inspect([loss]).elapsedSeconds, 1.66);
  assert.equal(inspect([loss], { until: since + 8000 }).status, "superseded");
  assert.equal(inspect([{ ...loss, type: "VICTORY" }]).status, "waiting");
  assert.equal(inspect([{ ...win, action: { ...win.action, startTime: since - 10000 } }]).status, "waiting");
  assert.equal(inspect([{ ...loss, message: "Pokonane przez Hyena Hulk! 7 sekundowe odnowienie." }]).outcome, "loss");
  assert.equal(inspect([{ ...win, message: "鬣狗浩克 已被击败！" }]).outcome, "win");
  assert.equal(inspect([loss, null, win]).evidence.encounterId, win.action.encounterId);
});

test("matches localized Marie Blurry results without accepting other opponents or categories", () => {
  const marie = { targetId: "marie_blur_ie" };
  const marieWin = { ...win, message: "Pokonano Rozmycie Marie!\r\n+2 zwycięstw" };
  const marieLoss = { ...loss, message: "Defeated by Marie Blurry! 7 second cooldown." };
  assert.equal(inspect([win, loss], marie).status, "waiting");
  assert.equal(inspect([marieWin, marieLoss]).status, "waiting");
  assert.deepEqual(inspect([win, marieWin], marie), inspect([win]));
  assert.equal(inspect([loss, marieLoss], marie).outcome, "loss");
  assert.equal(inspect([{ ...marieLoss, message: "Pokonane przez Rozmycie Marie! 7 sekundowe odnowienie." }], marie).outcome, "loss");
  assert.equal(inspect([{ ...marieWin, message: "模糊里夫人 已被击败！" }], marie).outcome, "win");
  assert.equal(inspect([{ ...marieWin, message: "Marie Blurry defeated!" }], marie).outcome, "win");
  assert.equal(inspect([{ ...marieWin, action: undefined }], marie).status, "missing-timing");
  assert.equal(inspect([{ ...marieWin, action: { ...marieWin.action, startTime: since - 1 } }], marie).status, "waiting");
  assert.equal(inspect([{ ...marieLoss, type: "VICTORY" }], marie).status, "waiting");
  assert.equal(inspect([{ ...marieLoss, message: "Defeated by Marie Blurry’s Double! 7 second cooldown." }], marie).status, "waiting");
  assert.equal(inspect([{ ...marieLoss, message: "Defeated by Marie Blurry!Duplicate! 7 second cooldown." }], marie).status, "waiting");
  assert.equal(inspect([marieLoss], { ...marie, until: marieLoss.timestamp }).status, "superseded");
  assert.equal(inspect([marieLoss], { targetId: "training_dummy_1" }).status, "unavailable");
});

test("missing timing, disabled notifications and rotated histories never invent a result", () => {
  for (const action of [null, { ...win.action, startTime: "100" }, { ...win.action, kind: "training" },
    { ...win.action, startTime: win.timestamp + 1 }]) {
    assert.equal(inspect([{ ...win, action }, loss]).status, "missing-timing");
  }
  assert.equal(inspect([], {}, { notificationSettings: { VICTORY: { inGame: false } } }).status, "settings");
  assert.equal(inspect(undefined).status, "unavailable");
  const general = { type: "GENERAL", timestamp: since + 1 };
  const full = [loss, ...Array(9).fill(general)];
  assert.equal(inspect(full).status, "history-gap");
  assert.equal(inspect(full.slice(0, 5), {}, { notificationStyle: "basic" }).status, "history-gap");
  assert.equal(inspect(full, { checkedThrough: since + 100 }).outcome, "loss");
});

test("matches additional sketches using the installed renderer's localized result templates", () => {
  assert.equal(inspect([{ ...win, message: "Pokonano Różowe okno!" }], { targetId: "rose_window" }).outcome, "win");
  assert.equal(inspect([{ ...loss, message: "小订书机 已被击败！", type: "VICTORY" }],
    { targetId: "little_stapler" }).outcome, "win");
  assert.equal(inspect([{ ...loss, message: "メビウスの帯に倒された！ 復活まで：7 秒" }],
    { targetId: "mobius_strip" }).outcome, "loss");
  assert.equal(inspect([{ ...win, message: "Rose Window defeated!" }], { targetId: "mobius_strip" }).status, "waiting");
});

test("recognizes expanded names and requires the verified defeat suffix for ambiguous prefixes", () => {
  assert.equal(inspect([{ ...win, message: "Darth Patates yenildi!" }], { targetId: "dark_tater" }).outcome, "win");
  assert.equal(inspect([{ ...loss, message: "被 被诅咒的提线木偶 击败了！ 休整 6.1 秒。" }],
    { targetId: "cursed_marionette" }).outcome, "loss");
  assert.equal(inspect([{ ...loss, message: "Defeated by Sponge Mob! (Dummy) 6.1 second cooldown." }],
    { targetId: "sponge_mob" }).status, "waiting");
  assert.equal(inspect([{ ...win, message: "Nascent Paragon (Dummy) defeated!" }], { targetId: "nascent_paragon" }).status, "waiting");
  assert.equal(inspect([{ ...loss, message: "Defeated by Nascent Paragon! 6.1 second cooldown." }],
    { targetId: "awakened_paragon" }).status, "waiting");
});

test("a matching notice cannot establish the first result when either outcome may be missing", () => {
  for (const [notice, state] of [
    [loss, { notificationSettings: { VICTORY: { inGame: false } } }],
    [win, { notificationSettings: { DEFEAT: { inGame: false } } }],
    [win, { combatLogUnlocked: false }],
  ]) {
    assert.deepEqual(inspect([notice], {}, state), { status: "settings" });
  }
});

test("a full history can retain older priority notices after evicting a Hyena result", () => {
  const older = Array.from({ length: 9 }, (_, index) => ({ type: "SKILL", timestamp: since - 100 + index }));
  assert.equal(inspect([win, ...older]).status, "history-gap");
  assert.equal(inspect([loss, ...older]).status, "history-gap");
  const sameLifetime = [...older.slice(1), { type: "GENERAL", timestamp: since - 1 }];
  assert.equal(inspect([loss, ...sameLifetime]).evidence.encounterId, loss.action.encounterId);
  const moreTimeForResults = { notificationSettings: { VICTORY: { priority: true }, DEFEAT: { priority: true } } };
  assert.equal(inspect([loss, ...older], {}, moreTimeForResults).evidence.encounterId, loss.action.encounterId);
});

test("a basic history can lose results to expiry below capacity", () => {
  const basic = { notificationStyle: "basic" };
  assert.equal(inspect([loss], {}, basic).status, "history-gap");
  assert.equal(inspect([], {}, basic).status, "history-gap");
  assert.equal(inspect([loss], { checkedThrough: since + 6000 }, basic).evidence.encounterId, loss.action.encounterId);
});
