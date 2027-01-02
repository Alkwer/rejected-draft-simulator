#!/usr/bin/env node
import { artistGains, artistKeeps, artistSummary } from "../web/artist-text.js";
import { planArtist } from "./artist-plan.js";
import { writeJsonFileAtomic } from "./atomic-file.js";
import { boardChainNote } from "../web/board-odds.js";
import { DEFAULT_LIBRARY, importObservations, libraryOverview } from "./research-library.js";
import { describeDecisionReason } from "../web/decision-reasons.js";
import { describeTargetFarm } from "../web/target-farm-summary.js";
import { describeForecastNotes, describeFramedQ, formatReportedNumber } from "../web/framed-q-summary.js";
import { parseArgs, wantsJsonOutput, wantsMarkdownOutput, isPositiveIntegerArgument } from "./cli-options.js";
import fs from "node:fs";
import path from "node:path";

import { ANALYSIS_MODEL_VERSION } from "./model-version.js";
import { planAllPercent } from "./all-percent-plan.js";
import { analyzeBuildAdvice } from "./build-advisor.js";
import { combatAssumptionsFromSave } from "./combat-assumptions.js";
import {
  checkPatchSanity,
  createCalibrationReport,
  parseCombatLogImport,
} from "./calibration.js";
import {
  createCurrentRunReport,
  createRunRecommendation,
  fixedTrialsFromSetting,
  formatNiceNumber,
  parseTrialsSetting,
  resolveSavePath,
  resolveTargetId,
  runCombatSimulation,
} from "./cli-convenience.js";
import { createDiagnosticReport, createModelAssumptionComparisons } from "./diagnostics.js";
import {
  compareFightParityFixture,
  renderFightParityMarkdown,
  parityStatusLabel,
} from "./fight-parity.js";
import { createFightTrace, exportTraceMarkdown } from "./fight-trace.js";
import { planRedrawFarm } from "./redraw-farm-plan.js";
import {
  renderBuildAdviceMarkdown,
  renderCalibrationMarkdown,
  renderCurrentRunMarkdown,
  renderExplainMarkdown,
  renderGeneratedPresetMarkdown,
  renderPatchSanityMarkdown,
  renderQPresetsMarkdown,
  renderRedrawFarmMarkdown,
  renderRedrawPlanMarkdown,
  renderSaveInspectionMarkdown,
  renderStrategyPlanMarkdown,
  renderTargetsMarkdown,
} from "./cli-markdown.js";
import { brushPlanSummary, softcapPlanSummary, closedGameSummary, timingSummary } from "../web/run-journal-text.js";
import { planBrushes, planBrushesToSoftcap } from "./brush-plan.js";
import { planClosedGame, planRedrawTiming } from "./redraw-timing.js";
import { optimizerProgress, optimizerSummary, qLeaderNote, qRatioRange } from "../web/q-leader.js";
import { generateAutoPreset } from "./preset-generator.js";
import { optimizePresetParallel, planRedrawQPresetsParallel, rankSkillsParallel } from "./q-presets-worker.js";
import { skillRankingText } from "../web/skill-ranking-text.js";
import { validatePresetLoadout } from "./redraw-q-presets.js";
import {
  estimateFindNewSketchOdds,
  estimateRedrawOdds,
  evaluateCurrentRun,
  formatMinimums,
  parseCandidateSettings,
  parseMinimums,
  recommendTargetedRedrawSettings,
} from "./redraw-planner.js";
import { projectSketchRewards, parseIdList } from "./rewards.js";
import { parseRouteSpecs, parseSwapMap } from "./route-options.js";
import { compareRoutes, simulateRoute } from "./route.js";
import { analyzeSave, getStatsBySource } from "./save-analysis.js";
import { isFullSteamSave, isSteamSave, normalizeStats, projectionStateFromSave, readSaveFile } from "./save.js";
import { runtimeSteamCatalog, LEGACY_DATA_PATH } from "./game-data-update.js";
import {
  createCombatReport,
  formatConfidenceInterval,
  formatSeconds,
  explainTarget,
  exportMarkdownReport,
} from "./report.js";
import { readGameBundle } from "./sketch-data.js";
import { STEAM_SHOP_CATALOG } from "./steam-shop-catalog.js";
import { STEAM_SKILL_CATALOG } from "./steam-skill-catalog.js";
import { enemyFromSketch, sketchForEncounter, sketchWithEnemyStats } from "./combat/steam-encounter.js";
import { validateStrategyInputs } from "./strategy-inputs.js";
import { createStrategyPlan } from "./strategy-planner.js";
import { getSketchFightEligibility } from "./tool-rules.js";

const args = parseArgs(process.argv.slice(2));

if (!args.help && (args["add-observation"] || args["observation-report"])) {
  const root = path.resolve(args["library-dir"] || DEFAULT_LIBRARY);
  try {
    const result = args["add-observation"] ? importObservations(root, {
      text: fs.readFileSync(String(args["add-observation"]), "utf8"), filename: args["add-observation"], snapshotId: args["snapshot-id"],
    }) : libraryOverview(root);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.issues?.length ? 2 : 0;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  process.exit(process.exitCode);
}

if (args.help || !args.save && !args["list-targets"] && !args["patch-sanity"]) {
  printHelp();
  process.exit(args.help ? 0 : 1);
}

if (args.save === true) {
  console.error("--save requires a file path or latest.");
  process.exit(1);
}
const save = args.save ? readSaveFile(resolveSavePath(args.save, { downloadsDir: args["downloads-dir"] })) : null;
const dataPath = args.data ?? (save && !isSteamSave(save) ? LEGACY_DATA_PATH : runtimeSteamCatalog());
const { sketches, dataMetadata, shopUpgrades, skillTree } = readGameBundle(dataPath);
if (save && shopUpgrades) save.state[STEAM_SHOP_CATALOG] = shopUpgrades;
if (save && skillTree) save.state[STEAM_SKILL_CATALOG] = skillTree;

if (args.artist) {
  if (!save || !isFullSteamSave(save)) {
    console.error("--artist requires a full Steam save.");
    process.exit(1);
  }
  const state = projectionStateFromSave(save);
  const plan = planArtist({ state, baseStats: normalizeStats(state.playerStats), sketches });
  if (wantsJsonOutput(args)) console.log(JSON.stringify(plan, null, 2));
  else {
    if (wantsMarkdownOutput(args)) console.log("## The Artist\n");
    console.log(artistSummary(plan).join(wantsMarkdownOutput(args) ? "\n\n" : "\n"));
    const gains = artistGains(plan);
    if (gains) console.log(["", gains.intro, "", ...gains.rows.map(({ action, needed, time }) => `- ${action}: ${needed} still needed, ${time}`), "", ...gains.notes].join("\n"));
    const keeps = artistKeeps(plan);
    if (keeps.length) console.log(`\nSkill levels you keep after beating the Artist and reincarnating:\n\n${keeps.map(line => `- ${line}`).join("\n")}`);
  }
  process.exit();
}

if (args["rank-skills"]) {
  const plan = await rankSkillsParallel({
    state: save && projectionStateFromSave(save), sketches,
    ...(args.boards && { boards: Math.max(2, Number(args.boards)) }), ...(args.seed && { seed: args.seed }),
    ...(args.workers && { workers: Number(args.workers) }),
    ...(args["q-horizon-hours"] && { qHorizonSeconds: Number(args["q-horizon-hours"]) * 3600 }),
  });
  const text = skillRankingText(plan);
  if (wantsJsonOutput(args)) console.log(JSON.stringify(plan, null, 2));
  else if (text.message) console.error(text.message);
  else {
    const heading = wantsMarkdownOutput(args) ? "## " : "";
    console.log([text.intro, ...text.tables.flatMap(({ title, column, rows, empty }) => ["", `${heading}${title} (${column})`, "",
      ...(rows.length ? rows.map(({ skill, price, gain }) => `- ${skill}: ${gain} for ${price}`) : [empty])]), "", ...text.notes].join("\n"));
  }
  process.exit(plan.message ? 1 : 0);
}

if (args["plan-all-percent"]) {
  const plan = planAllPercent({ state: save && projectionStateFromSave(save), sketches, afterRedraw: args["after-redraw"] });
  if (wantsJsonOutput(args)) console.log(JSON.stringify(plan, null, 2));
  else if (plan.message) console.error(plan.message);
  else {
    const markdown = wantsMarkdownOutput(args);
    console.log(`${markdown ? "## " : ""}ALL % — ${plan.afterRedraw ? "after redraw (estimate)" : "current wallet"}\n`);
    console.log(`Budget ${plan.budgetQ} Q. ${plan.bought}/${plan.targetLevels} cheapest-first levels (${plan.status}).\n`);
    for (const [i, step] of plan.steps.entries()) {
      console.log(`${i + 1}. ALL ${step.percent}% (+${step.added} ${step.added === 1 ? "level" : "levels"}, ${step.remainingQ} Q left)`);
    }
    if (plan.status === "empty") console.log("No affordable skill levels.");
    if (plan.status === "limited") console.log("Search limit reached. A better sequence may exist.");
    if (plan.manual.length) console.log("\nFinish manually\n");
    for (const item of plan.manual) console.log(`- ${item.name} +${item.levels} (to level ${item.afterLevel})`);
  }
  process.exitCode = plan.message ? 1 : 0;
  process.exit();
}

if (args["list-targets"]) {
  const rarity = args.rarity;
  const targets = Object.values(sketches).filter((sketch) => !rarity || sketch.rarity === rarity);
  if (wantsJsonOutput(args)) {
    console.log(JSON.stringify(targets.map(({ id, rarity, name }) => ({ id, rarity, name })), null, 2));
  } else if (wantsMarkdownOutput(args)) {
    console.log(renderTargetsMarkdown(targets));
  } else {
    for (const sketch of targets) {
      console.log(`${sketch.id.padEnd(32)} ${sketch.rarity.padEnd(12)} ${sketch.name}`);
    }
  }
  process.exit(0);
}

if (args["patch-sanity"]) {
  const patchSanity = checkPatchSanity({
    sketches,
    dataMetadata,
    version: args["game-version"] ?? null,
  });
  if (wantsJsonOutput(args)) console.log(JSON.stringify({ patchSanity }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderPatchSanityMarkdown(patchSanity));
  else printPatchSanity(patchSanity);
  process.exit(patchSanity.ok ? 0 : 2);
}

const targetId = resolveTargetId(args.target, sketches);
const analysis = analyzeSave({ save, sketches, targetId, dataMetadata });

if (args["inspect-save"]) {
  if (wantsJsonOutput(args)) console.log(JSON.stringify(analysis, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderSaveInspectionMarkdown(analysis));
  else printSaveInspection(analysis);
  process.exit(0);
}

const requestedStatsSource = args.stats ?? "auto";
if (!["auto", "playerStats", "battleStats", "runStats"].includes(requestedStatsSource)) {
  console.error("--stats must be auto, playerStats, battleStats, or runStats.");
  process.exit(1);
}
const statSource = requestedStatsSource === "auto"
  ? analysis.stats.recommendedSource
  : requestedStatsSource;
let player = requestedStatsSource === "auto"
  ? analysis.stats.sources[statSource] ?? {}
  : getStatsBySource(save.state, statSource);

const trialsSetting = parseTrialsSetting(args.trials);
const trials = fixedTrialsFromSetting(trialsSetting);
const maxSeconds = Number(args["max-seconds"] ?? 300);
if (args["max-seconds"] === true || !Number.isFinite(maxSeconds) || maxSeconds <= 0) {
  console.error("--max-seconds must be a positive, finite number.");
  process.exit(1);
}
if (args.trials !== undefined && String(args.trials).toLowerCase() !== "auto" &&
    !isPositiveIntegerArgument(args.trials)) {
  console.error("--trials must be auto or a positive integer.");
  process.exit(1);
}
const seed = args.seed ?? `${targetId ?? "calibration"}:${Date.now()}`;
const combatAssumptions = combatAssumptionsFromSave(save);

const skillStrategy = String(args["skill-buy-mode"] ?? "cheapest").toLowerCase();

if (args["generate-preset"]) {
  if (!isFullSteamSave(save)) {
    console.error("--generate-preset needs a full Steam save.");
    process.exit(1);
  }
  const goal = String(args["preset-goal"] ?? (args.target ? "target" : "most_q")).toLowerCase();
  const generated = generateAutoPreset({
    sketches,
    state: projectionStateFromSave(save),
    baseStats: player,
    goal,
    targetId: goal === "target" ? targetId : null,
    seed: args.seed ?? "preset-gen",
    trials: trialsSetting.mode === "fixed" ? Math.min(trials, 64) : 12,
    maxSeconds: Math.min(maxSeconds, 120),
    skillStrategy,
  });
  if (args.out) {
    writeJsonFileAtomic(args.out, generated.preset, { indent: 2, trailingNewline: true });
    if (!wantsJsonOutput(args)) console.error(`Wrote preset to ${args.out}`);
  }
  if (wantsJsonOutput(args)) console.log(JSON.stringify(generated, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderGeneratedPresetMarkdown(generated));
  else console.log(JSON.stringify(generated.preset, null, 2));
  process.exit(generated.status === "ok" ? 0 : 2);
}

if (args["redraw-timing"]) {
  if (!isFullSteamSave(save)) {
    console.error("--redraw-timing needs a full Steam save.");
    process.exit(1);
  }
  const projection = projectionStateFromSave(save);
  const timing = planRedrawTiming(projection, { sketches });
  const closed = args["closed-hours"] ? planClosedGame(projection, { hours: Number(args["closed-hours"]) }) : null;
  const brushPlan = args["brush-minutes"] ? planBrushes(projection, { minutes: Number(args["brush-minutes"]) }) : null;
  const softcapPlan = args["brush-softcaps"] ? planBrushesToSoftcap(projection, { softcaps: Number(args["brush-softcaps"]) }) : null;
  if (wantsJsonOutput(args)) console.log(JSON.stringify({ ...timing, ...(closed && { closed }), ...(brushPlan && { brushPlan }), ...(softcapPlan && { softcapPlan }) }, null, 2));
  else {
    const [headline, ...details] = [...timingSummary(timing), ...(closed ? closedGameSummary(closed) : []), ...(brushPlan ? brushPlanSummary(brushPlan) : []), ...(softcapPlan ? softcapPlanSummary(softcapPlan) : [])];
    console.log(wantsMarkdownOutput(args) ? ["# Redraw timing", "", headline, "", ...details.map(line => `- ${line}`)].join("\n") : [headline, ...details].join("\n"));
  }
  process.exit(timing.status === "unsupported" ? 2 : 0);
}

if (args["optimize-preset"]) {
  if (!isFullSteamSave(save)) {
    console.error("--optimize-preset needs a full Steam save.");
    process.exit(1);
  }
  const files = args["preset-files"] ? readPresetFiles(args["preset-files"], sketches) : [];
  const settings = args["redraw-candidates"] ? parseCandidateSettings(args["redraw-candidates"]) : [];
  if (files.length > 1 || settings.length > 1) {
    console.error("--optimize-preset starts from one preset file and at most one --redraw-candidates setting.");
    process.exit(1);
  }
  const optimized = await optimizePresetParallel({
    sketches, state: projectionStateFromSave(save), baseStats: player, preset: files[0]?.loadout ?? null, minimums: settings[0]?.minimums ?? null,
    budgetSeconds: Number(args["optimize-minutes"] ?? 5) * 60, qHorizonSeconds: Number(args["q-horizon-hours"] ?? 24) * 3600,
    trials: trialsSetting.mode === "fixed" ? trials : 12, maxSeconds, seed: args.seed ?? "preset-optimizer",
    workers: args.workers !== undefined ? Number(args.workers) : undefined, skillStrategy,
    onProgress: wantsJsonOutput(args) || wantsMarkdownOutput(args) ? null : progress => console.error(`  ${optimizerProgress(progress)}`),
  });
  if (args.out && optimized.preset) writeJsonFileAtomic(args.out, optimized.preset, { indent: 2, trailingNewline: true });
  if (wantsJsonOutput(args)) console.log(JSON.stringify(optimized, null, 2));
  else {
    const summary = optimizerSummary(optimized);
    console.log(wantsMarkdownOutput(args) ? ["# Preset search", "", summary[0], "", ...summary.slice(1).map(line => `- ${line}`)].join("\n") : summary.join("\n"));
    if (args.out && optimized.preset && !wantsMarkdownOutput(args)) console.log(`Wrote preset to ${args.out}`);
  }
  process.exit(["improved", "unconfirmed", "unchanged"].includes(optimized.status) ? 0 : 2);
}

if (args["plan-q-presets"]) {
  if (!isFullSteamSave(save)) {
    console.error("--plan-q-presets needs a full Steam save.");
    process.exit(1);
  }
  const qHorizonHours = args["q-horizon-hours"] === undefined ? 24 : Number(args["q-horizon-hours"]);
  if (args["q-horizon-hours"] === true || !Number.isFinite(qHorizonHours) || qHorizonHours <= 0) {
    console.error("--q-horizon-hours must be a positive, finite number.");
    process.exit(1);
  }
  const presets = args["preset-files"] ? readPresetFiles(args["preset-files"], sketches) : [{ name: "save", loadout: {} }];
  const redrawQPresets = await planRedrawQPresetsParallel({
    sketches, state: projectionStateFromSave(save), baseStats: player, presets,
    candidates: args["redraw-candidates"] ? parseCandidateSettings(args["redraw-candidates"]) : null,
    boards: Number(args.boards ?? 12), trials: trialsSetting.mode === "fixed" ? trials : 24, maxSeconds,
    qHorizonSeconds: qHorizonHours * 3600, seed: args.seed ?? "redraw-q-presets",
    workers: args.workers !== undefined ? Number(args.workers) : undefined,
    skillStrategy,
    onProgress: wantsJsonOutput(args) || wantsMarkdownOutput(args) ? null : row => console.error(`  farmed ${row.preset} ${row.minimums}`),
  });
  if (wantsJsonOutput(args)) console.log(JSON.stringify({ redrawQPresets }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderQPresetsMarkdown(redrawQPresets));
  else printRedrawQPresets(redrawQPresets);
  process.exit(redrawQPresets.status === "ranked" ? 0 : 2);
}

if (args.calibrate || args["import-combat-logs"]) {
  const imported = args["combat-log"] ? parseCombatLogImport(fs.readFileSync(args["combat-log"], "utf8")) : null;
  const calibration = createCalibrationReport({
    save,
    sketches,
    targetId,
    player,
    externalLogs: imported?.logs ?? [], externalLogDiagnostics: imported?.diagnostics,
    trials,
    maxSeconds,
    seed,
    dataMetadata,
  });
  if (wantsJsonOutput(args)) console.log(JSON.stringify({ statSource, calibration }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderCalibrationMarkdown({ statSource, calibration }));
  else printCalibrationReport({ statSource, calibration });
  process.exit(calibration.patchSanity.ok ? 0 : 2);
}

if (args["current-run"] || args.remaining || args.recommend && !args["build-advice"]) {
  if (args.target !== undefined && !Object.hasOwn(sketches, targetId)) {
    console.error(`Unknown target sketch: ${targetId ?? "(missing)"}. Use --list-targets to see ids.`);
    process.exit(1);
  }
  const currentRun = createCurrentRunReport({
    sketches,
    state: save.state,
    baseStats: player,
    trialsSetting,
    maxSeconds,
    seed,
    includeHidden: Boolean(args["include-hidden"]),
    assumptions: combatAssumptions,
  });
  const recommendation = createRunRecommendation({ currentRun, targetId, rewardContext: { state: save.state, baseStats: player, sketches },
    targetFarmOptions: args.remaining && !wantsJsonOutput(args) ? null : {
      currentTargetResult: currentRun.targets.find(row => row.id === targetId),
      trials: trialsSetting.trials ?? trialsSetting.initialTrials, maxSeconds,
      seed: `${seed}:${targetId}`, boardSeed: seed, assumptions: combatAssumptions } });

  if (wantsJsonOutput(args)) {
    console.log(JSON.stringify({
      statSource,
      requestedStatsSource,
      statsReason: analysis.stats.reason,
      saveWarnings: analysis.warnings,
      targetId,
      currentRun,
      recommendation,
    }, null, 2));
  } else if (wantsMarkdownOutput(args)) {
    console.log(renderCurrentRunMarkdown({ currentRun, recommendation, statSource, targetId }));
  } else if (args.remaining) {
    printRemainingTargets({ currentRun, statSource, warnings: analysis.warnings });
  } else if (args.recommend) {
    printRunRecommendation({ currentRun, recommendation, statSource, targetId, warnings: analysis.warnings });
  } else {
    printCurrentRunReport({ currentRun, recommendation, statSource, targetId, warnings: analysis.warnings });
  }
  process.exit(0);
}

const target = Object.hasOwn(sketches, targetId) && sketchForEncounter(sketches[targetId], combatAssumptions);
const findNewSketches = Boolean(args["find-new-sketches"] || args["search-new"]);
if (!target && (!findNewSketches || args.target != null)) {
  console.error(`Unknown target sketch: ${targetId}`);
  console.error("Use --list-targets --rarity masterpiece to see ids.");
  process.exit(1);
}

if (args["plan-redraw"] || findNewSketches) {
  const threshold = args["farm-keep-threshold"];
  const farmKeepThreshold = threshold === undefined ? undefined : Number(threshold);
  if (threshold !== undefined && (threshold === true || !Number.isFinite(farmKeepThreshold) || farmKeepThreshold < 0)) {
    console.error("--farm-keep-threshold must be a finite, non-negative score.");
    process.exit(1);
  }
  const redrawPlan = createRedrawPlan({
    farmKeepThreshold,
    sketches,
    save,
    targetId,
    args,
    trials,
    seed,
  });

  if (wantsJsonOutput(args)) console.log(JSON.stringify({ target: target ? targetSummary(target) : null, redrawPlan }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderRedrawPlanMarkdown({ target, redrawPlan }));
  else printRedrawPlan({ target, redrawPlan });
  process.exit(0);
}

if (args.explain) {
  const explanation = explainTarget({ target, player, maxSeconds });
  if (wantsJsonOutput(args)) console.log(JSON.stringify({ target: targetSummary(target), statSource, explanation }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderExplainMarkdown({ target, statSource, explanation }));
  else printTargetExplanation({ target, statSource, explanation });
  process.exit(0);
}

if (args["build-advice"]) {
  const advice = analyzeBuildAdvice({
    sketches,
    assumptions: combatAssumptions,
    state: save.state,
    targetId,
    baseStats: player,
  });

  if (wantsJsonOutput(args)) console.log(JSON.stringify({ target: targetSummary(target), statSource, advice }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderBuildAdviceMarkdown({ target, statSource, advice }));
  else printBuildAdvice({ target, statSource, advice });
  process.exit(0);
}

const goalArgument = args["target-win-rate"];
const targetWinRate = goalArgument == null ? null : Number(goalArgument);
if (targetWinRate !== null && (args["strategy-plan"] || args.strategy || args["redraw-farm"])
    && !(targetWinRate > 0 && targetWinRate < 1)) {
  console.error("--target-win-rate must be a probability greater than 0 and less than 1.");
  process.exit(1);
}

if (args["strategy-plan"] || args.strategy) {
  for (const [option, maximum] of [["farm-seconds", 86400], ["softcap-seconds", Infinity], ["max-softcap-wait", Infinity], ["risk-tolerance", 1]]) {
    const value = args[option];
    if (value !== undefined && (value === true || !String(value).trim() || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > maximum)) {
      console.error(`Invalid --${option}. Choose a non-negative number${Number.isFinite(maximum) ? ` up to ${maximum}` : ""}.`);
      process.exit(1);
    }
  }
  const strategyTrialsArgument = args["strategy-trials"];
  if (strategyTrialsArgument !== undefined && !isPositiveIntegerArgument(strategyTrialsArgument)) {
    console.error("--strategy-trials must be a positive integer.");
    process.exit(1);
  }
  const strategyTrials = Number(strategyTrialsArgument ?? Math.min(trials, 1000));
  const strategyTrialsSetting = parseTrialsSetting(strategyTrials);
  let strategyInputs;
  try {
    strategyInputs = validateStrategyInputs({ goalQuintessence: args["goal-q"] ?? args["goal-quintessence"],
      goalCurrencies: args["goal-currency"], strategyProfile: args["strategy-profile"] ?? args.profile,
      strategyMode: args["strategy-mode"] ?? args.mode, compareProfiles: args["compare-profiles"], targetWinRate,
      softcapSeconds: args["softcap-seconds"] });
  } catch (error) { console.error(error.message); process.exit(1); }
  const strategyCurrentRun = createCurrentRunReport({
    sketches,
    state: save.state,
    baseStats: player,
    trialsSetting: strategyTrialsSetting,
    maxSeconds,
    seed: `${seed}:strategy-current-run`,
    includeHidden: Boolean(args["include-hidden"]),
    assumptions: combatAssumptions,
  });
  const strategyTargetSimulation = runCombatSimulation({
    player,
    enemy: enemyFromSketch(target),
    trialsSetting: strategyTrialsSetting,
    maxSeconds,
    seed: `${seed}:strategy-target`,
    assumptions: combatAssumptions,
  });
  const strategicPlan = createStrategyPlan({
    sketches,
    state: projectionStateFromSave(save),
    assumptions: combatAssumptions,
    targetId,
    baseStats: player,
    targetSimulation: strategyTargetSimulation,
    currentRun: strategyCurrentRun,
    ...strategyInputs,
    maxSoftcapWaitSeconds: Number(args["max-softcap-wait"] ?? 1800),
    farmSeconds: Number(args["farm-seconds"] ?? 3600),
    boosterCandidates: args["booster-candidates"] ? parseRouteSpecs(args["booster-candidates"]) : [],
    masterpieceTargetIds: parseIdList(args["masterpiece-targets"]),
    riskTolerance: args["risk-tolerance"] === undefined ? undefined : Number(args["risk-tolerance"]),
    trials: strategyTrials,
    maxSeconds,
    seed,
  });

  if (wantsJsonOutput(args)) console.log(JSON.stringify({ target: targetSummary(target), statSource, strategicPlan }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderStrategyPlanMarkdown({ target, statSource, strategicPlan }));
  else printStrategyPlan({ target, statSource, strategicPlan });
  process.exit(0);
}

if (args["redraw-farm"]) {
  const goal = targetWinRate ?? 0.5;
  const redrawFarmPlan = planRedrawFarm({ sketches, state: projectionStateFromSave(save), baseStats: player, targetId,
    targetWinRate: goal, trials, maxSeconds, seed, skillStrategy });
  if (wantsJsonOutput(args)) console.log(JSON.stringify({ redrawFarmPlan }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(renderRedrawFarmMarkdown({ target, goal, redrawFarmPlan }));
  else {
    console.log(`${target.name} · redraw farm · ${(goal * 100).toFixed(1)}% win goal`);
    if (redrawFarmPlan.unconditionalPlanOdds) console.log(`  Board with a route for every sampled payout: ${(100 * redrawFarmPlan.unconditionalPlanOdds.rate).toFixed(3)}% per redraw.`);
    for (const plan of redrawFarmPlan.plans) {
      const { hits, draws, rate } = plan.boardOdds;
      console.log(`  ${plan.required.map((s) => s.name).join(" + ")} | ${(100 * rate).toFixed(3)}% per redraw (${hits}/${draws})`);
      for (const purchase of plan.purchases ?? []) console.log("    " + (purchase.afterFight ? "After fight " + purchase.afterFight : "Before the first fight") + ": " +
        purchase.upgrades.map(upgrade => upgrade.id + " (" + upgrade.spent + " " + upgrade.currency + ")").join(", "));
      const certain = plan.required.filter((s) => s.alwaysDrawn);
      if (plan.payoutRequirements?.length) console.log("    Required payouts on wins: " + plan.payoutRequirements.map(r =>
        r.id + " (fight " + r.fight + "): " + r.credits + " credits").join(", ") + " (" + (plan.payoutChance * 100).toFixed(1) + "% conditional on these wins).");
      if (certain.length) console.log("    Always drawn with these settings: " + certain.map((s) => s.name).join(", "));
      console.log("    " + [...plan.stages.map((s) => `${s.name} × ${s.wins}`), `Fight ${target.name}`].join(" → "));
      console.log(`    Target win chance after these wins: ${(100 * plan.targetWinRate).toFixed(1)}%`);
    }
    if (redrawFarmPlan.status === "insufficient_confirmation_trials") {
      console.log(`  Even ${redrawFarmPlan.targetTrials} wins in ${redrawFarmPlan.targetTrials} trials cannot confirm this goal at 95% confidence. Choose a lower win goal.`);
    } else if (!redrawFarmPlan.plans.length) console.log("  " + redrawFarmPlan.status.replaceAll("_", " "));
    if (redrawFarmPlan.searchLimits) console.log("  Search budget: " + JSON.stringify(redrawFarmPlan.searchLimits));
    if (redrawFarmPlan.limited) console.log("  Search limited. Other routes may work.");
  }
  process.exit(0);
}

if (args["compare-routes"] || args.compare) {
  const compareSpec = args["compare-routes"] ?? args.compare;
  if (compareSpec === true) {
    console.error("Missing compare spec. Example: --compare \"empty:~farm:vinchy,mariline\"");
    process.exit(1);
  }
  const comparison = compareRoutes({
    sketches,
    state: save.state,
    assumptions: combatAssumptions,
    baseStats: player,
    targetId,
    routes: parseRouteSpecs(compareSpec),
    trials,
    maxSeconds,
    seed,
    ...routeOptionsFromArgs(args),
  });

  if (wantsJsonOutput(args)) console.log(JSON.stringify({ target: targetSummary(target), statSource, comparison }, null, 2));
  else if (wantsMarkdownOutput(args)) console.log(comparisonMarkdown(target, comparison));
  else printRouteComparison({ target, statSource, comparison });
  process.exit(0);
}

if (args.route) {
  if (args.route === true) { console.error("--route requires sketch IDs."); process.exit(1); }
  const routeResult = simulateRoute({
    sketches,
    state: save.state,
    assumptions: combatAssumptions,
    baseStats: player,
    targetId,
    routeIds: parseIdList(args.route),
    trials,
    maxSeconds,
    seed,
    ...routeOptionsFromArgs(args),
  });
  const routeTarget = sketchWithEnemyStats(target, routeResult.target.stats);
  const routeReport = routeResult.target?.simulation
    ? createCombatReport({
      target: routeTarget,
      player: routeResult.finalStats,
      simulation: routeResult.target.simulation,
      maxSeconds,
      label: `Route: ${routeResult.routeIds.join(", ") || "empty"}${routeForecastLabel(routeResult)}`,
    })
    : null;

  if (wantsMarkdownOutput(args) && routeReport) {
    if (routeResult.target.payoutForecast) console.log(routePayoutSummary(routeResult.target.payoutForecast) + "\n\nMinimum-payout branch details\n");
    console.log(exportMarkdownReport(routeReport, reportSettings(routeResult.routeIds)));
  } else if (wantsJsonOutput(args)) {
    console.log(JSON.stringify({
      target: targetSummary(routeTarget),
      statSource,
      requestedStatsSource,
      statsReason: analysis.stats.reason,
      saveWarnings: analysis.warnings,
      seed,
      route: routeResult,
      report: routeReport,
    }, null, 2));
  } else {
    printRouteResult({
      target,
      routeResult,
      statSource,
      requestedStatsSource,
      statsReason: analysis.stats.reason,
      warnings: analysis.warnings,
      seed,
      maxSeconds,
    });
  }
  process.exit(0);
}

const requestedIds = parseIdList(args.apply);
let appliedIds = [];
if (requestedIds.length > 0) {
  const projection = projectSketchRewards({
    state: save.state,
    baseStats: player,
    sketches,
    defeatedIds: requestedIds,
    boostedIds: new Set(parseIdList(args.boosted)),
    rewardDecay: Number(args["reward-decay"] ?? save.state?.fundamentals?.rewardDecay ?? 1),
    rewardBoosterEffect: Number(args["booster-effect"] ?? save.state?.fundamentals?.rewardBoosterEffect ?? 50),
    existingVictories: save.state?.sketchVictories ?? {},
  });
  player = projection.stats;
  appliedIds = projection.appliedIds;
  const warnings = [
    ...projection.skippedVictories.map(({ id, reason }) => ({ code: reason, message: `Skipped pre-target reward for ${id}: ${reason}.` })),
    ...projection.tools.boostedSkipped.map(({ id, reason }) => ({ code: reason, message: `Skipped Reward Booster for ${id}: ${reason}.` })),
  ];
  if (getSketchFightEligibility(target, save.state).eligible && !getSketchFightEligibility(target, projection.state).eligible) {
    warnings.push({ code: "projected_target_unavailable", message: "The projected victories leave the target unavailable in this run." });
  }
  for (const warning of warnings) {
    analysis.warnings.push(warning);
    if (wantsMarkdownOutput(args) || !wantsJsonOutput(args) && (args["trace-fight"] || args["fight-fixture"])) {
      console.error(warning.message);
    }
  }
}
const enemy = enemyFromSketch(target);

const traceSecondsArgument = args["trace-seconds"];
const traceSeconds = Number(traceSecondsArgument ?? 60);
if ((args["trace-fight"] || args["fight-fixture"]) &&
    (traceSecondsArgument === true || !Number.isFinite(traceSeconds) || traceSeconds <= 0)) {
  console.error("--trace-seconds must be a positive, finite number.");
  process.exit(1);
}

if (args["fight-fixture"]) {
  const fixture = readJsonFile(args["fight-fixture"]);
  const fixtureWithAssumptions = fixture.assumptions
    ? fixture
    : { ...fixture, assumptions: combatAssumptions };
  const parity = compareFightParityFixture({
    fixture: fixtureWithAssumptions,
    player,
    enemy,
    targetId,
    maxSeconds,
    traceSeconds,
    includeRng: Boolean(args["trace-rng"]),
    seed,
  });
  if (wantsMarkdownOutput(args)) {
    console.log(renderFightParityMarkdown(parity));
  } else if (wantsJsonOutput(args)) {
    console.log(JSON.stringify({
      target: targetSummary(target),
      statSource,
      requestedStatsSource,
      statsReason: analysis.stats.reason,
      saveWarnings: analysis.warnings,
      appliedIds,
      parity,
    }, null, 2));
  } else {
    printFightParity(parity);
  }
  process.exit(parity.ok || !args["fail-on-parity-mismatch"] ? 0 : 2);
}

if (args["trace-fight"]) {
  const trace = createFightTrace({
    player,
    enemy,
    maxSeconds,
    traceSeconds,
    includeRng: Boolean(args["trace-rng"]),
    seed,
    assumptions: combatAssumptions,
  });
  if (wantsMarkdownOutput(args)) {
    console.log(exportTraceMarkdown(trace));
  } else if (wantsJsonOutput(args)) {
    console.log(JSON.stringify({
      target: targetSummary(target),
      statSource,
      requestedStatsSource,
      statsReason: analysis.stats.reason,
      saveWarnings: analysis.warnings,
      appliedIds,
      trace,
    }, null, 2));
  } else {
    printFightTrace(trace);
  }
  process.exit(0);
}

const result = runCombatSimulation({ player, enemy, trialsSetting, maxSeconds, seed, assumptions: combatAssumptions });
const report = createCombatReport({ target, player, simulation: result, maxSeconds });
const assumptionComparisons = createModelAssumptionComparisons({
  target,
  player,
  trials: Math.min(trials, 1000),
  maxSeconds,
  seed: `${seed}:assumptions`,
  assumptions: combatAssumptions,
});
const diagnostics = createDiagnosticReport({
  assumptions: combatAssumptions,
  target,
  player,
  simulation: result,
  report,
  dataMetadata,
  compatibilityWarnings: analysis.warnings,
  observedOutcome: args["observed-outcome"],
  assumptionComparisons,
});

if (wantsMarkdownOutput(args)) {
  console.log(exportMarkdownReport(report, reportSettings(appliedIds)));
} else if (wantsJsonOutput(args)) {
  console.log(JSON.stringify({
    target: targetSummary(target),
    statSource,
    requestedStatsSource,
    statsReason: analysis.stats.reason,
    saveWarnings: analysis.warnings,
    seed,
    appliedIds,
    diagnostics,
    assumptionComparisons,
    report,
    ...result,
  }, null, 2));
} else {
  printResult({
    target,
    result,
    statSource,
    requestedStatsSource,
    statsReason: analysis.stats.reason,
    warnings: analysis.warnings,
    seed,
    maxSeconds,
    appliedIds,
    report,
    diagnostics,
  });
}

function reportSettings(ids) {
  return { seed, maxSeconds, statSource, edition: save.meta?.profile ?? dataMetadata?.platform ?? "legacy web",
    gameVersion: dataMetadata?.gameVersion, buildId: dataMetadata?.buildId, modelVersion: ANALYSIS_MODEL_VERSION,
    appliedIds: ids, options: args, warnings: analysis.warnings };
}

function presetEntry(item) {
  const separator = item.indexOf("=");
  const file = separator > 0 ? item.slice(separator + 1) : item;
  return { file, name: separator > 0 ? item.slice(0, separator) : path.basename(file, path.extname(file)) };
}

// Files are separated by ~, which Windows short paths such as C:\Users\RUNNER~1 also contain,
// so a ~ stays inside an entry until the entry names an existing file.
function splitPresetList(value) {
  const items = [];
  let current = null;
  for (const part of String(value).split("~")) {
    current = current == null ? part : `${current}~${part}`;
    if (fs.existsSync(presetEntry(current.trim()).file)) {
      items.push(current.trim());
      current = null;
    }
  }
  if (current?.trim()) items.push(current.trim());
  return items.filter(Boolean);
}

function readPresetFiles(value, sketches = null) {
  return splitPresetList(value).map(item => {
    const { file, name } = presetEntry(item);
    try {
      const loadout = JSON.parse(fs.readFileSync(file, "utf8"));
      const { warnings } = validatePresetLoadout(loadout, sketches, name);
      for (const warning of warnings) console.error(`Warning: ${warning}`);
      return { name, loadout };
    } catch (error) {
      console.error(`Cannot read preset ${file}: ${error.message}`);
      process.exit(1);
    }
  });
}

function formatCompactAmount(value) {
  const match = String(value ?? "").match(/^(\d+(?:\.\d+)?)e([+-]?\d+)$/i);
  if (!match) return String(value ?? "0");
  return `${Number(match[1]).toFixed(2)}e${Number(match[2])}`;
}

function formatQVersusBest(row, best) {
  if (row === best) return "best";
  if (row.qBasis === "synthesis" && row.qRatioToBest != null && row.qRatioToBest < 0.5) {
    if (row.qRatioToBest === 0) return "0x Q";
    if (row.qRatioToBest >= 0.01 || row.qLog10 == null || best.qLog10 == null) return `${row.qRatioToBest.toFixed(2)}x Q`;
    return `10^${(row.qLog10 - best.qLog10).toFixed(2)}x Q`;
  }
  return `${(100 * row.qVersusBest).toFixed(1)}% Q`;
}

function printRedrawQPresets(plan) {
  const threshold = (100 * plan.minimumChanceThreshold).toFixed(2);
  const horizonHours = (plan.qHorizonSeconds ?? 86_400) / 3600;
  const horizonLabel = plan.qBasis === "synthesis" ? ` · ${Number.isInteger(horizonHours) ? horizonHours : horizonHours.toFixed(1)}h synthesis Q` : "";
  console.log(`Most Q redraw settings · ${plan.boardsPerSetting} boards each${horizonLabel} · Targeted Redraw needs ${threshold}%`);
  if (plan.skillPurchases?.applied) {
    const sp = plan.skillPurchases;
    console.log(`  Post-redraw Q purchases (${sp.strategy}): +${sp.totalLevels} levels across ${sp.skillsPurchased} skills (spent ${formatCompactAmount(sp.spentQuintessence)} Q)`);
  }
  if (plan.status !== "ranked") console.log("  No allowed setting could be farmed.");
  for (const row of plan.rows) {
    const label = `  ${row.preset.padEnd(18)} ${row.minimums.padEnd(12)} ${(100 * row.minimumChance).toFixed(2).padStart(6)}%`;
    if (!row.allowed) {
      console.log(`${label}  blocked${row.reasons.length ? " (" + row.reasons.join(", ") + ")" : ""}`);
      continue;
    }
    if (!(row.boards > 0)) {
      console.log(`${label}  no board met the minimums`);
      continue;
    }
    const byRarity = ["rough", "framed", "opus", "masterpiece"].filter(rarity => row.maxedByRarity[rarity] > 0)
      .map(rarity => `${rarity[0].toUpperCase()} ${row.maxedByRarity[rarity].toFixed(1)}`).join(" ");
    const spread = row.maxedStandardError == null ? "" : ` ±${row.maxedStandardError.toFixed(1)}`;
    const range = qRatioRange(row);
    const versus = formatQVersusBest(row, plan.best) + (range ? ` [95% range ${range}${row.tiedWithBest ? ", tied" : ""}]` : "");
    if (row.qBasis === "synthesis") {
      const softcap = row.softcapSeconds == null ? "no softcap" : `softcap ${(row.softcapSeconds / 3600).toFixed(1)}h`;
      const milestones = row.avgMilestones == null ? "" : ` M ${row.avgMilestones.toFixed(1)}`;
      console.log(`${label}  maxed ${row.maxed.toFixed(1)}${spread} of ${row.boardSize.toFixed(1)} (${byRarity})  Q ${formatCompactAmount(row.geometricMeanQ)} (${softcap}${milestones})  ${versus}`);
    } else {
      console.log(`${label}  maxed ${row.maxed.toFixed(1)}${spread} of ${row.boardSize.toFixed(1)} (${byRarity})  ${versus}`);
    }
  }
  if (plan.best) {
    console.log(`Best: ${plan.best.preset} with ${plan.best.minimums} (Rough/Framed/Opus/Masterpiece).`);
    const note = qLeaderNote(plan);
    if (note) console.log(note);
    if (plan.qBasis === "synthesis") {
      console.log(`Q forecasts full synthesis over ${Number.isInteger(horizonHours) ? horizonHours : horizonHours.toFixed(1)}h with Concept milestones, Temporal Skips and softcap (ranked by geometric mean Q).`);
    } else {
      console.log("Q compares the Pinnacle and rarity victory boost multipliers at the end of each farm.");
    }
  }
}

function printHelp() {
  console.log(`Rejected Draft Simulator

Usage:
  node src/cli.js --save <save.txt> --target <sketch_id> [options]
  node src/cli.js --list-targets --rarity masterpiece
  node src/cli.js --save <save.txt> --inspect-save [--target <sketch_id>]

Options:
  --data <file>          Override the Steam JSON catalog or the legacy web JS data.
  --save latest          Read the active Steam slot, with a Downloads export as fallback.
  --downloads-dir <dir>  Search this folder for exports if no Steam slot exists.
  --trials <n|auto>      Monte Carlo trials. Default: auto. Auto runs until CI is stable.
  --seed <text>          Deterministic seed.
  --max-seconds <n>      Fight timeout in seconds. Default: 300.
  --stats <source>       Stats source: auto, playerStats, battleStats or runStats. Default: auto.
  --inspect-save         Print save/run analysis without simulating a target.
  --current-run          Simulate all unbeaten visible sketches in the active run.
  --remaining            Show unbeaten visible sketches and win chance for each.
  --include-hidden       Include hidden sketches in --current-run and --remaining.
  --apply <ids>          Comma-separated sketch ids to apply as pre-target victories.
  --boosted <ids>        Comma-separated ids from --apply that should receive Reward Booster.
  --reward-decay <n>     Override save reward decay for --apply.
  --booster-effect <n>   Booster bonus percent for --apply. Default from save or 50.
  --route <ids>          Simulate defeating these sketch ids before the target.
  --compare-routes <x>   Compare route specs separated by ~ or |, for example "farm:a,b~rush:c".
  --compare <x>          Alias for --compare-routes.
  --erase <ids>          Apply Precise Eraser to these ids, usually the target.
  --swap <from:to,...>   Apply Sketch Swapper/Pivot replacements during --route.
  --meditate <id>        Simulate meditation on a sketch before the route.
  --meditation-stats <s> Comma-separated meditation stats to force when eligible.
  --meditation-zone <z>  Meditation zone: normal, teal or gold.
  --buy-secret-stash     Simulate buying Secret Stash if affordable.
  --buy-upgrades         Buy affordable upgrades during route simulation.
  --buy-upgrade-ids <u>  Comma-separated upgrade ids to buy greedily.
  --route-seconds <n>    Add passive generator income for this many seconds.
  --explain              Explain target mechanics and important stat thresholds.
  --observed-outcome <x> Compare simulation with practice: win, loss or timeout.
  --trace-fight          Export one deterministic fight timeline for debugging.
  --trace-seconds <n>    Positive trace window in seconds. Default: 60.
  --trace-rng            Include ordered RNG calls in --trace-fight output.
  --fight-fixture <file> Compare one observed fight JSON fixture against a deterministic simulator trace.
  --fail-on-parity-mismatch Exit 2 when --fight-fixture finds deviations.
  --build-advice         Recommend target build priorities, tools and active-run actions.
  --recommend            Print one concrete run decision: fight, finish first, hide or redraw.
  --strategy-plan        Print strategic farm/softcap/EV/booster/roll advice for a target.
  --strategy-trials <n>  Positive trial count for strategy forecasts. Defaults to --trials, capped at 1000.
  --add-observation <f>  Import JSON, JSONL or CSV into the local observation library. Optional --snapshot-id and --library-dir.
  --observation-report   Show observation profiles and snapshot history.
  --risk-tolerance <n>   Profile ranking from cautious (0) to point estimate (1).
  --strategy-profile <p> Profile: farm-q, farm-photon, farm-gold-leaf, farm-acrylic, 3-masterpiece, 4-masterpiece, transcendent-paragon.
  --strategy-mode <m>    Mode: safe-farm, greedy-farm, boss-approach or redraw-fishing.
  --compare-profiles <x> Comma-separated strategy profiles to compare side by side.
  --goal-q <n>           Quintessence goal for --strategy-plan.
  --goal-currency <x>    Currency goals, for example "Photon=1e230,Gold Leaf=1e20".
  --softcap-seconds <n>  Seconds until the next softcap for wait-vs-redraw advice.
  --farm-seconds <n>     Time window for expected-value farm estimates. Default: 3600.
  --booster-candidates <x> Booster sets separated by ~, for example "old:franklyn,vinchy~new:new_tone,mariline".
  --calibrate            Import combat logs from save and compare real fights to simulation.
  --import-combat-logs   Alias for --calibrate.
  --combat-log <file>    Optional JSON, JSONL or base64 combat log file to include in calibration.
  --patch-sanity         Check versioned Duct/Rose/Mobius snapshots for the current data.
  --game-version <v>     Version to check with --patch-sanity. Default from data metadata.
  --plan-redraw          Estimate Targeted Redraw odds and keep/redraw decision.
  --redraw-farm          Find boards and ordered farm wins for the selected target.
  --artist               Show your odds against this universe's Artist and what is missing.
  --rank-skills          Rank the next level of every buyable skill by Q per run and distance to the Artist.
                         Uses --boards (at least 2), --q-horizon-hours and --workers.
  --plan-all-percent     Plan Skill Tree ALL % clicks for the Steam wallet, targeting cheapest-first levels.
  --after-redraw         Include the estimated redraw payout in --plan-all-percent.
  --plan-q-presets       Compare Targeted Redraw minimums and loadout presets for the most Q. No target needed.
                         Uses --redraw-candidates, or every highest setting Targeted Redraw allows.
  --preset-files <x>     Loadout preset JSON files separated by ~, optionally name=file. Default: the save's loadout.
  --boards <n>           Boards farmed per setting for --plan-q-presets. Default: 12.
  --q-horizon-hours <n>  Synthesis Q horizon in hours for --plan-q-presets. Default: 24.
  --workers <n>          Worker threads for --plan-q-presets (1-32).
  --skill-buy-mode <m>   Post-redraw Q skill purchases: cheapest (default), buy-all-max, buy-all-percent, or none.
  --redraw-timing        Show when this run reaches its best Quintessence per hour.
  --closed-hours <n>     With --redraw-timing, forecast Q after the game has been closed for n hours.
  --brush-minutes <n>    With --redraw-timing, plan Brush swaps for a redraw n minutes from now.
  --brush-softcaps <n>   With --redraw-timing, plan Brush swaps that pass n more softcaps soonest.
  --optimize-preset      Search single loadout changes for more Q, starting from the save or one --preset-files entry.
                         Writes the result with --out. --redraw-candidates fixes the starting minimums.
  --optimize-minutes <n> Search time for --optimize-preset. Default: 5.
  --generate-preset      Generate a game-ready Auto-*.json preset for the save.
  --preset-goal <g>      Goal for --generate-preset: most_q or target.
  --out <file>           Write generated preset JSON to a file.
  --target-win-rate <p>  Target win probability after farming (e.g. 0.5).
  --find-new-sketches    Estimate Find New Sketches mode instead of Targeted Redraw.
  --redraw-minimums <x>  Rarity minimums, for example 38/15/7/1 or rough=38,opus=7.
  --redraw-candidates <x> Candidate settings separated by ~, for example target:38/15/7/1~farm:39/18/10/0.
  --redraw-total <n>     Override the draw with a fixed-size board. Steam boards normally vary in size.
  --farm-keep-threshold <n>  Keep a run meeting the rarity minimums when its farm score reaches n (default 2, 0 disables).
  --search-new           Alias for --find-new-sketches.
  --include-star-masterpieces Include (*) Masterpieces with a very low weight.
  --star-weight <n>      Weight multiplier for (*) Masterpieces. Default: 0.001.
  --paragon-weight <n>   Weight multiplier for Paragon sketches. Default: 0.25.
  --guaranteed <ids>     Comma-separated sketch ids forced into the redraw estimate.
  --unscrambled <ids>    Comma-separated ids forced by Unscrambled Guarantee.
  --json                 Print machine-readable JSON.
  --markdown             Print a Markdown combat report.
  --export <format>      Export report format: text, json or markdown.
`);
}

function printResult({
  target,
  result,
  statSource,
  requestedStatsSource,
  statsReason,
  warnings,
  seed,
  maxSeconds,
  appliedIds,
  report,
  diagnostics,
}) {
  printWarnings(warnings);
  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Stats source: ${statSource}${requestedStatsSource === "auto" ? " (auto)" : ""}`);
  if (statsReason) console.log(`Stats reason: ${statsReason}`);
  if (appliedIds.length > 0) console.log(`Applied pre-target rewards: ${appliedIds.join(", ")}`);
  console.log(`Trials: ${result.trials}`);
  if (result.autoTrials?.mode === "auto") {
    console.log(`Auto trials: ${result.autoTrials.stable ? "stable" : "maxed"} at +/- ${(result.autoTrials.targetHalfWidth * 100).toFixed(2)}% target CI`);
  }
  console.log(`Seed: ${seed}`);
  console.log(`Max fight time: ${maxSeconds}s`);
  console.log("");
  console.log(`Win rate: ${(result.winRate * 100).toFixed(2)}% (95% CI ${formatConfidenceInterval(result.winRateCi95)})`);
  if (diagnostics?.confidence) {
    console.log(`Confidence: ${diagnostics.confidence.label} (${diagnostics.confidence.reasons.join(", ") || "stable"})`);
  }
  console.log(`Wins / losses / timeouts: ${result.wins} / ${result.losses} / ${result.timeouts}`);
  console.log(`Average fight: ${formatSeconds(result.avgSeconds, result.avgCensored)}`);
  console.log(`Median fight: ${formatSeconds(result.medianSeconds, result.medianCensored)}`);
  console.log(`p10 / p90 fight: ${formatSeconds(result.p10Seconds, result.p10Censored)} / ${formatSeconds(result.p90Seconds, result.p90Censored)}`);
  console.log(`Timeout rate: ${((result.timeoutRate ?? 0) * 100).toFixed(2)}%`);
  console.log("");
  printReportBreakdown("Victory breakdown", report?.breakdowns?.victories);
  printReportBreakdown("Failure breakdown", report?.breakdowns?.failures);
  console.log("");
  printThresholds(report?.thresholds);
  if (diagnostics) {
    console.log("");
    printDiagnostics(diagnostics);
  }
  if (Object.keys(result.deathCauses ?? {}).length > 0) {
    console.log("");
    console.log("Death causes:");
    for (const [cause, count] of Object.entries(result.deathCauses).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${cause.padEnd(20)} ${count}`);
    }
  }
  if (Object.keys(result.timeoutDiagnoses ?? {}).length > 0) {
    console.log("");
    console.log("Timeout diagnoses:");
    for (const [diagnosis, count] of Object.entries(result.timeoutDiagnoses).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${diagnosis.padEnd(20)} ${count}`);
    }
  }
  console.log("");
  console.log(`Analysis model ${ANALYSIS_MODEL_VERSION}. Forecasts approximate the game\u0027s combat rules.`);
}

function printDiagnostics(diagnostics) {
  console.log("Diagnostics:");
  console.log(`  Estimate confidence: ${diagnostics.confidence.label}. ${diagnostics.modelBuild.label}.`);
  for (const item of (diagnostics.why ?? []).slice(0, 5)) {
    console.log(`  Why ${item.code}: ${item.detail}`);
  }
  for (const item of (diagnostics.sanityChecks ?? []).slice(0, 3)) {
    console.log(`  Sanity ${item.code}: ${item.status} - ${item.detail}`);
  }
  for (const item of (diagnostics.warnings ?? []).slice(0, 4)) {
    console.log(`  Warning ${item.code}: ${item.detail}`);
  }
  if (diagnostics.observation?.status && diagnostics.observation.status !== "none") {
    console.log(`  Practice: ${diagnostics.observation.status} - ${diagnostics.observation.detail}`);
  }
}

function printFightTrace(trace) {
  console.log(`Fight trace: ${trace.target.name} [${trace.target.id}]`);
  console.log(`Seed: ${trace.seed}`);
  console.log(`Outcome: ${trace.result.winner} (${trace.result.reason}) at ${formatNumber(trace.result.seconds)}s`);
  console.log("");
  for (const event of trace.events) {
    const action = event.action?.type ? `${event.attackerSide}->${event.defenderSide} ${event.action.type}` : event.event;
    console.log(`${String(event.time).padStart(7)}s ${action.padEnd(24)} P ${formatNumber(event.playerHp).padEnd(10)} E ${formatNumber(event.enemyHp).padEnd(10)} dmg P/E ${formatNumber(event.damage.player.total)}/${formatNumber(event.damage.enemy.total)}`);
  }
}

function printFightParity(parity) {
  console.log(`Fight parity fixture: ${parity.fixtureId}`);
  console.log(`Target: ${parity.targetName ?? parity.targetId ?? "unknown"} [${parity.targetId ?? "unknown"}]`);
  console.log(`Status: ${parityStatusLabel(parity)} (${parity.comparedFields} fields compared)`);
  console.log(`Seed: ${parity.seed}`);
  console.log("");
  console.log(`Observed:  ${parity.observed?.outcome ?? "unknown"} at ${formatNumber(parity.observed?.seconds)}s, P ${formatNumber(parity.observed?.playerHp)}, E ${formatNumber(parity.observed?.enemyHp)}`);
  console.log(`Simulated: ${parity.simulated?.outcome ?? "unknown"} at ${formatNumber(parity.simulated?.seconds)}s, P ${formatNumber(parity.simulated?.playerHp)}, E ${formatNumber(parity.simulated?.enemyHp)}`);
  if (parity.deviations.length > 0) {
    console.log("");
    console.log("Deviations:");
    for (const item of parity.deviations) console.log(`  ${item.code}: ${item.message}`);
  }
  console.log("");
  console.log(`Trace events: ${parity.trace?.events?.length ?? 0}`);
}

function printTargetExplanation({ target, statSource, explanation }) {
  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Stats source: ${statSource}`);
  console.log("");
  console.log("Important interactions:");
  if (explanation.interactions.length === 0) console.log("  none");
  for (const item of explanation.interactions) {
    console.log(`  ${item.code}: ${item.title}`);
    console.log(`    ${item.detail}`);
  }
  console.log("");
  printThresholds(explanation.thresholds);
}

function printBuildAdvice({ target, statSource, advice }) {
  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Stats source: ${statSource}`);
  console.log("");

  console.log("Build priorities:");
  console.log(`  Strategy: ${advice.targetPlan.strategy}`);
  console.log(`  Tags: ${advice.targetPlan.tags.join(", ")}`);
  for (const item of advice.targetPlan.priorityStats.slice(0, 10)) {
    console.log(`  ${item.stat.padEnd(18)} weight ${String(item.weight).padEnd(4)} current ${formatNumber(item.current)}`);
  }
  console.log("");

  console.log("Biggest problems:");
  if (advice.biggestProblems.length === 0) console.log("  none detected by heuristic thresholds");
  for (const item of advice.biggestProblems) {
    console.log(`  ${item.code.padEnd(20)} ${item.stat}: ${formatNumber(item.current)} / target ${formatNumber(item.target)} severity ${(item.severity * 100).toFixed(1)}%`);
  }
  console.log("");

  console.log("Tools:");
  printAdviceList("Guarantee", advice.tools.guarantee, (item) => `${item.id} [${item.rarity}] score ${item.score.toFixed(2)} ${item.action} ${formatReasons(item.reasons)}`);
  printAdviceList("Booster", advice.tools.booster, (item) => `${item.id} [${item.rarity}] score ${item.score.toFixed(2)} ${item.action} ${formatReasons(item.reasons)}`);
  printAdviceList("Eraser", advice.tools.eraser, (item) => `${item.id} ${item.action} - ${item.reason}`);
  printAdviceList("Meditation", advice.tools.meditation, (item) => `${item.id} [${item.rarity}] stats ${item.stats.join(", ")} score ${item.score.toFixed(2)}`);
  console.log("");

  console.log("Active run:");
  printAdviceList("Finish first", advice.activeRun.finish, (item) => `${item.id} [${item.rarity}] score ${item.score.toFixed(2)} ${formatReasons(item.reasons)}`);
  printAdviceList("Hide", advice.activeRun.hide, (item) => `${item.id} [${item.rarity}] score ${item.score.toFixed(2)} ${formatReasons(item.reasons)}`);
  printAdviceList("Avoid", advice.activeRun.avoid, (item) => `${item.id} [${item.rarity}] score ${item.score.toFixed(2)}`);
  printAdviceList("Best next rewards", advice.activeRun.bestNextRewards, (item) => `${item.id} [${item.rarity}] score ${item.score.toFixed(2)} ${formatReasons(item.reasons)}`);
  console.log("");
  console.log("Note: build advisor is heuristic. Use route simulation to verify close calls.");
}

function printStrategyPlan({ target, statSource, strategicPlan }) {
  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Stats source: ${statSource}`);
  console.log("");

  if (strategicPlan.profile) {
    console.log("Strategy profile:");
    console.log(`  Profile: ${strategicPlan.profile.label} [${strategicPlan.profile.id}]`);
    console.log(`  Mode: ${strategicPlan.profile.mode.label} [${strategicPlan.profile.mode.id}]`);
    const goal = strategicPlan.profile.goal;
    if (goal.type === "currency") console.log(`  Goal: ${goal.currency} missing ${formatNumber(goal.missing)}`);
    else if (goal.type === "quintessence") console.log(`  Goal: Q missing ${formatNumber(goal.missing)}`);
    else if (goal.type === "masterpiece_count") console.log(`  Goal: ${goal.current}/${goal.goal} Masterpiece`);
    else console.log(`  Goal: ${goal.type}`);
    if (strategicPlan.profileProgress) {
      console.log(`  Avg runs/redraws: ${formatNullableNumber(strategicPlan.profileProgress.averageRuns)} / ${formatNullableNumber(strategicPlan.profileProgress.averageRedraws)}`);
    }
    console.log("");
  }

  console.log("Approach readiness:");
  console.log(`  Decision: ${strategicPlan.approach.decision}`);
  console.log(`  Win rate: ${(strategicPlan.approach.winRate.current * 100).toFixed(2)}% / target ${(strategicPlan.approach.winRate.target * 100).toFixed(2)}%`);
  const q = strategicPlan.approach.resources.quintessence;
  if (q.goal != null) console.log(`  Quintessence: ${formatNumber(q.current)} / ${formatNumber(q.goal)} missing ${formatNumber(q.missing)}`);
  else if (q.ready == null) console.log("  Quintessence goal unknown");
  for (const [currency, gap] of Object.entries(strategicPlan.approach.resources.currencies)) {
    console.log(`  ${currency}: ${formatNumber(gap.current)} / ${formatNumber(gap.goal)} missing ${formatNumber(gap.missing)}`);
  }
  console.log("");

  if (strategicPlan.framedQ) {
    const comparison = describeFramedQ(strategicPlan.framedQ);
    console.log("Framed farming and the next Q softcap");
    console.log([comparison.target, comparison.verdict, comparison.coverage].filter(Boolean).join(" "));
    for (const { title, detail } of comparison.rows) console.log(`  ${title}: ${detail}`);
    for (const detail of comparison.details) console.log(`  ${detail}`);
    console.log("");
  }
  console.log("Softcap vs redraw:");
  console.log(`  Decision: ${strategicPlan.softcap.decision}`);
  console.log(`  Reason: ${strategicPlan.softcap.reason}`);
  if (strategicPlan.softcap.secondsToSoftcap != null) console.log(`  Seconds to softcap: ${formatNumber(strategicPlan.softcap.secondsToSoftcap)} (${strategicPlan.softcap.timeSource})`);
  const softcapNotes = describeForecastNotes(strategicPlan.softcap);
  if (softcapNotes) console.log(`  Forecast: ${softcapNotes}`);
  console.log("");

  console.log("Farm plan:");
  console.log(`  Decision: ${strategicPlan.farmPlan.decision}`);
  const goal = strategicPlan.farmPlan.goal;
  if (goal.type === "currency") {
    console.log(`  Goal: ${goal.currency} missing ${formatNumber(goal.missing)} at ${formatNumber(goal.perSecond)}/s`);
  } else {
    console.log(`  Goal: ${goal.type} missing ${formatNumber(goal.missing)}${goal.perSecond == null ? "" : ` at ${formatNumber(goal.perSecond)}/s`}`);
  }
  if (goal.estimatedSeconds != null) console.log(`  Estimated time: ${formatNumber(goal.estimatedSeconds)}s`);
  console.log("");

  console.log("Top Opus value:");
  for (const item of strategicPlan.opusValues.slice(0, 6)) {
    console.log(`  ${item.id.padEnd(28)} score ${String(item.score).padEnd(8)} currency ${String(item.currencyScore).padEnd(8)} stats ${item.bestStats.map((reward) => `${reward.statName} ${formatSigned(reward.amount)}`).join(", ") || "none"}`);
  }
  if (strategicPlan.opusValues.length === 0) console.log("  none");
  console.log("");

  console.log("Run EV:");
  const { windowSeconds, routeSeconds, windowTimingIncomplete, quintessence, currencies } = strategicPlan.runEV;
  console.log(`  Window: ${windowSeconds}s | full route: ${routeSeconds == null ? "duration unknown" : formatNumber(routeSeconds) + "s"}`);
  if (windowTimingIncomplete) console.log("  Window totals include only fights with a known finish inside the window.");
  for (const [currency, ev] of [["Quintessence", quintessence], ...Object.entries(currencies)]) {
    const fullRoute = ev.expectedPerRun == null ? "unknown" : formatNumber(ev.expectedPerRun);
    const qualifier = ev.passiveExpectedPerRun === null ? " (battle rewards only)" : "";
    console.log(`  ${currency}: ${formatNumber(ev.expected)} in window | ${fullRoute}${qualifier} for full route | ${formatNumber(ev.perSecond)}/s`);
  }
  console.log("");

  if (strategicPlan.economy) {
    printEconomyPlan(strategicPlan.economy);
    console.log("");
  }

  console.log("Booster choice:");
  if (strategicPlan.boosters.recommendation) {
    const best = strategicPlan.boosters.recommendation;
    const joint = best.jointWinRate == null ? "target unavailable this run" : `win route and target ${(best.jointWinRate * 100).toFixed(2)}%`;
    console.log(`  Best: ${best.name} -> ${best.ids.join(", ")} | win route ${(best.routeWinRate * 100).toFixed(2)}% | ${joint} | score ${best.score}`);
  } else if (strategicPlan.boosters.choices.length) {
    console.log("  No booster route improved the forecast.");
  } else {
    console.log("  No eligible booster route. Use --booster-candidates to compare available sketches.");
  }
  console.log("");

  console.log("Roll/run decisions:");
  console.log(`  Masterpiece roll: ${strategicPlan.masterpieceRoll.decision} (${strategicPlan.masterpieceRoll.reason})`);
  console.log(`  Finish run: ${strategicPlan.runCompletion.decision} (${strategicPlan.runCompletion.reason})`);
  const stop = strategicPlan.stopFarming;
  if (stop) {
    console.log(`  Stop farming: ${stop.decision} (${stop.reason})`);
    if (stop.targetStep) console.log(`  Farm route: ${stop.curve.slice(0, stop.targetStep).map((step) => step.id).join(" -> ")}`);
  }
  if (strategicPlan.profileModes?.safeFarm?.recommendation) {
    console.log(`  Safe farm: ${strategicPlan.profileModes.safeFarm.recommendation.id} score ${strategicPlan.profileModes.safeFarm.recommendation.score}`);
  }
  if (strategicPlan.profileModes?.greedyFarm?.recommendation) {
    console.log(`  Greedy farm: ${strategicPlan.profileModes.greedyFarm.recommendation.id} score ${strategicPlan.profileModes.greedyFarm.recommendation.score}`);
  }
  if (strategicPlan.profileModes?.bossApproach?.recommendation) {
    console.log(`  Boss approach: ${strategicPlan.profileModes.bossApproach.recommendation.id} score ${strategicPlan.profileModes.bossApproach.recommendation.score}`);
  }
  console.log("");
  if (strategicPlan.profileComparison?.length > 0) {
    console.log("Profile comparison:");
    for (const item of strategicPlan.profileComparison) {
      console.log(`  ${item.id.padEnd(22)} ${String(item.mode).padEnd(15)} runs ${formatNullableNumber(item.estimatedRuns).padEnd(10)} redraws ${formatNullableNumber(item.estimatedRedraws).padEnd(10)} best ${item.bestSketchId ?? "none"}`);
    }
    console.log("");
  }
  console.log("Note: strategic plan is a heuristic wrapper around combat, reward and redraw estimates. Use it to compare options, not as an exact clone of game internals.");
}

function printEconomyPlan(economy) {
  console.log("Economy:");
  const buyNow = economy.purchasePlan?.buyNow ?? [];
  if (buyNow.length > 0) {
    console.log("  Buy now:");
    for (const item of buyNow.slice(0, 5)) {
      console.log(`    ${item.id}: L${item.nextLevel} ${item.currency} ${formatNumber(item.cost)} ROI ${formatNumber(item.roi)}`);
    }
  } else {
    console.log("  Buy now: none");
  }

  const delayed = economy.purchasePlan?.delay ?? [];
  if (delayed.length > 0) {
    console.log("  Delay:");
    for (const item of delayed.slice(0, 5)) {
      console.log(`    ${item.id}: needs ${item.currency} ${formatNumber(item.cost)} (have ${formatNumber(item.currentCurrency)})`);
    }
  }

  const forecasts = economy.currencyForecasts ?? [];
  if (forecasts.length > 0) {
    console.log("  Forecasts:");
    for (const item of forecasts.slice(0, 5)) {
      const eta = item.secondsToGoal == null ? "unknown" : `${formatNumber(item.secondsToGoal)}s`;
      console.log(`    ${item.currency}: missing ${formatNumber(item.missing)} at ${formatNumber(item.perSecond)}/s, ETA ${eta}`);
    }
  }

  const bottlenecks = economy.bottlenecks ?? [];
  if (bottlenecks.length > 0) {
    console.log("  Bottlenecks:");
    for (const item of bottlenecks.slice(0, 5)) {
      console.log(`    ${item.currency}: ${item.reason}, missing ${formatNumber(item.missing)}`);
    }
  }

  if (economy.secretStash) {
    const stash = economy.secretStash;
    console.log(`  Secret Stash: ${stash.unlocked ? "unlocked" : stash.canUnlock == null ? "affordability unknown" : stash.canUnlock ? "can unlock" : "locked"}; missing Q ${formatNumber(stash.missingQuintessence)}`);
  }
}

function printAdviceList(label, items, formatter) {
  console.log(`  ${label}:`);
  if (!items || items.length === 0) {
    console.log("    none");
    return;
  }
  for (const item of items.slice(0, 8)) console.log(`    ${formatter(item)}`);
}

function formatReasons(reasons = []) {
  return reasons.length > 0 ? `(${reasons.slice(0, 4).join(", ")})` : "";
}

function printRouteResult({
  target,
  routeResult,
  statSource,
  requestedStatsSource,
  statsReason,
  warnings,
  seed,
  maxSeconds,
}) {
  printWarnings(warnings);
  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Stats source: ${statSource}${requestedStatsSource === "auto" ? " (auto)" : ""}`);
  if (statsReason) console.log(`Stats reason: ${statsReason}`);
  console.log(`Route: ${routeResult.routeIds.length > 0 ? routeResult.routeIds.join(", ") : "empty"}`);
  if (routeResult.routeIds.length) console.log("Projected rewards assume the listed victories.");
  if (routeResult.target?.availableNow === false) console.log("The target is unavailable in the current run.");
  else if (routeResult.target?.availableAfterRoute === false) {
    console.log(routeResult.target.availabilityReasonAfterRoute === "max_victories"
      ? "The route reaches the target's victory limit." : "The route removes the target from this run.");
  }
  console.log(`Seed: ${seed}`);
  console.log(`Max fight time: ${maxSeconds}s`);
  console.log("");

  console.log("Route steps:");
  for (const step of routeResult.steps) {
    const label = `${step.id ?? step.originalId}`.padEnd(32);
    if (step.availabilityReason) console.log(`  ${label} ${step.availabilityReason}`);
    if (step.status !== "defeated") {
      console.log(`  ${label} ${step.status}`);
      continue;
    }
    const rewards = step.statRewards.map((reward) => `${reward.statName} ${formatSigned(reward.amount)}`);
    const currencies = step.currencyRewards.map((reward) => `${reward.name} ${formatSigned(reward.amount)}`);
    console.log(`  ${label} x${step.rewardMultiplier.total} ${[...rewards, ...currencies].join(", ") || "no rewards"}`);
    for (const change of step.availabilityChanges ?? []) {
      console.log(`    ${change.retired ? "Retired" : "Removed from this run"}: ${change.id}`);
    }
  }
  if (routeResult.steps.length === 0) console.log("  none");
  console.log("");

  if (routeResult.tools.boostedApplied.length > 0) {
    console.log(`Boosted: ${routeResult.tools.boostedApplied.join(", ")}`);
  }
  for (const { id, reason } of routeResult.tools.boostedSkipped) {
    console.log(`Skipped Reward Booster for ${id}: ${reason}.`);
  }
  if (routeResult.tools.erasedApplied.length > 0) {
    console.log(`Erased: ${routeResult.tools.erasedApplied.join(", ")}`);
  }
  if (routeResult.tools.swappedApplied.length > 0) {
    console.log(`Swapped: ${routeResult.tools.swappedApplied.map((item) => `${item.from}->${item.to}`).join(", ")}`);
  }
  if (routeResult.meditation.applied) {
    console.log(`Meditation: ${routeResult.meditation.sketchId} ${routeResult.meditation.appliedStats.join(", ")} x${routeResult.meditation.multiplier}`);
  }
  if (routeResult.shop.purchased.length > 0) {
    console.log(`Upgrades bought: ${routeResult.shop.purchased.map((item) => `${item.id} Lv.${item.level}`).join(", ")}`);
  }
  const { unlocked, canAfford } = routeResult.secretStash;
  console.log(`Secret Stash: ${unlocked ? "unlocked" : "locked"} (${canAfford == null ? "affordability unknown" : canAfford ? "affordable" : "not affordable"})`);
  console.log("");

  if (routeResult.target?.payoutForecast) {
    console.log(routePayoutSummary(routeResult.target.payoutForecast));
    console.log("Minimum-payout branch details");
  }
  const simulation = routeResult.target?.simulation;
  if (simulation) {
    console.log(`Win rate: ${(simulation.winRate * 100).toFixed(2)}% (95% CI ${formatConfidenceInterval(simulation.winRateCi95)})`);
    console.log(`Wins / losses / timeouts: ${simulation.wins} / ${simulation.losses} / ${simulation.timeouts}`);
    console.log(`Average fight: ${formatSeconds(simulation.avgSeconds, simulation.avgCensored)}`);
    console.log(`Median fight: ${formatSeconds(simulation.medianSeconds, simulation.medianCensored)}`);
    console.log(`p10 / p90 fight: ${formatSeconds(simulation.p10Seconds, simulation.p10Censored)} / ${formatSeconds(simulation.p90Seconds, simulation.p90Censored)}`);
    console.log(`Timeout rate: ${((simulation.timeoutRate ?? 0) * 100).toFixed(2)}%`);
  } else {
    console.log("No target simulation was run.");
  }
  console.log("");
  console.log("Note: route mode applies approximate reward/progress mechanics before the combat model.");
}

function routePayoutSummary(forecast) {
  const pct = rate => (rate * 100).toFixed(2) + "%";
  return "Target win chance across victory payouts: " + (forecast.complete ? pct(forecast.winRate)
    : pct(forecast.winRateLower) + " to " + pct(forecast.winRateUpper) + " (unexamined branches)");
}

function routeForecastLabel(route) {
  if (route.target?.availabilityReasonAfterRoute === "payout_search_limit") return " (target availability unverified within payout search budget)";
  if (route.target?.availabilityUncertain) return " (some victory payouts remove the target)";
  if (route.target?.availableAfterRoute === false) return " (target unavailable after route)";
  return route.conditional ? " (conditional forecast)" : "";
}

function chance(rate) {
  return rate == null ? "unknown" : (100 * rate).toFixed(2) + "%";
}

function outcomeLabel(route, key) {
  const bounds = route.outcomeBounds?.[key];
  if (route[key] == null && bounds) return chance(bounds.lower) + " to " + chance(bounds.upper);
  return chance(route[key]);
}

function availabilityLabel(route) {
  const lower = route.availableProbability, upper = route.availableProbabilityUpper;
  const reasons = Object.keys(route.availabilityReasons ?? {}).join(", ");
  return (lower === upper ? chance(lower) : chance(lower) + " to " + chance(upper)) + (reasons ? " (" + reasons + ")" : "");
}

function comparisonMarkdown(target, comparison) {
  const cell = value => String(value).replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
  return ["# Route comparison · " + cell(target.name), "", "Analysis model " + ANALYSIS_MODEL_VERSION + " · " + comparison.trials + " trials per route", "",
    "| Route | Availability | Win if available | Loss | Timeout | p90 | Unexamined |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...comparison.routes.map(r => [r.name, availabilityLabel(r), outcomeLabel(r, "winRate"), outcomeLabel(r, "lossRate"), outcomeLabel(r, "timeoutRate"),
      r.p90Seconds == null ? "unknown" : formatSeconds(r.p90Seconds, r.p90Censored), chance(r.unexaminedProbability)].map(cell).join(" | "))
      .map(row => "| " + row + " |")].join("\n");
}

function printRouteComparison({ target, statSource, comparison }) {
  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Stats source: ${statSource}`);
  console.log(`Trials per route: ${comparison.trials}`);
  console.log("");
  console.log("Route".padEnd(22) + "Win rate (95% CI)".padEnd(32) + "Timeout".padEnd(10) + "p90".padEnd(10) + "Attack".padEnd(14) + "Max HP");
  for (const route of comparison.routes) {
    console.log(
      route.name.padEnd(22)
      + `${outcomeLabel(route, "winRate")} (${formatConfidenceInterval(route.winRateCi95)})`.padEnd(32)
      + outcomeLabel(route, "timeoutRate").padEnd(10)
      + (route.p90Seconds == null ? "unknown" : formatSeconds(route.p90Seconds, route.p90Censored)).padEnd(10)
      + formatNumber(route.finalStats.attack).padEnd(14)
      + formatNumber(route.finalStats.maxHp)
      + " | availability " + availabilityLabel(route) + " | loss " + outcomeLabel(route, "lossRate") + " | unexamined " + chance(route.unexaminedProbability),
    );
  }
}

function printReportBreakdown(label, items = []) {
  console.log(`${label}:`);
  if (!items || items.length === 0) {
    console.log("  none");
    return;
  }
  for (const item of items) {
    console.log(`  ${item.code.padEnd(20)} ${String(item.count).padStart(6)} (${(item.rate * 100).toFixed(2)}%)`);
  }
}

function printThresholds(thresholds = []) {
  console.log("Stat thresholds:");
  if (!thresholds || thresholds.length === 0) {
    console.log("  none");
    return;
  }
  for (const item of thresholds) {
    console.log(`  ${item.stat.padEnd(18)} current ${formatNumber(item.current).padEnd(12)} target ${formatNumber(item.target).padEnd(12)} ${item.reason}`);
  }
}

function printRedrawPlan({ target, redrawPlan }) {
  if (redrawPlan.mode === "find_new_sketches") {
    const { exactRarity, newSketchPool } = redrawPlan.estimate;
    console.log("Mode: Find New Sketches");
    if (exactRarity) console.log(`Exploratory rarity: ${exactRarity} (exact)`);
    console.log(`Trials: ${redrawPlan.estimate.trials}`);
    console.log(`Seed: ${redrawPlan.estimate.seed}`);
    if (redrawPlan.estimate.boardModel !== "steam") console.log(`Total slots: ${redrawPlan.estimate.totalSlots}`);
    console.log(`Max redraws: ${redrawPlan.estimate.maxRedraws}`);
    console.log("");
    console.log(`Single redraw new-sketch chance: ${(redrawPlan.estimate.probabilities.singleRedrawNewSketch * 100).toFixed(2)}%`);
    console.log(`Within max redraws: ${(redrawPlan.estimate.probabilities.withinMaxRedraws * 100).toFixed(2)}%`);
    console.log(`Average redraws to new: ${redrawPlan.estimate.averageRedrawsToNew ?? "n/a"}`);
    console.log("");
    console.log(`New-sketch pool: ${newSketchPool.total} sketches`);
    console.log(`Pool by rarity: ${Object.entries(newSketchPool.byRarity).map(([rarity, count]) => `${rarity} ${count}`).join(", ")}`);
    return;
  }

  console.log(`Target: ${target.name} [${target.id}]`);
  console.log(`Trials: ${redrawPlan.estimate.trials}`);
  console.log(`Seed: ${redrawPlan.estimate.seed}`);
  console.log(`Minimums: ${formatMinimums(redrawPlan.estimate.minimums)}`);
  if (redrawPlan.estimate.boardModel === "steam") {
    console.log(`Boards meeting the minimums: ${redrawPlan.estimate.acceptedDraws}/${redrawPlan.estimate.trials}`);
  } else console.log(`Total slots: ${redrawPlan.estimate.totalSlots}`);
  if (redrawPlan.estimate.targetedRedraw) {
    const limits = redrawPlan.estimate.targetedRedraw;
    console.log("");
    console.log("Targeted Redraw limits:");
    console.log(`  Game minimum chance: ${(limits.minimumChance * 100).toFixed(4)}% / required ${(limits.minimumChanceThreshold * 100).toFixed(2)}% (${limits.enabled ? "enabled" : "blocked"})`);
    console.log(`  Guarantee capacity: ${formatMinimums(limits.guaranteeCapacity)}`);
    console.log(`  Selected guarantees: ${formatMinimums(limits.selectedCounts)}`);
    console.log(`  Used guarantee slots: ${formatMinimums(limits.usedGuaranteeSlots)}`);
  }
  console.log("");

  console.log("Current run:");
  console.log(`  Decision: ${redrawPlan.currentRun.decision}`);
  console.log(`  Reasons: ${redrawPlan.currentRun.reasons.join(", ")}`);
  console.log(`  Counts: ${formatMinimums(redrawPlan.currentRun.countsByRarity)}`);
  console.log(`  Eligible farm score: ${redrawPlan.currentRun.farmScore} (threshold ${redrawPlan.currentRun.farmKeepThreshold})`);
  console.log("");

  console.log("Odds:");
  console.log(`  Rarity minimums: ${(redrawPlan.estimate.probabilities.rarityMinimums * 100).toFixed(2)}%`);
  const targetRateLabel = (rate) => rate == null ? "unavailable (no sampled board met the minimums)" : `${(rate * 100).toFixed(2)}%`;
  console.log(`  Target hit${redrawPlan.estimate.boardModel === "steam" ? " among accepted boards" : ""}: ${targetRateLabel(redrawPlan.estimate.probabilities.anyTarget)}`);
  for (const [id, rate] of Object.entries(redrawPlan.estimate.targetRates)) {
    console.log(`  ${id}: ${targetRateLabel(rate)}`);
  }
  if (redrawPlan.estimate.warnings.length > 0) {
    console.log("");
    console.log("Warnings:");
    for (const warning of redrawPlan.estimate.warnings) console.log(`  ${warning.code}: ${warning.message}`);
  }
  console.log("");

  console.log("Recommendations:");
  if (!redrawPlan.recommendations.recommendations.length) console.log("  No eligible settings.");
  for (const item of redrawPlan.recommendations.blockedCandidates) {
    console.log(`  Blocked: ${item.name} (${item.tradeoff})`);
  }
  for (const item of redrawPlan.recommendations.recommendations.slice(0, 5)) {
    const minimumChance = item.minimumChance == null ? "n/a" : `${(item.minimumChance * 100).toFixed(4)}%`;
    const validity = item.validMinimumChance == null ? "unknown" : item.validMinimumChance ? "valid" : "blocked";
    console.log(
      `  ${item.name.padEnd(14)} ${formatMinimums(item.minimums).padEnd(12)} target ${targetRateLabel(item.targetProbability)}`
      + ` min ${minimumChance.padEnd(9)} ${validity.padEnd(7)} farm ${item.farmScore.toFixed(2)} score ${item.score.toFixed(2)} (${item.tradeoff})`,
    );
  }
  console.log("");
  console.log("Note: Targeted Redraw minimum chance now follows the game's rarity-limit formula; combat and target-hit odds are still Monte Carlo estimates.");
}

function printCurrentRunReport({ currentRun, recommendation, statSource, targetId, warnings }) {
  printWarnings(warnings);
  console.log("Current run simulation");
  console.log(`Stats source: ${statSource}`);
  if (targetId) console.log(`Requested target: ${targetId}`);
  console.log(`Simulated: ${currentRun.summary.simulated}/${currentRun.summary.totalAvailable}`);
  console.log(`Skipped: hidden ${currentRun.summary.hiddenSkipped}, completed ${currentRun.summary.completedSkipped}, missing ${currentRun.summary.missingSkipped}`);
  console.log("");
  printRunRecommendationBody(recommendation);
  console.log("");
  printRemainingTargetsTable(currentRun.targets);
}

function printRemainingTargets({ currentRun, statSource, warnings }) {
  printWarnings(warnings);
  console.log("Remaining active sketches");
  console.log(`Stats source: ${statSource}`);
  console.log(`Simulated: ${currentRun.summary.simulated}/${currentRun.summary.totalAvailable}`);
  console.log("");
  printRemainingTargetsTable(currentRun.targets);
}

function printRunRecommendation({ currentRun, recommendation, statSource, targetId, warnings }) {
  printWarnings(warnings);
  console.log("Run recommendation");
  console.log(`Stats source: ${statSource}`);
  if (targetId) console.log(`Requested target: ${targetId}`);
  console.log("");
  printRunRecommendationBody(recommendation);
  console.log("");
  printRemainingTargetsTable(currentRun.targets.slice(0, 8));
}

function printRunRecommendationBody(recommendation) {
  console.log(`Decision: ${recommendation.action}`);
  console.log(`Reason: ${recommendation.reason}`);
  console.log(`Confidence: ${recommendation.confidence}`);
  if (recommendation.targetId) console.log(`Sketch: ${recommendation.targetId}`);
  if (recommendation.farm) {
    const { detail, notes } = describeTargetFarm(recommendation);
    console.log(detail);
    for (const note of notes) console.log(`  ${note}`);
  }
  if (recommendation.batch) {
    const { wins, counter, limit, reason } = recommendation.batch;
    const progress = counter == null ? "" : ` (estimated counter ${counter}/${limit})`;
    console.log(`Recommended winning fights: ${wins}${progress} · ${describeDecisionReason(reason)}`);
  }
  if (recommendation.hideCandidates.length > 0) {
    console.log(`Hide candidates: ${recommendation.hideCandidates.map((item) => `${item.id} (${(item.winRate * 100).toFixed(1)}%)`).join(", ")}`);
  } else {
    console.log("Hide candidates: none");
  }
}

function printRemainingTargetsTable(targets) {
  console.log("Sketch".padEnd(30) + "Rarity".padEnd(13) + "Win".padEnd(11) + "95% CI".padEnd(18) + "p90".padEnd(10) + "Left".padEnd(8) + "Problem");
  if (targets.length === 0) {
    console.log("  none");
    return;
  }
  for (const item of targets) {
    console.log(
      item.id.padEnd(30)
      + item.rarity.padEnd(13)
      + `${(item.winRate * 100).toFixed(1)}%`.padEnd(11)
      + formatConfidenceInterval(item.winRateCi95).padEnd(18)
      + formatSeconds(item.p90Seconds, item.p90Censored, 1).padEnd(10)
      + String(item.remainingToMax).padEnd(8)
      + (item.topFailure ?? item.topVictory ?? "none")
      + (boardChainNote(item) ? ` · ${boardChainNote(item)}` : ""),
    );
  }
}

function printSaveInspection(analysis) {
  printWarnings(analysis.warnings);
  console.log(`Save version: ${analysis.saveVersion ?? "unknown"}`);
  console.log(`Run phase: ${analysis.run.phase}`);
  console.log(`Recommended stats: ${analysis.stats.recommendedSource} (${analysis.stats.reason})`);
  console.log("");

  console.log("Active sketches:");
  console.log(`  Target: ${formatSketch(analysis.run.active.target)}`);
  console.log(`  Defeated this run: ${analysis.run.active.defeated.length}`);
  console.log(`  Hidden: ${analysis.run.active.hidden.length}`);
  if (analysis.run.active.unrevealed.length) console.log(`  Not revealed yet: ${analysis.run.active.unrevealed.length}`);
  console.log(`  Remaining visible: ${analysis.run.active.remaining.length}`);
  for (const item of analysis.run.active.remaining.slice(0, 12)) {
    const progress = item.rewardProgress;
    console.log(`    ${item.id.padEnd(28)} ${item.rarity.padEnd(12)} ${progress.totalVictories}/${progress.maxVictories}`);
  }
  if (analysis.run.active.remaining.length > 12) {
    console.log(`    ... ${analysis.run.active.remaining.length - 12} more`);
  }
  console.log("");

  console.log("Tools:");
  console.log(`  Auto booster: ${formatList(analysis.tools.autoBooster)}`);
  console.log(`  Auto eraser: ${formatList(analysis.tools.autoEraser)}`);
  console.log(`  Auto swapper: ${formatList(analysis.tools.autoSwapper)}`);
  console.log(`  Boosted: ${formatList(analysis.tools.boosted)}`);
  console.log(`  Erased: ${formatList(analysis.tools.erased)}`);
  console.log(`  Swapped: ${formatList(analysis.tools.swapped)}`);
  console.log("");

  console.log("Meditation:");
  console.log(`  Sketch: ${analysis.meditation.sketchId ?? "none"}`);
  console.log(`  Count: ${analysis.meditation.count}`);
  console.log(`  Pending stats: ${formatList(analysis.meditation.pendingStats)}`);
  console.log(`  Active buffs: ${formatBuffs(analysis.meditation.activeBuffs)}`);
  console.log("");

  console.log("Largest playerStats -> battleStats differences:");
  for (const [statName, diff] of largestDiffs(analysis.stats.playerVsBattle, 10)) {
    const percent = diff.percentDelta == null ? "n/a" : `${diff.percentDelta.toFixed(2)}%`;
    console.log(`  ${statName.padEnd(22)} ${formatNumber(diff.playerStats)} -> ${formatNumber(diff.battleStats)} (${percent})`);
  }
}

function printCalibrationReport({ statSource, calibration }) {
  printWarnings(calibration.warnings);
  const imported = calibration.logs.import;
  if (imported) console.log(`Log import (${imported.format}): ${imported.accepted} accepted, ${imported.rejected} rejected`);
  console.log("Calibration report");
  console.log(`Game data version: ${calibration.gameDataVersion ?? "unknown"}`);
  console.log(`Save version: ${calibration.saveVersion ?? "unknown"}`);
  console.log(`Stats source fallback: ${statSource}`);
  console.log(`Combat logging: ${calibration.logs.combatLoggingEnabled === false ? "disabled" : calibration.logs.combatLoggingEnabled === true ? "enabled" : "unknown"}`);
  console.log(`Combat logs: ${calibration.logs.used}/${calibration.logs.total} used (save ${calibration.logs.fromSave}, external ${calibration.logs.external})`);
  console.log(`Logs eligible for tuning: ${calibration.logs.tuningEligible}`);
  if (calibration.logs.duplicates) console.log(`Duplicate encounter records: ${calibration.logs.duplicates}`);
  if (calibration.logs.targetFilter) console.log(`Target filter: ${calibration.logs.targetFilter}`);
  console.log("");

  printPatchSanity(calibration.patchSanity);
  console.log("");
  printRegressionSummary(calibration.regression);
  console.log("");

  console.log("Observed vs simulated fights:");
  if (calibration.comparisons.length === 0) {
    console.log("  none");
  }
  for (const item of calibration.comparisons.slice(0, 12)) {
    const predictedRate = item.predicted.winRate == null ? "n/a" : `${(item.predicted.winRate * 100).toFixed(2)}%`;
    const seconds = item.actual.seconds == null ? "n/a" : `${item.actual.outcome === "timeout" ? "≥" : ""}${item.actual.seconds.toFixed(2)}s`;
    const median = item.predicted.medianSeconds == null ? "n/a" : `${item.predicted.medianCensored ? "≥" : ""}${item.predicted.medianSeconds.toFixed(2)}s`;
    console.log(`  ${String(item.targetId ?? "unknown").padEnd(28)} real ${item.actual.outcome.padEnd(8)} sim ${item.predicted.outcome.padEnd(9)} win ${predictedRate.padEnd(8)} real time ${seconds} simulated median ${median}`);
  }
  if (calibration.comparisons.length > 12) {
    console.log(`  ... ${calibration.comparisons.length - 12} more`);
  }
  console.log("");

  console.log("Deviations:");
  if (calibration.deviations.length === 0) {
    console.log("  none");
  }
  for (const item of calibration.deviations.slice(0, 12)) {
    console.log(`  ${item.code.padEnd(18)} ${String(item.targetId ?? "unknown").padEnd(28)} ${item.message}`);
  }
  if (calibration.deviations.length > 12) {
    console.log(`  ... ${calibration.deviations.length - 12} more`);
  }
  console.log("");

  console.log("Suggested tuning:");
  printTuningItem("Status ticks", calibration.tuning.statusTickMultiplier);
  printTuningItem("Thorns/Counter", calibration.tuning.thornsCounterMultiplier);
  printTuningItem("Duration", calibration.tuning.durationMultiplier);
  console.log("");
  console.log("Note: calibration only suggests multipliers. Apply engine changes after enough real combat-log samples repeat the same deviation.");
}

function printPatchSanity(patchSanity) {
  console.log("Patch sanity:");
  console.log(`  Version: ${patchSanity.version ?? "unknown"}`);
  console.log(`  Checked targets: ${patchSanity.checkedTargets}`);
  console.log(`  Status: ${patchSanity.ok ? "ok" : "failed"}`);
  if (patchSanity.failures.length === 0) {
    console.log("  Failures: none");
    return;
  }
  console.log("  Failures:");
  for (const failure of patchSanity.failures.slice(0, 12)) {
    if (failure.code === "stat_mismatch") {
      console.log(`    ${failure.targetId}.${failure.stat}: expected ${formatNumber(failure.expected)}, got ${formatNumber(failure.actual)}`);
    } else if (failure.message) {
      console.log(`    ${failure.code}: ${failure.message}`);
    } else {
      console.log(`    ${failure.code}: ${failure.targetId ?? failure.version ?? "unknown"}`);
    }
  }
  if (patchSanity.failures.length > 12) {
    console.log(`    ... ${patchSanity.failures.length - 12} more`);
  }
}

function printRegressionSummary(regression) {
  console.log("Known regression scenarios:");
  console.log(`  Passed: ${regression.passed}/${regression.total}`);
  if (regression.failed === 0) {
    console.log("  Failures: none");
    return;
  }
  console.log("  Failures:");
  for (const item of regression.results.filter((result) => !result.pass)) {
    console.log(`    ${item.id}: expected ${item.expectedWinner}, got ${item.actualWinner} (${item.reason})`);
  }
}

function printTuningItem(label, item) {
  const value = item.value == null ? "n/a" : `${item.value}x`;
  console.log(`  ${label.padEnd(16)} ${value.padEnd(10)} samples ${String(item.sampleCount).padEnd(4)} confidence ${item.confidence}`);
}

function printWarnings(warnings = []) {
  for (const warning of warnings) {
    console.warn(`Warning: ${warning.message}`);
  }
}

function formatSketch(item) {
  if (!item) return "none";
  return `${item.id} [${item.rarity}] ${item.rewardProgress.totalVictories}/${item.rewardProgress.maxVictories}`;
}

function formatList(items) {
  return items.length > 0 ? items.join(", ") : "none";
}

function formatBuffs(buffs) {
  if (buffs.length === 0) return "none";
  return buffs.map((buff) => `${buff.stat} x${buff.multiplier}`).join(", ");
}

function largestDiffs(comparison, limit) {
  return Object.entries(comparison)
    .filter(([, diff]) => diff.delta !== 0)
    .sort(([, a], [, b]) => Math.abs(b.percentDelta ?? b.delta) - Math.abs(a.percentDelta ?? a.delta))
    .slice(0, limit);
}

function formatNumber(value) {
  return formatReportedNumber(value, formatNiceNumber);
}

function formatNullableNumber(value) {
  return value == null ? "n/a" : formatNumber(value);
}

function targetSummary(target) {
  return {
    id: target.id,
    name: target.name,
    rarity: target.rarity,
    stats: target.stats,
    vulnerability: target.vulnerability,
    immunities: target.immunities,
  };
}

function routeOptionsFromArgs(args) {
  return {
    boostedIds: parseIdList(args.boosted),
    erasedIds: parseIdList(args.erase ?? args.erased),
    swapMap: parseSwapMap(args.swap),
    meditation: args.meditate
      ? {
        sketchId: args.meditate,
        stats: parseIdList(args["meditation-stats"]),
        zone: args["meditation-zone"] ?? "normal",
      }
      : null,
    buySecretStash: Boolean(args["buy-secret-stash"]),
    buyUpgrades: Boolean(args["buy-upgrades"] || args["buy-upgrade-ids"]),
    buyUpgradeIds: parseIdList(args["buy-upgrade-ids"]),
    routeSeconds: Number(args["route-seconds"] ?? 0),
  };
}

function createRedrawPlan({ sketches, save, targetId, args, trials, seed, farmKeepThreshold }) {
  const targetIds = [...new Set(parseIdList(args.targets ?? targetId))];
  const findNewMode = Boolean(args["find-new-sketches"] || args["search-new"]);
  if (findNewMode) {
    return {
      mode: "find_new_sketches",
      estimate: estimateFindNewSketchOdds({
        sketches,
        state: save.state,
        totalSlots: args["redraw-total"] == null ? null : Number(args["redraw-total"]),
        maxRedraws: Number(args["max-redraws"] ?? 100),
        includeStarMasterpieces: Boolean(args["include-star-masterpieces"]),
        starMasterpieceWeight: Number(args["star-weight"] ?? 0.001),
        paragonWeightMultiplier: Number(args["paragon-weight"] ?? 0.25),
        trials,
        seed,
      }),
    };
  }

  const minimums = parseMinimums(args["redraw-minimums"] ?? args.minimums ?? save.state?.targetedRedrawMins
    ?? (isFullSteamSave(save) ? {} : "38/15/7/1"));
  const candidates = args["redraw-candidates"] ? parseCandidateSettings(args["redraw-candidates"]) : null;
  const options = {
    includeStarMasterpieces: Boolean(args["include-star-masterpieces"]),
    starMasterpieceWeight: Number(args["star-weight"] ?? 0.001),
    paragonWeightMultiplier: Number(args["paragon-weight"] ?? 0.25),
    guaranteedIds: parseIdList(args.guaranteed),
    unscrambledGuaranteeIds: parseIdList(args.unscrambled),
    totalSlots: args["redraw-total"] == null ? null : Number(args["redraw-total"]),
  };
  const estimate = estimateRedrawOdds({
    sketches,
    state: save.state,
    targetIds,
    minimums,
    trials,
    seed,
    ...options,
  });
  const recommendations = recommendTargetedRedrawSettings({
    sketches,
    state: save.state,
    targetIds,
    candidates,
    trials: Math.min(trials, 2000),
    seed: `${seed}:recommend`,
    ...options,
  });
  const currentRun = evaluateCurrentRun({
    sketches,
    state: save.state,
    targetIds,
    minimums,
    farmKeepThreshold,
  });

  return {
    targetIds,
    estimate,
    recommendations,
    currentRun,
  };
}

function formatSigned(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return `${number >= 0 ? "+" : ""}${formatNumber(number)}`;
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
}
