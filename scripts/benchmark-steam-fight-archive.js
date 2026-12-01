import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createSteamFightMonitor, handleSteamFightRequest, listSteamFights } from "../src/steam-fight-log.js";

const sizes = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [100, 1000, 10000];
if (sizes.some(size => !Number.isSafeInteger(size) || size < 1)) throw new Error("Provide positive archive sizes.");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rd-archive-benchmark-"));
try {
  for (const size of sizes) {
    const root = path.join(dir, String(size));
    const target = { id: "hyena_hulk", name: "Hyena Hulk" };
    const forecast = {
      modelVersion: 24, dataMetadata: { buildId: "26933131" }, target, trials: 1000, maxSeconds: 300,
      probabilities: { win: 0.25, loss: 0.75, timeout: 0 },
      duration: { medianSeconds: 6, p10Seconds: 5, p90Seconds: 7 },
      assumptions: { combatSpeedMultiplier: 1, steam: { universeId: "mv-original" } },
      player: { maxHp: 100, attack: 20 }, enemy: { maxHp: 1000 },
    };
    for (let index = 0; index < size; index++) {
      const id = randomUUID();
      const entry = path.join(root, id);
      fs.mkdirSync(path.join(entry, "forecast"), { recursive: true });
      const record = { id, capturedAt: new Date(1760000000000 + index).toISOString(),
        source: "slot-1.json", automaticResult: true, gameVersion: "v0.9773", forecast };
      fs.writeFileSync(path.join(entry, "forecast", "forecast.json"), JSON.stringify(record));
      fs.mkdirSync(path.join(entry, "result-1"));
      fs.writeFileSync(path.join(entry, "result-1", "observation.json"), '{ "outcome": "loss", "elapsedSeconds": 6 }');
    }

    const comparisons = () => handleSteamFightRequest({ root, pathname: "/api/steam-fights/comparisons", method: "GET" });
    const monitor = createSteamFightMonitor({ root, steamSaveDir: path.join(dir, "no-slots") });
    console.log(JSON.stringify({ size, coldListMs: measure(() => listSteamFights(root)),
      warmListMs: measure(() => listSteamFights(root)), comparisonsMs: measure(comparisons),
      monitorRefreshMs: measure(() => monitor.captured()) }));
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

function measure(run) {
  const before = performance.now();
  run();
  return Number((performance.now() - before).toFixed(1));
}
