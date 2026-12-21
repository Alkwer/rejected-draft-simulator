// @ts-check
export const REDRAW_MINIMUM_RARITIES = ["scrap", "rough", "framed", "opus", "masterpiece"];

export function validRedrawMinimums(minimums) {
  return minimums == null || typeof minimums === "object" && !Array.isArray(minimums) &&
    Object.entries(minimums).every(([rarity, amount]) => REDRAW_MINIMUM_RARITIES.includes(rarity) &&
      Number.isSafeInteger(amount) && amount >= 0 && amount <= 100);
}
