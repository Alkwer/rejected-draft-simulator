# What the model covers

Implemented mechanics, known approximations and how to read the results.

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
- Local web UI with `npm run dev`: paste/file save input, active sketch assumptions, target dropdown, result panel, target comparison, local simulation history and one-click local bundle import.
- Steam catalog refresh with `npm run update-data`, including discovery of additional Steam libraries and local build verification.
- Quality tooling: combat helpers split into small modules, fixture saves/snapshots, CLI regression tests, `npm run lint` and `npm run benchmark`.

Known approximations:

- Steam fights use the effective `playerStats` saved by the game. Reward projections use accumulated battle stats, shop levels, glossary progress, fundamentals, meditation and universe modifiers when the save provides them. Partial saves use the available effective stats. A Flow State opening requires evidence of an active Flow State encounter or an eligible automatic challenge within five seconds of victory at the time of the save.
- Auto Challenge starts the fight after a win with the health and statuses the player has left. When it is on in the save, farm times use win chances sampled over runs of 25 such fights, starting fresh after a loss. Displayed win chances and the target forecast describe a fight started at full health. Four recordings on build 27222381 agree with the carried-over odds: Charry Czar won 19 of 25 fights, Railgun Turret 28 of 33, Lash Bug Eye 10 of 12 and Crystal Dragon 1 of 1. The samples are small. The [engine parity check](engine-parity.md) compares such chains with the game's own combat code. When Clean Slate is on in the save, it removes part of the carried statuses.
- The Artist check uses the stats of all 19 Artists from build 27222381. Ten recorded fights cover the original universe only. With one save the game lost both fights, after 48.4 and 49.3 s (forecast median 47.1 s). With attack and max HP doubled it won 1 of 6 (forecast 3.2%), and at 2.6 times it won both (forecast 100%). The [engine parity check](engine-parity.md) also compares all 19 Artists with the game's combat code and finds no difference.
- The model covers individual sketch fights. Full counterattack ordering, Overkill and Victory Lap reward batches, and resuming a partially completed fight remain approximate or outside its scope. Refreshing a catalog after a patch updates data; changes to combat rules require independent verification. The full-game catalog also differs from the Steam demo.
- Calculations use JavaScript finite numbers. The importer reports out-of-range player stats and the analysis warns when a saved currency exceeds that range.
- Calibration uses historical fights for tuning when the patch matches the catalog and each entry includes player health, attack, attack interval and its pre-fight `combatAssumptions` (also accepted as `assumptions`). Record the output of `combatAssumptionsFromSave(preFightSave)` for that fight. This captures combat speed, Flow State and the Steam encounter settings, including any active Battle Speedup. Each explicit encounter ID counts once across the save and external logs. Conflicting copies are excluded from tuning. Logs without an ID count separately. Entries missing those settings remain available for diagnostics. The report lists the number eligible and the reasons for exclusions. Missing enemy modifiers can be restored from the matching catalog with the historical universe effects applied. For logged status or reflected damage, calibration samples damage through the observed time and reports the median and p10–p90 of fights that lasted through that window. A multiplier requires at least two comparable samples and a positive median.
- Route mode simulates a declared plan. It does not yet choose the optimal route automatically.
- Redraw planning is a Monte Carlo estimate. Exact game redraw weights are still inferred from observed mechanics and local bundle parsing.
- Build advisor is heuristic. Use route simulation or combat simulation to verify close calls.

The median, p10 and p90 use empirical nearest ranks. A ≥ before a time marks a lower bound caused by the simulation cutoff. Diagnostics show the win-rate interval and model build status separately. Model-assumption comparisons use the same trial seeds for each variant. Auto trials extend the existing sample until the interval is narrow enough or the trial limit is reached.

Enemy Haste has no cap in Steam. Once an enemy attacks faster than the game can resolve (250 combat events per 33 ms), the real fight falls ever further behind, so the simulator stops it and counts it as unfinished at the time limit. A win that would only come after that point is not counted.

The target-readiness planner checks up to eight steps in reward order. It can revisit a sketch while reward victories remain, applying decay after each win. When a reward changes combat stats, up to 20 of the next step's 200 trials check whether the player can beat that step's opponent. The suggested route lists the wins in order. Each step assumes the preceding rewards were collected. The planner flags unexplored alternatives when the checked route falls short. A step can trigger the target attempt when its measured gain brings the projection to the goal and the lower bound of its paired 95% win-rate interval reaches that goal. A target estimate whose interval crosses the goal calls for more trials. In the web planner, assumed victories credit both stats and currency before checking resource goals. The roll wishlist estimates each displayed sketch's chance of appearing across 500 simulated redraws using the save's settings.

**Current specs** names the saved stat source and shows saved and projected values side by side for stats changed by assumed victories. Route previews and target comparisons also include the rewards from assumed victories. **Active run** and the **Next move** recommendation start from the imported player's current stats. A 95% win-rate interval that crosses the fight threshold prompts a larger sample when there is no clearly favorable alternative. Steam reward projections use the verified 500 ms effective player attack interval floor and preserve faster intervals already present in imported stats.

In mv-brutal-2 and Madman a lost fight takes back stats and currency. Farm projections subtract the losses expected before each win at the sampled odds: a defeat costs the whole penalty and a timeout, treated as fleeing, costs half. Planned routes and assumed victories count only wins, and repeated attempts at the target itself do not lower its forecast. Redraw forecasts keep the currency and generators that the `preserve-redraw-currency` and `preserve-generator-tools` perks carry over.

For build comparison, run the same target with the same save and different stat source or edited save snapshots.
