// @ts-check
/** Whether the target was drawn for this board. The farm planners can also plan how to reveal it. @param {string | undefined} status */
export const isOnBoard = status => status === "available" || status === "unrevealed";
