# Steam v0.978 audit and model 30 validation

## Repeated native fights

Each row holds the effective player and enemy setup, universe, build, model and time limit constant. Each native attempt has its own forecast of 1,000 simulated fights, written before Challenge. Outcome columns are win / loss / still fighting at the limit. The final column compares completed fights with their individual forecast duration intervals.

| Steam build | Target | Limit | Attempts | Forecast, mean % | Observed counts | Native duration, seconds | Inside p10–p90 |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| 26933131, v0.9773 | Step Hero | 75 s | 4 | 30.25 / 69.75 / 0 | 1 / 3 / 0 | 31.652–39.185 | 4/4 |
| 26933131, v0.9773 | Ominous Sphere | 70 s | 4 | 49.65 / 4.68 / 45.68 | 1 / 3 / 0 | 44.851–60.474 | 1/4 |
| 27080706, v0.978 | Step Hero | 75 s | 8 | 30.36 / 69.64 / 0 | 4 / 4 / 0 | 35.149–46.093 | 7/8 |
| 27080706, v0.978 | Ominous Sphere | 70 s | 8 | 49.55 / 4.94 / 45.51 | 1 / 7 / 0 | 29.108–58.146 | 0/8 |
| 27080706, v0.978 | Blunt Pencil | 30 s | 6 | 60.43 / 7.02 / 32.55 | 2 / 0 / 4 | 27.915–30.380 | 2/2 |

The four censored Blunt Pencil fights continued to a terminal event. The archive retains that outcome and both clocks. Across the 30 recordings, combat-log and notification durations differed by at most 1 ms. The recorder captured 64,273 events. Their count and the entire retained tail matched the game's tracker in each fight.

Ominous Sphere lost much more frequently in the renderer than the model predicts for this setup. Across native losses the median incoming Attack / Balloon damage was 83.11M / 16.05M on build 26933131 and 153.03M / 14.12M on 27080706. Across the first pre-fight forecast's 44 simulated losses per build, median incoming direct / all status damage was 31.32M / 74.03M. Native source labels and simulator damage categories differ, so these numbers locate the discrepancy without determining its cause.

For example, build 27080706, Sphere attempt 1, applied 98,880 Balloon stacks at 0.724 s, grew them to 123,392 at 1.318 s and consumed 654,200 at 3.623 s. The corresponding forecast's simulated loss at trial index 11 also applied 98,880 at 0.724 s, but its first pop roll succeeded. The two traces use independent RNG sequences. The archive includes every labeled application, growth, consumption and attack for further comparison. The samples describe these loadouts, and cannot establish game-wide calibration.

## Reproduce the measurement

1. On Windows, use an installation of the specified build, a matching extracted catalog and a **copy** of a pre-fight Steam slot with the target available and victory/defeat notifications enabled. Install development dependencies with `npm ci`.
2. Run the recorder with installation, catalog, copied slot, target ID, horizon, repetition count and a new output directory.

```powershell
node scripts/record-native-fights.js "D:\SteamLibrary\steamapps\common\Rejected Draft" data/steam-catalog.json "D:\test-input\slot-1.json" ominous_sphere 70 8 "D:\test-output\sphere-v0978"
```

The recorder checks the renderer manifest, stages a temporary Windows game runtime, blocks external renderer requests, and gives each repetition a fresh temporary profile. It turns off automatic encounter selection and restores the copied slot's player stats if the store recalculates them. Each combat tick is checked against the fixed stats. The native combat engine and its RNG determine the result. A clock limit classifies an observation for comparison. Recording continues to the actual terminal event. The hard observation timeout fails the attempt if no terminal event arrives.

The [compressed JSONL](evidence/steam-model30-v0978.jsonl.gz) contains one pre-fight forecast and one native observation per line, including numeric setup, seed, full event stream, labeled damage totals, times and censoring. The archive excludes the original slots and commercial binaries. Check it with `node scripts/check-native-series.js`. At model 30, add `--replay` to rerun all 30,000 simulated outcomes.

## Audit coverage

| Items | Delivered |
| --- | --- |
| 1–4 | Build-specific Parry and Overkill, attack implementation fingerprint, separate v0.9773/v0.978 patch fixtures, and compatibility reasons in the decision. Build 27080706 has schema 87, 237 sketches and 18 non-default universe definitions. Its 62 stat definitions and modeled universe fields were compared with the installed renderer. |
| 5–10 | Seeded Madman removals, resampling of borderline helpers, successive redraw unlocks, exact pending Quintessence and softcap ETA, progress-weighted reward ranking, and probability-weighted route outcomes. |
| 11–16 | Large-number generator income and helper scores, explicit zero currency goals, shared Scrap minimum rules, Steam version provenance and conflict detection, and patch-gated Quintessence projections. |
| 17–22 | Lethal event and dominant damage source, checkpoint recovery, offline stat diagnostics, CLI argument validation before writes, and relative catalog ordering across mixed changes. |
| 23–31 | Combat-condition identity, conflicting source detection, strict outcome labels, per-line JSONL recovery, expanded save comparisons, invalidation of stale results, chronological defaults, separate compatibility and blocking messages, and terminal monitor handling. |
| 32–38 | Runtime and bundled catalogs, incremental indexes, paginated and searchable history, mobile comparison tables, archived catalog replay, and automatic notification coverage for 233 named opponents in 17 locales. |
| 39–43 | Versioned native recorder, checked offline help for the Windows package, updated calibration backlog, historical/current repeat measurements and current-build validation across three setups. |
