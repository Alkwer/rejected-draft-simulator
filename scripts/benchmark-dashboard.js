import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { chromium } from "playwright-core";
import { createWebServer } from "../src/web-server.js";
import { completedAnalysis } from "./browser-analysis.js";

const [operation, baselineFile] = process.argv.slice(2);
if (operation && (!["--write-baseline", "--compare-baseline"].includes(operation) || !baselineFile)) {
  throw new Error("Use --write-baseline <file> or --compare-baseline <file>.");
}
const environment = { platform: process.platform, arch: process.arch, node: process.versions.node,
  cpu: os.cpus()[0]?.model, threads: os.cpus().length };
const previous = operation === "--compare-baseline" ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : null;
const measurements = [];
const scenarios = [
  {
    name: "Steam active run", target: "hyena_hulk", maxSeconds: 30,
    active: ["hyena_hulk", "franklyn", "rorschach_bat", "little_stapler"],
    stats: { maxHp: 3e8, attack: 5e8, attackSpeed: 750, accuracy: 95 },
  },
  {
    name: "Long Steam status fight", target: "little_stapler", maxSeconds: 90,
    active: ["little_stapler", "rorschach_bat", "stick man"],
    stats: { maxHp: 1e10, attack: 260, attackSpeed: 750, accuracy: 100,
      burnChance: 100, burnDamage: 1, slowChance: 50, remedy: 2, regen: 15 },
  },
  {
    name: "Steam redraw farm search", target: "hyena_hulk", maxSeconds: 30,
    active: ["hyena_hulk", "rorschach_bat", "little_stapler"],
    stats: { maxHp: 3e8, attack: 5e8, attackSpeed: 750, accuracy: 95 },
    redraw: {
      rarityChances: { scrap: 100, rough: 60, framed: 25, opus: 15, masterpiece: 4 },
      glossaryUnlocks: ["hyena_hulk", "rorschach_bat", "little_stapler"],
      fundamentals: { roughSketches: 1 },
      guaranteedSketchSelections: { rough: ["hyena_hulk"] },
    },
  },
];

async function measure(page, url, scenario) {
  await page.route("**/api/analyze", route => route.continue({
    postData: JSON.stringify({ ...route.request().postDataJSON(), profileStages: true }),
  }));
  // Hold the softcap reference time constant across measurements.
  await page.addInitScript(() => { Date.now = () => Date.UTC(2026, 5, 1, 12); });
  await page.addInitScript(() => localStorage.setItem("rd-sim-tips", "hidden"));
  await page.goto(url);
  // The first click on a tab also opens its main section.
  await page.locator('[data-show-view="plan"]').click();
  await page.locator("#targetSelect").selectOption(scenario.target);
  await page.locator('[data-show-view="tools"]').click();
  await page.locator("#trialsSelect").selectOption("100");
  await page.locator("#maxSecondsInput").fill(String(scenario.maxSeconds));
  await page.locator("#otherSave > summary").click();
  await page.locator("#saveInput").fill(JSON.stringify({
    version: 87, meta: { profile: "steam" },
    state: { playerStats: scenario.stats, availableSketches: scenario.active, ...scenario.redraw },
  }));
  await page.locator("#otherSave > summary").click();
  const samples = [];
  const primarySamples = [];
  const oddsSamples = [];
  const decisionSamples = [];
  const stages = { diagnostics: [], comparisons: [], strategy: [], redraw: [] };
  let baseline;
  let gameBuild;
  let redrawWork;
  for (let sample = 0; sample < 4; sample++) {
    const response = page.waitForResponse((r) => r.url().endsWith("/api/analyze"), { timeout: 180000 });
    await page.evaluate(() => {
      performance.clearMeasures();
      const button = document.querySelector("#analyzeButton");
      button.addEventListener("click", () => {
        const start = performance.now();
        function onRender(name, element, options, ready) {
          const observer = new MutationObserver(() => {
            if (!ready()) return;
            observer.disconnect();
            requestAnimationFrame(() => requestAnimationFrame(() => performance.measure(name, { start })));
          });
          observer.observe(element, options);
        }
        const rows = document.querySelector("#boardRows");
        const decision = document.querySelector("#nextActionBody");
        onRender("primary", rows, { childList: true }, () => rows.rows.length > 0);
        onRender("odds", rows, { childList: true }, () => rows.querySelector("td")?.textContent.includes("%"));
        onRender("decision", decision, { childList: true }, () => !decision.closest("#nextActionPanel").hidden && decision.querySelector("h2"));
        onRender("dashboard", button, { attributeFilter: ["disabled"] }, () => !button.disabled);
      }, { once: true, capture: true });
    });
    await page.locator("#analyzeButton").click();
    const data = await completedAnalysis(response);
    assert.equal(data.ok, true, data.error);
    const timings = await (await page.waitForFunction(() => {
      const entries = Object.fromEntries(performance.getEntriesByType("measure").map(entry => [entry.name, Math.round(entry.duration)]));
      return ["primary", "odds", "decision", "dashboard"].every(name => Object.hasOwn(entries, name)) && entries;
    })).jsonValue();
    const analysis = data.analysis;
    assert.equal(analysis.bundle.platform, "steam");
    assert.equal(analysis.target.id, scenario.target);
    assert.ok(analysis.targetComparisons.length && analysis.strategicPlan && analysis.rollWishlist);
    if (scenario.redraw) {
      const plan = analysis.redrawFarmPlan;
      assert.ok(plan?.routesChecked > 0 && plan.targetOdds?.hits > 0, "Expected boards and farm routes to be evaluated");
      const work = { routesChecked: plan.routesChecked, boardDraws: plan.targetOdds.draws };
      if (redrawWork) assert.deepEqual(work, redrawWork);
      redrawWork = work;
    }
    assert.match(await page.locator("#winRateCi").textContent(), /100 attempts/);
    if (sample === 0) {
      baseline = analysis.result;
      gameBuild = analysis.bundle.buildId;
    } else {
      assert.deepEqual(analysis.result, baseline);
      samples.push(timings.dashboard);
      primarySamples.push(timings.primary);
      oddsSamples.push(timings.odds);
      decisionSamples.push(timings.decision);
      for (const [name, values] of Object.entries(stages)) {
        const ms = analysis.performance.stagesMs[name];
        assert.ok(Number.isFinite(ms) && ms >= 0, name);
        values.push(ms);
      }
    }
  }
  const median = values => [...values].sort((a, b) => a - b)[1];
  return { scenario: scenario.name, settings: scenario, gameBuild, trials: baseline.trials, ...(redrawWork && { redrawWork }),
    fightMedianSeconds: baseline.medianSeconds, medianCensored: baseline.medianCensored,
    primarySamplesMs: primarySamples, medianPrimaryMs: median(primarySamples),
    oddsSamplesMs: oddsSamples, medianOddsMs: median(oddsSamples),
    decisionSamplesMs: decisionSamples, medianDecisionMs: median(decisionSamples),
    medianWorkerMs: Object.fromEntries(Object.entries(stages).map(([name, values]) => [name, median(values)])),
    samplesMs: samples, medianDashboardMs: median(samples) };
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome", headless: true });
const server = createWebServer({ updateDataOnImport: false });
try {
  environment.browser = browser.version();
  if (previous) assert.deepEqual(previous.environment, environment, "Use a baseline from this environment.");
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  for (const scenario of scenarios) {
    const page = await browser.newPage();
    try {
      const result = await measure(page, url, scenario);
      measurements.push(result);
      console.log(JSON.stringify(result));
    } finally {
      await page.close();
    }
  }
  if (previous) {
    for (const result of measurements) {
      const base = previous.measurements.find(item => item.scenario === result.scenario);
      assert.ok(base && base.trials === result.trials && base.gameBuild === result.gameBuild, "Use matching benchmark settings and catalog.");
      assert.deepEqual(base.settings, result.settings, "Use the same scenario inputs.");
      for (const [label, before, now] of [["decision", base.medianDecisionMs, result.medianDecisionMs],
        ["dashboard", base.medianDashboardMs, result.medianDashboardMs], ["comparisons", base.medianWorkerMs.comparisons, result.medianWorkerMs.comparisons]]) {
        assert.ok(now <= before * 1.35 + 50, result.scenario + " " + label + ": " + before + " ms → " + now + " ms");
      }
    }
  }
  if (operation === "--write-baseline") fs.writeFileSync(baselineFile, JSON.stringify({ environment, measurements }, null, 2));
} finally {
  await browser.close();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}
