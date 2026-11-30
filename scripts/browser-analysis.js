import assert from "node:assert/strict";

// Playwright buffers the stream. Verify the phases and their agreement.
export async function completedAnalysis(pendingResponse) {
  const response = await pendingResponse;
  assert.equal(response.status(), 200);
  const records = (await response.text()).trimEnd().split("\n").map((line) => JSON.parse(line));
  const request = response.request().postDataJSON();
  const hasRoster = !request.expectedSaveHash && !request.expectedCatalogHash && !request.expectedModelVersion;
  const roster = hasRoster ? records.shift().roster : null;
  assert.equal(records.length, 3);
  const [odds, { primary }, complete] = records;
  assert.equal(complete.ok, true, complete.error);
  if (hasRoster) assert.deepEqual(roster.map(row => row.id).sort(), odds.board.map(row => row.id).sort());
  assert.deepEqual(odds.board, primary.activeSketches);
  if (request.nextMoveGoal === "board" && primary.nextAction) {
    assert.deepEqual(odds.boardDecision.nextAction, primary.nextAction);
    assert.deepEqual(odds.boardDecision.recommendation, primary.recommendation);
  }
  assert.ok(Number.isInteger(complete.queueWaitMs) && complete.queueWaitMs >= 0);
  assert.equal(odds.queueWaitMs, complete.queueWaitMs);
  for (const key of ["target", "result", "report", "baseStats", "statSource", "finalStats", "bundle"]) {
    assert.deepEqual(primary[key], complete.analysis[key]);
  }
  return complete;
}
