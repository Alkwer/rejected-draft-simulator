import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium, firefox } from "playwright-core";
import { createWebServer } from "../src/web-server.js";
import { writeSteamArchive } from "../fixtures/steam-archive.js";
import { DEFAULT_DATA_PATH } from "../src/game-data-update.js";
import { ANALYSIS_MODEL_VERSION } from "../src/model-version.js";
import { completedAnalysis } from "./browser-analysis.js";
import { redrawFarmFixture } from "../fixtures/redraw-farm.js";
import { synthesisFixture } from "../fixtures/redraw-q-presets.js";

// Each dashboard view hides the others, so a check first opens the tab that holds its control.
async function showViewOf(page, locator) {
  const view = await locator.first().evaluate((element) => element.closest("[data-view]")?.dataset.view);
  if (view) await showView(page, view);
}

async function showView(page, name) {
  const tab = page.locator(`[data-show-view="${name}"]`);
  if (await tab.getAttribute("aria-current")) return;
  // A page that just opened ignores its tabs until the script has bound them.
  const deadline = Date.now() + 30000;
  await tab.press("Enter");
  while (!await tab.getAttribute("aria-current")) {
    assert.ok(Date.now() < deadline, `The ${name} view did not open.`);
    await page.waitForTimeout(50);
    await tab.press("Enter");
  }
}

async function openDetails(page, selector) {
  const details = page.locator(selector);
  await showViewOf(page, details);
  // Plan and Tools are plain containers; only the rows inside them open and close.
  if (await details.evaluate((element) => element.tagName === "DETAILS") && !await details.evaluate((element) => element.open)) {
    await details.locator(":scope > summary").press("Enter");
  }
  // The planner groups its tools; these checks exercise every group.
  if (selector === "#farmPlanner") {
    for (const group of ["#plannerRoute", "#plannerManual", "#plannerRedraw", "#plannerStrategy", "#plannerEconomy"]) {
      // Without a save, Plan offers only the target.
      if (await page.locator(group).isVisible()) await openDetails(page, group);
    }
  }
}

async function checkCompanionAndLibrary(browser, base) {
  const page = await browser.newPage();
  try {
    await page.goto(base + "/sketch-library.html?sketch=missing-in-this-build");
    await page.getByText(/linked sketch is unavailable/).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("sketch"), "missing-in-this-build");
    await page.route("**/api/sketch-library?*", route => route.abort(), { times: 1 });
    await page.goto(base + "/sketch-library.html?sketch=rose_window");
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByRole("heading", { name: "Rose Window" }).waitFor();
    await page.getByLabel("Search name, alias, reward or mechanic").fill("moebius");
    await page.getByRole("heading", { name: "Mobius Strip" }).waitFor();
    assert.match(await page.getByRole("status").innerText(), /^1 sketch ·/);
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route("**/api/sketch-library?*", async route => { await pending; await route.continue(); }, { times: 1 });
    await page.locator("#edition").selectOption("web");
    await page.getByRole("heading", { name: "Loading sketch…" }).waitFor();
    assert.equal(await page.locator("#sketchFacts").innerText(), "");
    release();
    await page.locator("#sketch:not([disabled])").waitFor();
    await page.locator("#edition").selectOption("steam");
    await page.getByRole("heading", { name: "Mobius Strip" }).waitFor();
    await page.getByLabel("Search name, alias, reward or mechanic").fill("unmatched sketch example");
    await page.getByText("No matching sketch").waitFor();
    await page.getByLabel("Search name, alias, reward or mechanic").fill("");
    for (const width of [320, 1250]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "library-" + width + ".png") });
    }

    // Exercise the real userscript UI. All userscript traffic is answered locally by the GM test double.
    // Userscript injection uses an inline script tag, so this host page opts out of the simulator's CSP.
    const companionPage = await browser.newPage({ bypassCSP: true });
    try {
      await companionPage.goto(base + "/sketch-library.html");
      await companionPage.evaluate(() => {
        localStorage.setItem("unnamed-battler-save", "test-only");
        window.gmRequests = [];
        window.GM_xmlhttpRequest = options => {
          window.gmRequests.push({ method: options.method, body: options.data });
          const response = options.method === "GET" ? { status: 200, responseText: JSON.stringify({
            service: "rejected-draft-simulator", protocol: 1 }) } : window.gmReply;
          options.onload(response);
        };
        window.gmReply = { status: 413, responseText: '{"error":"Too large"}' };
      });
      await companionPage.addScriptTag({ content: await readFile(new URL("../companion/rejected-draft-companion.user.js", import.meta.url), "utf8") });
      const analyze = companionPage.getByRole("button", { name: "Analyze current run" });
      await analyze.click();
      await companionPage.getByText("HTTP 413: Too large", { exact: true }).waitFor();
      assert.deepEqual(await companionPage.evaluate(() => window.gmRequests.map(r => [r.method, Boolean(r.body)])), [["GET", false], ["POST", true]]);
      await companionPage.evaluate(() => window.__rdSimulatorCompanion.remount());
      assert.ok(await companionPage.getByText("HTTP 413: Too large", { exact: true }).isVisible());
      await companionPage.evaluate(() => { window.gmReply = { status: 200, responseText: '{"ok":false,"error":"Bad response"}' }; });
      await companionPage.getByRole("button", { name: "Capture fight fixture" }).click();
      await companionPage.getByText("Bad response", { exact: true }).waitFor();
      assert.ok(await analyze.isEnabled());
    } finally { await companionPage.close(); }
  } finally { await page.close(); }
}

async function checkResearchLibrary(browser, base) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(new URL("/research-library.html", base).href);
    const snapshot = (name, attack, savedAt) => ({ name: name + ".json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({version:87, meta:{profile:"steam",gameVersion:"v0.9773",savedAt}, state:{
        playerStats:{maxHp:100,attack,attackSpeed:1000}, availableSketches:["hyena_hulk"]}})) });
    await page.getByLabel("Save exports").setInputFiles([
      snapshot("After", 200, "2026-11-30T12:00:00Z"), snapshot("Before", 20, "2026-11-28T12:00:00Z"),
    ]);
    await page.getByLabel("Slot or run label").fill("Slot A");
    await page.getByLabel("Tags").fill("farm");
    await page.getByLabel("Decision taken").fill("Fight Hyena Hulk");
    await page.getByRole("button",{name:"Save snapshots"}).click();
    await page.getByRole("status").filter({hasText:"2 saved"}).waitFor();
    assert.match(await page.getByLabel("First snapshot").locator("option:checked").textContent(), /Before/);
    assert.match(await page.getByLabel("Second snapshot").locator("option:checked").textContent(), /After/);
    await page.getByRole("button",{name:"Compare snapshots"}).click();
    await page.getByRole("cell",{name:"attack",exact:true}).waitFor();
    await page.getByText("Progress over time",{exact:true}).click();
    await page.getByLabel("Metric",{exact:true}).selectOption("Stat · attack");
    await page.locator("#trend").getByRole("cell",{name:"200",exact:true}).waitFor();
    await openDetails(page, "#targetOptions");
    const targetSearch = page.getByLabel("Search target by name or ID");
    await targetSearch.fill("hyena");
    await page.getByLabel("Target sketch", { exact: true }).selectOption({ label: "Hyena Hulk" });
    await page.getByRole("button",{name:"Compare snapshots"}).click();
    await page.locator("#comparison").getByText(/trials per snapshot/).waitFor();
    await page.getByRole("button", { name: "Attach first forecast to decision" }).click();
    await page.getByLabel("Observed outcome").fill("Won on the next board");
    await page.getByRole("button", { name: "Save decision notes" }).click();
    await page.getByText("Decision notes saved.").waitFor();
    const reportUrl = await page.getByRole("link", { name: "Download comparison as Markdown" }).getAttribute("href");
    assert.match(await (await page.request.get(new URL(reportUrl, base).href)).text(), /Won on the next board/);
    for (const width of [320, 768, 1250]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await page.getByLabel("Observed outcome").isVisible());
    }
    await page.getByText("Decision and follow-up", { exact: true }).click();
    await targetSearch.fill("missing from this sketch catalog");
    assert.equal(await page.locator("#comparison").textContent(), "");
    await page.getByRole("button",{name:"Compare snapshots"}).click();
    await page.getByText("Choose a target from the results or clear the search to compare saved fields only.").waitFor();
    await targetSearch.fill("Hyena Hulk");
    await page.route("**/api/library/compare", route => route.fulfill({ status: 422, json: { error: "Target changed." } }), { times: 1 });
    await page.getByRole("button",{name:"Compare snapshots"}).click();
    await page.getByText("Target changed.").waitFor();
    assert.equal(await page.locator("#comparison").textContent(), "");
    const stats = { maxHp: 100, attack: 20, attackSpeed: 1000 };
    await page.getByLabel("Fight records").setInputFiles({name:"fights.jsonl",mimeType:"application/x-ndjson",buffer:Buffer.from(JSON.stringify({
      targetId: "hyena_hulk", outcome: "loss", seconds: 10, modelVersion: 28, buildId: "synthetic-web", setupId: "original",
      maxSeconds: 300, forecastWinRate: 0.3, playerStats: stats, targetStats: stats,
      combatAssumptions: { combatSpeedMultiplier: 1, flowStateActive: false },
    }))});
    await page.getByRole("button",{name:"Import fights"}).click();
    await page.getByRole("status").filter({hasText:"1 added"}).waitFor();
    await page.getByLabel("Fight records").setInputFiles({ name: "fights.csv", mimeType: "text/csv", buffer: Buffer.from(
      ["targetId,outcome,seconds", "a,loss,3", ...Array(12).fill("a,win,3,extra"), "b,win,2"].join("\n"),
    ) });
    await page.getByRole("button", { name: "Import fights" }).click();
    await page.getByRole("status").filter({ hasText: "12 rejected" }).waitFor();
    await page.getByText("Rejected records", { exact: true }).click();
    await page.getByText("Line 14 · Unexpected number of CSV columns.", { exact: true }).waitFor();
    await page.reload();
    await page.locator("#profiles").getByText("0/1",{exact:true}).waitFor();
    await page.getByText("Excluded observations", { exact: true }).click();
    await page.getByText("Source record", { exact: true }).first().click();
    await page.locator("#excluded pre").first().filter({ hasText: /"targetId"/ }).waitFor();
    for (const width of [320, 768, 1250]) {
      await page.setViewportSize({width,height:850});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      if (width === 320) {
        assert.ok(await page.locator("#history .library-data").evaluate(node => node.clientWidth === node.scrollWidth));
        assert.ok((await page.getByLabel("First snapshot").boundingBox()).height >= 44);
      }
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({path:path.join(process.env.AUDIT_SCREENSHOTS,"research-"+width+".png")});
    }
  } finally { await page.close(); }
}

async function pickSketch(field, name) {
  await field.fill(name);
  await field.press("Enter");
}

async function checkLoadoutsAndRouteLimit(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1250, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(base);
    const save = { version: 87, meta: { profile: "steam", gameVersion: "v0.9773" }, state: {
      playerStats: { maxHp: 1e12, attack: 1e12, attackSpeed: 100, accuracy: 100, minDamage: 80, maxDamage: 120 },
      fundamentals: { maxVictories: 100, roughSketches: 1, targetedRedraw: 1, overkillMultiplier: 21000 / 1e12 },
      rarityChances: { rough: 75, scrap: 75 }, sketchVictories: {}, shopLevels: {},
      availableSketches: ["hyena_hulk", "little_stapler"], glossaryUnlocks: ["hyena_hulk", "little_stapler"]
    } };
    const imported = page.waitForResponse(response => response.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "loadouts.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(save)) });
    await completedAnalysis(imported);
    await page.waitForFunction(() => document.body.classList.contains("has-analysis") && !document.body.classList.contains("primary-result-only") && !document.querySelector("#startSteamButton").disabled);
    await openDetails(page, "#farmPlanner");
    const selected = page.waitForResponse(r => r.url().endsWith("/api/analyze") && r.request().postDataJSON().targetId === "hyena_hulk");
    await page.locator("#targetSelect").selectOption("hyena_hulk");
    await completedAnalysis(selected);
    await openDetails(page, "#advancedTools");
    await openDetails(page, "#whatIf");
    const panel = page.locator("#whatIfContent");
    await panel.getByLabel("Loadout name").fill("After Stapler");
    const route = panel.locator(".sketch-picker", { hasText: "Route fights in order" });
    const routeField = panel.getByLabel("Route fights in order");
    // The route offers the board by name. Typing part of a name and pressing Enter picks it without comparing.
    // Names are filled in just after the tool opens.
    await route.locator("datalist option").first().waitFor({ state: "attached" });
    assert.deepEqual(await route.locator("datalist option").evaluateAll(options => options.map(option => option.value).sort()), ["Hyena Hulk", "Little Stapler"]);
    await routeField.pressSequentially("stapl");
    await routeField.press("Enter");
    // The browser reports a choice from its own list as a replacement, which picks at once.
    await routeField.evaluate(input => {
      input.value = "Little Stapler";
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
    });
    assert.deepEqual(await route.locator("li").allTextContents(), ["Little Stapler", "Little Stapler"]);
    await route.getByRole("button", { name: "Remove Little Stapler" }).last().press("Enter");
    assert.deepEqual(await route.locator("li").allTextContents(), ["Little Stapler"]);
    assert.ok(await route.getByRole("button", { name: "Remove Little Stapler" }).evaluate(button => button === document.activeElement));
    await routeField.pressSequentially("no such sketch");
    await panel.getByRole("button", { name: "Compare loadouts" }).click();
    await route.getByText("No sketch is called “no such sketch”. Pick one from the list.", { exact: true }).waitFor();
    assert.ok(await routeField.evaluate(input => input === document.activeElement));
    await routeField.fill("");
    const boosters = panel.locator(".sketch-picker", { hasText: "Reward Booster sketches" });
    await pickSketch(panel.getByLabel("Reward Booster sketches"), "Hyena Hulk, little_stapler");
    assert.equal(await panel.getByLabel("Reward Booster sketches").getAttribute("placeholder"), "All 2 picked");
    while (await boosters.locator("li").count()) await boosters.locator("li button").first().click();
    assert.ok(await panel.getByLabel("Reward Booster sketches").evaluate(input => input === document.activeElement && !input.readOnly));
    await panel.getByText("Erasers, guarantees, meditation and minimums", { exact: true }).press("Enter");
    await panel.getByLabel("Rarity minimums", { exact: true }).fill("scrap=1");
    // The stats follow the meditation sketch.
    const statNames = () => panel.locator(".sketch-picker", { hasText: "Rolled meditation stats" }).locator("datalist option").evaluateAll(options => options.map(option => option.value));
    await pickSketch(panel.getByLabel("Meditation sketch"), "Little Stapler");
    await panel.getByLabel("Rolled meditation stats").focus();
    const { targets } = await (await page.request.get(new URL("/api/targets", base).href)).json();
    assert.equal((await statNames()).length, targets.find(({ id }) => id === "little_stapler").meditationStats.length);
    await panel.locator(".sketch-picker", { hasText: "Meditation sketch" }).getByRole("button", { name: "Remove Little Stapler" }).click();
    await openDetails(page, "#whatIfSampling");
    await panel.getByLabel("Trials per fight").fill("32");
    await panel.getByLabel("Redraw trials per loadout").fill("32");
    const response = page.waitForResponse(r => r.url().endsWith("/api/what-if"));
    await panel.getByRole("button", { name: "Compare loadouts" }).click();
    const { comparison } = await (await response).json();
    assert.equal(comparison.status, "ok");
    assert.equal(comparison.targetId, "hyena_hulk");
    assert.ok(comparison.rows.every(row => row.fight.status === "ok" && Number.isFinite(row.fight.winRate)));
    const routed = comparison.rows.find(({ loadout }) => loadout.name === "After Stapler");
    assert.equal(routed.redraw.status, "ok");
    assert.equal(routed.redraw.minimums.scrap, 1);
    assert.equal(routed.fight.payoutForecast.branches.length, 2);
    await panel.getByRole("rowheader", { name: "After Stapler" }).waitFor();
    assert.equal(await panel.locator("tbody tr").count(), 2);
    await panel.getByText("Fight samples and sensitivity", { exact: true }).press("Enter");
    const loadoutDetails = panel.locator("li > details").filter({ hasText: "After Stapler" });
    await loadoutDetails.locator("summary").press("Enter");
    await loadoutDetails.getByText(/1 victory credit · .*target win chance/).waitFor();
    await loadoutDetails.getByText("Win chance change with one stat increased by 10%, with its 95% range", { exact: true }).waitFor();
    await loadoutDetails.getByText("Rarity minimums · scrap=1", { exact: true }).waitFor();
    const download = page.waitForEvent("download");
    await panel.getByRole("button", { name: "Download CSV" }).click();
    assert.equal((await download).suggestedFilename(), "rejected-draft-loadouts.csv");
    for (const width of [320, 768, 1250]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) {
        await panel.getByRole("rowheader", { name: "After Stapler" }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "loadouts-" + width + ".png") });
      }
    }
    await panel.getByRole("button",{ name: "Save preset" }).click();
    await page.getByText("Saved preset After Stapler.",{exact:true}).waitFor();
    await panel.locator("#whatIfLoadPreset").click();
    assert.deepEqual(await panel.locator(".sketch-picker", { hasText: "Route fights in order" }).last().locator("li").allTextContents(), ["Little Stapler"]);
    assert.equal(await panel.getByLabel("Rarity minimums", { exact: true }).last().inputValue(), "scrap=1");
    const another = await page.context().newPage();
    try {
      await another.goto(base);
      await another.waitForFunction(() => [...document.querySelectorAll("#whatIfPresetSelect option")].some(o => o.value === "After Stapler"));
      await openDetails(another, "#advancedTools");
      await openDetails(another, "#whatIf");
      await another.locator("#whatIfPresetSelect").selectOption("After Stapler");
      await another.locator("#whatIfLoadPreset").click();
      assert.equal(await another.getByLabel("Rarity minimums", { exact: true }).last().inputValue(), "scrap=1");
      assert.deepEqual(await another.locator(".sketch-picker", { hasText: "Route fights in order" }).last().locator("li").allTextContents(), ["Little Stapler"]);
    } finally { await another.close(); }
    await openDetails(page, "#whatIfToolSearch");
    await panel.locator("#whatIfEraserCandidates").fill("Little Stapler");
    await panel.getByRole("button",{name:"Compare loadouts"}).click();
    await panel.locator("#whatIfSearchSummary").getByText(/combinations/).waitFor();
    await panel.locator("#whatIfDeletePreset").click();
    await page.getByText("Deleted preset After Stapler.").waitFor();
    await openDetails(page, "#farmPlanner");
    const add = page.locator('[data-sketch-id="little_stapler"] .route-button');
    await add.evaluate(button => { for (let i = 0; i < 33; i++) button.click(); });
    await page.getByText("32 of 32 route steps used.").waitFor();
    assert.equal(await add.isDisabled(), true);
    const rows = page.locator("#routePlannerList button");
    assert.equal(await rows.count(), 32);
    await rows.last().focus();
    await rows.last().press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("#routePlannerList button").length === 31);
    assert.equal(await rows.count(), 31);
    assert.ok(await rows.last().evaluate(button => button === document.activeElement));
    await rows.evaluateAll(() => {
      while (document.querySelector("#routePlannerList button")) document.querySelector("#routePlannerList button").click();
    });
    assert.ok(await page.locator(".route-button:focus").count());
  } finally { await context.close(); }
}

async function checkAutomaticRedraw(browser, url) {
  const page = await browser.newPage();
  let state = { supported: true, phase: "idle", message: "" };
  const commands = [];
  try {
    await page.route("**/api/auto-redraw", async route => {
      if (route.request().method() === "POST") {
        const command = route.request().postDataJSON();
        commands.push(command);
        state = command.action === "audit" ? { ...command, supported: true, task: "audit", phase: "auditing", auditOnly: true,
          message: "Opus round at 5.", progress: { stage: "opus", skipped: ["Draftception"] } }
          : command.action === "start" ? { ...command, supported: true, task: "search", phase: "running", message: "Reading Steam…" }
          : { supported: true, phase: "stopped", message: "Stopped." };
      }
      await route.fulfill({ json: state });
    });
    await page.goto(url);
    await openDetails(page, "#autoRedrawSettings");
    const start = page.getByRole("button", { name: "Start automatic redraw" });
    assert.ok(await start.isDisabled());
    // The hint stays with its tool and never follows the player to another view.
    const hint = page.getByText("Add a watched sketch or enter a minimum projected Q.");
    await hint.waitFor();
    await showView(page, "tools");
    assert.ok(await hint.isHidden());
    assert.equal(await page.locator("#autoRedrawMode").count(), 0);
    await page.evaluate(() => localStorage.setItem("rd-sim-redraw-watch", JSON.stringify({ targets: ["marker_polo", "ed_ink_son"] })));
    await page.reload();
    await openDetails(page, "#autoRedrawSettings");
    await page.locator("#autoRedrawCustomMinimums").fill("21/15/3/0");
    await page.waitForFunction(() => !document.querySelector("#autoRedrawStart").disabled);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.locator(".redraw-watch").screenshot({
        path: path.join(process.env.AUDIT_SCREENSHOTS, `auto-redraw-${width}.png`) });
    }
    await start.click();
    const stop = page.getByRole("button", { name: "Stop automatic redraw" });
    await stop.waitFor();
    assert.deepEqual(commands, [{ action: "start", targets: ["marker_polo", "ed_ink_son"], minimums: [0, 21, 15, 3, 0] }]);
    await page.reload();
    await stop.click();
    await page.getByText("Stopped.", { exact: true }).waitFor();
    assert.equal(commands.length, 2);
    assert.equal(commands[1].action, "stop");
    await openDetails(page, "#autoRedrawSettings");
    await page.locator("#auditAfterMatch").check();
    await openDetails(page, "#auditSettings");
    const auditStart = page.locator("#auditStart");
    await page.locator("#auditOpus").fill("150");
    await auditStart.click();
    await page.getByText(/Opus threshold must be lower/).waitFor();
    assert.equal(commands.length, 2);
    await page.locator("#auditOpus").fill("5");
    await auditStart.click();
    await page.getByText(/Opus round at 5.*Draftception/).waitFor();
    assert.deepEqual(commands[2], { action: "audit", adaptiveAudit: { opening: 150, opus: 5 } });
    assert.ok(await page.locator("#autoRedrawStart").isDisabled());
    assert.ok(await page.locator("#auditAfterMatch").isChecked());
    const stopAudit = page.getByRole("button", { name: "Stop audit" });
    await stopAudit.click();
    await page.getByText("Stopped.", { exact: true }).waitFor();
    assert.ok(await page.locator("#auditAfterMatch").isChecked());
    await auditStart.click();
    await page.getByText(/Opus round at 5.*Draftception/).waitFor();
    await page.reload();
    await openDetails(page, "#auditSettings");
    await stopAudit.waitFor();
    assert.ok(await page.locator("#auditOpening").isDisabled());
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.locator(".redraw-watch").screenshot({
        path: path.join(process.env.AUDIT_SCREENSHOTS, `audit-threshold-${width}.png`) });
    }
    await stopAudit.click();
    await openDetails(page, "#autoRedrawSettings");
    await page.locator("#auditAfterMatch").check();
    await page.locator("#auditOpening").fill("120");
    await start.click();
    await stop.waitFor();
    assert.deepEqual(commands.at(-1).adaptiveAudit, { opening: 120, opus: 5 });
    await stop.click();
    await page.getByText("Stopped.", { exact: true }).waitFor();
    // The ? shortcut opens the one glossary, in Tools, and closes it again.
    assert.equal(await page.locator("[id=helpGlossary]").count(), 1);
    const glossary = page.locator("#advancedTools #helpGlossary");
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press("?");
    assert.equal(await page.locator("#advancedTools").isVisible(), true);
    assert.equal(await glossary.evaluate(element => element.open), true);
    await glossary.getByText("Open or close this shortcuts and glossary panel").waitFor();
    if (process.env.AUDIT_SCREENSHOTS) await glossary.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "help-glossary.png") });
    await page.keyboard.press("?");
    assert.equal(await glossary.evaluate(element => element.open), false);
  } finally { await page.close(); }
}

async function checkRedrawWatch(browser, url, dir) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    let reads = 0;
    let snapshot = { ok: true, slotName: "slot-1.json", redrawCount: 10, board: [], framed: { present: 6, selected: 7 } };
    await page.route("**/api/steam-board", route => {
      reads++;
      return route.fulfill({ json: snapshot });
    });
    await page.clock.install();
    await page.addInitScript(() => { if (!localStorage.getItem("rd-sim-redraw-watch")) localStorage.setItem("rd-sim-redraw-watch", JSON.stringify({ targets: ["removed_from_catalog"] })); });
    await page.goto(url);
    await showView(page, "redraw");
    // Without a readable slot the closed-game forecast gives its room to the settings below it.
    await page.locator(".closed-game").waitFor({ state: "hidden" });
    const settingsSummary = page.locator(".redraw-watch #redrawWatchSettings > summary");
    const bounds = await settingsSummary.boundingBox();
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844);
    assert.ok(await page.getByLabel("Watch active Steam slot").isVisible());
    assert.equal(await page.locator("#advancedTools #redrawWatchSettings, #advancedTools #watchStatus").count(), 0);
    await openDetails(page, "#redrawWatchSettings");
    await page.getByText("removed_from_catalog · Unavailable in this catalog").waitFor();
    const picker = page.locator("#watchTarget");
    for (const id of ["awakened_paragon", "art_istotle"]) {
      await picker.selectOption(id);
      await page.getByRole("button", { name: "Add target" }).click();
    }
    assert.equal(reads, 0);
    await page.locator("#watchEnabled").check();
    const status = page.locator("#liveStatus #watchStatus");
    const meta = status.locator("#watchBoardMeta");
    const matches = status.getByRole("list", { name: "Watched sketches on this board" });
    await status.getByText("No watched targets on this board").waitFor();
    assert.equal(await meta.innerText(), "Redraw #10 · slot-1.json · Selected Framed 6/7");
    assert.equal(await settingsSummary.innerText(), "Edit targets (3)");
    assert.equal(await matches.isVisible(), false);
    await settingsSummary.click();
    snapshot = { ...snapshot, redrawCount: 11, board: ["art_istotle", "awakened_paragon"], beatenThisRun: ["awakened_paragon"] };
    await page.clock.fastForward(5000);
    await matches.getByText("Artistotle", { exact: true }).waitFor();
    await matches.getByRole("listitem").filter({ hasText: "Awakened Paragon" }).getByText("On board · Beaten this run").waitFor();
    assert.equal(await matches.getByRole("button").count(), 2);
    await matches.getByRole("button", { name: "Plan for Artistotle in Steam slot" }).focus();
    await page.clock.fastForward(5000);
    assert.ok(await matches.locator("button:focus").count());
    snapshot = { ok: false, error: "No active Steam save found." };
    await page.clock.fastForward(5000);
    await status.getByText(/Waiting for the Steam save/).waitFor();
    assert.equal(await matches.isVisible(), false);
    assert.equal(await meta.innerText(), "");
    snapshot = { ok: true, slotName: "slot-2.json", redrawCount: 3, board: ["awakened_paragon"], framed: null };
    await page.clock.fastForward(5000);
    await matches.getByText("Awakened Paragon", { exact: true }).waitFor();
    assert.equal(await matches.getByRole("button").count(), 1);
    assert.equal(await meta.innerText(), "Redraw #3 · slot-2.json");
    await page.reload();
    await matches.getByText("Awakened Paragon", { exact: true }).waitFor();
    await openDetails(page, "#redrawWatchSettings");
    await page.getByRole("button", { name: "Remove Awakened Paragon" }).click();
    await status.getByText("No watched targets on this board").waitFor();
    assert.equal(await settingsSummary.innerText(), "Edit targets (2)");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.locator("#watchEnabled").uncheck();
    assert.equal(await status.isVisible(), false);
    const stoppedAt = reads;
    await page.clock.fastForward(10000);
    assert.equal(reads, stoppedAt);

    await page.unroute("**/api/steam-board");
    const file = path.join(dir, "slot-3.json");
    const save = { version: 87, meta: { profile: "steam" }, state: { redrawCount: 1173, availableSketches: ["art_istotle"],
      playerStats: { maxHp: 1e16, attack: 1e16, attackSpeed: 100, accuracy: 100, minDamage: 100, maxDamage: 100 } } };
    await writeFile(file, JSON.stringify(save));
    await writeFile(path.join(dir, "last-slot.txt"), "3");
    await showView(page, "redraw");
    await page.locator("#watchEnabled").check();
    await matches.getByText("Artistotle", { exact: true }).waitFor();
    assert.match(await meta.innerText(), /Redraw #1173/);
    await page.locator("#startSteamButton").click();
    await page.getByRole("heading", { name: "Fight Artistotle", exact: true }).waitFor();
    const boardGoal = page.waitForResponse(response => response.url().endsWith("/api/analyze") && response.request().postDataJSON().nextMoveGoal === "board");
    await showView(page, "now");
    await page.locator("#nextMoveGoal").selectOption("board");
    await completedAnalysis(boardGoal);
    const boardReload = page.waitForResponse(response => response.url().endsWith("/api/analyze"));
    await page.locator("#startSteamButton").click();
    assert.equal((await completedAnalysis(boardReload)).analysis.nextMoveGoal, "board");
    await openDetails(page, "#farmPlanner");
    const queries = [];
    const onSearch = request => { if (request.url().endsWith("/api/analyze")) queries.push(request.postDataJSON()); };
    page.on("request", onSearch);
    await page.locator("#targetFilterInput").fill("Hyena");
    await page.clock.fastForward(1000);
    assert.equal(queries.length, 0);
    assert.equal(await page.locator("#nextMoveGoal").inputValue(), "board");
    const committed = page.waitForResponse(response => response.url().endsWith("/api/analyze"));
    await page.locator("#targetFilterInput").press("Enter");
    assert.equal((await completedAnalysis(committed)).analysis.target.id, "hyena_hulk");
    assert.equal(await page.locator("#nextMoveGoal").inputValue(), "target");
    page.off("request", onSearch);
    await page.locator("#targetFilterInput").fill("");
    await page.locator("#targetSelect").selectOption("duct_taped_banana");
    await showView(page, "now");
    await page.getByRole("heading", { name: "Redraw for Duct-Taped Banana" }).waitFor();
    const reload = page.waitForResponse(response => response.url().endsWith("/api/analyze"));
    await page.locator("#startSteamButton").click();
    assert.equal((await completedAnalysis(reload)).analysis.target.id, "duct_taped_banana");
    await page.waitForFunction(() => !document.querySelector("#startSteamButton").disabled);
    await page.getByRole("heading", { name: "Redraw for Duct-Taped Banana" }).waitFor();
    assert.ok(!await page.locator("#redrawWatchSettings").evaluate(el => el.open));
    await matches.getByRole("button", { name: "Plan for Artistotle in Steam slot" }).press("Enter");
    await page.getByRole("heading", { name: "Fight Artistotle", exact: true }).waitFor();
    assert.equal(await page.locator("#nextActionLabel").textContent(), "Next move for Artistotle");
    assert.equal(await page.locator("#targetSelect").inputValue(), "art_istotle");
    save.state.sketchRunVictories = { art_istotle: 1 };
    save.state.sketchVictories = { art_istotle: 1 };
    await writeFile(file, JSON.stringify(save));
    await page.clock.fastForward(5000);
    await matches.getByText("On board · Beaten this run").waitFor();
    assert.ok(await page.getByRole("heading", { name: "Fight Artistotle", exact: true }).isVisible());
    await page.locator("#startSteamButton").click();
    await page.getByRole("heading", { name: "Rematch Artistotle" }).waitFor();
    await page.waitForFunction(() => !document.querySelector("#startSteamButton").disabled);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await openDetails(page, "#redrawWatchSettings");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await showView(page, "now");
      const heading = await page.getByRole("heading", { name: "Rematch Artistotle" }).boundingBox();
      assert.ok(heading.y + heading.height <= (await page.locator("#nextMoveGoal").boundingBox()).y);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "watch-" + width + ".png") });
    }
    await openDetails(page, "#redrawWatchSettings");
    await picker.selectOption("awakened_paragon");
    await page.locator("#watchAdd").click();
    await page.reload();
    await matches.getByText("Artistotle", { exact: true }).waitFor();
    await page.locator("#startSteamButton").click();
    await page.getByRole("heading", { name: /Artistotle$/ }).waitFor();
    assert.equal(await page.locator("#nextMoveGoal").inputValue(), "board");
    await openDetails(page, "#redrawWatchSettings");
    await page.locator("#watchTargets").getByRole("button", { name: "Plan for Awakened Paragon in Steam slot" }).click();
    await page.getByRole("heading", { name: "Redraw for Awakened Paragon" }).waitFor();
  } finally {
    await page.close();
  }
}

async function checkAllPercent(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url);
    await openDetails(page, "#otherSave");
    const state = {
      playerStats: { maxHp: 100, attack: 10, attackSpeed: 500 }, skillLevels: {},
      skillTreeBuyAllUnlocked: true, skillTreeBuyPercentUnlocked: true,
      quintessence: "0", pendingQuintessence: "1000", redrawCount: 1,
    };
    await page.locator("#saveInput").fill(JSON.stringify({ meta: { profile: "steam" }, state }));
    await openDetails(page, "#skillTreeDetails");
    const plan = page.locator("#planAllPercent");
    await plan.press("Enter");
    await page.locator("#allPercentStatus").getByText(/No affordable levels/).waitFor();
    await page.locator("#allPercentBudget").selectOption("redraw");
    assert.equal(await page.locator("#allPercentStatus").textContent(), "");
    await plan.click();
    await page.locator("#allPercentResult ol").waitFor();
    assert.match(await page.locator("#allPercentResult").innerText(), /ALL [1-9]%/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.locator("#saveInput").fill("");
    assert.equal(await page.locator("#allPercentResult").textContent(), "");
  } finally {
    await page.close();
  }
}

async function checkArtist(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url);
    const check = page.getByRole("button", { name: "Check the Artist" });
    // Without a save the tool is out of sight, and it still explains itself if something reaches it.
    assert.ok(await page.locator("#artistDetails").isHidden());
    await page.locator("#artistDetails button", { hasText: "Check the Artist" }).evaluate(button => button.click());
    await page.locator("#artistResult").getByText("Load a full Steam save first.").waitFor({ state: "attached" });
    await openDetails(page, "#otherSave");
    const state = {
      playerStats: { maxHp: 1e8, attack: 1.4e7, attackSpeed: 1500, accuracy: 60 }, skillLevels: { "fund-time-accel": 5 }, currencies: { Graphite: "1e15" },
      availableSketches: ["stick man", "fountain_pen_duelist"], sketchVictories: {}, sketchRunVictories: {}, shopLevels: {}, fundamentals: { maxVictories: 50, rewardDecay: 1 },
      multiverse: { currentUniverseId: "mv-original", completedUniverseIds: [], homeArtistDifficulty: 0, currentUniverseArtistUnlocked: false },
    };
    await page.locator("#saveInput").fill(JSON.stringify({ meta: { profile: "steam" }, state }));
    await openDetails(page, "#artistDetails");
    await check.press("Enter");
    await page.locator("#artistResult strong").getByText(/^Not ready: 0 wins in 1000 trials/).waitFor();
    const text = await page.locator("#artistResult").innerText();
    assert.match(text, /For a 90% win chance you need about [\d.]+x your attack and max HP/);
    assert.match(text, /costs 2\.50e15 Graphite\. You have 40% of it/);
    assert.match(text, /: level 5/);
    assert.match(text, /on this board/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.locator("#saveInput").fill("");
    assert.equal(await page.locator("#artistResult").textContent(), "");
  } finally {
    await page.close();
  }
}

async function checkClearOrder(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const shots = process.env.AUDIT_SCREENSHOTS;
  try {
    await page.goto(url);
    const board = ["smudge", "stick man", "dumb_door", "stick_knight", "danger_noodle", "deep_diver"];
    const state = {
      playerStats: { maxHp: 180000, attack: 5200, attackSpeed: 900, minDamage: 70, maxDamage: 130 }, currencies: { Graphite: "0" },
      availableSketches: board, glossaryUnlocks: board, sketchVictories: {}, sketchRunVictories: {}, shopLevels: {},
      fundamentals: { maxVictories: 20, rewardDecay: 1, portfolioPriorityMax: 3, lookahead: 10 },
      portfolioPriorityUnlocked: true, autoAdvanceUnlocked: true, autoAdvanceActive: false, sketchPriorities: Object.fromEntries(board.map(id => [id, 0])),
    };
    await openDetails(page, "#otherSave");
    await page.locator("#saveInput").fill(JSON.stringify({ meta: { profile: "steam" }, state }));
    await openDetails(page, "#clearOrderDetails");
    const find = page.getByRole("button", { name: "Find the best order" });
    await page.route("**/api/clear-order", route => route.fulfill({ status: 503, json: { ok: false, error: "Please retry." } }), { times: 1 });
    await find.press("Enter");
    const result = page.locator("#clearOrderResult");
    await result.getByText("Please retry.").waitFor();
    await find.press("Enter");
    // Every sketch was set to be skipped, so any order that fights is better.
    await result.locator("strong").getByText(/^With new priorities the run maxes [1-6] sketch.* With your current ones it maxes no sketch\.$/).waitFor();
    await result.getByText("Turn on Auto-Advance in the game.").waitFor();
    assert.ok(await result.locator("tbody tr").count() >= 1);
    const download = page.waitForEvent("download");
    await result.getByRole("button", { name: "Download priorities.json" }).press("Enter");
    const file = await download;
    assert.equal(file.suggestedFilename(), "priorities.json");
    const preset = JSON.parse(await readFile(await file.path(), "utf8"));
    assert.ok(Object.entries(preset).every(([id, number]) => board.includes(id) && Number.isInteger(number) && number >= 0 && number <= 3));
    assert.ok(Object.values(preset).some(number => number > 0));
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (shots) await page.locator("#clearOrderDetails").screenshot({ path: path.join(shots, `clear-order-${width}.png`) });
    }
    await page.locator("#saveInput").fill("");
    assert.equal(await result.textContent(), "");
  } finally {
    await page.close();
  }
}

async function checkUniverse(browser, url, dir) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // The Artist's kept skills need every skill above them.
  const { skillTree } = JSON.parse(await readFile(DEFAULT_DATA_PATH, "utf8"));
  const parents = {};
  for (let id = skillTree["fund-time-accel"].parentId; id; id = skillTree[id].parentId) parents[id] = 1;
  const write = (multiverse, boost = 1) => writeFile(path.join(dir, "slot-1.json"), JSON.stringify({ version: 88, meta: { profile: "steam", slot: 1 }, state: {
    gameMode: "standard", playerStats: { maxHp: 1e8 * boost, attack: 1.4e7 * boost, attackSpeed: 1500, accuracy: 60 }, battleStats: { attack: 1, maxHp: 1, attackSpeed: 0 },
    skillLevels: { ...parents, "fund-time-accel": 2 }, currencies: { Graphite: "1e15" }, quintessence: "1e60", pendingQuintessence: "0", redrawCount: 5,
    availableSketches: ["stick man", "fountain_pen_duelist"], sketchVictories: {}, sketchRunVictories: {}, shopLevels: {}, glossaryUnlocks: [], fundamentals: { maxVictories: 50, rewardDecay: 1 },
    multiverse: { currentUniverseId: "mv-original", completedUniverseIds: [], homeArtistDifficulty: 0, currentUniverseArtistUnlocked: false, ...multiverse } } }));
  const load = async () => {
    const response = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#startSteamButton").click();
    await completedAnalysis(response);
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
  };
  try {
    await write({});
    await writeFile(path.join(dir, "last-slot.txt"), "1");
    await page.goto(url);
    const panel = page.locator("#universePanel"), hint = page.locator("#universeHint");
    assert.equal(await panel.isVisible(), false);
    await load();
    assert.equal(await panel.locator("#universeTitle").textContent(), "Universe 00-0000");
    assert.match(await hint.textContent(), /^0 of 3 done\. Next: unlock the Artist, 40% of the Graphite$/);
    await panel.locator("summary").press("Enter");
    assert.match(await panel.innerText(), /costs 2\.50e15 Graphite[\s\S]*Beat the Artist[\s\S]*at the highest level\. Cheapest: /);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "universe-" + width + ".png"), fullPage: true });
    }
    await page.getByRole("button", { name: "Open the Artist check" }).press("Enter");
    assert.ok(await page.locator("#artistDetails").evaluate(element => element.open));
    assert.equal(await page.evaluate(() => document.activeElement.id), "checkArtist");
    await showView(page, "now");
    // Once the saved stats win the fight, the followed slot turns the Next move card into it.
    await write({ currentUniverseArtistUnlocked: true }, 1e5);
    await page.getByLabel("Update after each Steam save").check();
    const move = page.locator("#nextActionBody");
    await move.getByRole("heading", { name: "Fight the Artist", exact: true }).waitFor();
    assert.equal(await move.getAttribute("data-tone"), "go");
    assert.match(await hint.textContent(), /Next: beat the Artist, 100\.0% win chance now$/);
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "artist-ready-" + width + ".png") });
    }
    // Following the slot updates the open checklist. The win completes the universe, and its kept skills stay listed.
    await write({ currentUniverseArtistUnlocked: true, currentUniverseArtistDefeated: true, completedUniverseIds: ["mv-original"] });
    await hint.getByText(/^2 of 3 done/).waitFor();
    assert.ok(await panel.evaluate(element => element.open));
    assert.match(await hint.textContent(), /^2 of 3 done\. Next: buy kept skill levels before you reincarnate$/);
    if (process.env.AUDIT_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "universe-beaten.png") });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function checkSkillRanking(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const ndjson = records => ({ status: 200, contentType: "application/x-ndjson; charset=utf-8", body: records.map(record => JSON.stringify(record) + "\n").join("") });
  const row = (id, name, level, cost, costShare, affordable, q, artist) => ({ id, name, level, cost, costShare, affordable,
    q: { gain: q, verdict: q ? "better" : "same" }, artist: { gain: artist, verdict: artist ? "better" : "same" } });
  const plan = { status: "ok", budgetQ: "8.19e48", boards: 12, qHorizonSeconds: 21_600, hasQ: true, artistBoost: 2.7,
    rows: [row("coffee", "Coffee Refinement", 19, "3.26e46", 0.004, "now", 0.0017, 0), row("overclock", "Wax Overclock", 2, "1e52", 1221, null, 1.04, 0.018), row("speed", "Autobuy Speed", 1, "1e40", 1e-8, "now", 0, 0)],
    forQ: ["coffee", "overclock"], forArtist: ["overclock"] };
  try {
    await page.goto(url);
    await openDetails(page, "#skillTreeDetails");
    const rank = page.getByRole("button", { name: "Rank skills" }), status = page.locator("#skillRankingStatus"), result = page.locator("#skillRanking");
    await rank.click();
    await status.getByText("Load a full Steam save first.").waitFor();
    await openDetails(page, "#otherSave");
    await page.locator("#saveInput").fill('{"state":{"playerStats":{"maxHp":1,"attack":1,"attackSpeed":500}}}');
    await rank.click();
    await status.getByText(/full Steam save/).waitFor();
    assert.ok(await rank.isEnabled());

    let answer;
    const held = new Promise(resolve => { answer = resolve; });
    await page.route("**/api/skill-ranking", async route => { await held; await route.abort().catch(() => {}); }, { times: 1 });
    await rank.press("Enter");
    await status.getByText("Simulating the next run…").waitFor();
    assert.ok(await rank.isDisabled());
    await page.locator("#cancelRankSkills").press("Enter");
    await status.getByText("Ranking canceled.").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "rankSkills");
    answer();

    let request;
    await page.route("**/api/skill-ranking", route => {
      request = route.request().postDataJSON();
      return route.fulfill(ndjson([{ progress: { completed: 1, total: 4 } }, { ok: true, plan }]));
    });
    await page.locator("#skillRankingHours").fill("6");
    await rank.click();
    await result.getByRole("heading", { name: "Closer to the Artist" }).waitFor();
    assert.equal(request.qHorizonHours, 6);
    assert.equal(await status.textContent(), "");
    assert.match(await result.locator("table").first().innerText(), /Coffee Refinement, level 20[\s\S]*3\.26e46 Q, 0\.40% of your Q[\s\S]*\+0\.39%/);
    assert.match(await result.innerText(), /over 12 simulated runs of 6 hours[\s\S]*1221× your Q[\s\S]*about 2\.7× your ATK[\s\S]*1 other skill shows/);
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.locator("#skillTreeDetails").screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "skills-" + width + ".png") });
    }
    await page.locator("#saveInput").fill("");
    assert.equal(await result.textContent(), "");
  } finally {
    await page.close();
  }
}

async function checkVersionNotices(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let forecastsQ = false, reply = { ok: true, matches: false };
  try {
    await page.route("**/api/game-build", route => route.fulfill({ json: { ok: true, stale: false, installed: null, catalog: { gameVersion: "v0.99", buildId: "1" }, forecastsQ } }));
    await page.route("**/api/game-check", route => route.fulfill({ status: reply.ok ? 200 : 500, json: reply }));
    await page.route("**/api/app-update", route => route.fulfill({ json: { ok: true, current: "0.1.0", release: { version: "9.0.0", url: "https://example.com/release" } } }));
    await page.goto(url);
    const notice = page.locator("#gameCheckNotice"), run = page.getByRole("button", { name: "Check against the game" });
    await notice.getByText("Quintessence forecasts are off: v0.99 has not been checked yet.").waitFor();
    const update = page.locator("#appUpdateNotice");
    await update.getByText("Simulator 9.0.0 is available.").waitFor();
    assert.equal(await update.getByRole("link", { name: "See the release" }).getAttribute("href"), "https://example.com/release");
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "notices-" + width + ".png") });
    }
    await run.click();
    await notice.getByText(/produces Quintessence differently, so its forecasts stay off/).waitFor();
    reply = { ok: false, error: "Rejected Draft was not found." };
    await run.click();
    await notice.getByText("The check did not finish: Rejected Draft was not found.").waitFor();
    reply = { ok: true, matches: true };
    forecastsQ = true;
    await run.click();
    await notice.waitFor({ state: "hidden" });

    await update.getByRole("button", { name: "Hide" }).click();
    await update.waitFor({ state: "hidden" });
    const again = page.waitForResponse("**/api/app-update");
    await page.reload();
    await again;
    await page.waitForTimeout(100);
    assert.ok(await update.isHidden());
  } finally {
    await page.close();
  }
}

async function checkPresetSearch(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const ndjson = records => ({ status: 200, contentType: "application/x-ndjson; charset=utf-8", body: records.map(record => JSON.stringify(record) + "\n").join("") });
  const row = { allowed: true, boards: 8, minimumChance: 0.1, maxed: 100, boardSize: 110, geometricMeanQ: "1.5e140", avgMilestones: 4, softcapSeconds: null };
  const best = { ...row, preset: "save", minimums: "20/16/3/0", qRatioToBest: 1, qVersusBest: 0 };
  const rival = { ...row, preset: "max-q", minimums: "20/16/3/0", qRatioToBest: 0.9, qVersusBest: -0.1, qRatioInterval: { lower: 0.7, upper: 1.15 }, tiedWithBest: true };
  const improved = { status: "improved", stopped: "time_budget", accepted: [{ label: "Auto booster: add Pack Man" }], preset: { pack_man: 1 },
    minimums: { rough: 20, framed: 16, opus: 3, masterpiece: 0 }, originalMinimums: { rough: 21, framed: 16, opus: 3, masterpiece: 0 },
    verification: { ratio: 1.12, lower: 1.05, upper: 1.2, boards: 48 }, coverage: { screened: 40, proposed: 60, boardsFarmed: 700, seconds: 60 } };
  try {
    await page.goto(url);
    await openDetails(page, "#qPresetsDetails");
    const search = page.locator("#optimizePresetButton");
    await search.click();
    await page.locator("#optimizeStatus").getByText("Load a Steam save first.").waitFor();
    await openDetails(page, "#otherSave");
    await page.locator("#saveInput").fill('{"state":{"playerStats":{"maxHp":1,"attack":1,"attackSpeed":500}}}');
    // The first request reaches the server, which refuses a partial save.
    await search.click();
    await page.locator("#optimizeStatus").getByText(/full Steam save/).waitFor();
    assert.ok(await search.isEnabled());
    await page.route("**/api/q-presets", route => route.fulfill(ndjson([{ ok: true, warnings: [],
      plan: { status: "ranked", qBasis: "synthesis", boardsPerSetting: 8, leader: { status: "tied", tied: 1 }, best, rows: [best, rival] } }])));
    await page.locator("#runQPresetsButton").click();
    await page.locator("#qPresetsStatus").getByText(/No clear leader: 1 other setting/).waitFor();
    const table = page.locator("#qPresetsResults");
    assert.match(await table.innerText(), /-10\.0% \(tied\)/);
    assert.match(await table.innerText(), /70%–115%/);
    assert.equal(await table.locator("tbody tr").first().getByRole("cell", { name: "best", exact: true }).count(), 1);
    let request;
    await page.route("**/api/optimize-preset", route => {
      request = route.request().postDataJSON();
      return route.fulfill(ndjson([{ progress: { stage: "screening", round: 1, completed: 8, total: 60, elapsedMs: 1000, budgetMs: 60000 } }, { ok: true, optimized: improved, warnings: [] }]));
    });
    await page.locator("#qPresetFiles").setInputFiles({ name: "Auto-Mine.json", mimeType: "application/json", buffer: Buffer.from('{"pack_man":2}') });
    await page.locator("#optimizeSource").selectOption({ label: "Auto-Mine" });
    await search.click();
    await page.locator("#optimizeStatus").getByText("Q +12.0% against the starting preset on 48 new boards (95% range +5.0% to +20.0%).").waitFor();
    assert.deepEqual([request.preset, request.minutes], [{ pack_man: 2 }, 5]);
    assert.match(await page.locator("#optimizeOutput").innerText(), /Auto booster: add Pack Man[\s\S]*20\/16\/3\/0 \(started at 21\/16\/3\/0\)/);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download improved preset" }).click();
    assert.equal((await download).suggestedFilename(), "Auto-Improved.json");
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.locator("#qPresetsDetails").screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "presets-" + width + ".png") });
    }
    await page.getByRole("button", { name: "Use minimums in Auto-Redraw" }).click();
    assert.equal(await page.locator("#autoRedrawCustomMinimums").inputValue(), "20/16/3/0");
  } finally {
    await page.close();
  }
}

/** Replaces the timing of the journal answer, so the chart and the countdown do not depend on the fixture's save. */
async function checkRedrawChart(page) {
  const point = (seconds, quintessence, perHour) => ({ seconds, quintessence, perHour });
  const best = point(225, "7.29e400", "1.97e401");
  const timing = { status: "wait", elapsedSeconds: 800, overheadSeconds: 300, current: point(0, "2.27e400", "7.41e400"), best, gain: 2.66,
    points: [point(0, "2.27e400", "7.41e400"), best, point(900, "8e400", "1.44e401"), point(900, "8e400", "1.44e401"), point(3600, "9.62e400", "7.37e400"), point(28800, "2.04e401", "2.45e400"), point(259200, "6.01e401", "8.31e399")] };
  let answer = { timing, savedAt: () => Date.now() };
  const pattern = /api\/run-journal/;
  const handler = async route => {
    const response = await route.fetch();
    const journal = await response.json();
    await route.fulfill({ response, json: { ...journal, timing: answer.timing, current: { ...journal.current, savedAt: answer.savedAt() } } });
  };
  const reopen = async () => { await showView(page, "now"); await showView(page, "redraw"); };
  await page.route(pattern, handler);
  await reopen();
  const headline = page.locator("#redrawHeadline");
  await headline.getByText(/^Redraw in 3:4\d$/).waitFor();
  const first = await headline.innerText();
  await page.waitForFunction(text => document.querySelector("#redrawHeadline").textContent !== text, first);
  await page.getByRole("img", { name: /^Q per hour by redraw time\. The best moment is in 4 min/ }).waitFor();
  // The sheet is light, so every text on it needs a dark color.
  const faint = await page.locator("#redrawSheet :is(h2, h3, p, dt, dd, .chart-y, .redraw-peak-label)").evaluateAll(nodes => nodes.filter(node => {
    const [r, g, b] = getComputedStyle(node).color.match(/\d+/g).map(Number);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 115;
  }).map(node => node.textContent));
  assert.deepEqual(faint, []);
  // Amounts beyond the largest JavaScript number still compare.
  const slider = page.getByLabel("Redraw time to inspect");
  await slider.press("ArrowRight");
  assert.deepEqual(await page.locator(".moment dd").allInnerTexts(), ["in 15 min", "8.00e400", "1.44e401", "73%"]);
  assert.match(await slider.getAttribute("aria-valuetext"), /^Redraw in 15 min: 8\.00e400 Q/);
  const plot = page.locator("#redrawChart .chart-plot");
  const box = await plot.boundingBox();
  await plot.hover({ position: { x: box.width - 2, y: 20 } });
  assert.equal(await page.locator("#momentWhen").innerText(), "in 1 h");
  await page.getByRole("button", { name: "3 days", exact: true }).press("Enter");
  await slider.press("End");
  assert.equal(await page.locator("#momentWhen").innerText(), "in 3.0 days");
  // A refresh keeps the chosen range and moment.
  await reopen();
  await headline.getByText(/^Redraw in 3:4\d$/).waitFor();
  assert.equal(await page.getByRole("button", { name: "3 days", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#momentWhen").innerText(), "in 3.0 days");
  // Ready Temporal Skips tell the player to use them before redrawing instead of inventing a wait.
  answer = { timing: { ...timing, status: "now", readyTimeSkips: 1, best: timing.current, gain: 1 }, savedAt: () => Date.now() };
  await reopen();
  await headline.getByText("Use Temporal Skip, then redraw", { exact: true }).waitFor();
  await page.locator("#redrawAssumptions").getByText(/Includes 1 ready Temporal Skip\./).waitFor();
  // An old save gets the plain estimate instead of a running clock.
  answer = { timing, savedAt: () => Date.now() - 36e5 };
  await reopen();
  await headline.getByText("Redraw in about 4 min", { exact: true }).waitFor();
  answer = { timing: { status: "no_q" }, savedAt: () => Date.now() };
  await reopen();
  await page.locator("#redrawTiming").getByText("This run has no Quintessence yet, so keep playing it.").waitFor();
  assert.equal(await page.locator("#redrawExplorer").isVisible(), false);
  await page.unroute(pattern, handler);
  await page.route(pattern, route => route.fulfill({ status: 500, json: { ok: false, error: "Slot unreadable." } }), { times: 1 });
  await reopen();
  await page.locator("#redrawTiming").getByText("Slot unreadable.").waitFor();
  await reopen();
  await headline.getByText("Redraw now", { exact: true }).waitFor();
}

async function checkRunJournal(browser, url, dir) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const { sketches, state } = synthesisFixture();
  const start = Date.UTC(2026, 0, 1);
  const run = (redraw, loadout, setup, quintessence, hours, extra = {}) => ({ scope: "a", slot: 1, redraw, startedAt: start + redraw * 1e6, endedAt: start + redraw * 1e6 + hours * 36e5,
    seconds: hours * 3600, quintessence, exact: true, victories: 900, maxed: 80, board: {}, gameVersion: "v0.9782", loadout, setup, search: { redraws: 12, seconds: 480 }, forecast: null, ...extra });
  await mkdir(path.join(dir, "journal"), { recursive: true });
  await writeFile(path.join(dir, "journal", "runs.jsonl"), [
    run(100, "aaa", "20/16/3/0 · 9 guaranteed, 4 banished, 3 boosted, 2 erased", "4.2e150", 6, { forecast: [{ seconds: 3600, log10Q: 149 }, { seconds: 86400, log10Q: 152 }] }),
    run(140, "bbb", "18/14/4/0 · 9 guaranteed", "9.1e151", 9), run(170, "aaa", "20/16/3/0 · 9 guaranteed, 4 banished, 3 boosted, 2 erased", "6e150", 5, { exact: false }),
  ].map(JSON.stringify).join("\n"));
  await writeFile(path.join(dir, "last-slot.txt"), "1");
  await writeFile(path.join(dir, "slot-1.json"), JSON.stringify({ meta: { profile: "steam", slot: 1, savedAt: start + 36e5, gameVersion: "0.9782" },
    state: { ...state, currentSaveSlot: 1, redrawCount: 171, lastRedrawTime: start, activeTime: 3600, offlineTime: 0, pendingQuintessence: "1e300", redrawVictories: 500,
      multiverse: { ...state.multiverse, firstClearPerkIds: ["advanced-brush-settings"], collectibles: { ...state.multiverse?.collectibles, equipped: ["a"], equippedEffects: { qe: 12.5 },
        recycled: {}, presets: [], brushes: [{ id: "a", tier: 2, effects: { qe: 12.5 } }, { id: "b", tier: 3, effects: { "concept:Wax": 180, "reward:Ink": 20 } }] } } } }));
  assert.ok(sketches);
  try {
    await page.goto(url);
    await showView(page, "redraw");
    await page.getByRole("heading", { name: "Redraw now", exact: true }).waitFor();
    await page.locator("#redrawTiming").getByText(/^Waiting no longer raises Q per hour\./).waitFor();
    await openDetails(page, "#runHistoryDetails");
    await page.getByText("3 runs recorded. Finding a board takes 8 min (median).").waitFor();
    await page.locator("#closedGame").getByText(/^Closed for 8 h: /).waitFor();
    // A refresh asked before the hours changed answers last and must not win.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let caught;
    const requested = new Promise(resolve => { caught = resolve; });
    await page.route(/closedHours=8$/, async route => { const response = await route.fetch(); caught(); await held; await route.fulfill({ response }); });
    await showView(page, "now");
    await showView(page, "redraw");
    await requested;
    await page.getByLabel("Hours closed").fill("48");
    await page.getByLabel("Hours closed").press("Tab");
    await page.locator("#closedGame").getByText(/^Closed for 2\.0 days: /).waitFor();
    // The loadout table holds back a refresh while focused.
    await page.getByLabel("Hours closed").focus();
    const late = page.waitForResponse(/closedHours=8$/);
    release();
    await late;
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    assert.match(await page.locator("#closedGame strong").textContent(), /^Closed for 2\.0 days: /);
    assert.equal(await page.getByRole("button", { name: "48 h", exact: true }).getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "24 h", exact: true }).press("Enter");
    await page.locator("#closedGame").getByText(/^Closed for 24 h: /).waitFor();
    assert.equal(await page.getByLabel("Hours closed").inputValue(), "24");
    await checkRedrawChart(page);
    await page.locator("#redrawAssumptions").getByText(/Assumes the equipped Brush effects stay on: Q 13x/).waitFor();
    await openDetails(page, "#brushDetails");
    await page.getByLabel("Minutes until redraw").fill("90");
    await page.getByRole("button", { name: "Plan swaps" }).press("Enter");
    await page.locator("#brushPlan strong").getByText(/^(1 swap in 1 h 30 min|Wear one choice for all 1 h 30 min): .* Q\.$/).waitFor();
    assert.match(await page.locator("#brushPlan").innerText(), /Tier III Brush \(Wax Concepts 180x\)/);
    await page.locator("#brushGoal").selectOption("softcap");
    assert.equal(await page.locator("#brushPlan").innerText(), "");
    assert.equal(await page.getByLabel("Minutes until redraw").isVisible(), false);
    await page.getByLabel("Softcaps to pass").fill("2");
    await page.getByRole("button", { name: "Plan swaps" }).press("Enter");
    await page.locator("#brushPlan strong").getByText(/^Softcap \d+ \(.* Q, now at softcap \d+\) /).waitFor();
    const loadouts = page.locator("#runLoadouts tbody tr");
    assert.equal(await loadouts.count(), 2);
    // The longer run earns more Q per hour, so its loadout leads.
    assert.match(await loadouts.first().innerText(), /18\/14\/4\/0/);
    const name = loadouts.first().getByRole("textbox");
    await name.fill("Opus push");
    await name.press("Tab");
    await page.locator("#runHistory").getByRole("cell", { name: "Opus push", exact: true }).waitFor();
    assert.match(await page.locator("#runHistory").innerText(), /at least 6\.00e150/);

    await openDetails(page, "#alertSettings");
    const status = page.locator("#alertStatus");
    await page.locator("#alertUrl").fill("https://example.com/not-discord");
    await page.locator("#alertSave").click();
    await status.getByText(/A Discord webhook starts with/).waitFor();
    // The hook runs on this computer, so the scenario sends nothing outside.
    const received = [];
    const hook = http.createServer(async (req, res) => { let text = ""; for await (const chunk of req) text += chunk; received.push(JSON.parse(text)); res.end(); });
    await new Promise(resolve => hook.listen(0, "127.0.0.1", resolve));
    try {
      await page.locator("#alertType").selectOption("json");
      await page.locator("#alertUrl").fill(`http://127.0.0.1:${hook.address().port}/private-path`);
      await page.locator("#alertSave").click();
      await status.getByText("Saved. Send a test alert to check it.").waitFor();
      assert.equal(await page.locator("#alertUrl").inputValue(), "");
      await page.locator("#alertTest").click();
      await status.getByText("Test alert sent.").waitFor();
      assert.equal(received[0].event, "test");
      assert.ok(!(await page.content()).includes("private-path"));
    } finally { await new Promise(resolve => { hook.close(resolve); hook.closeAllConnections(); }); }
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) {
        await page.locator("[data-view='redraw'] .view-top").screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "journal-" + width + ".png") });
        await page.locator("#alertSettings").screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "alerts-" + width + ".png") });
      }
    }
    await page.locator("#alertRemove").click();
    await status.getByText("Alerts are off and the address is deleted.").waitFor();
  } finally {
    await page.close();
  }
}

async function checkFramedQ(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const state = { lastOpenedGameVersion: "v0.978", redrawCount: 0, pendingQuintessence: "990", conceptMilestones: { Graphite: 1 }, concepts: { Graphite: 1 },
    playerStats: { attack: 1e12, maxHp: 1e12, attackSpeed: 500 }, availableSketches: ["pickle_oh"],
    fundamentals: { maxVictories: 2, overkillMultiplier: 1 }, glossaryUnlocks: ["pickle_oh"] };
  try {
    await page.goto(url);
    const response = () => page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    const loaded = response();
    await page.locator("#saveFile").setInputFiles({ name: "q.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await completedAnalysis(loaded);
    await openDetails(page, "#farmPlanner");
    const compared = response();
    await page.getByRole("button", { name: "Q farm", exact: true }).click();
    const { analysis } = await completedAnalysis(compared);
    assert.equal(analysis.strategicPlan.framedQ.route[0].victories, 2);
    const softcap = page.locator("#farmOptions #strategySoftcapSecondsInput");
    assert.ok(await softcap.isHidden());
    await openDetails(page, "#farmOptions");
    assert.ok(await softcap.isVisible());
    assert.equal(await softcap.inputValue(), "");
    await page.locator("#farmOptions > summary").press("Enter");
    const panel = page.locator(".strategy-controls > #farmOptions + #framedQPlan");
    await panel.getByText("Start Q now", { exact: true }).waitFor();
    assert.match(await panel.innerText(), /Tier 1 at 1000 pending Q/);
    assert.match(await panel.innerText(), /1\/1 Framed maxed/);
    await panel.locator("summary").press("Enter");
    await panel.getByText(/Pickle-Oh · 2\/2/).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await panel.getByText("Farm Framed first", { exact: true }).isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  } finally {
    await page.close();
  }
}

async function checkPivotQ(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const state = {
    lastOpenedGameVersion: "v0.978", redrawCount: 1, totalQuintessenceGained: "1000", pendingQuintessence: "10",
    concepts: { Graphite: "1" }, conceptMilestones: { Graphite: 1 },
    playerStats: { attack: 5e7, maxHp: 5e7, attackSpeed: 500 },
    availableSketches: ["crate_toss"], glossaryUnlocks: ["crate_toss"], sketchSwapperUnlocked: true,
    fundamentals: { maxVictories: 1, quintessencePinnacle: 1 },
    preSelectedPivotSketches: { framed: ["charry_czar"] },
  };
  const response = () => page.waitForResponse(r => r.url().endsWith("/api/analyze"));
  const pivotBody = page.locator("#boardPivotBody");
  try {
    await page.goto(url);
    const loaded = response();
    await page.locator("#saveFile").setInputFiles({ name: "pivot-q.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await completedAnalysis(loaded);
    await showView(page, "now");
    const pivotStatus = page.locator("#boardPivotHeadline");
    await page.getByText("Pivot Crate Toss → Charry Czar", { exact: true }).waitFor();
    assert.match(await pivotBody.innerText(), /Expected Q in .+\. Keep: .+ pending Q · Pivot: .+ pending Q/);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await pivotStatus.isVisible());
    }

    await openDetails(page, "#redrawWindow");
    const shortened = response();
    await page.getByLabel("Redraw in (minutes, optional)").fill("0.001");
    await completedAnalysis(shortened);
    await page.getByText("Save Creative Pivot", { exact: true }).waitFor();
    await pivotBody.getByText(/Replacing Crate Toss with Charry Czar shows no Q gain/).waitFor();
  } finally {
    await page.close();
  }
}

// The Creative Pivot farm note says generator income during the projected farm pays for upgrades.
async function checkPivotFarmNote(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const state = {
    lastOpenedGameVersion: "v0.9782", redrawCount: 1, totalQuintessenceGained: "1000", pendingQuintessence: "10",
    waxGeneratorUnlocked: true,
    playerStats: { attack: 1e6, maxHp: 1e7, attackSpeed: 500 },
    availableSketches: ["crate_toss", "stick man"], glossaryUnlocks: ["crate_toss", "stick man"], sketchSwapperUnlocked: true,
    fundamentals: { maxVictories: 30, quintessencePinnacle: 1 }, preSelectedPivotSketches: { framed: ["charry_czar"] },
  };
  const response = () => page.waitForResponse(r => r.url().endsWith("/api/analyze"));
  const pivotBody = page.locator("#boardPivotBody");
  try {
    await page.goto(url);
    const loaded = response();
    await page.locator("#saveFile").setInputFiles({ name: "pivot-farm.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await completedAnalysis(loaded);
    const note = pivotBody.getByText(/"After farming the board" assumes up to 25 wins .*\(Stick Man\), then the best shop upgrades you can afford with those rewards and the generator income earned while the fights run\./);
    await note.waitFor();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await note.isVisible());
      if (process.env.AUDIT_SCREENSHOTS) await pivotBody.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `pivot-farm-note-${width}.png`) });
    }
  } finally {
    await page.close();
  }
}

// Pending Q forecasts spend Temporal Skip charges and name them in the next move.
async function checkTimeSkipNote(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const state = { lastOpenedGameVersion: "v0.9782", redrawCount: 0, pendingQuintessence: "10", concepts: { Graphite: "1" },
    conceptMilestones: { Graphite: 1 }, playerStats: { attack: 1e12, maxHp: 1e12, attackSpeed: 500 },
    availableSketches: ["stick man"], glossaryUnlocks: ["stick man"], timeSkipCharges: 2.5,
    fundamentals: { maxVictories: 2, overkillMultiplier: 1, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 30, timeSkipChargeHours: 6 } };
  const body = page.locator("#nextActionBody");
  const response = () => page.waitForResponse(r => r.url().endsWith("/api/analyze"));
  const finish = async pending => {
    const result = await completedAnalysis(pending);
    await page.waitForFunction(() => !document.querySelector("#startSteamButton").disabled && document.body.classList.contains("has-analysis"));
    return result;
  };
  try {
    await page.goto(url);
    const loaded = response();
    await page.locator("#saveFile").setInputFiles({ name: "q-skips.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await finish(loaded);
    await showView(page, "now");
    await openDetails(page, "#redrawWindow");
    const [compared] = await Promise.all([response(), page.getByLabel("Redraw in (minutes, optional)").fill("60")]);
    const { analysis } = await finish(compared);
    // The one-hour window spends the two stored charges at once.
    assert.equal(analysis.recommendation.qPlan.baselineNotes.timeSkipsUsed, 2);
    await body.getByText("Assumes you use 2 Temporal Skips, each as soon as it is ready (+1 h of production).", { exact: false }).waitFor();
    if (process.env.AUDIT_SCREENSHOTS) await body.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "q-time-skips.png") });
  } finally {
    await page.close();
  }
}

async function checkNextMoveQ(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const state = { lastOpenedGameVersion: "v0.978", redrawCount: 1, totalQuintessenceGained: "1000", pendingQuintessence: "10", totalEarnedCurrencies: { Graphite: 1500 },
    concepts: {}, conceptMilestones: {}, playerStats: { attack: 1e12, maxHp: 1e12, attackSpeed: 500 },
    availableSketches: ["stick man", "pickle_oh", "hyena_hulk"], glossaryUnlocks: ["stick man", "pickle_oh"],
    sketchVictories: { hyena_hulk: 2 }, sketchRunVictories: { hyena_hulk: 1 },
    fundamentals: { maxVictories: 2, overkillMultiplier: 1 } };
  const body = page.locator("#nextActionBody");
  const response = () => page.waitForResponse(r => r.url().endsWith("/api/analyze"));
  const finish = async pending => {
    const result = await completedAnalysis(pending);
    await page.waitForFunction(() => !document.querySelector("#startSteamButton").disabled && document.body.classList.contains("has-analysis"));
    return result;
  };
  try {
    await page.goto(url);
    const loaded = response();
    await page.locator("#saveFile").setInputFiles({ name: "q-board.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await finish(loaded);
    await openDetails(page, "#farmPlanner");
    const selected = response();
    await page.locator("#targetSelect").selectOption("hyena_hulk");
    await finish(selected);
    await showView(page, "now");
    await body.getByRole("heading", { name: "Hyena Hulk reached the victory limit" }).waitFor();
    assert.match(await body.innerText(), /2\/2/);
    assert.equal(await page.locator("#boardRows .board-pick").count(), 0);
    assert.ok(await page.locator("#findMultiStepFarm").isHidden());
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await body.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "completed-target-" + width + ".png") });
    }
    await showView(page, "now");
    const [compared] = await Promise.all([response(), page.getByRole("combobox", { name: "Goal", exact: true }).selectOption("board")]);
    const { analysis } = await finish(compared);
    assert.equal(analysis.recommendation.targetId, "pickle_oh");
    await body.getByRole("heading", { name: "Farm Pickle-Oh" }).waitFor();
    const pickle = analysis.recommendation.qPlan.rows.find(row => row.id === "pickle_oh");
    assert.ok((await body.innerText()).includes(`2152 pending Q${pickle.sampledPaths ? " on average" : ""} at redraw in 1 h`));
    // The first Graphite milestone needs a purchase, so the forecast names it.
    assert.match(await body.innerText(), /Assumes you buy Graphite 1 at .+ by hand once affordable/);
    if (process.env.AUDIT_SCREENSHOTS) await body.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "q-milestones.png") });
    await page.locator("#boardRows tr").filter({ hasText: "Pickle-Oh" }).getByText("Recommended fight").waitFor();
    await body.getByText("Compare pending Q at redraw").press("Enter");
    const rows = body.getByRole("table").locator("tbody tr");
    assert.equal(await rows.count(), 5);
    assert.equal(await rows.filter({ hasText: "Synthesis alone" }).locator("td").innerText(), "10");
    await rows.filter({ hasText: /Stick Man → Pickle-Oh.*Switch after the first win against Stick Man/ }).waitFor();
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await rows.last().isVisible());
    }
    await openDetails(page, "#redrawWindow");
    let invalidRequests = 0;
    const countAnalysis = request => { if (request.url().endsWith("/api/analyze")) invalidRequests++; };
    page.on("request", countAnalysis);
    await page.getByLabel("Redraw in (minutes, optional)").fill("0");
    await page.getByRole("status").filter({ hasText: "Enter a redraw time greater than zero" }).waitFor();
    assert.equal(await page.locator("#redrawMinutes").getAttribute("aria-invalid"), "true");
    await page.waitForTimeout(650); // The input schedules analysis after 450 ms.
    page.off("request", countAnalysis);
    assert.equal(invalidRequests, 0);
    const shortened = response();
    await page.getByLabel("Redraw in (minutes, optional)").fill("0.001");
    assert.equal((await finish(shortened)).analysis.recommendation.action, "synthesis_only");
    assert.equal(await page.locator("#redrawMinutes").getAttribute("aria-invalid"), "false");
    await body.getByRole("heading", { name: "Synthesize until redraw" }).waitFor();
    assert.equal(await page.locator("#boardRows .board-pick").count(), 0);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("rd-sim-history"))[0].replay.settings);
    assert.equal(saved.nextMoveGoal, "board");
    assert.equal(saved.redrawInSeconds, 0.06);
    const restored = response();
    await showView(page, "now");
    await page.getByLabel("Goal", { exact: true }).selectOption("target");
    await finish(restored);
    assert.ok(await page.locator("#redrawWindow").isHidden());
    await openDetails(page, "#advancedTools");
    await openDetails(page, "#compareDetails");
    const replay = response();
    await page.locator(".history-item").filter({ hasText: "farm_for_q" }).first().getByRole("button", { name: "Repeat analysis" }).click();
    await finish(replay);
    await showView(page, "now");
    await body.getByRole("heading", { name: "Farm Pickle-Oh" }).waitFor();
    assert.equal(await page.getByLabel("Goal", { exact: true }).inputValue(), "board");
    await openDetails(page, "#redrawWindow");
    assert.equal(await page.getByLabel("Redraw in (minutes, optional)").inputValue(), "");
    await page.getByLabel("Redraw in (minutes, optional)").fill("0");
    await openDetails(page, "#otherSave");
    await page.locator("#clearButton").click();
    await showView(page, "now");
    assert.ok(await page.locator("#nextActionPanel").isHidden());
    const reimport = response();
    await page.locator("#saveFile").setInputFiles({ name: "next-board.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await finish(reimport);
    await openDetails(page, "#redrawWindow");
    assert.equal(await page.getByLabel("Redraw in (minutes, optional)").inputValue(), "");
    assert.equal(await page.locator("#redrawMinutes").getAttribute("aria-invalid"), "false");
    const goal = page.locator("#pendingQGoal");
    await goal.fill("oops");
    await page.locator("#pendingQError").getByText(/positive pending Q goal/).waitFor();
    const threshold = response();
    await goal.fill("1e400");
    const { analysis: goalAnalysis } = await finish(threshold);
    assert.equal(goalAnalysis.recommendation.qPlan.baselineGoalChance, 0);
    await body.getByText("Compare pending Q at redraw").press("Enter");
    await body.getByRole("columnheader", { name: "Chance to reach goal" }).waitFor();
    assert.equal(await body.getByRole("row").filter({ hasText: "Synthesis alone" }).locator("td").last().innerText(), "0.0%");
  } finally {
    await page.close();
  }
}

async function checkRedrawFarmPlans(browser, dir) {
  const { sketches, state } = redrawFarmFixture();
  const dataPath = path.join(dir, "redraw-catalog.json");
  await writeFile(dataPath, JSON.stringify({ metadata: { platform: "web" }, sketches }));
  const server = createWebServer({ dataPath, legacyDataPath: dataPath, updateDataOnImport: false });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const response = () => page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
    const loaded = response();
    await page.locator("#saveFile").setInputFiles({ name: "redraw.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ state })) });
    await completedAnalysis(loaded);
    await openDetails(page, "#farmPlanner");
    await page.locator("#longFarmStatus").getByText(/Load a Steam save/).waitFor();
    const plan = page.locator("#redrawFarmPlans details").first();
    await plan.getByText("Farm First Draft × 2").waitFor();
    assert.deepEqual(await plan.locator("li").allTextContents(), [
      "Farm First Draft × 2", "Farm Second Draft × 1", "Fight Final Draft · 100.0% win chance",
    ]);
    assert.match(await plan.locator("summary").textContent(), /Final Draft \+ First Draft \+ Second Draft.*per redraw/);
    await plan.locator("summary").press("Enter");
    assert.equal(await plan.locator("ol").isVisible(), false);
    await page.setViewportSize({ width: 390, height: 844 });
    await plan.locator("summary").press("Enter");
    assert.ok(await plan.locator("ol").isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    const changed = response();
    await page.locator("#targetSelect").selectOption("first");
    await completedAnalysis(changed);
    await plan.getByText(/No farming needed/).waitFor();
    assert.equal(await plan.locator("li").count(), 1);
  } finally {
    await page.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
}

/** The Plan view on a real analysis: the verdict, quick picks, farm steps and a target outside the board. */
async function checkTargetPlan(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const analysis = () => completedAnalysis(page.waitForResponse(r => r.url().endsWith("/api/analyze"))).then(({ analysis }) => analysis);
  const idle = () => page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
  const shot = async name => { if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, name), fullPage: true }); };
  try {
    await page.goto(url);
    await showView(page, "plan");
    const sheet = page.locator("#targetSheet");
    await sheet.getByText("Load a save to see your win chance.").waitFor();
    const save = { version: 88, meta: { profile: "steam", gameVersion: "v0.9782" }, state: { sketchVictories: {}, shopLevels: {}, fundamentals: { maxVictories: 200 },
      availableSketches: ["stygian_dweller", "poison_dart_frog", "dumb_door", "smudge", "clockwork_heart", "stick_knight"],
      playerStats: { maxHp: 150000, attack: 4600, attackSpeed: 900, minDamage: 70, maxDamage: 130, critChance: 25, critDmg: 180, armor: 400, armorPen: 600,
        accuracy: 20, regen: 900, lifesteal: 5, burnDamage: 40, dodge: 8, parry: 5, multiStrikeChance: 15 } } };
    let next = analysis();
    await page.locator("#saveFile").setInputFiles({ name: "plan.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(save)) });
    await next;
    await idle();
    // Loading a save returns to Now. Farms for the target are compared once the goal asks for them.
    await showView(page, "plan");
    const picks = page.locator("#targetPicks button");
    assert.equal(await picks.count(), 6);
    next = analysis();
    await page.locator('#targetPicks [data-target="stygian_dweller"]').press("Enter");
    const planned = await next;
    await idle();
    assert.equal(planned.target.id, "stygian_dweller");
    assert.equal(planned.nextMoveGoal, "target");
    assert.equal(await page.locator("#targetSelect").inputValue(), "stygian_dweller");
    assert.equal(await page.locator('#targetPicks [aria-pressed="true"]').getAttribute("data-target"), "stygian_dweller");
    assert.match(await page.locator("#targetHeadline").innerText(), /Stygian Dweller/);
    const best = planned.recommendation.farm.best;
    assert.ok(best && (best.afterWinRate - planned.recommendation.farm.baseline.winRate) * planned.recommendation.farm.trials >= 5, "the fixture needs a farm that helps");
    const steps = sheet.locator(".steps button");
    assert.equal(await steps.count(), 2 + (best.purchasePlans.length ? 1 : 0) + (best.opening?.meditation ? 1 : 0));
    const now = await page.locator("#targetOddsValue").innerText();
    await steps.last().press("Enter");
    assert.equal(await page.locator("#targetOddsValue").innerText(), `${(best.afterWinRate * 100).toFixed(1)}%`);
    assert.equal(await page.locator("#targetOddsLabel").innerText(), "Win chance after this step");
    await shot("plan-steps.png");
    await steps.last().press("Enter");
    assert.equal(await page.locator("#targetOddsValue").innerText(), now);
    // Every text on the light sheet needs a dark color.
    const faint = await sheet.locator("h2, h3, p, span, small, strong, summary, #openTargetForecast").evaluateAll(nodes => nodes.filter(node => {
      const [r, g, b] = getComputedStyle(node).color.match(/\d+/g).map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b > 115;
    }).map(node => node.textContent));
    assert.deepEqual(faint, []);
    // While a new target is calculated, the sheet shows no numbers of the old one.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route("**/api/analyze", async route => { await gate; await route.continue(); }, { times: 1 });
    await page.locator("#targetFilterInput").fill("Duct-Taped");
    assert.equal(await page.locator("#targetPicksTitle").innerText(), "Matches");
    next = analysis();
    await picks.first().click();
    await sheet.getByText("Calculating your win chance…").waitFor();
    assert.equal(await page.locator("#targetHeadline").innerText(), "Duct-Taped Banana");
    assert.ok(await page.locator("#targetOdds").isHidden() && await page.locator("#planMetrics").isHidden() && await page.locator("#targetRoute").isHidden());
    release();
    await next;
    await idle();
    await sheet.getByRole("button", { name: "Open boards to redraw for" }).press("Enter");
    assert.ok(await page.locator("#plannerRedraw").evaluate(element => element.open && element.contains(document.activeElement)));
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await shot(`plan-${width}.png`);
    }
    // Clearing the save also clears the opponents and odds read from it.
    assert.equal(await picks.count(), 6);
    await page.locator("#clearButton").evaluate(button => button.click());
    await sheet.getByText("Load a save to see your win chance.").waitFor();
    assert.equal(await picks.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function checkCharts(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(url);
    const save = { version: 88, meta: { profile: "steam", gameVersion: "v0.9782" }, state: { sketchVictories: {}, shopLevels: {}, fundamentals: { maxVictories: 200 },
      availableSketches: ["stygian_dweller", "poison_dart_frog", "dumb_door", "stick man", "smudge", "clockwork_heart", "stick_knight", "danger_noodle", "deep_diver", "mobius_strip"],
      playerStats: { maxHp: 180000, attack: 5200, attackSpeed: 900, minDamage: 70, maxDamage: 130, critChance: 25, critDmg: 180, armor: 400, armorPen: 600,
        accuracy: 20, regen: 900, lifesteal: 5, burnDamage: 40, dodge: 8, parry: 5, multiStrikeChance: 15 } } };
    const imported = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "charts.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(save)) });
    await completedAnalysis(imported);
    const shots = process.env.AUDIT_SCREENSHOTS;
    if (shots) {
      await page.evaluate(() => document.activeElement?.blur());
      await page.screenshot({ path: path.join(shots, "charts-now.png") });
    }
    await openDetails(page, "#farmPlanner");
    const changed = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#targetSelect").selectOption("stygian_dweller");
    await completedAnalysis(changed);
    await openDetails(page, "#forecastDetails");
    const panel = page.locator("#statCurvePanel");
    assert.equal(await panel.locator("#statCurveStat option[value='attackSpeed']").count(), 0);
    await page.route("**/api/stat-curve", route => route.fulfill({ status: 503, json: { ok: false, error: "Please retry." } }), { times: 1 });
    const draw = panel.getByRole("button", { name: "Draw curve" });
    await draw.press("Enter");
    await panel.getByText("Please retry.").waitFor();
    await draw.press("Enter");
    await panel.getByRole("img", { name: /^Attack now: / }).waitFor();
    await panel.getByText("Show values", { exact: true }).press("Enter");
    assert.equal(await panel.locator("tbody tr").count(), 13);
    await panel.getByText("Show values", { exact: true }).press("Enter");
    await panel.locator(".chart-plot").hover();
    await panel.locator(".chart-readout").getByText(/95% range/).waitFor();
    await page.mouse.move(0, 0);
    if (shots) await panel.screenshot({ path: path.join(shots, "charts-curve.png") });
    await page.route("**/api/stat-ranking", route => route.fulfill({ status: 503, json: { ok: false, error: "Ranking failed." } }), { times: 1 });
    const rank = panel.getByRole("button", { name: "Compare all stats" });
    await rank.press("Enter");
    await panel.getByText("Ranking failed.").waitFor();
    await rank.press("Enter");
    await panel.locator(".stat-ranking-summary").getByText(/^(You win .* now|No sampled win yet|You won all)/).waitFor();
    if (await panel.locator("#statRankingResult details").count()) await panel.locator("#statRankingResult details > summary").press("Enter");
    assert.ok(await panel.locator("#statRankingResult tbody tr").count() > 5);
    if (shots) await panel.locator(".stat-ranking").screenshot({ path: path.join(shots, "charts-ranking.png") });
    assert.ok(await panel.getByRole("img", { name: /^Attack now: / }).isVisible(), "the curve stays next to the ranking");
    await page.route("**/api/needed-stats", route => route.fulfill({ status: 503, json: { ok: false, error: "Search failed." } }), { times: 1 });
    const need = panel.getByRole("button", { name: "Find what I need" });
    await need.press("Enter");
    await panel.getByText("Search failed.").waitFor();
    await need.press("Enter");
    const needed = panel.locator("#neededStatsResult");
    await needed.locator(".stat-ranking-summary").getByText(/^You win .* now\./).waitFor();
    await panel.locator("#startBuffs > summary").press("Enter");
    const haste = panel.getByLabel("Haste (max 1,000)");
    await haste.fill("2000");
    await need.press("Enter");
    assert.ok(await haste.evaluate(input => input === document.activeElement), "a value over the limit gets the focus");
    await panel.getByRole("button", { name: "Max Haste and Inspiration" }).press("Enter");
    assert.equal(await haste.inputValue(), "1000");
    assert.equal(await panel.locator("#startBuffsNow").innerText(), "1,000 Haste and 100 Inspiration");
    assert.equal(await needed.innerText(), "", "results from the old start are cleared");
    assert.equal(await panel.locator("#statCurveResult").innerText(), "");
    await need.press("Enter");
    await needed.locator(".stat-ranking-summary").getByText(/^With these buffs you win .* From a fresh start you win /).waitFor();
    if (shots) await panel.screenshot({ path: path.join(shots, "charts-needed.png") });
    await draw.press("Enter");
    await panel.getByRole("img", { name: /^Attack now: / }).waitFor();
    await openDetails(page, ".forecast-details");
    const times = page.locator("#fightTimeChart");
    assert.match(await times.getByRole("img").getAttribute("aria-label"), /^Of \d+ fights, /);
    await times.locator(".chart-plot").hover();
    await times.getByText(/^By .* won, .* lost\.$/).waitFor();
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (shots) await page.locator("#forecastDetails").screenshot({ path: path.join(shots, `charts-forecast-${width}.png`) });
    }
    await openDetails(page, "#advancedTools");
    const health = page.locator("#fightHealthChart");
    const holder = await health.evaluate(node => { const details = node.closest("details"); details.open = true; return details.id; });
    assert.ok(holder);
    await health.getByRole("img").waitFor();
    assert.match(await health.getByRole("img").getAttribute("aria-label"), /Health at the end: you .*, opponent /);
    if (shots) await health.locator("xpath=..").screenshot({ path: path.join(shots, "charts-health.png") });
    const fights = page.locator("#traceFight");
    const kinds = await fights.locator("option").evaluateAll(options => options.map(option => option.value));
    assert.ok(kinds.length >= 1 && kinds.every(kind => ["win", "loss", "timeout", "closest"].includes(kind)), kinds.join());
    const seen = new Set();
    for (const kind of kinds.length > 1 ? kinds : []) {
      await fights.selectOption(kind);
      seen.add(await health.getByRole("img").getAttribute("aria-label"));
    }
    if (kinds.length > 1) assert.equal(seen.size, kinds.length);
    await panel.locator("#statCurveStat").evaluate(node => { node.value = "maxHp"; node.dispatchEvent(new Event("change")); });
    assert.equal(await panel.locator("#statCurveResult").innerText(), "");
  } finally {
    await page.close();
  }
}

async function checkOverlay(browser, url, dir) {
  const page = await browser.newPage({ viewport: { width: 380, height: 360 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const file = path.join(dir, "slot-1.json");
  const write = state => writeFile(file, JSON.stringify({ version: 87, meta: { profile: "steam", slot: 1 }, state: { redrawCount: 5,
    availableSketches: ["little_stapler", "rorschach_bat"], playerStats: { maxHp: 45000, attack: 100, attackSpeed: 800 }, ...state } }));
  const shot = async name => { if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, name) }); };
  try {
    // The overlay needs no dashboard and says what it waits for.
    await page.goto(url + "overlay");
    const status = page.locator("#status");
    await status.getByText("Waiting for the Steam save. No active Steam save found.").waitFor();
    await shot("overlay-empty.png");
    await write();
    await writeFile(path.join(dir, "last-slot.txt"), "1");
    const title = page.locator("#title");
    await title.getByText(/Rorschach Bat$/).waitFor();
    await status.getByText(/^Slot 1 · saved at /).waitFor();
    assert.match(await page.locator("#stats").innerText(), /Win chance\s+100\.0%/);
    await shot("overlay-fight.png");
    for (const width of [240, 320, 600]) {
      await page.setViewportSize({ width, height: 360 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await shot(`overlay-${width}.png`);
    }
    await page.setViewportSize({ width: 380, height: 360 });
    await write({ playerStats: { maxHp: 10, attack: 1, attackSpeed: 800 } });
    await page.waitForFunction(() => document.querySelector("#title").dataset.tone !== "go");
    await shot("overlay-stop.png");
    // A Brush that costs Q is named under the move, also in the narrowest window.
    assert.equal(await page.locator("#brushes").isVisible(), false);
    const concepts = value => ({ Graphite: value, Wax: value });
    await write({ lastOpenedGameVersion: "v0.9782", totalQuintessenceGained: "1e6", pendingQuintessence: "10", activeTime: 60, offlineTime: 0,
      concepts: concepts("1"), conceptMilestones: concepts(1), totalEarnedCurrencies: concepts("200000"), totalBattleEarnedCurrencies: concepts("200000"), fundamentals: {},
      multiverse: { currentUniverseId: "mv-original", firstClearPerkIds: ["advanced-brush-settings"], collectibles: { equipped: ["wax"], equippedEffects: { "reward:Wax": 23.9 }, recycled: {},
        brushes: [{ id: "wax", tier: 1, effects: { "reward:Wax": 23.9 } }, { id: "q", tier: 2, effects: { "reward:Graphite": 20, qe: 20 } }],
        presets: [{ brushIds: ["wax"] }, { brushIds: ["q"] }], redrawPreset: 0, activeBrushPreset: 0 } } });
    const brushes = page.locator("#brushes");
    await brushes.getByText(/^Load Brush preset 2 \(Q 20x, Graphite rewards 20x\): about .+x the Q in 10 min\. Set it for redraws too/).waitFor();
    for (const width of [240, 380]) {
      await page.setViewportSize({ width, height: 360 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await shot(`overlay-brush-${width}.png`);
    }
    if (process.env.AUDIT_SCREENSHOTS) {
      const wide = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await wide.goto(url);
      const loaded = wide.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await wide.locator("#startSteamButton").click();
      await completedAnalysis(loaded);
      await wide.locator(".next-action-body .brush-hint").waitFor();
      for (const width of [1280, 390]) {
        await wide.setViewportSize({ width, height: 900 });
        await wide.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `dashboard-brush-${width}.png`) });
      }
      await wide.close();
    }
    await write({ playerStats: { maxHp: 10, attack: 1, attackSpeed: 800 } });
    await brushes.waitFor({ state: "hidden" });
    // A dashboard that follows the slot passes its goal on.
    const dashboard = await browser.newPage();
    try {
      await dashboard.goto(url);
      const loaded = dashboard.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await dashboard.locator("#startSteamButton").click();
      await completedAnalysis(loaded);
      await dashboard.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
      const retargeted = dashboard.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await dashboard.locator("#nextMoveGoal").selectOption("target");
      await completedAnalysis(retargeted);
      await dashboard.getByLabel("Update after each Steam save").check();
      await page.locator("#goal").getByText(/^Goal: beat /).waitFor();
      await shot("overlay-goal.png");
      const popup = dashboard.waitForEvent("popup");
      await dashboard.getByRole("link", { name: "Open small window" }).click();
      await (await popup).locator("#goal").getByText(/^Goal: beat /).waitFor();
      // The Artist goal says how the run stands against them, in both windows.
      await write({ lastOpenedGameVersion: "v0.9782", activeTime: 60, fundamentals: { maxVictories: 5 },
        multiverse: { currentUniverseId: "mv-original", currentUniverseArtistUnlocked: true } });
      const artist = dashboard.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await dashboard.getByLabel("Goal", { exact: true }).selectOption("artist");
      assert.equal((await completedAnalysis(artist)).analysis.nextMoveGoal, "artist");
      await dashboard.locator(".next-action-body .goal-note").getByText(/^This run is not expected to beat the Artist/).waitFor();
      assert.equal(await dashboard.locator("#redrawWindow").isHidden(), true);
      await page.locator("#goal").getByText("Goal: beat the Artist", { exact: true }).waitFor();
      await page.locator("#reasoning").getByText(/This run is not expected to beat the Artist/).waitFor();
      for (const width of [1280, 390, 320]) {
        await dashboard.setViewportSize({ width, height: 900 });
        assert.equal(await dashboard.evaluate(() => document.documentElement.scrollWidth), width);
        if (process.env.AUDIT_SCREENSHOTS) await dashboard.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `dashboard-artist-${width}.png`) });
      }
      await shot("overlay-artist.png");
      const back = dashboard.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await dashboard.getByLabel("Goal", { exact: true }).selectOption("target");
      await completedAnalysis(back);
      await page.locator("#goal").getByText(/^Goal: beat (?!the Artist)/).waitFor();
    } finally {
      await dashboard.close();
    }
    // The goal stays after the dashboard closes. The last result stays while a save is unreadable.
    const before = await title.innerText();
    await writeFile(file, "broken");
    await status.getByText(/^Waiting for the Steam save\./).waitFor();
    assert.equal(await title.innerText(), before);
    await write({ playerStats: { maxHp: 45000, attack: 5000, attackSpeed: 800 } });
    await status.getByText(/^Slot 1 · saved at /).waitFor();
    assert.match(await page.locator("#goal").innerText(), /^Goal: beat /);
    // After a patch the window says so, and one click reads the new data.
    let build = { ok: true, stale: true, forecastsQ: true, catalog: { gameVersion: "v0.9782", buildId: "1" }, installed: { gameVersion: "v0.98", buildId: "2" } };
    let update = { updated: false, offline: true };
    await page.route("**/api/game-build", route => route.fulfill({ json: build }));
    await page.route("**/api/import-bundle", route => {
      if (update.updated) build = { ...build, stale: false, forecastsQ: false, catalog: build.installed };
      return route.fulfill({ json: { ok: true, update } });
    });
    await page.reload();
    const notice = page.locator("#gameBuildNotice");
    await notice.getByText("Steam installed v0.98. Forecasts still use data from v0.9782.").waitFor();
    await status.getByText(/^Slot 1 · saved at /).waitFor();
    await shot("overlay-patch.png");
    for (const width of [240, 380]) {
      await page.setViewportSize({ width, height: 360 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    const refresh = notice.getByRole("button", { name: "Refresh Steam data" });
    await refresh.click();
    await notice.getByText(/^The installed game could not be read\./).waitFor();
    update = { updated: true, offline: false };
    await refresh.click();
    await notice.waitFor({ state: "hidden" });
    await page.locator("#gameCheckNotice").getByText(/^Quintessence forecasts are off/).waitFor();
    await shot("overlay-check.png");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

// Redrawing the board must neither move its rows nor drop keyboard focus.
async function checkBoardRefresh(browser, url, dir) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const strong = ["rex", "hyena_hulk", "awakened_paragon", "transcendent_paragon", "nascent_paragon", "mona_lisa", "starry_night", "the_scream", "david"];
  const write = attack => writeFile(path.join(dir, "slot-1.json"), JSON.stringify({ version: 87, meta: { profile: "steam", slot: 1 },
    state: { redrawCount: 5, availableSketches: ["smudge", "scribble", ...strong], playerStats: { maxHp: 500, attack, attackSpeed: 500, accuracy: 100 } } }));
  try {
    await write(60);
    await writeFile(path.join(dir, "last-slot.txt"), "1");
    await page.goto(url);
    const load = async () => {
      const response = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await page.locator("#startSteamButton").click();
      await completedAnalysis(response);
      await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    };
    await load();
    await page.evaluate(() => {
      const read = selector => {
        const row = document.querySelector(`#boardRows [data-row="smudge"] ${selector}`);
        if (!row) return null;
        const { display, alignItems, gap, fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(row);
        const name = row.querySelector(".board-name").getBoundingClientRect();
        const cell = row.closest("tr").getBoundingClientRect();
        return { display, alignItems, gap, fontFamily, fontSize, fontWeight, lineHeight, nameLeft: name.left - cell.left, nameTop: name.top - cell.top };
      };
      window.readBoardRow = read;
      new MutationObserver(() => { window.previewRow ??= read(".board-opponent"); }).observe(document.querySelector("#boardRows"), { childList: true });
    });
    await load();
    const { preview, interactive } = await page.evaluate(() => ({ preview: window.previewRow, interactive: window.readBoardRow("button") }));
    assert.ok(preview, "the reload should show preview rows first");
    // The odds arrive after the preview and may settle the row by a fraction of a pixel.
    for (const side of ["nameLeft", "nameTop"]) {
      assert.ok(Math.abs(preview[side] - interactive[side]) < 1, `${side} moved from ${preview[side]} to ${interactive[side]}`);
      delete preview[side];
      delete interactive[side];
    }
    assert.deepEqual(preview, interactive);

    const toggle = page.locator("#boardZeroToggle");
    await page.getByLabel("Update after each Steam save").check();
    await page.locator("#slotFollowStatus").getByText("Up to date with the last save.").waitFor();
    await toggle.focus();
    const before = await toggle.elementHandle();
    await page.waitForTimeout(20);
    await write(61);
    await page.waitForFunction(() => document.querySelector('#currentSpecsGrid [data-stat-key="attack"] strong').textContent === "61");
    await page.waitForFunction(() => document.activeElement?.id === "boardZeroToggle");
    assert.equal(await before.evaluate(element => element.isConnected), false);
  } finally {
    await page.close();
  }
}

// A redraw that counts ready Temporal Skips tells the player to use them and fits narrow screens.
async function checkRedrawWithSkips(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const state = { lastOpenedGameVersion: "v0.978", redrawCount: 1, totalQuintessenceGained: "1e6", pendingQuintessence: "1e6", activeTime: 600,
    concepts: { Graphite: "1e3" }, conceptMilestones: { Graphite: 1 }, totalEarnedCurrencies: {}, timeSkipCharges: 3.2,
    playerStats: { attack: 1, maxHp: 10, attackSpeed: 500 }, availableSketches: ["hyena_hulk"],
    fundamentals: { maxVictories: 2, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 60, timeSkipChargeHours: 6, maxTimeSkips: 4 } };
  try {
    await page.goto(url);
    const loaded = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "skips.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam" }, version: 87, state })) });
    await completedAnalysis(loaded);
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    await showView(page, "now");
    const goal = page.getByRole("combobox", { name: "Goal", exact: true });
    if (await goal.inputValue() !== "board") {
      const compared = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await goal.selectOption("board");
      await completedAnalysis(compared);
    }
    const body = page.locator("#nextActionBody");
    await body.getByRole("heading", { name: "Use 3 Temporal Skips, then redraw" }).waitFor();
    assert.match(await body.innerText(), /Using them now brings this run to [\s\S]+Without Temporal Skips: /);
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `redraw-skips-${width}.png`) });
    }
  } finally {
    await page.close();
  }
}

async function checkSlotFollow(browser, url, dir) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const file = path.join(dir, "slot-1.json");
  const write = async (attack, redrawCount = 5) => {
    await writeFile(file, JSON.stringify({ version: 87, meta: { profile: "steam", slot: 1 }, state: { redrawCount,
      availableSketches: ["little_stapler", "rorschach_bat"], playerStats: { maxHp: 45000, attack, attackSpeed: 800 } } }));
  };
  try {
    await write(100);
    await writeFile(path.join(dir, "last-slot.txt"), "1");
    await page.goto(url);
    const follow = page.getByLabel("Update after each Steam save");
    assert.equal(await follow.isVisible(), false);
    const load = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#startSteamButton").click();
    await completedAnalysis(load);
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    const history = await page.evaluate(() => localStorage.getItem("rd-sim-history"));
    await follow.check();
    const status = page.locator("#slotFollowStatus");
    await status.getByText("Up to date with the last save.").waitFor();
    const sent = [];
    page.on("request", request => { if (request.url().endsWith("/api/analyze")) sent.push(request.postDataJSON()); });
    const attackShown = (value, tab = page) => tab.waitForFunction(text => document.querySelector('#currentSpecsGrid [data-stat-key="attack"] strong').textContent === text, String(value));
    // The next save arrives on its own and keeps keyboard focus on the same opponent.
    await page.waitForTimeout(20);
    await write(200);
    const opponent = page.locator('#boardRows button[data-opponent="little_stapler"]');
    await opponent.focus();
    await attackShown(200);
    await page.waitForFunction(() => document.activeElement?.dataset.opponent === "little_stapler");
    await status.getByText("Up to date with the last save.").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("rd-sim-history")), history);
    // The server calculated it. The page did not ask again.
    assert.equal(sent.length, 0);
    if (process.env.AUDIT_SCREENSHOTS) for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `follow-${width}.png`) });
    }
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    // Another view and assumed victories hold the update back.
    await showView(page, "plan");
    await status.getByText("Paused while another view is open.").waitFor({ state: "attached" });
    await write(300);
    await page.waitForTimeout(1500);
    await attackShown(200);
    await openDetails(page, "#farmPlanner");
    const assumed = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator('[data-sketch-id="little_stapler"] .kill-count').fill("1");
    await completedAnalysis(assumed);
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    await showView(page, "now");
    await status.getByText("Paused while assumed victories or a route are set.").waitFor();
    await write(400);
    await page.waitForTimeout(1500);
    assert.equal(sent.length, 1);
    // A new run clears them with the reload button and following goes on.
    const reload = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#startSteamButton").click();
    assert.equal((await completedAnalysis(reload)).analysis.finalStats.attack, 400);
    await status.getByText("Up to date with the last save.").waitFor();
    // A new run arrives the same way and following goes on with it.
    await write(500, 6);
    await attackShown(500);
    await page.getByText("New run in Steam slot-1.json.").waitFor();
    await status.getByText("Up to date with the last save.").waitFor();
    await write(600, 6);
    await attackShown(600);
    // A window with other settings takes over until this one asks again.
    const other = await browser.newPage();
    try {
      await other.goto(url);
      const opened = other.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await other.locator("#startSteamButton").click();
      await completedAnalysis(opened);
      await showView(other, "plan");
      await other.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
      await other.locator("#trialsSelect").evaluate(select => {
        select.value = [...select.options].find(option => option.value !== select.value).value;
      });
      await showView(other, "now");
      await other.getByLabel("Update after each Steam save").check();
      await status.getByText(/^Another window follows this slot/).waitFor();
      await write(700, 6);
      await attackShown(700, other);
      await attackShown(600);
      await follow.uncheck();
      await follow.check();
      await attackShown(700);
      await other.locator("#slotFollowStatus").getByText(/^Another window follows this slot/).waitFor();
    } finally {
      await other.close();
    }
    await writeFile(file, "broken");
    await status.getByText(/^Waiting for the Steam save\./).waitFor();
    await follow.uncheck();
    assert.equal(await status.innerText(), "");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function checkMeditation(browser, url) {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    const save = { state: { playerStats: { maxHp: 100, attack: 10, attackSpeed: 1000 },
      availableSketches: ["mariline", "vinchy"], preBattleMeditationUnlocked: true } };
    const imported = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "meditation.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(save)) });
    await completedAnalysis(imported);
    await openDetails(page, "#farmPlanner");
    const changed = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#targetSelect").selectOption("mobius_strip");
    await completedAnalysis(changed);
    await openDetails(page, "#forecastDetails");
    const panel = page.locator("#meditationPanel");
    const button = panel.getByRole("button", { name: "Compare meditations" });
    await page.route("**/api/meditation", route => route.fulfill({ status: 503, json: { ok: false, error: "Please retry." } }), { times: 1 });
    await button.press("Enter");
    await panel.getByText("Please retry.").waitFor();
    await button.press("Enter");
    await panel.getByText(/Meditate on Mariline for/).waitFor();
    assert.match(await panel.innerText(), /Priority stats: remedy, armor/);
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    const next = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#targetSelect").selectOption("rose_window");
    await completedAnalysis(next);
    await panel.getByText(/before fighting Rose Window/).waitFor();
    assert.equal(await panel.locator("#meditationResult").innerText(), "");

    const steamSave = { meta: { profile: "steam" }, state: { preBattleMeditationUnlocked: true,
      fundamentals: { maxVictories: 200 }, sketchVictories: {}, activeMeditationBuffs: [],
      availableSketches: ["marie_blur_ie", "plumber"], playerStats: { ...save.state.playerStats, hasteChance: 10, armor: 10 },
      battleStats: { armor: 10, hasteChance: 10 }, shopLevels: {} } };
    const steamImport = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "meditation-steam.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(steamSave)) });
    await completedAnalysis(steamImport);
    await openDetails(page, "#farmPlanner");
    const marie = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#targetSelect").selectOption("marie_blur_ie");
    await completedAnalysis(marie);
    await openDetails(page, "#forecastDetails");
    const simulation = page.waitForResponse(r => r.url().endsWith("/api/meditation"));
    await button.click();
    const { plan } = await (await simulation).json();
    assert.ok(plan.candidates.some(item => item.id === "plumber"));
    await panel.getByText(/Current setup:.*win chance/).waitFor();
    await panel.locator("summary").press("Enter");
    assert.match(await panel.locator("ol").innerText(), /Plumber/);

    const toolsSave = { meta: { profile: "steam" }, state: {
      preBattleMeditationUnlocked: true, sketchSwapperUnlocked: true, swappedSketchIds: [],
      fundamentals: { maxVictories: 200, swapperUses: 1 }, sketchVictories: {}, activeMeditationBuffs: [],
      availableSketches: ["ed_ink_son", "franklyn"], guaranteedSketchIds: [], bonusSketchIds: [],
      redrawBanishedSketchIds: [], multiverse: { currentUniverseId: "mv-original", retiredSketchIds: [] },
      playerStats: { ...save.state.playerStats, hasteChance: 10, armor: 10 },
      battleStats: { armor: 10, hasteChance: 10 }, shopLevels: {} } };
    const toolsImport = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "board-tools.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(toolsSave)) });
    await completedAnalysis(toolsImport);
    const toolsPanel = page.locator("#boardToolsPanel");
    await toolsPanel.waitFor({ state: "visible" });
    assert.match(await toolsPanel.locator("#boardPivotUses").innerText(), /2\/2 left/);
    assert.match(await toolsPanel.locator("#boardPivotHeadline").innerText(), /Pivot .* for Marie Blurry/);
    const deepButton = toolsPanel.locator("#boardDeepMeditation");
    const deepCheck = page.waitForResponse(r => r.url().endsWith("/api/meditation"));
    await deepButton.click();
    await deepCheck;
    await toolsPanel.locator("#boardMeditationBody").getByText(/Deep check/).waitFor();
    // A save with the game's preselected pivot list shows the fixed next roll, not pool odds.
    const marieOnly = ["marie_blur_ie"];
    const preselectedSave = { ...toolsSave, state: { ...toolsSave.state, preSelectedPivotSketches: {
      rough: marieOnly, framed: marieOnly, opus: marieOnly, masterpiece: marieOnly } } };
    const preselectedImport = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "board-tools-preselected.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(preselectedSave)) });
    await completedAnalysis(preselectedImport);
    await toolsPanel.locator("#boardPivotBody").getByText(/roll: Marie Blurry\. The game fixed it at redraw/).waitFor();
    assert.doesNotMatch(await toolsPanel.locator("#boardPivotBody").innerText(), /Roll chance|eligible replacements/);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
  } finally {
    await page.close();
  }
}

async function checkLongFarm(browser, dir) {
  const { sketches, state, targetId } = redrawFarmFixture();
  const difficultHelpers = Array.from({ length: 6 }, (_, index) => "guard" + index);
  for (const id of difficultHelpers) sketches[id] = { ...sketches[targetId], id, name: id, rarity: "rough",
    stats: { ...sketches[targetId].stats, maxHp: 1e6 } };
  const dataPath = path.join(dir, "long-farm-catalog.json");
  await writeFile(dataPath, JSON.stringify({ metadata: { platform: "steam" }, sketches, shopUpgrades: {} }));
  const steamSaveDir = await mkdtemp(path.join(dir, "live-farm-"));
  const server = createWebServer({ dataPath, steamSaveDir, checkpointPath: path.join(steamSaveDir, "checkpoint.json"), updateDataOnImport: false });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const loaded = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    const save = { meta: { profile: "steam" }, state: { ...state, redrawCount: 7, sketchVictories: {},
      availableSketches: [targetId, "first", "second"], fundamentals: { ...state.fundamentals, maxVictories: 2 } } };
    const slot = path.join(steamSaveDir, "slot-1.json");
    await writeFile(slot, JSON.stringify(save));
    await page.locator("#saveFile").setInputFiles({ name: "long-farm.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(save)) });
    await completedAnalysis(loaded);
    const shortcut = page.getByRole("button", { name: "Find a multi-step farm route" });
    assert.ok(await shortcut.isHidden());
    const retargeted = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await showView(page, "now");
    await page.locator("#nextMoveGoal").selectOption("target");
    const { analysis } = await completedAnalysis(retargeted);
    await page.getByRole("heading", { name: "Check this board before farming" }).waitFor();
    const zero = analysis.activeSketches.find(row => row.id !== targetId && row.winRate === 0);
    assert.ok(zero);
    await page.locator("#boardRows tr").filter({ has: page.getByRole("button", { name: "Inspect " + zero.name, exact: true }) })
      .getByRole("cell", { name: new RegExp(`^0 wins in ${zero.trials} trials\\.`) }).waitFor();
    await page.getByText(/up to 25 winning fights against one helper at a time/).waitFor();
    const panel = page.locator("#longFarmPanel");
    const button = panel.getByRole("button", { name: "Find farm route" });
    await page.route("**/api/long-farm", route => route.fulfill({ status: 503, json: { ok: false, error: "Please retry." } }), { times: 1 });
    await shortcut.press("Enter");
    const decision = page.locator("#targetBoardDecision");
    await decision.getByText("Please retry.").waitFor();
    assert.ok(!await page.locator("#farmPlanner").isVisible());
    const planned = page.waitForResponse(r => r.url().endsWith("/api/long-farm"));
    await page.getByRole("button", { name: "Retry route check" }).press("Enter");
    const { plan } = await (await planned).json();
    assert.equal(plan.status, "found");
    await decision.getByRole("heading", { name: "Keep this board for Final Draft" }).waitFor();
    await page.getByRole("button", { name: "View farm details" }).press("Enter");
    assert.ok(await page.locator("#longFarmTitle").evaluate(el => el === document.activeElement));
    await panel.getByText(/Board #7 · Keep this board for Final Draft/).waitFor();
    await panel.getByText(/Farm First Draft first/).waitFor();
    await panel.getByText(/Lower 95% bound .*win goal 50.0%/).waitFor();
    await panel.locator("summary").first().press("Enter");
    assert.match(await panel.locator("ol li").first().innerText(), /First Draft.*0 →/);
    assert.match(await panel.locator("ol li").nth(1).innerText(), /Second Draft.*0 →/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await panel.locator("ol").isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await panel.getByLabel(/Generator time/).fill("15");
    await showView(page, "now");
    assert.ok(await decision.isHidden());
    assert.ok(await shortcut.isVisible());
    await showView(page, "plan");
    assert.equal(await panel.locator("ol").count(), 0);
    const session = page.locator("#firstWinPanel");
    await session.getByRole("button", { name: "Compare chances" }).click();
    await session.getByText(/Win once against First Draft.*by the deadline/).waitFor();
    await session.getByText(/Win once against Second Draft.*by the deadline/).waitFor();
    assert.equal(await session.locator("li").count(), 4);
    await session.getByLabel("Helper sketch to farm first").selectOption("first");
    await session.getByRole("button", { name: "Compare chances" }).click();
    await session.getByText(/Win once against First Draft.*by the deadline/).waitFor();
    await session.getByText(/The chance is uncertain because some fight samples had too few wins/).waitFor();
    await session.getByText(/0\/2048 independent fights won/).first().waitFor();
    await session.getByText(/128\/128 independent helper fights won/).first().waitFor();
    assert.equal(await session.locator("li").count(), 3);
    assert.ok(await panel.locator("#trackFarmRoute").isHidden());
    const active = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    await page.locator("#startSteamButton").click();
    await completedAnalysis(active);
    await openDetails(page, "#farmPlanner");
    await button.click();
    await panel.getByRole("button", { name: "Track route in Steam" }).waitFor();
    await openDetails(page, "#farmCheckpoint");
    await page.getByRole("button", { name: "Pin active Steam save" }).click();
    await page.getByText("Saved a local copy of the active slot.").waitFor();
    await page.locator("#compareCheckpoint").click();
    await page.locator("#checkpointResult strong").getByText(/0.0% → 0.0%/).waitFor();
    await page.locator("#checkpointResult").getByText(/Original farm projection: 100.0%/).waitFor();
    await panel.getByRole("button", { name: "Track route in Steam" }).click();
    await panel.getByText(/0 of .*Farm First Draft for 2 more credits/).waitFor();
    save.state.sketchVictories.first = 2;
    save.state.playerStats = { ...state.playerStats, attack: 18 };
    await writeFile(slot, JSON.stringify(save));
    await panel.getByText(/2 of .*Farm Second Draft/).waitFor();
    save.state.playerStats.attack = 25;
    await writeFile(slot, JSON.stringify(save));
    await panel.getByText(/Try the target now/).waitFor();
    await page.locator("#compareCheckpoint").click();
    await page.locator("#checkpointResult strong").getByText(/0.0% → 100.0%/).waitFor();
    await page.locator("#checkpointResult summary").click();
    assert.match(await page.locator("#checkpointResult").innerText(), /attack: .* → 25/);
    save.state.redrawCount++;
    await writeFile(slot, JSON.stringify(save));
    await panel.getByText(/Tracking stopped.*board changed/).waitFor();
    // A guaranteed target on a dead-end board must not inherit the previous winning route.
    save.state = { ...save.state, playerStats: state.playerStats, redrawCount: 1337, availableSketches: [targetId, "first"],
      guaranteedSketchIds: [targetId], sketchVictories: {}, glossaryUnlocks: [targetId],
      fundamentals: { ...save.state.fundamentals, lookahead: 3 } };
    await writeFile(slot, JSON.stringify(save));
    await page.evaluate(id => localStorage.setItem("rd-sim-redraw-watch", JSON.stringify({ enabled: true, targets: [id] })), targetId);
    await page.reload();
    await page.locator("#watchMatches").getByText("Final Draft", { exact: true }).waitFor();
    assert.match(await page.locator("#watchBoardMeta").innerText(), /Redraw #1337/);
    await page.locator("#startSteamButton").click();
    await decision.getByRole("heading", { name: "Redraw for Final Draft" }).waitFor();
    await decision.getByText(/beat First Draft once before redrawing/).waitFor();
    assert.ok(!await page.locator("#farmPlanner").isVisible());
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, "target-redraw-" + width + ".png") });
    }
    save.state.redrawCount++;
    await writeFile(slot, JSON.stringify(save));
    await page.locator("#watchBoardMeta").getByText(/Redraw #1338/).waitFor();
    const reloadWatch = page.locator("#watchStale").getByRole("button", { name: "Reload Steam slot" });
    await reloadWatch.waitFor();
    await decision.getByText(/slot-1.json · Board #1337/).waitFor();
    // Too many rare openings for the first search. The watched board must resolve without a second click.
    save.state = { ...save.state, redrawCount: 1348, availableSketches: [targetId, "first", ...difficultHelpers],
      fundamentals: { ...save.state.fundamentals, lookahead: 20 }, currencies: {}, shopLevels: {},
      glossaryUnlocks: Object.keys(sketches) };
    await writeFile(slot, JSON.stringify(save));
    const extended = page.waitForResponse(r => r.url().endsWith("/api/long-farm"));
    await reloadWatch.click();
    const records = (await (await extended).text()).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(records[0].primary.phase, "verify_farm");
    const checked = records.at(-1);
    assert.equal(checked.redrawCount, 1348);
    assert.equal(checked.plan.reason, "search_budget");
    assert.equal(checked.plan.verification.status, "checked");
    await decision.getByRole("heading", { name: "Redraw for Final Draft" }).waitFor();
    await decision.getByText(/Board #1348.*0\/4096/).waitFor();
    await page.locator("#watchBoardMeta").getByText(/Redraw #1348/).waitFor();
    await reloadWatch.waitFor({ state: "hidden" });
    assert.ok(!await page.locator("#farmPlanner").isVisible());
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({path: path.join(process.env.AUDIT_SCREENSHOTS, "verified-farm-" + width + ".png")});
    }
    await page.getByRole("button", { name: "View farm details" }).click();
    await panel.getByText("First win within one hour").click();
    await panel.getByText(/Fight now · 0\/512 sessions with a win/).waitFor();
    await panel.getByText("Final setup check · 0/4096 target fights won").waitFor();
    await showView(page, "now");
    await page.locator("#nextMoveGoal").selectOption("board");
    await decision.waitFor({ state: "hidden" });
  } finally {
    await page.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

async function checkFightJournal(browser, url, testDir) {
  const fight = (targetId, won, chance, index) => JSON.stringify({ targetId, outcome: won ? "win" : "loss", low: chance, high: chance, at: 1e12 + index * 1000,
    model: String(ANALYSIS_MODEL_VERSION), game: "v0.9782" });
  // Twelve opponents within luck, and one that loses every fight it should win.
  const { sketches } = JSON.parse(await readFile(DEFAULT_DATA_PATH, "utf8"));
  const ids = Object.keys(sketches).slice(0, 13);
  const lines = ids.flatMap((id, row) => Array.from({ length: 6 }, (_, index) => fight(id, row !== 12, 0.99, row * 10 + index)));
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${url}steam-fights.html`);
    const status = page.locator("#fightJournalStatus");
    await status.getByText(/No fights compared yet/).waitFor();
    assert.equal(await page.locator("#fightJournalTable").isVisible(), false);
    // The journal is read once, so the filled view comes from its own server.
    const root = path.join(testDir, "filled");
    await mkdir(root);
    await writeFile(path.join(root, "fights.jsonl"), lines.join("\n"));
    const server = createWebServer({ dataPath: DEFAULT_DATA_PATH, updateDataOnImport: false, steamSaveDir: testDir, fightJournalDir: root });
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      await page.goto(`http://127.0.0.1:${server.address().port}/steam-fights.html`);
      await status.getByText(/78 fights compared: 72 won, 77\.2 forecast\. 1 opponent differs/).waitFor();
      const rows = page.locator("#fightJournalTable tbody tr");
      assert.equal(await rows.count(), 10);
      assert.match(await rows.first().innerText(), new RegExp(`${sketches[ids[12]].name}.*Fewer wins than forecast`, "s"));
      const more = page.locator("#fightJournalMore");
      await more.press("Enter");
      assert.equal(await rows.count(), 13);
      assert.equal(await more.getAttribute("aria-expanded"), "true");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
      await more.press("Enter");
      assert.equal(await rows.count(), 10);
      const calibration = page.locator("#calibration");
      assert.match(await calibration.getByRole("img").getAttribute("aria-label"), /90–100%: fewer wins than forecast/);
      await calibration.getByText("Show values", { exact: true }).press("Enter");
      assert.equal(await calibration.locator("tbody tr").count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  } finally {
    await page.close();
  }
}

async function checkMarieObservation(browser, dir) {
  const steamSaveDir = await mkdtemp(path.join(dir, "marie-"));
  const server = createWebServer({ dataPath: DEFAULT_DATA_PATH, steamSaveDir, fightLogDir: path.join(steamSaveDir, "archive"), updateDataOnImport: false });
  const page = await browser.newPage();
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const slot = { version: 87, meta: { profile: "steam", gameVersion: "v0.9773", savedAt: Date.now() }, state: {
      playerStats: { attack: 10, maxHp: 100, attackSpeed: 500 }, availableSketches: ["marie_blur_ie"], notificationHistory: [],
    } };
    const file = path.join(steamSaveDir, "slot-1.json");
    await writeFile(file, JSON.stringify(slot));
    await page.goto(`http://127.0.0.1:${server.address().port}/steam-fights.html`);
    await page.getByLabel("Target sketch").selectOption("marie_blur_ie");
    await page.getByText("Forecast settings", { exact: true }).click();
    await page.getByLabel("Trials", { exact: true }).fill("5");
    await page.getByLabel("Fight limit (s)").fill("5");
    await page.getByRole("button", { name: "Save pre-fight state" }).click();
    await page.locator("#watchStatus").getByText(/Waiting for Steam/).waitFor();
    const startTime = Date.now();
    const timestamp = startTime + 1100;
    slot.meta.savedAt = timestamp;
    slot.state.notificationHistory.push({ type: "DEFEAT", message: "Defeated by Marie Blurry! 7 second cooldown.", timestamp,
      action: { kind: "combat-log", encounterId: "browser-marie", startTime } });
    await writeFile(file, JSON.stringify(slot));
    await page.locator("#watchStatus").getByText(/Read from Steam/).waitFor();
    await page.locator("#actualOutcome").getByText(/Defeat/).waitFor();
  } finally {
    await page.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

async function checkFirstRunAndStorage(browser, url) {
  for (const mode of ["blocked", "quota"]) {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((storageMode) => {
        if (storageMode === "blocked") {
          Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Blocked", "SecurityError"); } });
        } else {
          Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
          Storage.prototype.removeItem = () => { throw new DOMException("Blocked", "SecurityError"); };
        }
      }, mode);
      try {
        await page.goto(url);
        const steam = page.locator("#startSteamButton");
        const otherSave = page.locator("#otherSave");
        const otherSaveSummary = otherSave.locator(":scope > summary");
        assert.ok(await steam.isVisible());
        assert.ok(await otherSaveSummary.isVisible());
        assert.ok(await otherSave.locator("#saveInput").isHidden());
        assert.ok(await page.getByText("never writes to it").isVisible());
        const bounds = await otherSaveSummary.boundingBox();
        assert.ok(bounds.y + bounds.height <= 900);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        // Without a Steam slot the form for a file or an export opens by itself.
        await steam.press("Enter");
        await page.getByText("No Steam save slot found.").waitFor();
        assert.ok(await otherSave.locator("#saveInput").isVisible());
        errors.length = 0;
        await openDetails(page, "#otherSave");
        const chooser = page.waitForEvent("filechooser");
        await otherSave.locator("label").filter({ has: page.locator("#saveFile") }).click();
        const saveText = await readFile(new URL("../fixtures/synthetic-save.txt", import.meta.url));
        const response = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
        await (await chooser).setFiles({ name: "save.txt", mimeType: "text/plain", buffer: saveText });
        await completedAnalysis(response);
        await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
        assert.ok(await steam.isVisible());
        assert.ok(await otherSave.locator("#saveInput").isHidden());
        assert.equal(await page.locator("#nextMoveGoal").inputValue(), "board");
        assert.ok(await page.locator("#nextActionBody h2").isVisible());
        // Without a softcap time or a farm goal the sheet has no run metrics to show.
        await showView(page, "plan");
        assert.ok(await page.locator("#targetSheet").isVisible());
        assert.ok(await page.locator("#planMetrics").isHidden());
        await openDetails(page, "#advancedTools");
        await page.locator("#densityModeSelect").selectOption("compact");
        assert.equal(await page.locator("body").getAttribute("data-density"), "compact");
        await openDetails(page, "#diagnosticsDetails");
        const nameless = await page.evaluate(() => [...document.querySelectorAll("button,input,select,textarea")]
          .filter(control => !control.closest("[hidden]") && !control.getAttribute("aria-label")?.trim() && !control.title.trim()
            && !control.getAttribute("aria-labelledby")?.split(/\s+/).some(id => document.getElementById(id)?.textContent.trim())
            && ![...(control.labels ?? [])].some(label => label.textContent.trim())
            && !(control.matches("button") && control.textContent.trim()))
          .map(control => control.outerHTML.slice(0, 120)));
        assert.deepEqual(nameless, []);
        await page.getByRole("button", { name: "Copy local diagnostics" }).waitFor({ state: "attached" });
        await openDetails(page, "#compareDetails");
        assert.ok(await page.locator("#historyList .history-item").count() > 0);
        await page.locator("#clearHistoryButton").click();
        assert.equal(await page.locator("#historyList").textContent(), "No history");
        assert.deepEqual(errors, []);
      } finally { await page.close(); }
    }
  }
}

/** A new player: the example, the tips, and the way back to their own save, goal and target. */
async function checkStartScreen(browser, url, testDir) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const analyzed = () => completedAnalysis(page.waitForResponse(r => r.url().endsWith("/api/analyze")));
  const idle = () => page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
  const fits = async name => {
    for (const width of [320, 390, 768, 981, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${name} overflows at ${width}px`);
      if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `${name}-${width}.png`) });
    }
  };
  const stored = key => page.evaluate(name => localStorage.getItem(name), key);
  try {
    // The player already planned for a target in an earlier visit.
    await page.addInitScript(() => { if (!localStorage.getItem("rd-sim-target:steam")) localStorage.setItem("rd-sim-target:steam", "smudge"); });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#targetSelect").value === "smudge");
    const example = page.getByRole("button", { name: "Try an example" });
    const notice = page.locator("#exampleNotice");
    const tip = page.getByRole("dialog");
    const titled = name => page.getByRole("dialog", { name }).waitFor();
    const button = name => tip.getByRole("button", { name });
    // The ring surrounds its anchor and the card stays on screen without covering it.
    const pointsAt = async (selector, name) => {
      for (const width of [320, 390, 768, 981, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(50);
        const [anchor, ring, card] = await Promise.all([selector, "#tipRing", "#tipCard"].map(item => page.locator(item).boundingBox()));
        assert.ok(Math.abs(ring.x + 6 - anchor.x) < 1.5 && Math.abs(ring.y + 6 - anchor.y) < 1.5, `${name} ring is off at ${width}px`);
        assert.ok(card.x >= 0 && card.y >= 0 && card.x + card.width <= width && card.y + card.height <= 900, `${name} card leaves the screen at ${width}px`);
        assert.ok(anchor.y < 900 && (width > 720 || anchor.y + Math.min(anchor.height, 100) <= card.y), `${name} is out of sight at ${width}px`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${name} overflows at ${width}px`);
        if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.AUDIT_SCREENSHOTS, `tip-${name}-${width}.png`) });
      }
    };
    assert.ok(await page.locator("#startPreview").isVisible());
    assert.ok(await tip.isHidden());
    await fits("start");
    await showView(page, "plan");
    assert.ok(await page.locator("#planEmpty").isVisible());
    assert.ok(await tip.isHidden());
    assert.ok(await page.locator("#plannerRoute").isHidden());
    assert.ok(await page.locator("#startPreview").isHidden());
    await fits("start-plan");
    await showView(page, "now");

    let next = analyzed();
    await example.press("Enter");
    const { analysis } = await next;
    await idle();
    // The start screen promises these numbers, so they must match the example.
    assert.equal(await page.locator("#nextActionBody h2").innerText(), "Farm Clockwork Heart");
    for (const [id, chance] of [["dumb_door", 78], ["stygian_dweller", 67], ["mobius_strip", 0]]) {
      assert.equal(Math.round(analysis.activeSketches.find(row => row.id === id).winRate * 100), chance, id);
      assert.equal(await page.locator(`#startPreview li:has([data-art="${id}"]) strong`).textContent(), `${chance}%`);
    }
    assert.equal(await page.locator("#saveSourceLabel").textContent(), "Example save");
    assert.ok(await notice.isVisible());
    assert.ok(await example.isHidden());
    await titled("Do this next");
    assert.ok(await button("Next").evaluate(element => element === document.activeElement));
    assert.ok(await button("Back").isHidden());
    await pointsAt(".next-action-hero", "next-move");
    await button("Next").press("Enter");
    await titled("Your odds on this board");
    await pointsAt("#boardPanel", "board");
    // The page under a tip still works.
    const opponent = page.locator("#boardRows button").first();
    await opponent.click();
    assert.equal(await page.locator("#boardRows button").first().getAttribute("aria-expanded"), "true");
    await page.keyboard.press("ArrowLeft");
    await titled("Do this next");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await titled("Choose your goal");
    await pointsAt(".next-move-settings > label", "goal");
    await button("Got it").press("Enter");
    // The example has no slot to follow, so that tip waits.
    assert.ok(await tip.isHidden());
    assert.equal(await stored("rd-sim-tips"), "now");
    await fits("example");
    // Nothing chosen for the example reaches the player's own plans or history.
    assert.equal(await stored("rd-sim-history"), null);
    await showView(page, "plan");
    await titled("Pick a sketch to beat");
    await pointsAt(".target-picker", "plan");
    await page.keyboard.press("Escape");
    assert.ok(await tip.isHidden());
    await showView(page, "redraw");
    await titled("Time your redraw");
    await pointsAt("#redrawSheet", "redraw");
    await showView(page, "plan");
    assert.ok(await tip.isHidden());
    assert.equal(await stored("rd-sim-tips"), "now,plan,redraw");
    next = analyzed();
    await page.locator('#targetPicks [data-target="dumb_door"]').click();
    await next;
    await idle();
    assert.equal(await page.locator("#nextMoveGoal").inputValue(), "target");
    assert.equal(await stored("rd-sim-target:steam"), "smudge");

    // Without a slot, the way out of the example is the start screen with the reason and the import form.
    await notice.getByRole("button", { name: "Use my Steam slot" }).press("Enter");
    await page.getByText("Start Rejected Draft once").waitFor();
    await idle();
    assert.ok(await notice.isHidden());
    assert.ok(await page.locator("#otherSave #saveInput").isVisible());
    assert.equal(await page.locator("#saveInput").inputValue(), "");
    assert.equal(await page.locator("#targetSelect").inputValue(), "smudge");
    assert.equal(await page.locator("#nextMoveGoal").inputValue(), "board");
    await showView(page, "now");
    await fits("no-slot");

    next = analyzed();
    await example.press("Enter");
    await next;
    await idle();
    const slot = await readFile(new URL("../web/example-save.json", import.meta.url), "utf8");
    await writeFile(path.join(testDir, "slot-1.json"), slot);
    await writeFile(path.join(testDir, "last-slot.txt"), "1");
    next = analyzed();
    await notice.getByRole("button", { name: "Use my Steam slot" }).press("Enter");
    await next;
    await idle();
    assert.equal(await page.locator("#saveSourceLabel").textContent(), "Steam · slot-1.json");
    assert.ok(await notice.isHidden());
    assert.notEqual(await stored("rd-sim-history"), null);
    await titled("Keep this up to date");
    await pointsAt("#slotFollow", "follow");
    await page.locator("#slotFollowEnabled").click();
    assert.ok(await page.locator("#slotFollowEnabled").isChecked());
    await button("Got it").click();
    assert.ok(await tip.isHidden());

    // Leaving partway brings the tips back on the next visit. Skipping turns them off for good.
    await openDetails(page, "#helpGlossary");
    await page.getByRole("button", { name: "Show tips again" }).press("Enter");
    await titled("Do this next");
    await showView(page, "plan");
    await titled("Pick a sketch to beat");
    await showView(page, "now");
    await titled("Do this next");
    await button("Skip all tips").press("Enter");
    assert.ok(await tip.isHidden());
    await page.reload();
    next = analyzed();
    await page.locator("#startSteamButton").click();
    await next;
    await idle();
    assert.ok(await tip.isHidden());
    await showView(page, "plan");
    assert.ok(await tip.isHidden());
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function checkMobileImport(browser, server, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let releaseCompletion;
  try {
    await page.goto(url);
    await openDetails(page, "#farmPlanner");
    await page.locator("#targetSelect").selectOption("little_stapler");
    await openDetails(page, "#advancedTools");
    await page.locator("#trialsSelect").selectOption("100");
    await page.locator("#maxSecondsInput").fill("5");
    const stats = { maxHp: 45000, attack: 3000, attackSpeed: 800, berserk: 0 };
    const steamExport = (ids) => JSON.stringify({ version: 86, meta: { profile: "steam" },
      state: { playerStats: stats, availableSketches: ids, currencies: {}, shopLevels: {} } });
    const response = () => page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
    const ready = () => page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    const simulate = page.locator("#runAnalyzeButton");
    const archive = page.locator("#steamFightLogLink");
    assert.ok(await archive.isVisible());
    await openDetails(page, "#otherSave");
    await page.locator("#saveInput").fill(steamExport(["little_stapler", "rorschach_bat", "smudge"]));
    const first = response();
    await simulate.click();
    await completedAnalysis(first);
    await ready();
    const planner = page.locator("#farmPlanner");
    assert.equal(await planner.isVisible(), false);
    const inspect = page.locator("#boardRows").getByRole("button", { name: /Rorschach Bat/ });
    await inspect.press("Enter");
    assert.equal(await planner.isVisible(), false);
    assert.ok(await page.locator("#boardPanel #boardInspector").isVisible());
    assert.equal(await page.locator("#boardInspector h3").innerText(), "Rorschach Bat");
    assert.equal(await page.locator("#boardInspector").evaluate(el =>
      el.closest("tr").previousElementSibling.querySelector("button").dataset.opponent), "rorschach_bat");
    assert.equal(await page.locator("#targetSelect").inputValue(), "little_stapler");
    await openDetails(page, "#farmPlanner");
    await page.locator("#openTargetForecast").click();
    assert.ok(await page.locator("#forecastDetails").evaluate((element) => element.open));
    assert.match(await page.locator("#plannerTargetSummary").innerText(), /^On the current board/);
    const selected = response();
    await page.locator('[data-sketch-id="little_stapler"] .kill-count').fill("1");
    assert.equal((await completedAnalysis(selected)).analysis.finalStats.berserk, 0.7);
    await ready();
    assert.equal(await page.locator("#resultAssumptions").textContent(), "Forecast after 1 assumed victory.");
    assert.ok(await page.locator("#resultAssumptions").isVisible());
    const projected = response();
    await page.locator('[data-sketch-id="smudge"] .kill-count').fill("1");
    const { analysis: preview } = await completedAnalysis(projected);
    await ready();
    await openDetails(page, "#advancedTools");
    await openDetails(page, "#diagnosticsDetails");
    assert.equal(await page.locator("#specsSource").textContent(), "playerStats · saved → after 2 assumed victories");
    assert.ok(preview.finalStats.maxHp > stats.maxHp);
    assert.match(await page.locator('#currentSpecsGrid [data-stat-key="maxHp"] strong').innerText(), /^45\.00K → /);
    await openDetails(page, "#otherSave");

    // Keep the real primary record flowing, but hold the final response until the UI displays it.
    const gate = new Promise((resolve) => { releaseCompletion = resolve; });
    server.prependOnceListener("request", (req, res) => {
      assert.equal(req.url, "/api/analyze");
      const end = res.end.bind(res);
      res.end = (...args) => { gate.then(() => end(...args)); return res; };
    });
    const second = response();
    await page.locator("#saveFile").setInputFiles({ name: "next-run.json", mimeType: "application/json",
      buffer: Buffer.from(steamExport(["rorschach_bat"])) });
    await page.getByText(/Calculating strategy and comparisons/).waitFor();
    await page.locator("#boardRows").getByRole("button", { name: /Rorschach Bat/ }).waitFor();
    assert.equal(await page.locator("#boardRows").getByRole("button", { name: /Little Stapler/ }).count(), 0);
    await page.locator("#nextActionPanel").getByText(/Rorschach Bat/).first().waitFor();
    const batch = page.locator("#nextActionBody .farm-batch strong");
    await batch.waitFor();
    const initialBatch = await batch.innerText();
    assert.match(await page.locator("#nextActionBody").innerText(), /Win chance against Little Stapler is [\d.]+% now\..*After .* against Rorschach Bat.*per minute\)/);
    await page.locator("#nextActionBody summary").press("Enter");
    await page.locator("#nextActionBody").getByText(/Buy after farming.*Wax/).waitFor();
    assert.ok(await page.locator("#winRateCi").isHidden());
    await openDetails(page, "#forecastDetails");
    assert.ok(await page.locator("#winRateCi").isVisible());
    assert.match(await page.locator("#winRateCi").textContent(), /100 attempts/);
    assert.match(await page.locator("#forecastConfidenceLabel").innerText(), /Assessing/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    releaseCompletion();
    const { analysis } = await completedAnalysis(second);
    assert.equal(await batch.innerText(), initialBatch);
    assert.deepEqual(analysis.assumedVictories, {});
    assert.equal(analysis.finalStats.berserk, 0);
    assert.equal(await page.locator("#specsSource").textContent(), "playerStats · saved");
    await ready();
    await showView(page, "now");
    assert.ok(await page.locator("#nextActionPanel").isVisible());
    assert.equal(await page.locator("#forecastConfidenceLabel").innerText(), `Model confidence: ${analysis.diagnostics.confidence.level}`);
    const sample = await page.locator("#winRateCi").textContent();
    let recalculations = 0;
    page.on("request", req => { if (req.url().endsWith("/api/analyze")) recalculations++; });
    await openDetails(page, "#advancedTools");
    await archive.click();
    const journal = page.frameLocator("#steamFightLogFrame");
    await journal.locator("#captureForm").waitFor();
    await journal.locator("#returnToDashboard").click();
    await page.locator("#fightLogDialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#winRateCi").innerText(), sample);
    assert.equal(recalculations, 0);

    await showView(page, "plan");
    await page.locator("#forecastHeading").press("Enter");
    await openDetails(page, "#compareDetails");
    const compareForecast = page.locator("#fullCompareTable").getByRole("button", { name: "View target forecast for Rose Window" });
    const forecasted = response();
    await compareForecast.press("Enter");
    assert.equal((await completedAnalysis(forecasted)).analysis.target.id, "rose_window");
    await page.waitForFunction(() => document.activeElement?.id === "forecastHeading");
    assert.ok(await page.locator("#forecastTitle").isVisible());
    assert.equal(await page.locator("#forecastTitle").textContent(), "Target forecast · Rose Window");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  } finally {
    releaseCompletion?.();
    await page.close();
  }
}

async function checkMoreTrials(browser, server, url) {
  const page = await browser.newPage();
  const seeds = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/analyze")) seeds.push(request.postDataJSON().seed);
  });
  try {
    await page.goto(url);
    await openDetails(page, "#farmPlanner");
    await page.locator("#targetSelect").selectOption("little_stapler");
    await openDetails(page, "#advancedTools");
    await page.locator("#trialsSelect").selectOption("100");
    await page.locator("#maxSecondsInput").fill("5");
    const save = { version: 86, meta: { profile: "steam" }, state: { availableSketches: ["little_stapler"],
      playerStats: { maxHp: 1, attack: 15000, attackSpeed: 500, minDamage: 100, maxDamage: 100, critChance: 50, critDmg: 200 } } };
    const first = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "borderline.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(save)) });
    const { analysis } = await completedAnalysis(first);
    assert.equal(analysis.nextAction.targetId, "little_stapler");
    assert.equal(analysis.nextAction.trials, 100);
    await showView(page, "now");
    const button = page.getByRole("button", { name: "Run 500 trials", exact: true });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await button.isVisible());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    const retried = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
    await button.press("Enter");
    const result = (await completedAnalysis(retried)).analysis;
    assert.equal(result.target.id, "little_stapler");
    assert.equal(result.result.trials, 500);
    assert.equal(result.activeSketches[0].trials, 500);
    await page.waitForFunction(() => document.querySelector("#winRateCi").textContent.includes("500 attempts"));
    await openDetails(page, "#advancedTools");
    async function run(button) {
      const response = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await button.click();
      const { analysis } = await completedAnalysis(response);
      await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
      return analysis;
    }
    const defaultSeed = seeds[0];
    assert.ok(defaultSeed);
    assert.equal(seeds.at(-1), defaultSeed);
    const fresh = await run(page.getByRole("button", { name: "Draw new sample" }));
    const newSeed = seeds.at(-1);
    assert.ok(newSeed && newSeed !== defaultSeed);
    const rerun = await run(page.getByRole("button", { name: "Run simulation", exact: true }));
    assert.equal(seeds.at(-1), newSeed);
    assert.deepEqual(rerun.result, fresh.result);
    await openDetails(page, "#otherSave");
    const imported = await run(page.getByRole("button", { name: "Load export" }));
    assert.equal(seeds.at(-1), defaultSeed);
    assert.deepEqual(imported.result, result.result);
    await openDetails(page, "#advancedTools");
    await openDetails(page, "#compareDetails");
    const manualSample = page.locator(".history-item").filter({ hasText: `Seed ${newSeed} ·` }).first();
    const replayed = await run(manualSample.getByRole("button", { name: "Repeat analysis" }));
    assert.equal(seeds.at(-1), newSeed);
    assert.deepEqual(replayed.result, fresh.result);

    // Expose the board response while the detailed target forecast is still in flight.
    await openDetails(page, "#otherSave");
    await run(page.locator("#runAnalyzeButton"));
    let releaseForecast;
    const gate = new Promise(resolve => { releaseForecast = resolve; });
    server.prependOnceListener("request", (_req, res) => {
      const write = res.write.bind(res);
      const end = res.end.bind(res);
      res.write = chunk => {
        if (!JSON.parse(chunk).primary) return write(chunk);
        gate.then(() => write(chunk));
        return true;
      };
      res.end = chunk => { gate.then(() => end(chunk)); return res; };
    });
    const boardResponse = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    try {
      await showView(page, "now");
      await page.locator("#nextMoveGoal").selectOption("board");
      await page.getByText("Calculating the target forecast…", { exact: false }).waitFor();
      assert.ok(await page.locator("#forecastDetails").isHidden());
      assert.ok(await page.locator("#nextActionBody h2").isVisible());
    } finally { releaseForecast(); }
    const board = (await completedAnalysis(boardResponse)).analysis;
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    assert.equal(board.nextAction.trials, 100);
    const refined = await run(page.getByRole("button", { name: "Run 500 trials", exact: true }));
    assert.equal(refined.nextMoveGoal, "board");
    assert.equal(refined.activeSketches[0].trials, 500);
    assert.notEqual(refined.nextAction.trials, 100);
    assert.equal(await page.getByRole("button", { name: "Run 500 trials", exact: true }).count(), 0);
    assert.equal(await page.locator("#targetComparisonLimit").textContent(), "Fight limit 5 s");
  } finally {
    await page.close();
  }
}

async function checkDefaultSteamImport(browser, url) {
  for (const [width, rememberedTab] of [[390, "run"], [1440, "diagnostics"]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.addInitScript((tab) => localStorage.setItem("rd-sim-function-tab", tab), rememberedTab);
      await page.goto(url);
      assert.equal(await page.getByRole("tablist").count(), 0);
      assert.equal(await page.locator("[data-mobile-tab], [data-function-tab]").count(), 0);
      const steam = page.locator("#startSteamButton");
      assert.ok(await steam.isVisible());
      const options = page.locator("#otherSave, #plannerRoute, #plannerStrategy, #forecastDetails");
      assert.equal(await options.count(), 4);
      assert.deepEqual(await options.evaluateAll((elements) => elements.map((element) => element.open)), [false, false, false, false]);
      const trials = page.locator("#trialsSelect");
      const fightLimit = page.locator("#maxSecondsInput");
      assert.equal(await trials.inputValue(), "auto");
      assert.equal(await fightLimit.inputValue(), "300");
      await page.waitForFunction(() => document.querySelector("#targetSelect").options.length > 0);
      assert.notEqual(await page.locator("#targetSelect").inputValue(), "duct_taped_banana");
      const response = page.waitForResponse((result) => result.url().endsWith("/api/analyze"));
      await steam.press("Enter");
      const { analysis, slotName } = await completedAnalysis(response);
      const { saveSource, trials: sentTrials, maxSeconds } = (await response).request().postDataJSON();
      assert.deepEqual({ saveSource, trials: sentTrials, maxSeconds }, { saveSource: "steam", trials: "auto", maxSeconds: 300 });
      assert.equal(slotName, "slot-1.json");
      assert.equal(analysis.bundle.platform, "steam");
      assert.equal(analysis.target.id, "little_stapler");
      assert.equal(await page.locator("#targetSelect").inputValue(), "little_stapler");
      await page.locator("#nextActionPanel").waitFor();
      assert.equal(analysis.nextMoveGoal, "board");
      assert.ok(analysis.activeSketches.some(row => row.id === analysis.recommendation.targetId));
      await page.locator("#nextActionPanel").getByRole("heading", { name: analysis.nextAction.title, exact: true }).waitFor();
      assert.ok(await page.locator("#boardPanel").isVisible());
      await page.locator("#boardRows").getByRole("button", { name: /Little Stapler/ }).waitFor();
      assert.deepEqual(await options.evaluateAll((elements) => elements.map((element) => element.open)), [false, false, false, false]);
      assert.ok(await steam.isVisible());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

      // Compare an exposed strip of background while a disclosure makes the document taller.
      await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
      // Both images need the same view: on a phone the shadow of a sheet reaches the strip.
      await showView(page, "plan");
      const clip = { x: 0, y: 0, width: 4, height: 899 };
      const closedHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      // Keyboard activation can leave Firefox scrolled to the disclosed section.
      await page.evaluate(() => { window.scrollTo({ top: 0, behavior: "instant" }); });
      const closedBackground = await page.screenshot({ clip });
      await openDetails(page, "#farmPlanner");
      await page.evaluate(() => { window.scrollTo({ top: 0, behavior: "instant" }); });
      assert.ok(await page.evaluate((height) => document.documentElement.scrollHeight > height, closedHeight));
      const openBackground = await page.screenshot({ clip });
      // PNG encoders may vary chunk metadata or compression for identical pixels.
      if (!closedBackground.equals(openBackground)) {
        const pixels = await page.evaluate(async images => {
          async function decode(data) {
            const img = new Image(); img.src = "data:image/png;base64," + data; await img.decode();
            const canvas = document.createElement("canvas"); canvas.width = img.width; canvas.height = img.height;
            const ctx = canvas.getContext("2d"); ctx.drawImage(img, 0, 0);
            return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          }
          const [a,b] = await Promise.all(images.map(decode));
          let changed = 0, max = 0;
          for (let i=0; i<a.length; i++) { const d = Math.abs(a[i]-b[i]); if (d) changed++; max = Math.max(max, d); }
          return { changed, max };
        }, [closedBackground.toString("base64"), openBackground.toString("base64")]);
        assert.equal(pixels.changed, 0, `Page background shifts at ${width}px: ${JSON.stringify(pixels)}`);
      }
      const targeted = page.waitForResponse(r => r.url().endsWith("/api/analyze"));
      await showView(page, "now");
      await page.locator("#nextMoveGoal").selectOption("target");
      const targetAnalysis = (await completedAnalysis(targeted)).analysis;
      assert.equal(targetAnalysis.target.id, "little_stapler");
      assert.equal(targetAnalysis.recommendation.action, "no_target_farm");
      await page.getByRole("heading", { name: "Check this board before farming" }).waitFor();
      if (width === 1440) {
        await openDetails(page, "#farmPlanner");
        await page.locator("#targetSelect").selectOption("rorschach_bat");
        await page.waitForFunction(() => localStorage.getItem("rd-sim-target:steam") === "rorschach_bat");
        await page.reload();
        await page.waitForFunction(() => document.querySelector("#targetSelect").value === "rorschach_bat");
      }
    } finally {
      await page.close();
    }
  }
}

async function checkOlderSteamServer(browser, url) {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    const steam = page.locator("#startSteamButton");
    let receiveRequest;
    const pendingRoute = new Promise(resolve => { receiveRequest = resolve; });
    await page.route("**/api/analyze", receiveRequest, { times: 1 });
    await steam.click();
    const route = await pendingRoute;
    assert.equal(await steam.innerText(), "Loading Steam slot…");
    assert.ok(await steam.isDisabled());

    const response = await route.fetch();
    const [{ primary }, complete] = (await response.text()).trim().split("\n").slice(-2).map(line => JSON.parse(line));
    delete primary.baseStats;
    delete primary.statSource;
    delete complete.analysis.baseStats;
    await route.fulfill({ response, body: [JSON.stringify({ primary }), JSON.stringify(complete), ""].join("\n") });

    await page.getByRole("button", { name: "Reload Steam slot" }).waitFor();
    assert.equal(await page.locator("#saveSourceLabel").textContent(), "Steam · slot-1.json");
    await showView(page, "now");
    assert.ok(await page.locator("#boardRows").getByRole("button", { name: /Little Stapler/ }).isVisible());
    assert.equal(await page.locator('#currentSpecsGrid [data-stat-key="maxHp"] strong').textContent(), "45.00K");
    assert.ok(await page.locator("#messageBar.error").isHidden());
  } finally {
    await page.close();
  }
}

async function checkAnalysisInputs(browser, server, url) {
  const page = await browser.newPage();
  const file = { name: "large-q.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
    version: 87, meta: { profile: "steam" }, state: { quintessence: { mantissa: 1, exponent: 400 },
      availableSketches: ["pickle_oh"], fundamentals: { maxVictories: 5 },
      playerStats: { maxHp: 1e12, attack: 1e12, attackSpeed: 500 } },
  })) };
  let heldResponse;
  let hold;
  let requests = 0;
  const intercept = (req, res) => {
    if (req.url !== "/api/analyze") return;
    requests++;
    if (!hold) return;
    heldResponse = res;
    if (hold === "before") res.write = () => true;
    res.end = () => res;
  };
  server.prependListener("request", intercept);
  try {
    await page.goto(url);
    await openDetails(page, "#advancedTools");
    await page.locator("#trialsSelect").selectOption("100");
    const limit = page.locator("#maxSecondsInput");
    await limit.fill("1805");
    const input = page.locator("#saveFile");
    await input.setInputFiles(file);
    await page.waitForFunction(() => document.activeElement.id === "maxSecondsInput" && document.querySelector("#saveInput").value);
    assert.equal(requests, 0);
    assert.ok(await limit.evaluate(el => el.validity.rangeOverflow));
    // Plan hides its tools without a save, so the goal is set while this one is still in the field.
    await openDetails(page, "#farmPlanner");
    await openDetails(page, "#farmOptions");
    await page.locator("#strategyGoalQInput").fill("1000");
    await openDetails(page, "#otherSave");
    await page.locator("#clearButton").click();
    await showView(page, "tools");
    await limit.fill("5");

    for (const phase of ["before", "after"]) {
      hold = phase;
      const started = page.waitForRequest(r => r.url().endsWith("/api/analyze"));
      await input.setInputFiles(file);
      await started;
      if (phase === "after") await page.getByText(/Calculating strategy and comparisons/).waitFor();
      await openDetails(page, "#otherSave");
      await page.locator("#clearButton").click();
      assert.ok(await input.isEnabled());
      assert.ok(await page.locator("#startSteamButton").isEnabled());
      await showView(page, "now");
      assert.ok(await page.locator("#nextActionPanel").isHidden());
      if (!heldResponse.destroyed) await once(heldResponse, "close", { signal: AbortSignal.timeout(10000) });
    }
    hold = null;
    const complete = () => page.waitForResponse(r => r.url().endsWith("/api/analyze"));
    const ready = () => page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    const uploaded = complete();
    await input.setInputFiles(file);
    await completedAnalysis(uploaded);
    await ready();
    await openDetails(page, "#farmPlanner");
    const row = page.locator('#activeSketches [data-sketch-id="pickle_oh"]');
    const kills = row.locator(".kill-count");
    const edited = complete();
    await kills.fill("2");
    await completedAnalysis(edited);
    await ready();
    assert.equal(await kills.inputValue(), "2");
    assert.ok(await kills.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Tab");
    assert.ok(await row.locator(".kill-controls button").evaluate(el => el === document.activeElement && el.textContent === "Max"));
    assert.equal(requests, 4);

    const large = JSON.parse(file.buffer);
    large.state.availableSketches.push("little_stapler");
    large.state.fundamentals.maxVictories = 600;
    const imported = complete();
    await input.setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify(large)) });
    await completedAnalysis(imported);
    await ready();
    await openDetails(page, "#farmPlanner");
    const second = page.locator('#activeSketches [data-sketch-id="little_stapler"]');
    assert.equal(await kills.getAttribute("max"), "512");
    const partial = complete();
    await kills.fill("12");
    assert.equal(await second.locator(".kill-count").getAttribute("max"), "500");
    await completedAnalysis(partial);
    await ready();
    const maximum = complete();
    await second.getByRole("button", { name: "Assume maximum victories against Little Stapler", exact: true }).click();
    assert.deepEqual((await completedAnalysis(maximum)).analysis.assumedVictories, { pickle_oh: 12, little_stapler: 500 });
    await ready();
    assert.equal(await page.locator("#assumedBudget").textContent(), "0 of 512 assumed victories available.");
    assert.equal(await kills.getAttribute("max"), "12");
  } finally {
    server.off("request", intercept);
    heldResponse?.destroy();
    await page.close();
  }
}

async function checkRetargetDuringAnalysis(browser, server, url) {
  const page = await browser.newPage();
  let heldResponse;
  let releaseOdds, releasePlan;
  const oddsGate = new Promise(resolve => { releaseOdds = resolve; });
  const planGate = new Promise(resolve => { releasePlan = resolve; });
  const holdFinal = (req, res) => {
    if (req.url !== "/api/analyze") return;
    server.off("request", holdFinal);
    heldResponse = res;
    // Hold each later phase so even a fast worker exercises the intermediate UI.
    const write = res.write.bind(res);
    res.write = chunk => {
      const record = JSON.parse(chunk);
      if (record.board) oddsGate.then(() => write(chunk));
      else if (record.primary) planGate.then(() => write(chunk));
      else write(chunk);
      return true;
    };
    res.end = () => res;
  };
  try {
    await page.goto(url);
    await openDetails(page, "#farmPlanner");
    await page.locator("#targetSelect").selectOption("little_stapler");
    await openDetails(page, "#advancedTools");
    await page.locator("#trialsSelect").selectOption("100");
    await page.locator("#maxSecondsInput").fill("5");
    server.prependListener("request", holdFinal);
    await page.locator("#startSteamButton").click();
    await page.getByText("Steam · slot-1.json · Waiting for fight estimates…").waitFor();
    await showView(page, "now");
    const first = page.locator("#boardRows tr").first();
    assert.ok(await first.isVisible());
    assert.equal(await first.locator("td").first().innerText(), "—");
    await showView(page, "now");
    assert.ok(await page.locator("#nextActionPanel").isHidden());
    releaseOdds();
    await page.getByText(/Choosing the next move/).waitFor();
    assert.match(await first.locator("td").first().innerText(), /%/);
    await showView(page, "now");
    assert.ok(await page.locator("#nextActionPanel").isHidden());
    releasePlan();
    await page.getByText(/Calculating strategy and comparisons/).waitFor();
    assert.ok(await page.locator("#analyzeButton").isDisabled());
    await openDetails(page, "#farmPlanner");
    const target = page.locator("#targetSelect");
    assert.ok(await target.isEnabled());
    const replacement = page.waitForResponse(r => r.url().endsWith("/api/analyze") && r.request().postDataJSON().targetId === "rorschach_bat");
    await target.selectOption("rorschach_bat");
    const response = await replacement;
    const request = response.request().postDataJSON();
    assert.equal(request.saveSource, "steam");
    assert.equal(request.scenarioSlot, "slot-1.json");
    assert.ok(request.scenarioRunKey);
    assert.equal((await completedAnalysis(response)).analysis.target.id, "rorschach_bat");
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    assert.ok(heldResponse.destroyed);
    assert.equal(await target.inputValue(), "rorschach_bat");
    assert.match(await page.locator("#diagnosticSample").textContent(), /Analysis queue wait \d+ ms/);
    const history = await page.evaluate(() => JSON.parse(localStorage.getItem("rd-sim-history")));
    assert.deepEqual(history.map(entry => entry.replay.settings.targetId), ["rorschach_bat"]);
  } finally {
    server.off("request", holdFinal);
    heldResponse?.destroy();
    await page.close();
  }
}

async function checkSteamSlotSwitch(browser, url, dir, server) {
  const page = await browser.newPage();
  try {
    for (const slot of [1, 2]) {
      await writeFile(path.join(dir, `slot-${slot}.json`), JSON.stringify({ version: 87, meta: { profile: "steam", slot },
        state: { redrawCount: 1, availableSketches: ["little_stapler", "rorschach_bat"],
          ...(slot === 2 && { multiverse: { currentUniverseId: "mv-medium-2" } }),
          playerStats: { maxHp: 45000, attack: slot * 100, attackSpeed: 800, berserk: 0 } } }));
    }
    const marker = path.join(dir, "last-slot.txt");
    await writeFile(marker, "1");
    await checkDefaultSteamImport(browser, url);
    await checkOlderSteamServer(browser, url);
    await checkRetargetDuringAnalysis(browser, server, url);
    await page.goto(url);
    await openDetails(page, "#farmPlanner");
    await page.locator("#targetSelect").selectOption("little_stapler");
    await openDetails(page, "#advancedTools");
    await page.locator("#trialsSelect").selectOption("100");
    await page.locator("#maxSecondsInput").fill("5");
    async function analyze(button) {
      const response = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
      await button.click();
      const data = await completedAnalysis(response);
      await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
      return { ...data, seed: (await response).request().postDataJSON().seed };
    }
    const steam = page.locator("#startSteamButton");
    const firstLoad = await analyze(steam);
    const reloaded = await analyze(steam);
    assert.ok(firstLoad.seed);
    assert.equal(reloaded.seed, firstLoad.seed);
    assert.deepEqual(reloaded.analysis.activeSketches, firstLoad.analysis.activeSketches);
    assert.deepEqual(reloaded.analysis.recommendation, firstLoad.analysis.recommendation);
    await openDetails(page, "#farmPlanner");
    // Typing one extra win starts the analysis on its own.
    const assumed = { click: () => page.locator('[data-sketch-id="little_stapler"] .kill-count').fill("1") };
    assert.equal((await analyze(assumed)).analysis.finalStats.berserk, 0.7);
    const stapler = page.locator('[data-sketch-id="little_stapler"]');
    const inspect = page.getByRole("button", { name: "Inspect rewards for Rorschach Bat" });
    await inspect.focus();
    await inspect.press("Enter");
    assert.equal(await inspect.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("#targetSelect").inputValue(), "little_stapler");
    const batRewards = page.locator('.sketch-row[data-sketch-id="rorschach_bat"] + #sketchDeltaPanel');
    await batRewards.getByRole("heading", { name: /Rorschach Bat/ }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await batRewards.isVisible());
    const inspectStapler = page.getByRole("button", { name: "Inspect rewards for Little Stapler" });
    await inspectStapler.press("Enter");
    assert.equal(await inspectStapler.getAttribute("aria-expanded"), "true");
    const staplerRewards = page.locator('.sketch-row[data-sketch-id="little_stapler"] + #sketchDeltaPanel');
    await staplerRewards.getByRole("heading", { name: /Little Stapler/ }).waitFor();
    assert.equal(await batRewards.count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.setViewportSize({ width: 1280, height: 720 });
    assert.equal(await page.locator("#routePlannerList").textContent(), "No route");
    assert.equal((await analyze(stapler.getByText("Add to route", { exact: true }))).analysis.routePreview.steps.length, 1);
    const hidden = await analyze(stapler.getByText("Hide", { exact: true }));
    assert.deepEqual(hidden.analysis.assumedVictories, {});
    assert.deepEqual(hidden.analysis.routePreview.steps, []);
    const restored = await analyze(page.getByRole("button", { name: "Restore Little Stapler" }));
    assert.equal(restored.analysis.assumedVictories.little_stapler, 1);
    assert.deepEqual(restored.analysis.routePreview.routeIds, ["little_stapler"]);
    await inspect.press("Enter");
    await analyze(page.locator('[data-sketch-id="rorschach_bat"] .hide-button'));
    const file = path.join(dir, "slot-1.json");
    const slot = JSON.parse(await readFile(file, "utf8"));
    slot.meta.savedAt = Date.now();
    await writeFile(file, JSON.stringify(slot));
    await openDetails(page, "#advancedTools");
    const rerun = page.locator("#analyzeButton");
    const sameRun = await analyze(rerun);
    assert.equal(sameRun.analysis.assumedVictories.little_stapler, 1);
    assert.deepEqual(sameRun.analysis.routePreview.routeIds, ["little_stapler"]);
    slot.state.redrawCount++;
    await writeFile(file, JSON.stringify(slot));
    const redraw = await analyze(rerun);
    assert.equal(redraw.runChanged, true);
    assert.deepEqual(redraw.analysis.assumedVictories, {});
    assert.deepEqual(redraw.analysis.routePreview.steps, []);
    assert.equal(redraw.analysis.finalStats.berserk, 0);
    assert.ok(redraw.analysis.activeSketches.some((item) => item.id === "rorschach_bat"));
    await openDetails(page, "#farmPlanner");
    assert.equal(await page.locator("#restoreSketchButton").isVisible(), false);
    await analyze(assumed);
    await writeFile(marker, "2");
    await openDetails(page, "#advancedTools");
    const switched = await analyze(rerun);
    assert.equal(switched.slotName, "slot-2.json");
    assert.equal(switched.analysis.finalStats.attack, 200);
    assert.equal(switched.analysis.finalStats.berserk, 0);
    assert.deepEqual(switched.analysis.assumedVictories, {});
    await page.getByText(/Switched to Steam slot-2.json/).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("rd-sim-history"))[0].replay.settings.assumedVictories), {});
    await openDetails(page, "#advancedTools");
    assert.equal((await analyze(rerun)).analysis.finalStats.berserk, 0);
    await openDetails(page, "#farmPlanner");
    const farm = page.locator('[data-sketch-id="rorschach_bat"] .route-button');
    const projected = await analyze(farm);
    assert.equal(projected.analysis.routePreview.targetAvailabilityReasonAfterRoute, "sketch_not_available");
    assert.match(await page.locator("#routePreviewSummary").textContent(), /route removes target from this run/);
    const step = page.locator("#routePlannerList .route-item").filter({ hasText: "Rorschach Bat" });
    assert.match(await step.innerText(), /Removed from this run: Little Stapler/);
    assert.match(await step.innerText(), /target win[\s\S]*p90/i);
    assert.ok(await step.getByRole("button", { name: "Remove step 1, Rorschach Bat", exact: true }).isVisible());
    assert.equal(await page.locator("#routePreviewList").count(), 0);
    const refreshed = await analyze(steam);
    assert.equal(refreshed.slotName, "slot-2.json");
    assert.deepEqual(refreshed.analysis.routePreview.steps, []);
  } finally {
    await page.close();
  }
}

async function checkDashboard(browser, server, url, testDir) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("rd-sim-history") === null) {
      localStorage.setItem("rd-sim-history", JSON.stringify([{ target: "Archived target", replay: {
        modelVersion: "prior-model", saveHash: "old-save", catalogHash: "old-catalog",
        settings: { seed: "archive", trials: 100, maxSeconds: 5 },
      } }]));
    }
  });
  await page.route("**/api/targets?edition=steam", (route) => route.abort("failed"), { times: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.locator("#messageBar").getByText(/Could not load the target catalog/).waitFor();
  await page.getByRole("button", { name: "Retry loading targets" }).press("Enter");
  await page.waitForFunction(() => document.querySelector("#targetSelect").options.length > 0);
  assert.equal(await page.locator("#messageBar").isVisible(), false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDetails(page, "#advancedTools");
  await openDetails(page, "#compareDetails");
  const archivedRow = page.locator(".history-item").filter({ hasText: "Archived target" });
  assert.ok(await archivedRow.getByText(/replay unavailable with model/).isVisible());
  assert.equal(await archivedRow.getByRole("button").count(), 0);
  await page.locator("#clearHistoryButton").click();
  await page.locator("#importBundleButton").click();
  await page.locator("#messageBar").getByText("Steam catalog is current.").waitFor();
  await openDetails(page, "#otherSave");
  await openDetails(page, "#farmPlanner");
  const saveSummary = page.locator("#otherSave > summary");
  await saveSummary.press("Space");
  assert.ok(await page.locator("#saveInput").isHidden());
  assert.ok(await page.locator("#targetSelect").isVisible());
  assert.ok(await saveSummary.evaluate((summary) => summary === document.activeElement));
  await saveSummary.press("Space");
  assert.ok(await page.locator("#saveInput").isVisible());
  const target = page.locator("#targetSelect");
  await page.evaluate(() => {
    const readText = File.prototype.text;
    File.prototype.text = function () {
      File.prototype.text = readText;
      return Promise.reject(new Error("Read failed."));
    };
  });
  await page.locator("#saveFile").setInputFiles({ name: "unavailable.txt", mimeType: "text/plain", buffer: Buffer.from("save") });
  await page.locator("#messageBar").getByText(/Could not read the save file/).waitFor();
  await target.selectOption("little_stapler");
  await openDetails(page, "#advancedTools");
  await page.locator("#trialsSelect").selectOption("100");
  await page.locator("#maxSecondsInput").fill("5");
  await openDetails(page, "#farmPlanner");
  await page.locator("#targetFilterInput").fill("Little Stapler");

  const saveText = (await readFile(new URL("../fixtures/synthetic-save.txt", import.meta.url), "utf8")).trim();
  await page.locator("#saveInput").fill(saveText);
  await page.waitForFunction(() => document.querySelector("#targetSelect").value === "duct_taped_banana");
  assert.equal(await target.locator('option[value="little_stapler"]').count(), 0);
  assert.equal(await page.locator("#targetFilterInput").inputValue(), "");
  const webResponse = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
  await page.locator("#runAnalyzeButton").press("Enter");
  const web = await completedAnalysis(webResponse);
  assert.equal(web.ok, true, web.error);
  assert.equal(web.analysis.bundle.platform, "web");
  assert.equal(web.analysis.target.id, "duct_taped_banana");
  await openDetails(page, "#forecastDetails");
  await page.waitForFunction(() => document.querySelector("#winRateCi").textContent.includes("95% CI"));
  const { lower, upper } = web.analysis.result.winRateCi95;
  assert.equal(await page.locator("#forecastTitle").textContent(), `Target forecast · ${web.analysis.target.name}`);
  const range = `${(100 * lower).toFixed(1)}%–${(100 * upper).toFixed(1)}%`;
  assert.ok((await page.locator("#winRateCi").textContent()).includes(range));

  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `Battle panel overflows at ${width}px`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const { state } = JSON.parse(Buffer.from(saveText, "base64").toString());
  state.nextSoftcapAt = Date.now() + 60000;
  const steamFile = JSON.stringify({ meta: { profile: "steam" }, version: 86, state });
  const steamResponse = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
  await page.locator("#saveFile").setInputFiles({ name: "slot-1.json", mimeType: "application/json", buffer: Buffer.from(steamFile) });
  const steam = await completedAnalysis(steamResponse);
  assert.equal(steam.ok, true, steam.error);
  assert.equal(steam.analysis.bundle.platform, "steam");
  assert.equal(steam.analysis.target.id, "little_stapler");
  assert.ok(steam.analysis.strategicPlan.softcap.secondsToSoftcap > 0 && steam.analysis.strategicPlan.softcap.secondsToSoftcap <= 60);
  assert.equal(await target.locator('option[value="little_stapler"]').count(), 1);
  assert.equal(await target.inputValue(), "little_stapler");
  await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);

  await openDetails(page, "#farmPlanner");
  await openDetails(page, "#advancedTools");
  const attempts = page.locator("#trialsSelect");
  await page.locator("#densityModeSelect").selectOption("compact");
  assert.equal(await page.evaluate(() => localStorage.getItem("rd-sim-density")), "compact");
  const requests = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/analyze", async (route) => {
    requests.push(route.request().postDataJSON().trials);
    if (requests.length === 1) await gate;
    await route.continue();
  });
  const firstRequest = page.waitForRequest((r) => r.url().endsWith("/api/analyze"));
  await showView(page, "plan");
  await page.locator("#targetFilterInput").fill("Stapler");
  assert.equal(await target.inputValue(), "little_stapler");
  assert.equal(await page.locator("#analyzeButton").isEnabled(), true);
  await page.locator("#targetFilterInput").fill("");
  await openDetails(page, "#advancedTools");
  await page.locator("#analyzeButton").press("Enter");
  await firstRequest;
  await attempts.selectOption("2000");
  await attempts.selectOption("500");
  release();
  await page.waitForFunction(() => document.querySelector("#winRateCi").textContent.includes("500 attempts"));
  assert.deepEqual(requests, ["100", "500"]);
  await openDetails(page, "#compareDetails");
  const historyRow = page.locator(".history-item").filter({ hasText: "Steam" }).filter({ hasText: "trials 100 ·" }).last();
  const repeatResponse = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
  await historyRow.getByRole("button", { name: "Repeat analysis" }).click();
  const repeated = await completedAnalysis(repeatResponse);
  assert.deepEqual(repeated.analysis, steam.analysis);
  await page.waitForFunction(() => document.querySelector("#trialsSelect").value === "100");
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem("rd-sim-history")));
  assert.ok(history.every((row) => row.replay.saveHash && row.replay.catalogHash && row.replay.modelVersion &&
    Number.isSafeInteger(row.replay.settings.referenceTimeMs) && !("saveText" in row.replay.settings)));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await historyRow.getByRole("button", { name: "Repeat analysis" }).isVisible());
  await openDetails(page, "#forecastDetails");
  await page.locator("#forecastHeading").press("Enter");
  await openDetails(page, "#compareDetails");
  const historyForecast = historyRow.getByRole("button", { name: "View target forecast", exact: true });
  const requestsBeforeForecast = requests.length;
  await historyForecast.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "forecastHeading");
  assert.ok(await page.locator("#forecastTitle").isVisible());
  assert.equal(await page.locator("#forecastTitle").textContent(), `Target forecast · ${repeated.analysis.target.name}`);
  assert.equal(requests.length, requestsBeforeForecast);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDetails(page, "#compareDetails");
  const changedResponse = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
  await page.locator(".history-item").filter({ hasText: "Legacy web" }).getByRole("button", { name: "Repeat analysis" }).click();
  assert.equal((await changedResponse).status(), 409);
  await page.getByText("The save has changed.", { exact: false }).waitFor();
  await openDetails(page, "#otherSave");
  await page.locator("#clearButton").press("Enter");
  assert.equal(await page.locator("#saveInput").inputValue(), "");
  assert.equal(await page.locator("#forecastTitle").textContent(), "Target forecast");
  assert.equal(await page.locator("#winRateCi").textContent(), "CI --");
  assert.equal(await page.locator("#fightTraceList").textContent(), "No trace");
  assert.equal(await page.locator("#fullCompareTable tr").count(), 0);

  const timingSave = { version: 86, meta: { profile: "steam", gameVersion: "qa-mismatch" },
    state: { availableSketches: ["little_stapler"], currencyGeneratorRates: { Graphite: 2 },
      playerStats: { maxHp: 1e20, attack: 0, attackSpeed: 1000 } } };
  await openDetails(page, "#farmPlanner");
  await page.locator("#targetSelect").selectOption("little_stapler");
  await openDetails(page, "#advancedTools");
  await page.locator("#maxSecondsInput").fill("15");
  const timingResponse = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
  await page.locator("#saveFile").setInputFiles({ name: "timing.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(timingSave)) });
  await completedAnalysis(timingResponse);
  await openDetails(page, "#forecastDetails");
  await page.locator("#forecastDetails").getByText("Fight details", { exact: true }).press("Enter");
  await page.waitForFunction(() => document.querySelector("#fightTime").textContent.includes("p90 ≥15.0s"));
  assert.ok(await page.locator("#fightTime").isVisible());
  await openDetails(page, "#advancedTools");
  const diagnostics = page.locator("#diagnosticsDetails");
  const practice = diagnostics.locator("#observedOutcomeSelect");
  const traceDuration = diagnostics.locator("#traceSecondsInput");
  assert.ok(await practice.isHidden());
  assert.ok(await traceDuration.isHidden());
  await openDetails(page, "#diagnosticsDetails");
  await page.locator("#modelBuildStatus").getByText(/qa-mismatch/).waitFor();
  assert.match(await page.locator("#diagnosticSample").textContent(), /95% CI.*100 attempts/);
  assert.match(await page.locator("#assumptionSample").textContent(), /100 paired trials/);
  const settingRequests = requests.length;
  const traceRows = diagnostics.locator("#fightTraceList > *");
  const initialTraceCount = await traceRows.count();
  const winSample = await page.locator("#winRateCi").textContent();
  await practice.selectOption("win");
  await traceDuration.fill("5");
  await diagnostics.locator("#observationMismatch").getByText(/Observed win/).waitFor();
  assert.ok(await traceRows.count() < initialTraceCount);
  assert.equal(await page.locator("#winRateCi").textContent(), winSample);
  assert.equal(requests.length, settingRequests);
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `Diagnostics overflow at ${width}px`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDetails(page, "#farmPlanner");
  await page.locator("#economyForecastList").getByText(/full route \(battle only\)/).waitFor();
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.locator("#economyForecastList").isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `Strategy overflows at ${width}px`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDetails(page, "#farmOptions");
  const profileResponse = page.waitForResponse(r => r.url().endsWith("/api/analyze") &&
    r.request().postDataJSON().strategyOptions.strategyProfile === "farm-q");
  await page.locator("#strategyProfileSelect").selectOption("farm-q");
  const withProfile = await completedAnalysis(profileResponse);
  assert.equal(withProfile.ok, true, withProfile.error);
  await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
  const hiddenResponse = page.waitForResponse((r) => r.url().endsWith("/api/analyze"));
  await page.getByRole("button", { name: /^Inspect rewards for / }).click();
  await page.getByRole("button", { name: /^Hide / }).click();
  const { analysis: withoutBoard } = await completedAnalysis(hiddenResponse);
  assert.deepEqual(withoutBoard.strategicPlan.runEV.sketches, []);
  assert.equal(withoutBoard.buildComparison[0].targetId, null);
  await openDetails(page, "#advancedTools");
  await openDetails(page, "#compareDetails");
  await page.goto(`http://127.0.0.1:${server.address().port}/steam-fights.html`);
  await page.locator("#logSource").selectOption("export");
  state.activeBattleSpeedupRemainingSeconds = 0.1;
  state.fundamentals = { ...state.fundamentals, timeAcceleration: 1, battleSpeedupRate: 2 };
  const { metadata: archiveCatalog } = await (await page.request.get(new URL("/api/sketch-library?edition=steam", page.url()).href)).json();
  await page.locator("#logFile").setInputFiles({ name: "test-slot.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ meta: { profile: "steam", gameVersion: archiveCatalog.gameVersion }, version: 999, state })) });
  await page.getByText("Forecast settings", { exact: true }).click();
  await page.locator("#logTrials").fill("1");
  await page.locator("#captureForm button[type=submit]").click();
  await page.getByText(/but save is version 999/).waitFor();
  const unreadableId = "0536c44b-f55c-4080-acac-70cee323d102";
  await mkdir(path.join(testDir, "fights", unreadableId));
  await page.reload();
  await page.locator("#unreadableFightIds").getByText(unreadableId).waitFor();
  await page.locator("#snapshotDetails summary").click();
  await page.locator("#snapshotStats").getByText("Simulator model", { exact: true }).waitFor();
  await page.locator("#snapshotStats").getByText(/2× for 0[.,]1 s, then 1×/).waitFor();
  await page.getByText(/but save is version 999/).waitFor();
  assert.equal(await page.locator("#fightPicker option").count(), 1);

  const fightId = await page.locator("#fightPicker").inputValue();
  for (const [id, message] of [[unreadableId, "The linked fight could not be read."], ["missing", "The linked fight is unavailable."]]) {
    await page.goto(new URL(`?fight=${id}`, page.url()).href);
    await page.getByText(message, { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("fight"), id);
    assert.equal(await page.locator("#fightDetail").isVisible(), false);
    assert.equal(await page.locator("#fightPicker").inputValue(), "");
  }
  await page.locator("#fightPicker").selectOption(fightId);
  await page.locator("#fightDetail").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("fight"), fightId);
  const resultUrl = `/api/steam-fights/${fightId}/observation`;
  const outcome = page.locator("#resultOutcome");
  const elapsed = page.locator("#resultElapsed");
  const submitResult = page.locator("#recordResult");
  await outcome.selectOption("win");
  await elapsed.fill("5");
  const otherResult = await page.request.put(new URL(resultUrl, page.url()).href, {
    data: { revision: 0, outcome: "loss", elapsedSeconds: 3 },
  });
  assert.equal(otherResult.status(), 200);
  const conflict = page.waitForResponse((response) => response.url().endsWith(resultUrl));
  await submitResult.click();
  assert.equal((await conflict).status(), 409);
  await page.getByText(/Review it above, then submit again/).waitFor();
  assert.match(await page.locator("#actualOutcome").textContent(), /^Defeat/);
  assert.equal(await outcome.inputValue(), "win");
  assert.equal(await elapsed.inputValue(), "5");
  const retry = page.waitForResponse((response) => response.url().endsWith(resultUrl));
  await submitResult.click();
  const { fight: corrected } = await (await retry).json();
  assert.equal(corrected.forecast.modelVersion, ANALYSIS_MODEL_VERSION);
  assert.equal(corrected.revision, 2);
  assert.equal(corrected.observation.outcome, "win");
  assert.equal(corrected.observation.elapsedSeconds, 5);
  await page.waitForFunction(() => document.querySelector("#actualOutcome").textContent.startsWith("Victory"));
  await page.getByText("Compare recorded fights by setup").click();
  await page.locator("#comparisonGroups").getByRole("heading", { name: "Hyena Hulk · 1 fight" }).waitFor();
  assert.equal(await page.locator("#comparisonGroups tbody tr").first().locator("td").first().textContent(), "1 (100%)");
  assert.match(await page.locator("#comparisonGroups").textContent(), /Timing sources: 0 Steam, 1 manual/);

  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `Archive overflows at ${width}px`);
  }
  await page.locator("#returnToDashboard").click();
  await openDetails(page, "#advancedTools");
  await page.waitForFunction(() => document.getElementById("steamFightLogLink").getAttribute("aria-haspopup") === "dialog");
  await page.locator("#steamFightLogLink").click();
  const journalFrame = page.frameLocator("#steamFightLogFrame");
  await journalFrame.getByText("Compare recorded fights by setup").click();
  await journalFrame.getByRole("link", { name: "View this setup" }).click();
  await journalFrame.locator("#returnToDashboard").click();
  await page.locator("#fightLogDialog").waitFor({ state: "hidden" });
  await page.goForward();
  await journalFrame.locator("#fightDetail").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("fight"), fightId);
  await journalFrame.locator("#returnToDashboard").press("Escape");
  await page.locator("#fightLogDialog").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
}

async function checkViewsAndArt(browser, url, dir) {
  // The game's drawings stay out of the repository, so a generated image stands in for one.
  const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  writeSteamArchive(dir, { "dist/assets/sketches/smudge_0.jpg": pixel });
  const strong = ["rex", "hyena_hulk", "awakened_paragon", "transcendent_paragon", "nascent_paragon", "mona_lisa", "starry_night", "the_scream", "david"];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const listed = page.waitForResponse((response) => response.url().endsWith("/api/sketch-art"));
    await page.goto(url);
    assert.deepEqual((await (await listed).json()).ids, ["smudge"]);
    const loaded = page.waitForResponse((response) => response.url().endsWith("/api/analyze"));
    await page.locator("#saveFile").setInputFiles({ name: "views.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ version: 87, meta: { profile: "steam" }, state: {
        playerStats: { maxHp: 500, attack: 60, attackSpeed: 500, accuracy: 100 }, availableSketches: ["smudge", "scribble", ...strong] } })) });
    const { analysis } = await completedAnalysis(loaded);
    await page.waitForFunction(() => !document.querySelector("#analyzeButton").disabled);
    const rows = page.locator("#boardRows [data-row]");
    const zero = analysis.activeSketches.filter((row) => row.winRate === 0);
    assert.ok(zero.length >= 8 && zero.length < analysis.activeSketches.length);

    // A known drawing loads; every other sketch keeps a paper card with its initial.
    await page.waitForFunction(() => document.querySelector('#boardRows [data-row="smudge"] img')?.naturalWidth === 1);
    assert.equal(await page.locator("#boardRows img").count(), 1);
    assert.equal(await page.locator('#boardRows [data-row="scribble"] .sketch-art').textContent(), "S");
    assert.equal(await page.locator("#nextActionArt .sketch-art").count(), 1);

    // Opponents without a sampled win fold into one row and stay reachable by keyboard.
    const toggle = page.locator("#boardZeroToggle");
    assert.equal(await rows.count(), analysis.activeSketches.length);
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await rows.filter({ visible: true }).count(), analysis.activeSketches.length - zero.length);
    await toggle.press("Enter");
    assert.equal(await rows.filter({ visible: true }).count(), analysis.activeSketches.length);
    await page.getByRole("button", { name: `Inspect ${zero[0].name}`, exact: true }).press("Enter");
    assert.ok(await page.locator("#boardInspector").isVisible());
    await toggle.press("Enter");
    assert.ok(await page.locator("#boardInspector").isHidden());

    // One view shows at a time. A tab opens its main section and returning keeps the state.
    const views = page.locator("[data-view]");
    for (const [tab, section] of [["Plan", "#farmPlanner"], ["Redraw & Q", ".redraw-watch"], ["Tools", "#advancedTools"], ["Now", "#boardPanel"]]) {
      const button = page.getByRole("navigation", { name: "Dashboard views" }).getByRole("button", { name: tab, exact: true });
      await button.press("Enter");
      assert.equal(await button.getAttribute("aria-current"), "page");
      assert.equal(await page.locator("[data-show-view][aria-current]").count(), 1);
      assert.equal(await views.filter({ visible: true }).count(), 1);
      assert.ok(await page.locator(section).isVisible());
      for (const width of [390, 768, 1000, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${tab} overflows at ${width}px`);
      }
    }

    // Shortcuts reach controls in other views.
    await page.keyboard.press("/");
    assert.ok(await page.locator("#targetFilterInput").evaluate((element) => element === document.activeElement));
    await page.locator('[data-show-view="now"]').focus();
    await page.keyboard.press("?");
    assert.ok(await page.locator("#helpGlossary dl").isVisible());
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

const browser = process.env.RD_TEST_BROWSER === "firefox" ? await firefox.launch() : await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome", headless: true });
const scenarios = [
  ["AnalysisInputs", (browser, server, url) => checkAnalysisInputs(browser, server, url)],
  ["FirstRunAndStorage", (browser, _server, url) => checkFirstRunAndStorage(browser, url)],
  ["StartScreen", (browser, _server, url, testDir) => checkStartScreen(browser, url, testDir)],
  ["ViewsAndArt", (browser, _server, url, testDir) => checkViewsAndArt(browser, url, testDir)],
  ["Dashboard", (browser, server, url, testDir) => checkDashboard(browser, server, url, testDir)],
  ["CompanionAndLibrary", (browser, _server, url) => checkCompanionAndLibrary(browser, url.slice(0, -1))],
  ["ResearchLibrary", (browser, _server, url) => checkResearchLibrary(browser, url)],
  ["LoadoutsAndRouteLimit", (browser, _server, url) => checkLoadoutsAndRouteLimit(browser, url)],
  ["MobileImport", (browser, server, url) => checkMobileImport(browser, server, url)],
  ["MoreTrials", (browser, server, url) => checkMoreTrials(browser, server, url)],
  ["SteamSlotSwitch", (browser, server, url, testDir) => checkSteamSlotSwitch(browser, url, testDir, server)],
  ["RedrawFarmPlans", (browser, server, url, testDir) => checkRedrawFarmPlans(browser, testDir)],
  ["LongFarm", (browser, server, url, testDir) => checkLongFarm(browser, testDir)],
  ["MarieObservation", (browser, server, url, testDir) => checkMarieObservation(browser, testDir)],
  ["TargetPlan", (browser, _server, url) => checkTargetPlan(browser, url)],
  ["Charts", (browser, _server, url) => checkCharts(browser, url)],
  ["Overlay", (browser, _server, url, testDir) => checkOverlay(browser, url, testDir)],
  ["SlotFollow", (browser, _server, url, testDir) => checkSlotFollow(browser, url, testDir)],
  ["BoardRefresh", (browser, _server, url, testDir) => checkBoardRefresh(browser, url, testDir)],
  ["RedrawWithSkips", (browser, _server, url) => checkRedrawWithSkips(browser, url)],
  ["Meditation", (browser, _server, url) => checkMeditation(browser, url)],
  ["FramedQ", (browser, _server, url) => checkFramedQ(browser, url)],
  ["Artist", (browser, _server, url) => checkArtist(browser, url)],
  ["ClearOrder", (browser, _server, url) => checkClearOrder(browser, url)],
  ["Universe", (browser, _server, url, testDir) => checkUniverse(browser, url, testDir)],
  ["FightJournal", (browser, _server, url, testDir) => checkFightJournal(browser, url, testDir)],
  ["AllPercent", (browser, _server, url) => checkAllPercent(browser, url)],
  ["SkillRanking", (browser, _server, url) => checkSkillRanking(browser, url)],
  ["VersionNotices", (browser, _server, url) => checkVersionNotices(browser, url)],
  ["PresetSearch", (browser, _server, url) => checkPresetSearch(browser, url)],
  ["RunJournal", (browser, _server, url, testDir) => checkRunJournal(browser, url, testDir)],
  ["NextMoveQ", (browser, _server, url) => checkNextMoveQ(browser, url)],
  ["PivotQ", (browser, server, url) => checkPivotQ(browser, url)],
  ["PivotFarmNote", (browser, server, url) => checkPivotFarmNote(browser, url)],
  ["TimeSkipNote", (browser, server, url) => checkTimeSkipNote(browser, url)],
  ["RedrawWatch", (browser, server, url, testDir) => checkRedrawWatch(browser, url, testDir)],
  ["AutomaticRedraw", (browser, server, url) => checkAutomaticRedraw(browser, url)],
];
const selected = scenarios.filter(([name]) => !process.env.RD_TEST_SCENARIO || name === process.env.RD_TEST_SCENARIO);
const parsedConcurrency = Number.parseInt(process.env.RD_TEST_CONCURRENCY ?? "", 10);
const defaultMaxConcurrency = process.env.RD_TEST_BROWSER === "firefox" ? 2 : 4;
const concurrency = Math.max(1, Math.min(selected.length || 1,
  Number.isFinite(parsedConcurrency) && parsedConcurrency > 0
    ? parsedConcurrency
    : Math.min(defaultMaxConcurrency, Math.max(1, os.availableParallelism()))));

async function runScenario([name, run]) {
  // Only the start screen checks a first visit. Elsewhere a tip would cover what the scenario uses.
  const skipTips = async context => {
    if (name !== "StartScreen") await context.addInitScript(() => { try { localStorage.setItem("rd-sim-tips", "hidden"); } catch { /* Storage is blocked. */ } });
  };
  const testDir = await mkdtemp(path.join(os.tmpdir(), "rd-browser-"));
  const server = createWebServer({ dataPath: DEFAULT_DATA_PATH, updateDataOnImport: false, steamDir: testDir,
    fightLogDir: path.join(testDir, "fights"), steamSaveDir: testDir, slotFeedTiming: { pollMs: 100, gapMs: 0 },
    journalDir: path.join(testDir, "journal"), fightJournalDir: path.join(testDir, "fight-journal"), notificationsPath: path.join(testDir, "notifications.json"), libraryDir: path.join(testDir, "research-library") });
  let lastScreen = "";
  const ownedContexts = new Set();
  const ownedPages = [];
  const trackPage = (page, ownContext = null) => {
    ownedPages.push(page);
    const close = page.close.bind(page);
    page.close = async (...options) => {
      if (!page.isClosed()) {
        lastScreen = page.url() + "\n" + await page.locator("body").ariaSnapshot({ timeout: 2000 }).catch(() => "");
      }
      await close(...options);
      if (ownContext) {
        ownedContexts.delete(ownContext);
        await ownContext.close().catch(() => {});
      }
    };
    return page;
  };
  const scenarioBrowser = {
    async newPage(...args) {
      const context = await browser.newContext(...args);
      ownedContexts.add(context);
      await skipTips(context);
      return trackPage(await context.newPage(), context);
    },
    async newContext(...args) {
      const context = await browser.newContext(...args);
      ownedContexts.add(context);
      await skipTips(context);
      const rawNewPage = context.newPage.bind(context);
      context.newPage = async (...pageArgs) => trackPage(await rawNewPage(...pageArgs));
      const rawClose = context.close.bind(context);
      context.close = async (...closeArgs) => {
        ownedContexts.delete(context);
        return rawClose(...closeArgs);
      };
      return context;
    },
  };
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    await run(scenarioBrowser, server, "http://127.0.0.1:" + server.address().port + "/", testDir);
    console.log("PASS " + name);
  } catch (error) {
    process.exitCode = 1;
    const folder = path.resolve("tmp/browser-failures", process.env.RD_TEST_BROWSER || "chrome", name);
    await mkdir(folder, { recursive: true });
    const page = ownedPages.findLast(item => !item.isClosed());
    if (page) await page.screenshot({ path: path.join(folder, "screen.png"), timeout: 3000 }).catch(() => {});
    await writeFile(path.join(folder, "failure.txt"), error.stack + "\n" + lastScreen);
    console.error("FAIL " + name, error, folder);
  } finally {
    for (const context of [...ownedContexts]) await context.close().catch(() => {});
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(testDir, { recursive: true, force: true });
  }
}

try {
  assert.ok(selected.length, "Unknown browser scenario: " + process.env.RD_TEST_SCENARIO);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (nextIndex < selected.length) {
      const scenario = selected[nextIndex++];
      await runScenario(scenario);
    }
  }));
} finally { await browser.close(); }
