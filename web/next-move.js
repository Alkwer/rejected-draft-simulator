// @ts-check
/** What to do next, in the words shared by the dashboard and the overlay. */
import { boardWinChance } from "./board-odds.js";
import { isOnBoard } from "./board-status.js";
import { decisionTone } from "./decision-tone.js";
import { RARE_WINS_UNCERTAIN, ROUTES_INCOMPLETE } from "./framed-q-summary.js";
import { formatNumber, percent, seconds } from "./number-format.js";
import { describeBrushHints } from "./run-journal-text.js";

/** The board row of the opponent named by the recommended action, if there is one. @param {any} analysis */
export function actionFight({ nextAction, recommendation, activeSketches = [] }) {
  const id = nextAction?.targetId ?? recommendation?.targetId;
  const row = activeSketches.find((/** @type {any} */ item) => item.id === id);
  // A Q route is titled "Farm A → B", and its target is the fight to start with.
  const named = recommendation?.action === "farm_for_q" || nextAction?.title.endsWith(` ${row?.name}`);
  return row && named ? row : null;
}

/** @param {any} analysis */
export function describeNextMove(analysis) {
  const action = analysis?.nextAction;
  if (!action) return null;
  const row = actionFight(analysis);
  const meditation = analysis.recommendation?.farm?.best?.opening?.meditation;
  const canCheckRoute = action.type === "no_target_farm" && isOnBoard(analysis.targetBoardStatus)
    && Array.isArray(analysis.longFarmBoosters);
  /** @type {[string, string][]} */
  const stats = [];
  if (row) {
    stats.push(["Win chance", boardWinChance(row)]);
    // Names the second odds figure so nobody has to guess which one a percentage means.
    if (row.chained) stats.push(["With Auto Challenge", percent(row.chained.winRate)]);
    if (row.p90Seconds != null) stats.push(["90% of fights end within", seconds(row.p90Seconds, row.p90Censored)]);
    if (Number(row.maxVictories) > 0) stats.push(["Victories so far", `${formatNumber(row.totalVictories)}/${formatNumber(row.maxVictories)}`]);
  }
  // The numbers beside the title already show the chance and time, so the sentence keeps only the reasoning.
  const reasoning = action.summary ?? (row ? action.detail.replace(/^Win chance .+? · p90 .+?\.(?=\s|$)\s*/, "") : action.detail);
  return {
    label: analysis.nextMoveGoal === "target" ? `Next move for ${analysis.target.name}` : "Next move",
    title: canCheckRoute ? "Check this board before farming" : action.title,
    tone: canCheckRoute ? "neutral" : decisionTone(action),
    reasoning,
    /** How this run stands against the goal when the move itself does not say it. */
    goalNote: action.goalNote ?? "",
    assumptions: action.assumptions ?? "",
    /** Caveats the reasoning does not already state. */
    evidence: [
      ...(action.evidence ?? []).map((/** @type {string} */ line) => reasoning.endsWith(RARE_WINS_UNCERTAIN)
        ? line.replace(RARE_WINS_UNCERTAIN, "").trimEnd() : line),
      ...(analysis.recommendation?.qPlan?.routesComplete === false ? [ROUTES_INCOMPLETE] : []),
    ],
    /** The sketch to draw. */
    subject: row ?? (meditation && action.title.endsWith(` ${meditation.name}`) ? meditation : null),
    stats,
    batch: action.batch ? describeBatch(action.batch) : "",
    /** A change of Brushes that clearly pays. */
    brushes: describeBrushHints(analysis.brushHints),
    canCheckRoute,
  };
}

/** @param {{ wins: number, upTo?: boolean }} batch */
const describeBatch = ({ wins, upTo }) => wins === 1 ? "Win 1 fight." : `Win ${upTo ? "up to" : "about"} ${wins} fights.`;
