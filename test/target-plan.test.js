import assert from "node:assert/strict";
import test from "node:test";
import { describeTargetPlan, describeTargetRoute, pickTargets } from "../web/target-plan.js";

const target = { id: "boss", name: "Boss" };
const purchase = { stat: "maxHp", currency: "Charcoal", from: 8, to: 9 };
const best = { id: "wolf", name: "Wolf", wins: 2, upTo: false, seconds: 12.4, winRate: 1, directWinRate: 0.6, afterWinRate: 0.8, purchasePlans: [{ weight: 1, purchases: [purchase] }] };
const farm = (extra = {}) => ({ targetId: "boss", targetName: "Boss", trials: 200, maxBatchWins: 25, currentWinRate: 0.4, baseline: { winRate: 0.4, purchases: [] }, best: null, ...extra });
const analysis = ({ winRate = 0.4, decision = "farm_more", status = "available", recommendation = { action: "no_target_farm", farm: farm() }, ...extra } = {}) => ({
  target, targetBoardStatus: status, nextMoveGoal: "target", recommendation,
  result: { winRate, wins: winRate * 200, trials: 200, timeoutRate: 0, medianSeconds: 1.9, winRateCi95: { lower: 0, upper: 0.019 }, enemyHpLeft: { median: 1, closest: 0.97 } },
  strategicPlan: { approach: { decision, winRate: { target: 0.5, decision: "below_target" } } }, ...extra });

test("the headline names the target and where it stands", () => {
  const headline = options => describeTargetPlan(analysis(options)).headline;
  assert.equal(headline({ winRate: 0.9, decision: "ready_to_attempt" }), "Fight Boss");
  assert.equal(headline({ winRate: 0.9, decision: "ready_to_attempt", status: "absent" }), "Ready for Boss");
  assert.equal(headline(), "Not ready for Boss yet");
  assert.equal(headline({ winRate: 0 }), "Boss is out of reach for now");
  assert.equal(headline({ decision: "increase_trials" }), "Run more trials for Boss");
  assert.equal(headline({ status: "completed" }), "Boss reached its victory limit");
  // A preliminary answer has no plan yet and must not claim one.
  const early = describeTargetPlan(analysis({ strategicPlan: undefined }));
  assert.deepEqual([early.headline, early.route, early.goal], ["Boss", null, null]);
});

test("the sentence under it explains losses and doubt", () => {
  const lost = analysis({ winRate: 0 });
  assert.equal(describeTargetPlan(lost).lead, "No wins in 200 simulated fights. You last about 1.9s. The closest attempt left it at 97% HP.");
  lost.result.enemyHpLeft.closest = 0.9999;
  assert.match(describeTargetPlan(lost).lead, /No attempt did it real harm\.$/);
  // With timeouts the median is not how long the player lasts.
  lost.result.timeoutRate = 0.5;
  assert.doesNotMatch(describeTargetPlan(lost).lead, /You last/);
  const unsure = analysis({ decision: "increase_trials", assumedVictoryIds: ["wolf"] });
  Object.assign(unsure.strategicPlan.approach.winRate, { decision: "increase_trials", ci95Lower: 0.35, ci95Upper: 0.55 });
  assert.equal(describeTargetPlan(unsure).lead, "You won 80 of 200 simulated fights. The real chance is probably between 35.0% and 55.0%. Includes 1 assumed victory.");
});

test("a measured farm becomes steps with the chance after each", () => {
  const route = recommendation => describeTargetRoute(analysis({ recommendation }));
  const full = route({ action: "finish_first", farm: farm({ best }) });
  assert.equal(full.title, "Farm first");
  assert.deepEqual(full.steps.map(({ title, hint, winRate }) => [title, hint, winRate]), [
    ["Beat Wolf twice", "About 12 s", 0.6], ["Buy an upgrade", "With Charcoal", 0.8], ["Fight Boss", "80.0% win chance", 0.8]]);
  assert.equal(full.steps[1].detail, "Buy max HP (Charcoal), level 8 → 9.");
  // The next move fights at 50%. Only the player's own goal makes a farm optional, or too small to show.
  const fightTarget = (decision, afterWinRate) => describeTargetRoute(analysis({ recommendation: { action: "fight_target", farm: farm({ best: { ...best, afterWinRate } }) },
    strategicPlan: { approach: { winRate: { decision } } } }));
  assert.equal(fightTarget("ready", 0.8).title, "Optional farm first");
  assert.equal(fightTarget("ready", 0.42), null);
  assert.equal(fightTarget("below_target", 0.42).title, "Farm first");
  // Upgrades the player can already afford come before a farm that would help further.
  const buy = route({ action: "buy_upgrades", farm: farm({ best, baseline: { winRate: 0.7, purchases: [purchase] } }) });
  assert.deepEqual([buy.title, ...buy.steps.map(({ title }) => title)], ["Buy upgrades first", "Buy an upgrade", "Fight Boss"]);
  assert.match(buy.steps[1].detail, /Beating Wolf twice first could raise it to 80\.0%\.$/);
  const varied = route({ action: "finish_first", farm: farm({ best: { ...best, wins: 5, upTo: true,
    purchasePlans: [{ weight: 0.6, purchases: [purchase] }, { weight: 0.3, purchases: [{ ...purchase, to: 10 }] }] } }) });
  assert.equal(varied.steps[0].title, "Beat Wolf up to 5 times");
  assert.match(varied.steps[1].detail, /^The rewards vary\. In 60\.0% of batches buy max HP/);
  const opening = { meditation: { id: "eye", name: "Eye", stats: ["attack"] }, winRate: 0.1, seconds: 90, afterFirstWinRate: null, trials: 64 };
  assert.deepEqual(route({ action: "finish_first", farm: farm({ best: { ...best, opening, purchasePlans: [] } }) }).steps.map(({ title }) => title),
    ["Meditate on Eye", "Beat Wolf twice", "Fight Boss"]);
  assert.deepEqual(route({ action: "buy_upgrades", farm: farm({ baseline: { winRate: 0.7, purchases: [purchase] } }) }).steps.map(({ winRate }) => winRate), [0.7, 0.7]);
});

test("without a useful farm the route points to the tool that can still help", () => {
  assert.equal(describeTargetRoute(analysis()).action.opens, "#plannerRoute");
  assert.equal(describeTargetRoute(analysis({ status: "absent" })).action.opens, "#plannerRedraw");
  assert.equal(describeTargetRoute(analysis({ status: "completed" })), null);
  assert.equal(describeTargetRoute(analysis({ recommendation: { action: "fight_target", farm: farm() } })), null);
  // Another goal compares no farms for the target, and a farm for another target does not count.
  assert.equal(describeTargetRoute(analysis({ recommendation: { action: "farm" }, nextMoveGoal: "board" })).action.opens, "compare");
  assert.equal(describeTargetRoute(analysis({ recommendation: { action: "no_target_farm", farm: farm({ targetId: "other" }) } })), null);
});

test("quick picks list the board, then the matches of the filter", () => {
  const targets = ["wolf", "boss", "bat", "cat", "rat", "owl", "fox", "elk"].map(id => ({ id, name: id, searchText: `${id} scrap` }));
  assert.deepEqual(pickTargets(targets, " ", [{ id: "boss" }, { id: "gone" }, { id: "wolf" }]).map(({ id }) => id), ["boss", "wolf"]);
  assert.deepEqual(pickTargets(targets, "Bat Scrap", []).map(({ id }) => id), ["bat"]);
  assert.equal(pickTargets(targets, "scrap", []).length, 6);
});
