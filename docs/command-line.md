# Command line

Every command accepts `--help`. The [Quintessence guide](quintessence.md) covers preset, skill purchase and redraw timing commands.

## Saves and targets

On Windows, the game stores its six slots under `%APPDATA%\Rejected Draft\saves\steam`. The simulator follows `last-slot.txt` and uses the most recently modified slot if the selected file is missing. CLI users can run:

```powershell
npm.cmd run simulate -- --save latest --inspect-save
npm.cmd run simulate -- --save latest --target mega_pan --trials 500
```

List Masterpiece ids:

```powershell
npm.cmd run simulate -- --list-targets --rarity masterpiece
npm.cmd run simulate -- --list-targets --rarity masterpiece --export json
```

Simulate Duct-Taped Banana from a save:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --trials 10000 --seed duct-test
```

Short target aliases are accepted: `duct`, `rose`, `mobius`, `tp`.

Inspect a save without running combat:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --inspect-save --target duct_taped_banana
npm.cmd run simulate -- --save "C:\path\to\save.txt" --inspect-save --export json
npm.cmd run simulate -- --save latest --inspect-save
```

Simulate Rose Window:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --trials 10000 --seed rose-test
```

Stats source defaults to `auto`; omitted `--trials` also defaults to `auto`. Override either one when needed:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --stats playerStats
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --stats battleStats
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --stats runStats
npm.cmd run simulate -- --save latest --target duct --trials auto
```

`--target` accepts a sketch ID, a short alias or a unique catalog name such as `"Hyena Hulk"`. When a projected victory removes another opponent, `--apply` lists the credited victories and reports which rewards it skipped.

JSON output:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --json
```

## Routes

Apply rewards from sketches before the target:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --apply "hyena_hulk,varmint_vanguard,franklyn" --boosted "franklyn"
```

Simulate a whole pre-target route with tools:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --route "vinchy,mariline" --boosted "vinchy" --erase duct_taped_banana --trials 5000
```

Compare route options for the same target:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --compare-routes "empty:~farm:vinchy,mariline~burst:franklyn,vinchy" --trials 5000
```

`~` is the recommended separator on Windows because `|` can be treated as a shell pipe by batch commands. Direct `node src/cli.js` usage still accepts `|`.

Route mode can also simulate pivot/swap, meditation, Secret Stash and upgrade purchases:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target mobius_strip --route "vinchy,mariline" --swap "mariline:replacement_id" --meditate replacement_id --meditation-stats "armor,regen" --meditation-zone gold --buy-upgrades --buy-upgrade-ids upgrade_secret_burn_damage_graphite
```

Compare route/build plans in one table:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --compare "empty:~farm:vinchy,mariline~burst:franklyn,vinchy" --trials 5000
```

## Redraws

Plan Targeted Redraw settings for a Masterpiece:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --plan-redraw --redraw-minimums 38/15/7/1 --redraw-candidates "38/15/7/1~39/18/10/0~32/11/11/0" --trials 5000
```

Estimate Find New Sketches mode:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --plan-redraw --find-new-sketches --trials 5000
```

With saved Steam rarity chances, the redraw planners sample ordinary boards of variable size. They apply guarantees, discovery rolls, the Paragon chain, retirement and banishment. Targeted Redraw reports how many boards met the requested minimums and estimates the target chance among those boards. Find New Sketches follows the active Exploratory Exclusion rarity, including Scrap when eligible. An explicit fixed-size or weighted scenario uses the approximate planner.

Useful redraw planner options:

- `--redraw-minimums 38/15/7/1` means Rough/Framed/Opus/Masterpiece minimums.
- `--redraw-candidates "target:38/15/7/1~farm:39/18/10/0"` compares settings.
- `--guaranteed <ids>` forces guaranteed sketch ids into the estimate.
- `--unscrambled <ids>` models Unscrambled Guarantee.
- `--include-star-masterpieces` includes `(*)` Masterpieces with a very low default weight.
- `--find-new-sketches` is separate from Targeted Redraw minimums. `--search-new` is kept as an alias for this mode.
- The current-run decision keeps a visible target with reward victories remaining. When the rarity minimums are met, other visible sketches with available positive rewards can qualify for `keep_farm`. The default farm score threshold is 2, the base weight of one rewarding Opus. Set `--farm-keep-threshold <score>` to change it, or use 0 for target-only decisions.

The redraw forecast is also available from the command line. Add `--json` for per-set counts, confidence intervals and ordered steps.

```powershell
npm.cmd run simulate -- --save latest --target sharper --redraw-farm --target-win-rate 0.5
```

## Build and strategy advice

Get build advice for a target from the current save:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --build-advice
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target mobius_strip --build-advice
```

Build advisor output includes target-specific stat priorities, biggest build problems, guarantee/booster/eraser/meditation suggestions, active-run finish/hide/avoid lists, and best next rewards. It currently has dedicated profiles for Duct-Taped Banana, Rose Window, Mobius Strip and Transcendent Paragon.

Generate a broader strategic plan:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --strategy-plan --goal-q 1e230 --goal-currency "Photon=1e230" --softcap-seconds 600 --booster-candidates "old:franklyn,vinchy~new:new_tone,mariline" --trials 500 --export json
```

`--strategy-plan` combines target readiness, missing Q/currency, wait-vs-redraw at softcap, farm plan, Opus currency-vs-stat value, run EV over `--farm-seconds`, economy planning, booster set comparison by route simulation, Masterpiece keep/redraw and finish-run/redraw decisions. Use `--goal-q`, `--goal-currency`, `--softcap-seconds`, `--farm-seconds`, `--booster-candidates` and `--masterpiece-targets` to make the assumptions explicit. Currency balances and goals in scientific notation, including `Photon=1e400`, retain their magnitude. ETA is shown only when the model can estimate it. Set `--strategy-trials` to a positive integer to override the strategy forecast budget. By default, the strategy uses the `--trials` budget up to 1,000.

Farm window earnings include passive generation for the entire window and payouts from fights projected to finish within it. Full-route earnings cover one attempt per eligible sketch in planner order. The planner budgets the p90 duration of each fight, using its median when p90 is absent. A missing or censored time makes subsequent finish times uncertain. The report marks incomplete window totals and shows battle-only full-route earnings when it cannot time passive generation.

Farm decisions weigh the projected Opus reward per minute against the win-rate interval. Booster comparisons estimate the chance of winning each prerequisite from the stats available at that step and compare the route with the same route unboosted. The manual route planner can still show hypothetical rewards after listed victories. Immediate fight and tool recommendations check the active roster.

Steam route previews apply seeded sketch removals in Medium 2 and Madman and retirement in Brutal 1. The preview names the affected sketches and skips later victories against opponents the route removed. With variable Overkill payouts, the displayed stats and wallet follow the lowest sampled winning payout at each step. The preview checks alternative payouts for target availability. It reports uncertainty when alternative paths disagree or the search reaches its budget. Route comparisons rank options that retain the target first. For runs with possible removals, the reward forecast follows fight order and weights later rewards by the chance their opponents remain available. It uses the starting odds for each fight.

Steam saves supply generator unlocks and accumulated battle income. The planner uses these values for flat and income-based generators and applies the active speed and generator multipliers.

The strategy output also includes an economy section: shop upgrade ROI, buy-now vs delay recommendations, softcap wait EV, generator income split by currency, Secret Stash EV, Photon/Gold Leaf forecasts, wasted rewards and current currency bottlenecks.

## Current run

Current-run convenience commands:

```powershell
npm.cmd run simulate -- --save latest --remaining --trials 200
npm.cmd run simulate -- --save latest --current-run --trials auto
npm.cmd run simulate -- --save latest --recommend --target mobius --trials 500
```

`--remaining` lists unbeaten visible sketches in the active run with win chance, CI, p90 fight time and likely problem. `--current-run` adds a one-line decision on top of that list. `--recommend` prints one action such as `fight_target`, `finish_first`, `increase_trials`, `farm_current_run` or `redraw`. Use `--build-advice` for the longer stat and tool advice report.

## Explanations and reports

Explain target mechanics and thresholds without running Monte Carlo:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --explain
```

Export a combat report:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --trials 10000 --markdown
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --trials 10000 --export json
```

## Patch data and calibration

Check patch data and calibration:

```powershell
npm.cmd run update-data
npm.cmd run update-data -- --check
npm.cmd run simulate -- --patch-sanity
npm.cmd run simulate -- --save "C:\path\to\save.txt" --calibrate --target mobius_strip --trials 1000
npm.cmd run simulate -- --save "C:\path\to\save.txt" --calibrate --combat-log "C:\path\to\combat-log.json" --export json
```

The default catalog is `data/steam-catalog.json`. It contains normalized combat records and build provenance. If the installation is unavailable, an update reports when it keeps the cached Steam catalog. Use `--no-offline` to require the installation. The legacy web updater is available explicitly through `--game-url https://kuzzigames.com/rejected_draft/` and writes to `data/artistLinks.js`. Companion fixtures, the generated combat reference and its parity map document the legacy web build.

`--calibrate` imports `combatLog` from the save when available, can also include an external JSON/base64 log file, compares observed outcomes to simulated outcomes, reports deviations, and suggests status tick / Thorns-Counter / duration tuning multipliers. Current tested saves have `combatLog: []` with combat logging disabled, so calibration reports that no real fight samples are available instead of inventing evidence.

## Batch loadout comparisons

Run longer Steam loadout comparisons outside the dashboard with a wall-clock budget and a worker limit.

```sh
node scripts/batch-loadouts.js --save steam-save.txt --target duct --loadouts loadouts.json --seconds 90 --workers 4 --replicates 5
```

The JSON input can be an array of the same loadouts used by What-If, or an object containing explicit `loadouts` and a `matrix` of alternatives. For example, this matrix covers six configurations plus the saved setup. Use sketch IDs from your catalog.

```json
{
  "base": { "routeIds": ["rose_window"] },
  "matrix": {
    "boostedIds": [[], ["rose_window"]],
    "erasedIds": [[], ["duct_taped_banana"], ["rose_window"]]
  }
}
```

Matrix fields are `routeIds`, `boostedIds`, `erasedIds`, `guaranteedIds`, `meditation` and `minimums`. Each field lists its alternatives. Omit a tool with an empty list in that alternative, or use `null` for no meditation. A matrix can submit up to 4,096 combinations, including any explicit loadouts. What-If's simulation limits still apply to each sample. Use `--trials` and `--redraw-trials` to change the requested sample size.

The report lists each configuration, the number of completed evaluations, any unexamined payout probability, and rank changes over independent replicates. Each replicate uses the same seed across loadouts. After each replicate, invalid loadouts and those more than four standard errors behind the leader skip the remaining ones. Their rows show `droppedAfter`, and `coverage` counts `skippedSamples`. The saved setup always runs to the end, as does any loadout without a single measured win rate. The ranking uses complete replicates when available and labels results provisional when the time budget stops the run before the first full replicate. A stable leader requires at least two complete replicates, the same untied leader in each, and every partial result’s upper bound below that replicate’s leading win rate.
