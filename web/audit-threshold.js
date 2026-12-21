// @ts-check
// Shared by the browser form and the server. The game's Audit Threshold slider moves in steps of five from 5.
export const isAuditThreshold = n => Number.isSafeInteger(n) && n >= 5 && n % 5 === 0;

export const validAuditThresholds = ({ opening, opus }) => isAuditThreshold(opening) && isAuditThreshold(opus) && opus < opening;
