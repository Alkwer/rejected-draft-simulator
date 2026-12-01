import assert from "node:assert/strict";
import { createAnalysisRunner } from "../src/analysis-worker.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";

const save = { version: 87, meta: { profile:"steam" }, state: {
  playerStats: { maxHp:3e8, attack:5e8, attackSpeed:750, accuracy:95 }, availableSketches:["hyena_hulk","little_stapler"],
  glossaryUnlocks:["hyena_hulk","little_stapler"], fundamentals:{roughSketches:1}, rarityChances:{rough:50,scrap:100} } };
const options = { save,targetId:"hyena_hulk",trials:128,redrawTrials:500,maxSeconds:30 };
const workers=[createAnalysisRunner(),createAnalysisRunner()];
const run=(worker,seed)=>worker.runWhatIf(DEFAULT_DATA_PATH,{...options,seed});
async function timed(compute){const start=performance.now();const value=await compute();return {ms:Math.round(performance.now()-start),value};}
try {
  await Promise.all(workers.map((worker,i)=>run(worker,"warm-"+i)));
  const cold=await timed(()=>run(workers[0],"repeat"));
  const hit=await timed(()=>run(workers[0],"repeat"));
  assert.deepEqual(hit.value,cold.value);
  const serial=await timed(async()=>[await run(workers[0],"batch-a"),await run(workers[0],"batch-b")]);
  // Use fresh workers and warm each before timing identical seeds.
  workers.forEach(w=>w.close());
  workers.splice(0,2,createAnalysisRunner(),createAnalysisRunner());
  await Promise.all(workers.map((worker,i)=>run(worker,"warm-"+i)));
  const parallel=await timed(()=>Promise.all(workers.map((worker,i)=>run(worker,i?"batch-b":"batch-a"))));
  assert.deepEqual(parallel.value,serial.value);
  console.log(JSON.stringify({firstMs:cold.ms,replayMs:hit.ms,serialPairMs:serial.ms,parallelPairMs:parallel.ms,
    resultBytes:Buffer.byteLength(JSON.stringify(hit.value)),processRssMiB:Math.round(process.memoryUsage().rss/2**20)},null,2));
} finally {workers.forEach(w=>w.close());}
