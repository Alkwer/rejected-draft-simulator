// @ts-check
import { isFullSteamSave, sketchIds, toNumber } from "./save.js";
import { remainingSketchVictories } from "./victory-limit.js";

export function visibleFarmSketchIds(state, sketches) {
  const roster = new Set(sketchIds(state?.availableSketches));
  const lookahead = toNumber(state?.fundamentals?.lookahead, NaN);
  if (!Number.isSafeInteger(lookahead) || lookahead < 0) return roster;
  // Steam applies lookahead in catalog order, before hiding or filtering maxed sketches.
  const ordered = Object.keys(sketches ?? {}).filter(id => roster.has(id));
  const lastWin = ordered.findLastIndex(id => toNumber(state.sketchVictories?.[id]) > 0);
  return new Set(ordered.slice(0, lastWin + 1 + lookahead));
}

/** Sketches drawn for this board that the game does not show yet. */
export function unrevealedSketchIds(state, sketches) {
  const visible = visibleFarmSketchIds(state, sketches);
  // An ID missing from the catalog has no known place in the order.
  return new Set((sketchIds(state?.availableSketches) ?? []).filter(id => sketches?.[id] && !visible.has(id)));
}

export function getSketchFightEligibility(sketch, state = {}) {
  if (!sketch?.id) {
    return { eligible: false, reason: "unknown_sketch", message: "The sketch is missing from the catalog." };
  }
  if (containsSketch(state.multiverse?.retiredSketchIds, sketch.id)) {
    return { eligible: false, reason: "retired_sketch", message: "The sketch is retired in this universe." };
  }
  if (containsSketch(state.hiddenSketches, sketch.id)) {
    return { eligible: false, reason: "hidden_sketch", message: "The sketch is hidden in this run." };
  }
  if (state.availableSketches != null && !containsSketch(state.availableSketches, sketch.id)) {
    return { eligible: false, reason: "sketch_not_available", message: "The sketch is unavailable in this run." };
  }
  if (remainingSketchVictories(state, sketch.id) <= 0) {
    return { eligible: false, reason: "max_victories", message: "The sketch has reached its victory limit." };
  }
  return { eligible: true, reason: null, message: null };
}

function containsSketch(value, id) {
  if (value instanceof Set) return value.has(id);
  if (Array.isArray(value)) return value.includes(id);
  if (typeof value === "string") return value.split(",").some((entry) => entry.trim() === id);
  return Boolean(value && typeof value === "object" && Object.values(value).includes(id));
}

export function isSketchToolUnlocked(state, tool) {
  return sketchToolUnlockState(state, tool) === "unlocked";
}

export function sketchToolUnlockState(state, tool) {
  if (!isFullSteamSave(state)) return "unlocked";
  const key = tool === "eraser" ? "preciseEraserUnlocked" : "rewardBoosterUnlocked";
  return state[key] === true ? "unlocked" : state[key] === false ? "locked" : "unknown";
}

const boosterTalents = new Map([["framed", "boosterFramed"], ["opus", "boosterOpus"], ["masterpiece", "boosterMasterpiece"]]);

export function boosterRestriction(sketch, state) {
  const unlockState = sketchToolUnlockState(state, "booster");
  if (unlockState !== "unlocked") return unlockState === "unknown" ? "booster_unlock_unknown" : "booster_locked";
  if (!isFullSteamSave(state) || ["scrap", "rough"].includes(sketch?.rarity)) return null;
  const talent = boosterTalents.get(sketch?.rarity);
  return talent && toNumber(state.fundamentals?.[talent]) > 0 ? null : "booster_rarity_locked";
}

export function getPreciseEraserEligibility(sketch, state = {}) {
  if (!sketch?.id) {
    return { eligible: false, reason: "unknown_sketch", message: "The sketch is missing from the catalog." };
  }
  const unlockState = sketchToolUnlockState(state, "eraser");
  if (unlockState === "unknown") {
    return { eligible: false, reason: "eraser_unlock_unknown", message: "The save does not report whether Precise Eraser is unlocked." };
  }
  if (unlockState === "locked") {
    return { eligible: false, reason: "eraser_locked", message: "Precise Eraser is still locked in this save." };
  }
  const rarity = String(sketch?.rarity ?? "").toLowerCase();

  if (rarity === "opus" && !hasOpusEraser(state)) {
    return {
      eligible: false,
      reason: "opus_eraser_not_unlocked",
      message: "Precise Eraser on Opus targets requires the Opus Eraser talent.",
    };
  }

  if (rarity === "masterpiece" && !(isFullSteamSave(state) && toNumber(state.fundamentals?.masterpieceEraser) > 0)) {
    return {
      eligible: false,
      reason: "masterpiece_not_eligible",
      message: isFullSteamSave(state) ? "Precise Eraser on Masterpiece targets requires the Masterpiece Eraser talent."
        : "Precise Eraser is unavailable for Masterpiece targets in this game bundle.",
    };
  }
  if (isFullSteamSave(state) && !["scrap", "rough", "framed", "opus", "masterpiece"].includes(rarity)) {
    return { eligible: false, reason: "eraser_rarity_ineligible", message: "Precise Eraser cannot be used on this rarity." };
  }

  return {
    eligible: true,
    reason: null,
    message: null,
  };
}

function hasOpusEraser(state = {}) {
  if (toNumber(state.fundamentals?.opusEraser) > 0) return true;
  if (isDisabled(state.disabledSkills, "fund-opus-eraser")) return false;
  return toNumber(state.skillLevels?.["fund-opus-eraser"]) > 0;
}

function isDisabled(disabledSkills, id) {
  if (!disabledSkills) return false;
  if (disabledSkills instanceof Set) return disabledSkills.has(id);
  if (Array.isArray(disabledSkills)) return disabledSkills.includes(id);
  if (typeof disabledSkills === "object") return Boolean(disabledSkills[id]);
  return false;
}
