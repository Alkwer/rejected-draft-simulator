import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const projectRoot = path.resolve(import.meta.dirname, "..");

test("web UI selects auto trials by default", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  const selectedOption = html.match(/<option\s+value="([^"]+)"\s+selected>/);

  assert.equal(selectedOption?.[1], "auto");
});

test("web UI visible copy is English", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  const app = fs.readFileSync(path.join(projectRoot, "web", "app.js"), "utf8");
  const combined = `${html}\n${app}`;

  assert.match(html, /<html lang="en">/);
  for (const expected of [
    "Game data: loading",
    "Refresh Steam data",
    "Use active Steam slot",
    "Load export",
    "Compare",
    "Target filter",
    "Fight trials",
    "Interface density",
    "Decisions by goal",
    "No data",
    "Current board",
    "Target forecast",
    "Why this result?",
    "Warnings",
    "Practice vs model",
    "Economy planner",
    "Buy now",
    "Bottlenecks",
    "Forecasts",
    "Roll wishlist",
    "window extended",
    "History",
  ]) {
    assert.match(combined, new RegExp(escapeRegExp(expected)));
  }

  for (const forbidden of [
    "Brak",
    "brak",
    "Farma",
    "Porownaj",
    "Porównaj",
    "Próby",
    "Wynik",
    "Decyzja",
    "Porażki",
    "Źródło",
    "ładowanie",
    "targetów",
    "następne",
    "kliknięcie",
    "prób",
    "porażek",
    "pewność",
    "podejscie",
    "kroków",
    "jedna próbka",
    "Wybierz",
    "Symuluj",
    "Importuj",
    "Tryb",
    "Cel",
    "Okno",
    "Kandydaci",
    "Historia",
    "Usuń",
    "Wyczyść",
    "Najlepsze",
    "Dlaczego",
    "Ostrzeżenia",
    "Praktyka",
    "Aktywny",
    "Widoki",
    "Wariant",
    "np.",
  ]) {
    assert.doesNotMatch(combined, new RegExp(escapeRegExp(forbidden)));
  }
});

test("web UI exposes strategy planner controls and output panel", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");

  for (const id of [
    "strategyGoalQInput",
    "strategyProfileSelect",
    "strategyModeSelect",
    "strategyCompareProfilesInput",
    "strategyGoalCurrencyInput",
    "strategySoftcapSecondsInput",
    "strategyFarmSecondsInput",
    "strategyBoosterCandidatesInput",
    "targetHeadline",
    "strategySoftcap",
    "strategyFarmGoal",
    "strategyOpusList",
    "strategyProfileList",
    "economyBuyList",
    "economyBottleneckList",
    "economyForecastList",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
});

test("web UI exposes priority 13 planner controls and panels", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8");

  for (const id of [
    "targetFilterInput",
    "observedOutcomeSelect",
    "traceSecondsInput",
    "strategyPresetButtons",
    "compareDetails",
    "fullComparePanel",
    "diagnosticWhyPanel",
    "confidenceBadge",
    "sanityChecksList",
    "mechanicWarningsList",
    "observationMismatch",
    "extremeStatsList",
    "assumptionComparisonTable",
    "fightTraceList",
    "nextActionPanel",
    "routePlannerList",
    "routePreviewSummary",
    "rollWishlistList",
    "rollWishlistSummary",
    "sketchDeltaPanel",
    "advancedTools",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }

  assert.match(html, /active-run-section/);
  assert.match(css, /@media \(max-width: 560px\)/);
});

test("web UI starts with Steam import and keeps optional tasks in closed disclosures", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  for (const id of ["otherSave", "farmOptions", "forecastDetails", "diagnosticsDetails", "compareDetails"]) {
    assert.match(html, new RegExp(`<details id="${id}"[^>]*>\\s*<summary`));
    assert.doesNotMatch(html, new RegExp(`<details[^>]*id="${id}"[^>]*\\bopen\\b`));
  }
  assert.match(html, /<button id="startSteamButton"/);
  assert.doesNotMatch(html, /role="tablist"/);
  assert.ok(html.indexOf('id="nextActionPanel"') < html.indexOf('id="farmPlanner"'));
  const names = (attribute) => [...html.matchAll(new RegExp(`${attribute}="([^"]+)"`, "g"))].map((match) => match[1]);
  assert.deepEqual(names("data-show-view"), ["now", "plan", "redraw", "tools"]);
  assert.deepEqual(names("data-view"), names("data-show-view"));
  // Only the first view starts visible, and its tab says so.
  assert.equal(html.match(/data-view="[^"]+"[^>]*\bhidden>/g).length, 3);
  assert.match(html, /data-show-view="now" aria-current="page"/);
});

test("web UI uses the Rejected Draft sketchbook design system", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8");

  for (const id of [
    "farmPlanner",
    "advancedTools",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }

  for (const token of [
    "--paper",
    "--paper-grid",
    "--ink",
    "--charcoal",
    "--mint",
    "--cyan",
    "--orange",
    "--violet",
    "--danger",
  ]) {
    assert.match(css, new RegExp(escapeRegExp(token)));
  }

  assert.match(css, /--font-display:\s*Georgia/);
  assert.match(css, /font-family:\s*var\(--font-display\)/);
  assert.match(css, /\.decision-workspace/);
  assert.match(css, /\.stat-matrix/);
  assert.match(css, /background-image:[\s\S]*linear-gradient/);
});

test("dashboard and subpages share one visual system", () => {
  const css = fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8");
  const subpageCss = fs.readFileSync(path.join(projectRoot, "web", "steam-fights.css"), "utf8");
  // Selectors from the retired two-column layout must not come back as dead weight.
  for (const retired of [".protocol-rail", ".protocol-card", ".controls-panel", ".main-stack", ".version-ticket", ".sketch-frame", ".status-line", ".result-panel", ".primary-metric", ".resource-strip", ".ui-diagnostics"]) {
    assert.doesNotMatch(css, new RegExp(escapeRegExp(retired) + "\\b"), `${retired} is unused`);
  }
  // Density modes act on containers that exist in the page.
  assert.match(css, /body\[data-density="compact"\] \.tool-content/);
  assert.match(css, /body\[data-density="dense"\] \.tool-content/);
  // Captions are sentence case and colors come from tokens, so no page drifts into its own palette.
  assert.doesNotMatch(css.replace(/::first-letter[^}]*\}/g, ""), /text-transform:\s*uppercase/);
  assert.doesNotMatch(subpageCss, /#[0-9a-f]{6}\b/i);
  const literals = css.replace(/:root\s*\{[\s\S]*?\n\}/, "").match(/#[0-9a-f]{6}\b/gi) ?? [];
  assert.deepEqual(literals, []);
  assert.doesNotMatch(css, /repeating-linear-gradient/);
  assert.doesNotMatch(css, /var\(--gold,/);
});

test("planner verdicts and catalog values read as plain language", async () => {
  const { describeDecision } = await import("../web/decision-reasons.js");
  assert.equal(describeDecision("farm_more"), "Not ready yet");
  assert.equal(describeDecision("unknown"), "Not enough data");
  assert.equal(describeDecision("redraw"), "Redraw");
  assert.equal(describeDecision("some_new_code"), "Some new code");
  assert.equal(describeDecision(null), "--");

  const { formatAmount, statLabel } = await import("../web/stat-format.js");
  assert.equal(statLabel("maxHp"), "Max HP");
  assert.equal(statLabel("thornsChance"), "Thorns chance");
  assert.equal(statLabel("armorPen"), "Armor penetration");
  assert.equal(statLabel("attackSpeed"), "Attack speed");
  assert.equal(formatAmount(12000000), "12,000,000");
  assert.equal(formatAmount(80000000000000), "8.00e13");
  assert.equal(formatAmount("1e+33"), "1.00e33");
  assert.equal(formatAmount(0.25), "0.25");
  assert.equal(formatAmount("n/a"), "n/a");
});

test("web UI keeps popups and dropdowns in the dark design system", () => {
  const app = fs.readFileSync(path.join(projectRoot, "web", "app.js"), "utf8");
  const css = fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8");

  assert.match(css, /select option/);
  assert.match(css, /background:\s*var\(--charcoal-2\)/);
  assert.doesNotMatch(app, /#fff6f5|#f2fbf5|#f0c7c4|#b8e2c6/);
});

test("web UI completes priority 19 polish, density controls, and diagnostics", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8");
  const improvements = fs.readFileSync(path.join(projectRoot, "docs", "improvement-history.md"), "utf8");

  for (const id of [
    "densityModeSelect",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }

  assert.match(html, /data-tooltip=/);

  for (const pattern of [
    /Theme token checklist/,
    /scrollbar-color/,
    /::-webkit-scrollbar/,
    /:focus-visible/,
    /\[data-tooltip\]::after/,
    /::file-selector-button/,
    /input:invalid/,
    /select:invalid/,
    /body\[data-density="compact"\]/,
    /body\[data-density="dense"\]/,
    /::selection/,
    /@media \(prefers-reduced-motion: reduce\)/,
  ]) {
    assert.match(css, pattern);
  }

  assert.match(
    improvements,
    /- DONE: Audit every UI surface for the dark Rejected Draft design system/,
  );
  assert.match(improvements, /- DONE: Add a "UI diagnostics" page or CLI command/);

  for (const fileName of ["priority19-desktop.png", "priority19-mobile.png"]) {
    assert.ok(
      fs.existsSync(path.join(projectRoot, "docs", "visual-regression", fileName)),
      `${fileName} should be kept as a visual regression reference`,
    );
  }
});

test("next move verdicts carry a tone for act, stop and open decisions", async () => {
  const { decisionTone } = await import("../web/decision-tone.js");
  assert.equal(decisionTone({ type: "farm", title: "Farm Rex" }), "go");
  assert.equal(decisionTone({ type: "target", title: "Rematch Artistotle" }), "go");
  assert.equal(decisionTone({ type: "redraw", title: "Consider redraw" }), "caution");
  assert.equal(decisionTone({ type: "no_target_farm", title: "No gain found in short farms" }), "caution");
  assert.equal(decisionTone({ type: "uncertain", title: "Run more trials for Rex" }), "neutral");
  assert.equal(decisionTone({ title: "Redraw for Marie Blurry" }), "caution");
  assert.equal(decisionTone({ title: "Keep this board for Marie Blurry" }), "go");
  assert.equal(decisionTone({ title: "Farm check incomplete" }), "neutral");
  assert.equal(decisionTone({ title: "Board decision still open" }), "neutral");
});

test("board win chance uses one format and states the upper bound of a zero sample", async () => {
  const { boardWinChance, boardWinLabel, boardWinMeter } = await import("../web/board-odds.js");
  const zero = { winRate: 0, trials: 100, winRateCi95: { lower: 0, upper: 0.037 } };
  assert.equal(boardWinChance(zero), "0% · ≤3.7%");
  assert.equal(boardWinLabel(zero), "0 wins in 100 trials. The 95% interval reaches 3.7%.");
  assert.equal(boardWinChance({ winRate: 0, trials: 100 }), "0%");
  assert.equal(boardWinChance({ winRate: 0.5734, trials: 100 }), "57.3%");
  assert.equal(boardWinChance({ winRate: 0.0002, trials: 5000 }), "<0.1%");
  assert.equal(boardWinChance({ winRate: null }), "—");
  assert.equal(boardWinLabel({ winRate: 1, trials: 100, winRateCi95: { lower: 0.963, upper: 1 } }), "100.0% win chance, 95% interval 96.3%–100.0%.");
  assert.equal(boardWinMeter({ winRate: 0.42 }), 42);
  assert.equal(boardWinMeter({ winRate: null }), null);
});

test("the board shows how close losses come and how long a win takes", async () => {
  const { boardAttemptDetails, boardAttemptNote, boardTime } = await import("../web/board-odds.js");
  const lost = { winRate: 0, wins: 0, trials: 100, timeoutRate: 0, enemyHpLeft: { median: 0.0204, closest: 0.0004 },
    timeToWin: { p50: 270, p90: 900, p99: 1800, lowerBound: true } };
  assert.equal(boardAttemptNote(lost), "Enemy left at 2.1% HP");
  assert.deepEqual(boardAttemptDetails(lost).rows.map(([, value]) => value), ["≥ 5 min", "≥ 15 min", "≥ 30 min", "2.1%", "<0.1%"]);
  const some = { ...lost, winRate: 0.03, wins: 3, timeToWin: { p50: 45, p90: 7200, p99: 9e5, lowerBound: false } };
  assert.equal(boardAttemptNote(some), "50% within 45s");
  assert.match(boardAttemptDetails(some).note, /With 3 sampled wins, they are rough/);
  assert.equal(boardAttemptNote({ ...some, winRate: 0.95 }), "");
  assert.equal(boardAttemptNote({ winRate: null }), "");
  assert.deepEqual(boardAttemptDetails({}), { rows: [], note: "" });
  assert.equal(boardTime(1e9), "over a year");
});

test("dashboard puts the decision before optional tools and names one heading per section", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  assert.equal(html.match(/<h2>Decisions by goal<\/h2>/g)?.length, 1);
  assert.ok(html.indexOf('id="messageBar"') < html.indexOf('id="nextActionPanel"'));
  assert.ok(html.indexOf('id="messageBar"') > html.indexOf('id="saveInput"'));
  for (const id of ["plannerRoute", "plannerManual", "plannerRedraw", "plannerStrategy", "plannerEconomy"]) assert.match(html, new RegExp(`<details id="${id}" class="planner-group"`));
  assert.doesNotMatch(fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8"), /"Inter"/);
  for (const page of ["research-library.html", "steam-fights.html"]) {
    const markup = fs.readFileSync(path.join(projectRoot, "web", page), "utf8");
    assert.doesNotMatch(markup.replace(/<label[^>]*class="file-picker"[\s\S]*?<\/label>/g, ""), /type="file"/, `${page} keeps native file buttons`);
  }
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("sketch pickers find a sketch by name, ID or a unique part of its name", async () => {
  const { findChoice, sketchChoices } = await import("../web/sketch-picker.js");
  const choices = sketchChoices({
    all: [{ id: "ink", name: "Ink", rarity: "rough" }, { id: "ink_blot", name: "Ink Blot", rarity: "scrap" },
      { id: "training_dummy_1", name: "Dummy", rarity: "rough" }, { id: "mine", name: "Mine", rarity: "custom" }],
    board: [{ id: "ink_blot", name: "Ink Blot" }],
  });
  assert.deepEqual(choices.map(({ name, detail }) => [name, detail]), [["Ink Blot", "on the board"], ["Ink", "rough"]]);
  assert.equal(findChoice(choices, "ink").id, "ink");
  assert.equal(findChoice(choices, "INK_BLOT").id, "ink_blot");
  assert.equal(findChoice(choices, "blot"), undefined);
  assert.equal(findChoice(choices, "blot", true).id, "ink_blot");
  assert.equal(findChoice(choices, "in", true), undefined);
});

test("complex form fields provide linked helper descriptions", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  const expectedHints = [
    ["redrawMinutes", "redrawMinutesHint"],
    ["pendingQGoal", "pendingQHint"],
    ["strategySoftcapSecondsInput", "strategySoftcapHint"],
    ["strategyGoalCurrencyInput", "strategyGoalCurrencyHint"],
    ["strategyBoosterCandidatesInput", "strategyBoosterHint"],
    ["strategyCompareProfilesInput", "strategyCompareProfilesHint"],
    ["autoRedrawCustomMinimums", "autoRedrawCustomMinimumsHint"],
    ["autoRedrawMinMatches", "autoRedrawMinMatchesHint"],
    ["qPresetCandidates", "qPresetCandidatesHint"],
    ["optimizeMinimums", "optimizeMinimumsHint"],
    ["densityModeSelect", "densityModeHint"],
    ["batchSweepConfig", "batchSweepConfigHint"],
  ];
  for (const [inputId, hintId] of expectedHints) {
    assert.match(html, new RegExp(`id="${inputId}"[^>]*aria-describedby="[^"]*\\b${hintId}\\b`));
    assert.match(html, new RegExp(`<small id="${hintId}" class="field-hint">[^<]+</small>`));
  }
  assert.match(html, /id="autoRedrawCustomMinimumsHint"[^>]*>Rough\/Framed\/Opus\/Masterpiece/);
  assert.match(html, /id="qPresetCandidatesHint"[^>]*>Rough\/Framed\/Opus\/Masterpiece/);
  assert.match(html, /id="optimizeMinimumsHint"[^>]*>Rough\/Framed\/Opus\/Masterpiece/);
  assert.match(html, /id="strategySoftcapHint"[^>]*>Manual estimate of seconds remaining/);
});

test("board preview rows share the opponent flex layout and typography with interactive rows", () => {
  const app = fs.readFileSync(path.join(projectRoot, "web", "app.js"), "utf8");
  const css = fs.readFileSync(path.join(projectRoot, "web", "styles.css"), "utf8");

  assert.match(app, /preview \? `<span class="board-opponent"><span class="board-name">\$\{escapeHtml\(item\.name\)\}<\/span><\/span>`/);
  assert.match(css, /\.board-table :is\(button, \.board-opponent\)\s*\{\s*display:\s*flex;\s*align-items:\s*center;\s*gap:\s*12px;[^}]*font:\s*600 15px\/1\.3 var\(--font-body\)/);
});
