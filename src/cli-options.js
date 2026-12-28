// @ts-check
import { isBrushMinutes, isBrushSoftcaps, MAX_BRUSH_MINUTES, MAX_BRUSH_SOFTCAPS } from "./brush-plan.js";
import { isClosedHours, MAX_CLOSED_HOURS } from "./redraw-timing.js";

export function parseArgs(argv) {
  const supported = new Set((
    "help save target data seed stats trials max-seconds list-targets rarity patch-sanity game-version inspect-save downloads-dir " +
    "add-observation observation-report snapshot-id library-dir calibrate import-combat-logs combat-log current-run remaining recommend build-advice include-hidden explain " +
    "strategy strategy-plan strategy-profile profile strategy-mode mode compare-profiles strategy-trials target-win-rate risk-tolerance " +
    "goal-currency goal-q goal-quintessence farm-seconds softcap-seconds max-softcap-wait booster-candidates " +
    "masterpiece-targets include-star-masterpieces redraw-farm plan-redraw artist rank-skills plan-all-percent after-redraw plan-q-presets redraw-timing closed-hours brush-minutes brush-softcaps optimize-preset optimize-minutes preset-files boards q-horizon-hours workers skill-buy-mode generate-preset preset-goal out farm-keep-threshold find-new-sketches search-new " +
    "redraw-minimums minimums redraw-total redraw-candidates max-redraws guaranteed unscrambled paragon-weight star-weight targets " +
    "compare-routes compare route apply boosted booster-effect reward-decay erase erased swap meditate meditation-stats meditation-zone " +
    "buy-secret-stash buy-upgrades buy-upgrade-ids route-seconds trace-fight trace-seconds trace-rng fight-fixture " +
    "fail-on-parity-mismatch observed-outcome json markdown export"
  ).split(" "));
  const switches = new Set(("help list-targets patch-sanity inspect-save observation-report calibrate import-combat-logs current-run remaining recommend build-advice include-hidden explain strategy strategy-plan include-star-masterpieces redraw-farm plan-redraw artist rank-skills plan-all-percent after-redraw plan-q-presets redraw-timing optimize-preset generate-preset find-new-sketches search-new buy-secret-stash buy-upgrades trace-fight trace-rng fail-on-parity-mismatch json markdown").split(" "));
  const parsed = {};
  function invalid(message) { console.error(message); process.exit(1); }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) invalid("Unexpected argument " + token);
    const key = token.slice(2);
    if (!supported.has(key)) { console.error(`Unknown option --${key}. See --help.`); process.exit(1); }
    const next = argv[i + 1];
    if (switches.has(key)) parsed[key] = true;
    else {
      if (!next?.trim() || next.startsWith("--")) {
        if (key === "strategy-trials") invalid("--strategy-trials must be a positive integer.");
        if (key === "target-win-rate") invalid("--target-win-rate must be a probability between 0 and 1.");
        if (key === "trace-seconds") invalid("--trace-seconds must be a positive, finite number.");
        invalid("--" + key + " requires a value.");
      }
      parsed[key] = next;
      i += 1;
    }
  }
  for (const key of ["route-seconds", "reward-decay", "booster-effect", "paragon-weight", "star-weight"]) {
    if (key in parsed && (!Number.isFinite(Number(parsed[key])) || Number(parsed[key]) < 0))
      invalid("--" + key + " requires a finite non-negative number.");
  }
  if ("boards" in parsed && (!Number.isSafeInteger(Number(parsed.boards)) || Number(parsed.boards) < 1 || Number(parsed.boards) > 1000))
    invalid("--boards requires a whole number from 1 to 1000.");
  if ("q-horizon-hours" in parsed && (!Number.isFinite(Number(parsed["q-horizon-hours"])) || Number(parsed["q-horizon-hours"]) <= 0))
    invalid("--q-horizon-hours must be a positive, finite number.");
  if ("closed-hours" in parsed && !isClosedHours(Number(parsed["closed-hours"])))
    invalid(`--closed-hours requires a number above 0 and at most ${MAX_CLOSED_HOURS}.`);
  if (parsed["closed-hours"] && !parsed["redraw-timing"]) invalid("--closed-hours requires --redraw-timing.");
  if ("brush-minutes" in parsed && !isBrushMinutes(Number(parsed["brush-minutes"])))
    invalid(`--brush-minutes requires a whole number from 1 to ${MAX_BRUSH_MINUTES}.`);
  if (parsed["brush-minutes"] && !parsed["redraw-timing"]) invalid("--brush-minutes requires --redraw-timing.");
  if ("brush-softcaps" in parsed && !isBrushSoftcaps(Number(parsed["brush-softcaps"])))
    invalid(`--brush-softcaps requires a whole number from 1 to ${MAX_BRUSH_SOFTCAPS}.`);
  if (parsed["brush-softcaps"] && !parsed["redraw-timing"]) invalid("--brush-softcaps requires --redraw-timing.");
  if ("optimize-minutes" in parsed && !(Number(parsed["optimize-minutes"]) >= 0.5 && Number(parsed["optimize-minutes"]) <= 240))
    invalid("--optimize-minutes requires a number from 0.5 to 240.");
  if ("workers" in parsed && (!Number.isSafeInteger(Number(parsed.workers)) || Number(parsed.workers) < 1 || Number(parsed.workers) > 32))
    invalid("--workers requires a whole number from 1 to 32.");
  if ("skill-buy-mode" in parsed && !["cheapest", "buy-all-max", "buy-all-percent", "none"].includes(String(parsed["skill-buy-mode"]).toLowerCase()))
    invalid("--skill-buy-mode requires cheapest, buy-all-max, buy-all-percent or none.");
  if ("preset-goal" in parsed && !["most_q", "target"].includes(String(parsed["preset-goal"]).toLowerCase()))
    invalid("--preset-goal requires most_q or target.");
  for (const key of ["redraw-total", "max-redraws"]) {
    if (key in parsed && (!Number.isSafeInteger(Number(parsed[key])) || Number(parsed[key]) < (key === "max-redraws" ? 1 : 0)))
      invalid("--" + key + " has an invalid count.");
  }
  if (parsed["after-redraw"] && !parsed["plan-all-percent"]) invalid("--after-redraw requires --plan-all-percent.");
  if (parsed.export && !["text", "json", "md", "markdown"].includes(parsed.export.toLowerCase())) invalid("--export requires text, json or markdown.");
  return parsed;
}

export function wantsJsonOutput(parsedArgs) {
  return Boolean(parsedArgs.json) || String(parsedArgs.export ?? "").toLowerCase() === "json";
}

export function isPositiveIntegerArgument(value) {
  const number = Number(value);
  return value !== true && Number.isSafeInteger(number) && number > 0;
}

export function wantsMarkdownOutput(parsedArgs) {
  const exportFormat = String(parsedArgs.export ?? "").toLowerCase();
  return Boolean(parsedArgs.markdown) || exportFormat === "markdown" || exportFormat === "md";
}
