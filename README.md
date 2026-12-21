# Rejected Draft Simulator

Local Monte Carlo combat simulator for the full Steam edition of Rejected Draft. The included catalog covers **v0.9782, Steam build 27222381, save schema 88**. It contains 233 sketches, four training dummies and 53 stat upgrades.

The Steam edition is the maintenance target. The original browser game and its companion are archived. The local browser dashboard remains the interface for Steam saves.

## Exploring and comparing a save

Open **Advanced settings and tools → Compare loadouts** on a full Steam save. Save named presets in this browser or compare up to five sets. Search combinations of Booster, Eraser, Guarantee and Meditation candidates within the displayed branch and trial budgets. Set route fights, erasers, guarantees and meditation rolls. The table shows fight odds conditional on winning the specified route, plus the separate chance of drawing the target or its whole set. Open the sample details for confidence intervals, attempt budgets and stat sensitivity, or download the CSV.

**Sketch encyclopedia** searches by name, alias, reward and mechanic. Each sketch has a linkable page in the current or archived catalog. When Steam data changes, the updater saves a local version alongside the catalog. Run `npm run update-data -- --history` for revision IDs and file paths, `npm run update-data -- --diff <revision>` for changes, or pass an archived path to `npm run simulate -- --data <file>` together with the original save and settings. The encyclopedia shows per-sketch differences in archived revisions.

**Copy local diagnostics** under Advanced settings and tools → Diagnostics copies the server address, application and model versions, runtime, catalog summary and last displayed error. To move the simulator, copy the project including `data` and any private `.local` history you want to retain. Install Node and run `npm ci` in the destination for development tools. Launch with `Start Simulator.cmd` or `npm run dev`. Use the address printed by the launcher if the default port was busy. The server runs below normal priority and uses at most four simulation threads (a quarter of the logical processors), so a running game stays responsive. Set `SIMULATOR_THREADS` to change the thread count or `SIMULATOR_PRIORITY=normal` to keep normal priority. The API answers only requests addressed to `localhost` or an IP address, and refuses requests sent by other websites. If you set `HOST` to share the dashboard on your network, open it by IP address rather than by computer name. If an import fails, check the selected Steam slot and read permissions. After changing versions, reload the browser and the matching companion script.

**Save snapshots and fight observations** under Advanced settings and tools keeps private data in `.local/research-library`. Import one or more save files, label the decision, and compare the earlier and later snapshot with an optional target ID. Fight records accept JSON, JSONL or CSV. Profiles separate builds, setups, horizons and forecast models. The same records can be imported with `npm run simulate -- --add-observation fights.csv` and inspected with `npm run simulate -- --observation-report`. Calibration logs carry the Steam build ID and save schema. Missing or conflicting provenance is reported alongside the comparison.

Use `npm run update-data -- --mechanics-diff <revision>` to compare fields, constants, function signatures and reproducible target probes. The [December implementation and verification record](docs/implementation-audit-2026-12-01.md) maps the 42 audit items to their implementation and evidence.

## Requirements

- Node.js 22 or newer for the simulator. For development and linting, use Node.js 22.13+, 24+ or 26+. Node.js 20 reached end of life in April 2026 and is no longer tested.

## Examples

Run the local web UI on Windows by double-clicking:

```text
Start Simulator.cmd
```

The portable Windows x64 ZIP is available in the artifacts of successful Windows CI runs. It includes Node and the runtime catalog. Extract it into a writable directory and run **Start Simulator.cmd**. **Simulator Status.cmd** provides a separate window with the selected address, server output and controls. Closing it stops the process it started. To build the ZIP from source, run `.\\scripts\\package-windows.ps1` in PowerShell. Use `-RuntimeArchive <zip>` for an offline build with the pinned official Node distribution.

The launcher starts the local server and opens the browser automatically. Keep the console window open while using the UI.

Or run it manually:

```powershell
npm.cmd run dev
```

To open the browser automatically from the command line:

```powershell
npm.cmd run dev:open
```

Open the printed local URL, usually `http://127.0.0.1:5173`. Click **Use active Steam slot** to see the recommended next move and the odds for opponents on your current board. For a file or pasted export, expand **Other save**. Further simulations using Steam follow the active slot on disk. Changing slots in Steam clears the previous slot’s assumed victories, route and manually hidden sketches on the next analysis. The simulator reads saves locally. Each fight starts at full health.

To choose a meditation for a fight, select the opponent under **Plan a farm → Target**, then open **Target forecast → Compare meditations**. For a full Steam save, the comparison starts from the saved player stats and estimates the win chance for keeping your current buffs or meditating on each eligible sketch. It accounts for random stat draws and assumes gold hits in the minigame. Expand the ranking to see each sketch’s stat pool. Legacy web exports use the build advisor’s target stat priorities.

Board farming starts with up to 100 trials per opponent at the configured fight limit. When **Next move** offers more trials, the button increases the sample for every opponent in the board ranking and keeps the selected forecast target. Both comparison tables show their common fight limit. A selected target forecast can extend its own limit.

For **Most Q this run** and the **Framed farming and the next Q softcap** comparison, a small initial sample with few wins triggers a separate sample of up to 2,048 fights within the route’s calculation budget. The recommendation reports rare wins and attempts. The displayed confidence interval estimates the chance of winning one fight.

The dashboard shows the opponents as soon as it reads the save. In board farming mode, actionable recommendations arrive with the board odds, before the detailed target forecast. **Why this result?** shows how long the analysis waited for the simulation worker.

In **Active run**, the victory budget is shared across visible opponents. **Max** uses the smaller of the remaining budget and the opponent’s remaining victories. Restoring a hidden opponent fits its assumed victories into the available budget.

To check redraws while playing, open **Steam redraw watch → Edit targets** beside the save controls, add the sketches you want and turn on **Watch active Steam slot**. Every four seconds it checks the latest saved board. Matches appear even with the editor closed. Choose **Plan** beside a sketch to evaluate it. A match confirms the draw, including when a guarantee placed the sketch there. The watch marks targets already beaten this run and shows the redraw number, slot and selected Framed count underneath. If the planner is showing a different board, use **Reload Steam slot** in the watch. Watching is off by default. Your browser remembers the targets and switch.

**Automatic redraw (Windows Steam, English game UI).** Set your rarity minimums in **Archive → Redraw**. Enable automatic redraw summaries in the game settings, turn off the game’s separate **Auto-Redraw** and **Find New Sketch**, and open **View Last Redraw Summary** on that screen. In the simulator, open **Steam redraw watch → Automatic redraw**. Add the sketches to watch under **Edit targets**, then click **Start automatic redraw** when you are ready to leave unmatched boards.

The simulator reads the active slot and invokes the game's own redraw controls through Windows accessibility. Leave the game on that screen. Each native search finishes at the first board meeting the minimums. The simulator checks a fresh autosave and keeps the board if it meets your target count and optional projected Q minimum. The game fixes Auto Swapper results at the redraw, so both checks use the board after those swaps. A qualifying board you already have is kept too. **Stop automatic redraw** prevents another search. A series already underway can also be stopped with **Stop Targeting** in the game. Reloading the simulator page reconnects to the search. Shutting down the simulator ends it.

**Adaptive Audit Threshold (Windows Steam).** Unlock Review Audit, enable Portfolio Review and Auto-Challenge, turn Randomizer off and keep the game's Audit Threshold slider visible. In **Steam redraw watch → Adaptive Audit Threshold**, choose **Start audit on current board** to keep the current draw. For a new search, check **Run Adaptive Audit Threshold after a match** under **Automatic redraw** before starting it.

The simulator follows Steam autosaves and adjusts the shared slider through Windows accessibility. The default opening threshold is 150 victories. When an Opus is the last opponent or has a victory this run, the threshold drops to 5. Once every active Opus has at least 5 victories, the slider returns to the game's **Max Victories** for all remaining sketches. Both early thresholds are configurable in steps of five. Starting mid-run picks the applicable stage. Boards without active Opuses go straight to Max Victories. When the search will start an audit, its projected Q minimum farms each board in these stages too, so the Opuses' early rewards count before the rest of the board is maxed.

The game chooses opponents and runs fights. The simulator shows the maxed count and lists unfinished hidden or priority 0 sketches. Re-enable those in the game for a full clear. Check the count and milestones before spending Temporal Skips yourself. The simulator never spends skips or edits the save. **Stop audit** leaves the current threshold in place. A different board, a manual slider change or a stale save stops the audit.

In **Next move**, **Farm the current board** uses the current opponents’ fight odds, times and rewards. Choose **Beat the selected target** to calculate which farm or shop purchases improve your chance against that opponent. Once the target reaches its saved victory limit, the planner shows the completed count. You can then select another target or switch to **Most Q this run**. Selecting a planning target while farming the board also switches to **Beat the selected target**. When you load a Steam slot with a single watched target, the planner uses that target unless you have chosen a goal or target yourself. Choose **Plan** next to a watched sketch to make it the planning target. If short farms show no gain for a watched target on the loaded Steam board, **Next move** automatically checks a multi-step route. Other full Steam saves can start the same check manually. A confirmed route identifies the first step. A completed search with no sampled target wins recommends a redraw for that target and flags an optional easy first glossary win when one is found. When the multi-step search reaches its calculation limit, the planner automatically compares one-hour first-win attempts and longer helper farms on the same save. It tests reachable victory caps, shop upgrades, generator time and available gold meditations. The decision gives the first action or recommends a redraw when all tested routes yield zero wins. Open **View farm details** for the projected farm order and the actual wins and trials. Missing data, incompatible patches or an unfinished verification can leave the decision open.

For a full Steam save, choose **Most Q this run** and enter the minutes until your planned redraw (default 60). **Compare pending Q at redraw** compares synthesis alone, repeating each opponent, and up to 32 two-opponent routes. A route switches after the first win or at the first opponent’s victory limit. The second opponent inherits elapsed time, rewards, stats and board changes. Every route synthesizes for the same duration, claims affordable milestones, uses each unlocked Temporal Skip as soon as it is ready and keeps the current shop upgrades. The table reports mean pending Q, including losses and recovery, and identifies incomplete searches. Enter an optional **Pending Q goal** to see how often each route reaches that amount at redraw. Completed comparisons rank routes by that probability, then by mean pending Q. Incomplete comparisons show available estimates and withhold the goal recommendation. Ties favor synthesis alone, then a single opponent.

Select a name under **Current board** to expand that opponent’s odds and fight duration directly beneath the row. In **Plan a farm**, typing in **Target filter** narrows the available choices. Select a match or press Enter in the filter to use its first match. Expand **Target forecast** to see the planning target’s board status, win-rate interval and model confidence. The fight log’s return link brings you back to the same analysis.

**Farm the current board** compares favorable opponents within five percentage points of the highest sampled win rate. It ranks the next win’s projected stat and currency gains relative to your current build and balances, divided by the expected time per win. That time includes unsuccessful attempts, recovery after defeat and the flee penalty at timeout. The display counts winning fights. Steam Victory Lap and sampled Overkill can give several victory credits per win.

The suggested batch ends at the reward cap, a board change, a better similarly safe alternative, or when the next fight’s projected reward per second falls to half its starting value. The forecast updates rewards and balances after each projected win and holds sampled combat odds and timing fixed. It looks ahead at most 25 winning fights. Reload the save after the batch to use the actual rewards and board.

Loading a new export clears the previous save's assumed victories, route and hidden sketches. Use **Load export** after pasting. Board odds and actionable fight recommendations appear while strategy and comparisons are still being calculated. You can select another target at that point. The dashboard cancels the old calculation and keeps your current save and scenario. When the choice depends on a softcap, the recommendation appears after the planner evaluates it.

**Beat the selected target** starts with the current win chance shown on the board. In auto mode, the planner can use a smaller sample to shortlist two farm opponents, then checks their batches using the same target fights as the board. If neither improves the odds, it checks the remaining opponents. The recommendation shows the odds after the suggested wins and purchases. Its gain per minute counts only the improvement over what your current balance can already buy. Expand **Farm calculation** for the odds without purchases and the planned upgrade levels.

Farm time uses current fight odds and mean attempt duration, including unsuccessful attempts and estimated recovery. The comparison scores every reachable batch length through 25 winning fights and stops early at the reward cap or when another win cannot improve the best gain per minute. The first fight uses the board’s observed victory-credit distribution. After a reward changes combat stats, the planner samples up to 32 fights against the helper again to update its win chance, time per win and Victory Lap or Overkill payout. A sequence stops qualifying when a required win is no longer observed. The rate is an estimate over the displayed batch. A larger **Attempts** setting increases the paired target sample when gains are small. On the current board, a row with no sampled wins shows its trial count. The planner can probe rare helpers again with the saved build or a gold meditation whose stat draws are guaranteed. For a useful route it shows the first win’s odds and expected time, the odds after that win, and the projected target chance after the batch.

A redraw within the same Steam slot also clears the previous run’s scenario, even when a sketch appears in both draws. Ordinary autosaves keep it. For older slots without a redraw counter or timestamp the dashboard detects a changed roster. In **Plan a farm → Active run**, select a sketch name to expand its rewards and projected target odds directly below it. Choose **Route** to add a win. Each step in **Route planner** shows its projected outcome and any removals from the board. **Restore** brings back the last hidden sketch, including its assumed victories and route positions.

Under **Plan a farm**, choose a target and optionally set **Custom farm settings → Target win chance**. Look under **Redraw farm plans** to see which sketches to draw together, the order to fight them, and the number of wins at each step. The final percentage on the fight step assumes those wins. The percentage beside the sketch names estimates how often the entire set appears on one ordinary redraw. Extra sketches can also appear. When the save has rarity minimums, the expanded plan also reports the share of sampled boards meeting those minimums that contained the set.

The planner uses separate samples for route discovery and board odds. It checks the proposed sets on 4,000 fresh draws and counts overlapping alternatives once. Steam forecasts use saved rarity chances, Scrap, glossary progression, guaranteed selections, banishments and universe restrictions. They restart victory counts and rebuild starting stats with the saved fundamentals, before buying upgrades or applying tools. For legacy exports the model uses exported player stats as the starting build. Forecasts cover up to six routes and up to 256 farm wins per route. Each confirmed step must reach a lower 95% win-rate bound of 50% for helpers or the selected goal for the final target. A bounded search can miss winning combinations.

For the current Steam board, open **Plan a farm → Long farm on this board** and select **Find farm route**. Choose the generator time after farming (zero for immediate purchases) and optionally assign an additional Reward Booster. Generator income earned during each stage's expected fight time, including death recovery and flee penalties, pays for the purchases after that stage. The planner starts from saved victories and tools, lists helpers in order, and gives the victory count to reach on each one. A regular stage requires a 25% helper win rate at its start, middle and end. If the route stalls, the planner can test a difficult first win as a separate stage, including a gold meditation. It checks the helper again after crediting that win. Stage totals are credited victories. Each simulated win applies its whole Victory Lap or Overkill payout up to the reward cap. Stages use the smallest sampled winning payout at their checkpoints. In Madman the planner skips stages where a larger Overkill payout could remove an unbeaten target early.

The result shows the target’s odds now, after farming and after any useful wait. Before farming, after each stage and after waiting, the planner compares catalog-order purchases with the short farm’s shopping strategies and keeping the wallet. It shows the selected upgrade levels in purchase order at each stage. Equal sampled win rates favor the original catalog order. Once the shopping trial budget runs out, the route uses catalog order. A route reaches the goal when the lower bound of the target’s 95% win-rate interval reaches the selected threshold. The planner then tests shorter versions of the final stage within its remaining calculation budget and reports the shortest one it confirmed.

For a route from an active slot, select **Track route in Steam**. Every four seconds the simulator reads the saved victory counters and checks the target against the current build. The next stage advances by credited victories, including Victory Lap and Overkill. The tracker can suggest attacking early when the saved build reaches the selected threshold. It stops when the target gains a victory or the slot or board changes. Generator time, booster use and purchases are performed in the game. Imported saves remain available for planning from their saved position.

Under **Plan a farm → Before and after farming**, pin the active Steam slot before you start. One local copy persists in `.local/farm-checkpoint.json` until replaced. Compare it with the same active slot later to see the target's odds and changed combat stats. Both saves are simulated with the same current model, catalog, seed, trial count and time limit. When the pin matches the analyzed save, the comparison also retains the available farm or hypothetical victory projection. A calculated long farm uses its own fresh-fight settings.

Under **Plan a farm → First win this session**, choose a session length. The default compares up to three helpers, prioritizing those ranked by the target planner and then quick wins on the board. Choose any one helper to test it directly. **Compare chances** estimates whether you can beat the target at least once before the deadline by fighting immediately, buying affordable upgrades first, or winning one helper fight first. Each estimate resamples 512 sessions. A build starts with 128 independent seeded fights and can reach 2,048 when fewer than 12 wins are observed. All builds share a budget of 4,096 additional fights and 30,000 additional simulated fight seconds. The panel shows the sampled wins and attempts behind each route and flags a tentative choice when too few wins were observed. Sessions include loss recovery, timeout penalties, whole victory payouts and target removals. The farm route keeps the existing shop levels. Median time appears when at least half the sessions win. The model assumes fresh manual attempts, permanent combat speed, immediate input, and no passive income or additional purchases during retries.

The redraw forecast is also available from the command line. Add `--json` for per-set counts, confidence intervals and ordered steps.

```powershell
npm.cmd run simulate -- --save latest --target sharper --redraw-farm --target-win-rate 0.5
```

Loading a Steam slot or an export uses a repeatable sample for each opponent. The same save, settings, catalog and model version give the same fight odds, even after reopening the dashboard. Under **Advanced settings and tools**, **Draw new sample** rolls a fresh set of fights. **Run simulation** and settings changes reuse the current sample. Reload the slot or export to return to the default sample.

Under **Advanced settings and tools → Diagnostics**, use **Observed outcome** in **Practice vs model** or adjust **Trace (s)** in **Fight trace** to update the current sample’s display. The dashboard shows up to 24 trace events within the chosen window.

On Windows, the game stores its six slots under `%APPDATA%\Rejected Draft\saves\steam`. The simulator follows `last-slot.txt` and uses the most recently modified slot if the selected file is missing. CLI users can run:

```powershell
npm.cmd run simulate -- --save latest --inspect-save
npm.cmd run simulate -- --save latest --target mega_pan --trials 500
```

Under **Advanced settings and tools → Compare and view history**, **Repeat analysis** restores a history entry's target, seed, trial count, time limit and planner settings. After a successful repeat, **View target forecast** opens that result. Selecting a target name in **All targets** opens its forecast after calculation. Softcap deadlines use the original analysis time. Replay checks the saved model version and fingerprints of the save and catalog. JSON object keys in a save can appear in any order. Array order and the sketch order in the catalog affect the simulation and are checked. For an export, load the original file first. For a changed Steam slot, you can also use an exported copy of the original save. History keeps the last 12 entries locally. Entries from unknown or different model versions remain available for viewing.

After a Steam patch, use **Refresh Steam data** or run `npm.cmd run update-data`. The import checks the sketch, store and skill-tree assets against the installed renderer manifest and refreshes `.local/steam-catalog.json`. The bundled `data/steam-catalog.json` seeds a new cache and supplies the regression fixtures. Set `REJECTED_DRAFT_CATALOG_CACHE` to use another cache path. Archived catalog revisions support replay. It works offline. To select a custom installation:

```powershell
npm.cmd run update-data -- --steam-dir "D:\SteamLibrary\steamapps\common\Rejected Draft"
```

You can also set `REJECTED_DRAFT_STEAM_DIR` for both the UI and CLI. `npm.cmd run update-data -- --check` compares the catalog with the installed build. Add `--fail-if-stale` for automated checks. The exit code is 0 for a matching catalog, 2 for a stale catalog and 1 if the comparison fails. The check requires access to the installation. Simulation can use the included snapshot on its own.

For the model 30 calibration results, complete event logs and recorder instructions, see the [Steam validation series](docs/steam-audit-2026-12-02.md).

## Compare a Steam fight

1. For automatic results from the 233 named opponents in the v0.9782 full Steam catalog, unlock the **Combat Log** and enable **Victory** and **Defeat** in the game's notification settings. Save the active Steam slot just before starting the fight.
2. Open **Advanced settings and tools → Steam fight log**, select your opponent and click **Save pre-fight state**. The simulator copies the slot from disk and stores a forecast alongside it. You can also choose an exported Steam save. The default forecast runs 1,000 fights with a 300-second limit.
3. Fight that opponent with the captured setup and keep the simulator server running. After Steam writes its next save, the simulator reads the original slot and fills in **Steam result**. You can close the simulator tab while playing. The entry shows the start time and the source of the result.

The Steam slot contains recent victory and defeat notifications. Each linked notification identifies the encounter and records its start and notification timestamps. The simulator compares their difference (**≈**) with the forecast at millisecond precision. The in-game Combat Log finalizes the encounter separately, so its displayed duration can differ slightly.

The monitor accepts the first matching fight it sees that started after the capture and finished before the next capture for the same opponent and slot. Older Marie Blurry entries and exports use manual results. If an intervening save shows different combat stats, assumptions or game version, or prevents the setup from being verified, the monitor requires a new capture or manual result. The monitor checks Battle Speedup against the confirmed start time. If the countdown or expiry changes the speed available during the forecast horizon, the original forecast is preserved and the automatic comparison is excluded. If an intervening save has Victory or Defeat notifications disabled, automatic matching stops for that capture even if notifications are enabled again later. The result snapshot is also checked for changes incompatible with this fight. Ambiguous changes require manual verification. Steam retains up to ten notifications in docked mode and five in basic mode. If the saved history has rolled over or lacks timing, the entry explains how to proceed. **Enter or correct a result manually** also works with exports and other opponents.

Each Steam forecast records its simulator model version, catalog build, simulation seed, trial count and time limit. Earlier forecasts show “Not recorded” for the model version. Group attempts by model version, game build, universe and setup when checking predicted win rates.

The comparison shows how often the observed outcome occurred in the simulations, the difference from their median duration and whether the time fell between the 10th and 90th percentiles. If you stop timing a fight that is still running, select **Still fighting at cutoff**. A **≥** marks a lower bound wherever the time limit prevents an exact duration.

Reopen the entry under **Saved fights** to review it, correct the observed result or download the original pre-fight save. The local archive lives in `.local/steam-fights/` and survives server restarts and slot changes. Capturing another fight creates a separate entry. If an entry is unreadable, the archive shows its ID and you can still open the other fights.

Open **Compare recorded fights by setup** to compare observed and expected counts across repeated attempts. Each fight contributes one observation and its forecast probabilities. Groups share a target, effective combat setup, game patch, catalog build, model version and time limit. Changes to post-fight victory credits alone keep fights in the same group. Fights that reach the limit count as timeouts. A fight stopped earlier with an unknown outcome cannot contribute. Correcting a result updates its group.

Each group shows observed and expected outcome percentages, the share of comparable durations within the individual forecasts’ p10–p90 ranges, and the number of timings from Steam notifications and manual entries. If the time limit prevents a duration comparison, the group counts it as indeterminate and excludes it from the coverage percentage.

## Command line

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

Plan Targeted Redraw settings for a Masterpiece:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --plan-redraw --redraw-minimums 38/15/7/1 --redraw-candidates "38/15/7/1~39/18/10/0~32/11/11/0" --trials 5000
```

Estimate Find New Sketches mode:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --plan-redraw --find-new-sketches --trials 5000
```

With saved Steam rarity chances, the redraw planners sample ordinary boards of variable size. They apply guarantees, discovery rolls, the Paragon chain, retirement and banishment. Targeted Redraw reports how many boards met the requested minimums and estimates the target chance among those boards. Find New Sketches follows the active Exploratory Exclusion rarity, including Scrap when eligible. An explicit fixed-size or weighted scenario uses the approximate planner.

**Plan Skill Tree purchases with ALL %**

Load a full Steam save, open **Skill Tree purchases · ALL %**, then select **Plan purchases**. The default uses the current Q wallet. **After redraw (estimate)** includes the payout for redrawing now. Check the actual wallet again after the game saves, especially in universes with random payouts.

In the game, set **Budget** to each percentage in order and click **ALL** once per step. Repeat a percentage when it appears twice. Each click sets a per-skill limit from the balance at the start of that click. If you have already bought something or changed priorities, refresh the save and plan again. The simulator never spends Q in the game.

```powershell
npm.cmd run simulate -- --save latest --plan-all-percent
npm.cmd run simulate -- --save latest --plan-all-percent --after-redraw --json
```

The planner aims for the same final skill levels as `cheapest` within the saved priorities. It searches ALL 1% through ALL 9% in breadth-first order. An exact match uses the fewest clicks. Otherwise it maximizes matching levels without buying unwanted levels, breaks ties by fewer clicks, and lists the manual purchases left. If the search reaches its 1,500-state expansion limit, the result is marked `limited` and a better sequence may exist.

Compare Targeted Redraw settings and loadout presets for the most Q:

```powershell
npm.cmd run simulate -- --save latest --plan-q-presets --preset-files "Auto-Max-Q.json~old=Auto-Teslah.json" --boards 12
```

No target is needed. A preset file replaces whichever of the save's guarantees, banishes, auto Reward Boosters and auto Precise Erasers it defines; without `--preset-files` the save's own loadout is used. With `--redraw-candidates` only those minimums are compared. Otherwise, for each Framed and Opus minimum, the planner takes the highest Rough minimum that Targeted Redraw allows. A setting is blocked when its chance is below the game's threshold or its guarantees exceed the unlocked slots.

Every allowed setting farms the same number of boards drawn for the next redraw, with the same seeds for every setting. Before rolling boards, the forecast collects the save's pending Q (using Steam's redraw payout rules) and models buying permanent Skill Tree upgrades with the combined Q wallet (`--skill-buy-mode cheapest`, `buy-all-max`, `buy-all-percent`, or `none`; default `cheapest`, respecting skill priorities, prerequisites, rarity/sketch locks, and multiverse constraints), so newly bought rarity odds, Targeted Redraw thresholds, guarantee/banish slots, starting stats, generators, and Concept boosts all feed into the next redraw. A farm starts from the next redraw's stats. The first Free Tools in the game's shop order start unlocked, including their generators, and the other run tools stay locked until the board's rewards pay for them. Buying Victory Lap switches it on, so later wins credit 2 + Extra Victories per win. Auto Swapper acts once Sketch Swapper is unlocked and swaps sketches that are still unbeaten. A board you have already drawn uses the pivots the game pre-selected at that redraw. Each pass, in catalog order, maxes every sketch the lookahead has revealed and that it wins at least half the time. Overkill payouts count at their smallest sampled amount. Slow fights that time out above 60s re-probe up to 1800s and credit wins within a 30-minute per-sketch budget so milestone-unlocking bosses are counted without assuming multi-hour maxing. After each sketch the farm buys shop upgrades with the rewards and the generator income earned during those fights. When the save includes synthesis state, each board's farm phases are forecast through the continuous Steam Q model over `--q-horizon-hours` (default 24h) including Concept milestones, generators, Temporal Skips and softcap, and settings are ranked by geometric mean Q; saves without synthesis state fall back to Pinnacle and rarity victory boost multipliers.

The **95% range** column shows each setting's Q as a share of the leader's, from board-by-board differences and corrected for the number of settings compared. A setting marked **tied** is within sampling error of the leader. Raise **Boards per setting** (`--boards`) to separate them. The range covers luck between sampled boards, not errors in the model.

**Improve a preset**

Open **Q redraw presets, search & generator → Improve a preset**, choose a starting preset and select **Search for a better preset**. The search tries single changes to guarantees, banishes, auto boosters, erasers and swappers, fight priorities and rarity minimums. It keeps a change only when the gain holds on boards the search has not seen, then compares the result with the starting preset on another separate set. **Keep the starting preset** means no change passed. Small gains can stay undetected, and a longer search checks more changes.

```powershell
npm.cmd run simulate -- --save latest --optimize-preset --preset-files "Auto-Max-Q.json" --optimize-minutes 10 --out Auto-Improved.json
```

Without `--preset-files` the search starts from the save's loadout and fight priorities. `--redraw-candidates` fixes the starting minimums. Presets have no minimums of their own, so set the reported ones in the game.

Useful redraw planner options:

- `--redraw-minimums 38/15/7/1` means Rough/Framed/Opus/Masterpiece minimums.
- `--redraw-candidates "target:38/15/7/1~farm:39/18/10/0"` compares settings.
- `--guaranteed <ids>` forces guaranteed sketch ids into the estimate.
- `--unscrambled <ids>` models Unscrambled Guarantee.
- `--include-star-masterpieces` includes `(*)` Masterpieces with a very low default weight.
- `--find-new-sketches` is separate from Targeted Redraw minimums. `--search-new` is kept as an alias for this mode.
- The current-run decision keeps a visible target with reward victories remaining. When the rarity minimums are met, other visible sketches with available positive rewards can qualify for `keep_farm`. The default farm score threshold is 2, the base weight of one rewarding Opus. Set `--farm-keep-threshold <score>` to change it, or use 0 for target-only decisions.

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

### When should I redraw?

Open **Redraw timing and run journal**. The first line says whether to redraw now, wait or keep the run. It compares Quintessence per hour of the whole run at each possible end, including the time to find the next board. The forecast covers synthesis, Concept milestones, Temporal Skips and the softcap. It assumes no further wins, upgrades or Concept milestones you would buy yourself, so keep playing while the run still wins fights.

```powershell
npm.cmd run simulate -- --save latest --redraw-timing
```

**Run journal**

While the simulator is open, it reads the active Steam slot and records each finished run: Quintessence, length, wins, maxed sketches, loadout and the search that led to it. Boards rejected during a redraw search count as search time. Name a loadout to compare its median Quintessence per hour with others. **Actual / forecast** compares the result with a forecast made from the save right after the redraw. **At least** marks a run whose end the simulator did not see. The journal stays in `.local/run-journal`.

**Phone and webhook alerts**

Under **Steam redraw watch → Phone and webhook alerts**, add a Discord webhook, an [ntfy](https://ntfy.sh) topic or any JSON endpoint. Alerts cover a matched redraw, a finished audit, errors and the moment to redraw. They are off until you save an address. The address is stored in `.local/notifications.json` and the dashboard never shows it in full. Anyone who knows an ntfy topic name can read it, so choose one that is hard to guess.

### Will farming Framed help reach the next Q softcap?

Load a full Steam save, choose **Plan a farm → Q farm**, then set **Custom farm settings → Farm window (s)** to the time you can spend (for example, `600` for ten minutes). The **Framed farming and the next Q softcap** comparison appears immediately below the settings. Both routes start at the saved pending Q and target the same next tier. Each reports its pending Q at the deadline. When only some sampled paths cross the softcap, the comparison shows their share and their average arrival time. The verdict favors the route more likely to reach the cap, then the faster route. The **Softcap (s)** field belongs to the separate wait-vs-redraw comparison.

The Framed route uses visible opponents on the current board, starting with the highest sampled win chance and breaking ties by fight time. It estimates retries, credits completed fights including Overkill and Victory Lap, and samples fights again as stats improve. Expand the route for credited victories and battle earnings. If the entire board cannot be finished within the window, the planner also models an instant payout of all remaining Framed rewards when that hypothetical clear is possible in the chosen order. That scenario skips fight time and grants each sketch's remaining victories in a single batch.

Both strategies run Concept Synthesis during the whole window, claim newly affordable milestones immediately, use each unlocked Temporal Skip as soon as it is ready, and use the current skills, shop upgrades and tools. Like Steam, a skip adds its minutes of production at once and checks milestones only afterwards. The softcap and Q goal forecasts in the strategy plan make the same assumption. The forecast targets **pending Q** on the current redraw. Fight times are estimates and exclude player input time. Use the CLI for the same comparison:

```powershell
npm.cmd run simulate -- --save latest --target sharper --strategy-plan --strategy-profile farm-q --farm-seconds 600
```

Explain target mechanics and thresholds without running Monte Carlo:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --explain
```

Export a combat report:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --trials 10000 --markdown
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target duct_taped_banana --trials 10000 --export json
```

Compare route/build plans in one table:

```powershell
npm.cmd run simulate -- --save "C:\path\to\save.txt" --target rose_window --compare "empty:~farm:vinchy,mariline~burst:franklyn,vinchy" --trials 5000
```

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

The local HTTP API accepts up to 1 MiB of JSON, or 16 MiB for a companion fight fixture with snapshots. Dashboard and companion analysis accept 1–4,000 trials or `auto`. Each worker queue runs one job and holds two waiting jobs. Oversized requests return HTTP 413, invalid settings return 400 and a full queue returns 503 with `Retry-After`. Canceling a dashboard request releases its place.

Quality and performance checks:

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run lint
npm.cmd run benchmark -- --trials 1000
npm.cmd run benchmark -- --trials 1000 --json
npm.cmd run benchmark -- --scenario direct --trials 1000
npm.cmd run benchmark -- --scenario regen-wall --max-seconds 120 --trials 100
npm.cmd run benchmark:dashboard
```

For a same-machine dashboard performance check, run `npm run benchmark:dashboard -- --write-baseline baseline.json` before a change and `npm run benchmark:dashboard -- --compare-baseline baseline.json` after it. Use the same Node runtime and game catalog. The comparison checks decision latency, complete render time and the worker comparison stage. A median above 135% of the baseline plus 50 ms fails the check.

`npm run lint` runs ESLint with its recommended rules over Node, browser and userscript code. It reports syntax errors and undeclared identifiers. `npm run benchmark` measures simulations per second. The default `status` scenario exercises status effects. Use `direct` for a short fight won by direct hits or `regen-wall` for a fight prolonged by enemy healing. Use the same scenario, seed, trial count and time limit when comparing performance.

`npm run benchmark:dashboard` measures time from clicking **Run simulation** until four stages appear in the browser: the opponent list, fight odds, first recommendation and completed analysis. It uses headless Chrome (or `PLAYWRIGHT_CHANNEL`), a local server and three synthetic saves. It prints the median and three individual timings after one warm-up for each scenario, with the catalog build and simulated fight duration. The report also gives median worker time after the first decision for diagnostics, comparisons, strategy and redraw planning.

`npm run test:browser` checks save imports and the displayed confidence interval in headless Chrome. To use Edge on Windows, set `$env:PLAYWRIGHT_CHANNEL = "msedge"` in PowerShell.

Current-run convenience commands:

```powershell
npm.cmd run simulate -- --save latest --remaining --trials 200
npm.cmd run simulate -- --save latest --current-run --trials auto
npm.cmd run simulate -- --save latest --recommend --target mobius --trials 500
```

`--remaining` lists unbeaten visible sketches in the active run with win chance, CI, p90 fight time and likely problem. `--current-run` adds a one-line decision on top of that list. `--recommend` prints one action such as `fight_target`, `finish_first`, `increase_trials`, `farm_current_run` or `redraw`. Use `--build-advice` for the longer stat and tool advice report.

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

The report lists each configuration, the number of completed evaluations, any unexamined payout probability, and rank changes over independent replicates. Each replicate uses the same seed across loadouts. The ranking uses complete replicates when available and labels results provisional when the time budget stops the run before the first full replicate. A stable leader requires at least two complete replicates, the same untied leader in each, and every partial result’s upper bound below that replicate’s leading win rate.

## Legacy web companion

The original browser game has its own save format and balance. Recognized web saves use the archived web catalog. The read-only Tampermonkey overlay for that edition and its fight-fixture capture are described in [Legacy web companion](docs/legacy-web-companion.md). [Developer announcement on save compatibility](https://steamcommunity.com/app/4574820/allnews/)

## Current Scope

Implemented:

- Save export decoding.
- Sketch data parsing from the current game bundle.
- Monte Carlo fight simulation.
- Optional pre-target reward application with `--apply` and `--boosted`.
- Dodge, parry, crit, golden luck, glancing blow, execute, varnish, armor, block, absorb, regen, lifesteal, remedy, leap, vulnerability and immunities.
- Bleed, burn, burnDamage, poison, black flame, electrocute, plague, irradiate, hot potato, balloon, curse, brittle, frailty, freeze, hinder, slow, banana peel and hypnotize.
- Haste, inspiration, multi strike, energy wave, thorns, counter, parry damage and surrealism.
- Damage breakdowns by source: direct, status, reflect, parry, self and energy wave.
- Timeout diagnoses for common walls: regen, armor, absorb, opacity/remedy and leap/status blocking.
- Save inspection with `--inspect-save`: recommended stat source, player-vs-battle stat differences, active run sketches, target, hidden/defeated/remaining groups, auto tools, meditation buffs, reward progress and stale data warnings.
- Route simulation with `--route`: ordered sketch rewards, victory caps, reward decay, Reward Booster including retroactive rewards, Precise Eraser, Sketch Swapper/Pivot, meditation, Secret Stash hidden upgrades, currency multipliers, passive generator income and stat upgrade purchases.
- Route comparison with `--compare-routes` for checking "what if I beat X/Y/Z before target?" decisions.
- Targeted Redraw planner with `--plan-redraw`: rarity minimum estimates, target Masterpiece hit rate, Paragon weighting, Unscrambled Guarantee, `(*)` Masterpiece low-weight handling, settings recommendations and keep/redraw current-run decisions.
- Find New Sketches planner with `--find-new-sketches` estimates the chance of finding an unseen sketch that matches the active rarity filter within the redraw limit.
- Build advisor with `--build-advice`: target-specific priorities, build bottlenecks, tool suggestions and active-run reward recommendations for Duct, Rose, Mobius and Transcendent Paragon.
- Strategic planner with `--strategy-plan`: target resource gaps, softcap/redraw advice, goal farm planning, Opus value ranking, run EV, economy planning, booster route comparisons and keep/redraw decisions for Masterpiece rolls and active Opus runs.
- Combat reports: 95% win-rate confidence interval, p10/p90 fight times, timeout rate, victory/failure breakdowns, target interactions, stat thresholds, `--explain`, `--compare`, JSON and Markdown report export.
- Calibration tools: `--calibrate` combat-log import/comparison, deviation reports, tuning suggestions, known regression scenarios and versioned patch sanity checks for Duct/Rose/Mobius.
- CLI convenience: target aliases, `--save latest`, `--trials auto`, `--current-run`, `--remaining`, concrete `--recommend` decisions and compact number formatting.
- Local web UI with `npm run dev`: paste/file save input, active sketch assumptions, target dropdown, result panel, build comparison, local simulation history and one-click local bundle import.
- Steam catalog refresh with `npm run update-data`, including discovery of additional Steam libraries and local build verification.
- Quality tooling: combat helpers split into small modules, fixture saves/snapshots, CLI regression tests, `npm run lint` and `npm run benchmark`.

Known approximations:

- Steam fights use the effective `playerStats` saved by the game. Reward projections use accumulated battle stats, shop levels, glossary progress, fundamentals, meditation and universe modifiers when the save provides them. Partial saves use the available effective stats. A Flow State opening requires evidence of an active Flow State encounter or an eligible automatic challenge within five seconds of victory at the time of the save.
- The model covers individual sketch fights. Full counterattack ordering, Overkill and Victory Lap reward batches, and resuming a partially completed fight remain approximate or outside its scope. Refreshing a catalog after a patch updates data; changes to combat rules require independent verification. The full-game catalog also differs from the Steam demo.
- Calculations use JavaScript finite numbers. The importer reports out-of-range player stats and the analysis warns when a saved currency exceeds that range.
- Calibration uses historical fights for tuning when the patch matches the catalog and each entry includes player health, attack, attack interval and its pre-fight `combatAssumptions` (also accepted as `assumptions`). Record the output of `combatAssumptionsFromSave(preFightSave)` for that fight. This captures combat speed, Flow State and the Steam encounter settings, including any active Battle Speedup. Each explicit encounter ID counts once across the save and external logs. Conflicting copies are excluded from tuning. Logs without an ID count separately. Entries missing those settings remain available for diagnostics. The report lists the number eligible and the reasons for exclusions. Missing enemy modifiers can be restored from the matching catalog with the historical universe effects applied. For logged status or reflected damage, calibration samples damage through the observed time and reports the median and p10–p90 of fights that lasted through that window. A multiplier requires at least two comparable samples and a positive median.
- Route mode simulates a declared plan. It does not yet choose the optimal route automatically.
- Redraw planning is a Monte Carlo estimate. Exact game redraw weights are still inferred from observed mechanics and local bundle parsing.
- Build advisor is heuristic. Use route simulation or combat simulation to verify close calls.

The median, p10 and p90 use empirical nearest ranks. A ≥ before a time marks a lower bound caused by the simulation cutoff. Diagnostics show the win-rate interval and model build status separately. Model-assumption comparisons use the same trial seeds for each variant. Auto trials extend the existing sample until the interval is narrow enough or the trial limit is reached.

The target-readiness planner checks up to eight steps in reward order. It can revisit a sketch while reward victories remain, applying decay after each win. When a reward changes combat stats, up to 20 of the next step's 200 trials check whether the player can beat that step's opponent. The suggested route lists the wins in order. Each step assumes the preceding rewards were collected. The planner flags unexplored alternatives when the checked route falls short. A step can trigger the target attempt when its measured gain brings the projection to the goal and the lower bound of its paired 95% win-rate interval reaches that goal. A target estimate whose interval crosses the goal calls for more trials. In the web planner, assumed victories credit both stats and currency before checking resource goals. The roll wishlist estimates each displayed sketch's chance of appearing across 500 simulated redraws using the save's settings.

**Current specs** names the saved stat source and shows saved and projected values side by side for stats changed by assumed victories. Route previews and target comparisons also include the rewards from assumed victories. **Active run** and the **Next move** recommendation start from the imported player's current stats. A 95% win-rate interval that crosses the fight threshold prompts a larger sample when there is no clearly favorable alternative. Steam reward projections use the verified 500 ms effective player attack interval floor and preserve faster intervals already present in imported stats.

For build comparison, run the same target with the same save and different stat source or edited save snapshots.

## License

The original simulator code is available under the [MIT License](LICENSE).
Game data and source excerpts from Rejected Draft are excluded from that license;
see [Third-party notices](THIRD_PARTY_NOTICES.md) for their provenance and scope.
