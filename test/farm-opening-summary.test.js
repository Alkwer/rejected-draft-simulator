import assert from "node:assert/strict";
import test from "node:test";
import { describeFarmOpening } from "../web/target-farm-summary.js";

test("the farm instruction distinguishes the meditation source, first fight and rematch", () => {
  const opening = { winRate: 0.06, seconds: 2140, afterFirstWinRate: 0.59,
    meditation: { name: "Study", stats: ["armor", "regen"] } };
  const text = describeFarmOpening("Helper", opening);
  assert.match(text, /gold on Study for armor and regen/);
  assert.match(text, /first win against Helper.*6.0%.*36 min on average/);
  assert.match(text, /next attempt.*59.0%/);
  const lastWin = describeFarmOpening("Helper", { ...opening, meditation: undefined, afterFirstWinRate: null });
  assert.doesNotMatch(lastWin, /gold|next attempt/);
});
