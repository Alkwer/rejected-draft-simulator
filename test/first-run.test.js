import assert from "node:assert/strict";
import test from "node:test";
import { tipPosition } from "../web/first-run.js";

const card = { width: 350, height: 160 };
const viewport = { width: 1440, height: 900 };

test("a tip takes the first preferred side with room", () => {
  const board = { left: 30, top: 90, right: 390, bottom: 750 };
  assert.deepEqual(tipPosition(board, card, viewport, ["left", "right"]), { left: 406, top: 90 });
  assert.deepEqual(tipPosition(board, card, viewport, ["top", "bottom"]), { left: 1074, top: 724 });
});

test("a tip beside a tall or scrolled anchor stays on screen", () => {
  const tall = { left: 30, top: -400, right: 390, bottom: 1400 };
  assert.deepEqual(tipPosition(tall, card, viewport, ["right"]), { left: 406, top: 16 });
  const low = { left: 30, top: 850, right: 390, bottom: 890 };
  assert.deepEqual(tipPosition(low, card, viewport, ["bottom", "right"]), { left: 406, top: 724 });
});

test("a tip without a free side goes to the bottom right corner", () => {
  const wide = { left: 0, top: 0, right: 1440, bottom: 900 };
  assert.deepEqual(tipPosition(wide, card, viewport, ["left", "right", "top", "bottom"]), { left: 1074, top: 724 });
});
