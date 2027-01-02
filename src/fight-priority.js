// @ts-check
/** The game's number for a sketch without one. It sorts after every number a player can set. */
const UNNUMBERED = 9;

/**
 * Where Auto-Advance puts a sketch: lower numbers first, 0 is skipped.
 * @param {Record<string, unknown> | null | undefined} priorities @param {string} id
 */
export function fightPriority(priorities, id) {
  const value = priorities?.[id];
  return typeof value === "number" ? value : UNNUMBERED;
}
