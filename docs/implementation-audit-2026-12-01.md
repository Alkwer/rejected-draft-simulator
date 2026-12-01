# December 2026 audit delivery record

The review used Steam model 28 at `0849e5e`. Model 29 contains the decision and replay fixes below. The native calibration campaign deliberately used the model 28 source from the audit commit.

| Audit item | Delivered behavior and verification |
| --- | --- |
| 1 | Target strategy and stop curves honor exhausted victory limits while independent currency goals and conditional redraw forecasts remain available. |
| 2 | Long Farm tests the target after a rare first win, before deciding whether the helper can be repeated. The first-win wait stays in the cost. |
| 3 | Long Farm keeps large historical currency totals in the existing decimal amount representation. An unrelated `1e400` balance preserves the route. |
| 4 | Currency profiles rank progress toward outstanding named balances and distinguish completed goals and helpers with zero relevant payout. |
| 5 | Availability checks and reward projection honor permanent retirements even when a Steam board is partial. |
| 6 | Replay fingerprints preserve the iteration order of object-shaped boards and normalize unrelated fields. |
| 7 | Calibration retains build, patch and save schema. Conflicting provenance and unknown Steam builds are identifiable in tuning exclusions. |
| 8 | Boss-arrival estimates use the improvement obtained through farm steps and report unavailable estimates when progress cannot be measured. |
| 9 | Profile comparisons preserve active settings, goals and ranking preferences. |
| 10 | A confirmation budget without sufficient trials has a separate reason and next action from a measured lack of progress. |
| 11 | Booster alternatives evaluate target availability independently on their projected boards. |
| 12 | Short and long farm searches compare rare first-win helpers with ordinary routes and account for the wait. |
| 13 | Booster advice preserves the limited recommendation for a measured candidate when one exists. |
| 14 | Steam tools share unlock knowledge, including locked and unknown partial-save states, across loadouts and advice. |
| 15 | Older web saves use the shared source selection for player stats throughout analysis. |
| 16 | Calibration flags malformed combat stats and separates invalid observed duration from otherwise usable outcomes. |
| 17 | Partially damaged pins enter recovery and backup handling before replacement. |
| 18 | Damaged historical catalogs produce per-revision warnings. Valid revisions and the current catalog remain browsable. |
| 19 | The offline Steam fallback validates sketch records, including reward collections. |
| 20 | The CLI and web use the same export decoder for raw JSON, base64 and base64url. |
| 21 | Invalid numeric CLI farm, softcap and risk settings produce input errors. |
| 22 | Empty route segments after separators are ignored. |
| 23 | A linked encyclopedia target survives a failed request and retry. Missing targets have an explicit state. |
| 24 | Archive and target loading are independent. Steam tools have retries and preserve newer selections when older requests finish. |
| 25 | Companion verifies local simulator identity before opening or analyzing. Its settings accept an explicit loopback port. |
| 26 | The first verified archive entries are available during a batched cold scan. A completed index reconciles captures and external changes. Historical names and revision metadata share a single catalog read. |
| 27 | The parity-map generator checks current source structure and reproduces the checked-in map with 14 static matches. |
| 28 | The browser suite covers both Chrome and Firefox, including import, failure recovery, persisted history, presets and observation uploads. A separate Windows test installs the shipped script into signed Violentmonkey and uses real GM requests. |
| 29 | The README distinguishes the runtime and development requirements. The CI matrix includes the minimum 20.19.0 development release and Node 24. |
| 30 | The status ledger and CLI examples use the current behavior, including the Steam slot selection example. |
| 31 | Fifteen prospective model 28 trials ran in an isolated copy of Steam build 26933131. Twelve qualified across eight opponents. See the [per-target results](combat-engine-accuracy-backlog.md#model-28-prospective-run-on-2026-12-01). |
| 32 | Exact Steam result matching covers 44 opponents across 17 locales. Unsupported or ambiguous events remain available for manual entry. |
| 33 | The pinned archived web resolver exercises eight checks and eight encounters with repeatable seeded traces, including delayed frames, ties, lethal ordering and reactions. Historical evidence and missing inputs are listed per opponent in the [accuracy backlog](combat-engine-accuracy-backlog.md#archived-web-reference). |
| 34 | Direct and Counter hits expose ordered damage stages, before/after values and deltas. The trace marks ambiguous effective attribution after Varnish or overkill. The native series identifies Balloon versus direct damage in Ominous Sphere for follow-up. |
| 35 | Steam imports retain mechanic fields, units, constants, code fingerprints and five reproducible probes. The diff reports the changed field and affected probe. Old catalogs without a baseline are supported. |
| 36 | The encyclopedia derives countermeasures from the selected catalog's armor, regeneration, Thorns, Opacity, Remedy and dodge fields, alongside known target-specific advice. |
| 37 | The browser saves named loadout presets. The search compares four tool types, enforces branch and trial budgets, and exposes rejected combinations. |
| 38 | Strategy rankings accept a cautious-to-point-estimate preference in the dashboard and CLI. Rankings and comparative profiles share the setting and show the recovery-time crossover for obtaining one victory using p90 fight durations. |
| 39 | Workers reuse deterministic loadout comparisons within an eight-entry, 2 MiB limit. Catalog replacement invalidates the cache. A repeatable benchmark compares identical seeds with one and two workers. |
| 40 | The local library imports multiple saves, deduplicates immutable snapshots, retains tags and decisions, shows recorded values over time and compares stats, currencies, unlocks, boards and same-target win intervals. |
| 41 | JSON, JSONL and CSV imports support snapshot-linked observations. Profiles distinguish setup, build, patch, schema, model and horizon, report unusual durations, expected versus observed wins and an additional-sample estimate. |
| 42 | The Windows x64 packager verifies the pinned Node ZIP, includes the runtime and ships console and graphical launchers. The package smoke test removes system Node from PATH, occupies the preferred port, starts and restarts the server, reads health and catalog, then stops the owned process. |

## Measurements and evidence boundaries

On Windows, the first verified page of an archive with 10,000 synthetic fights was available in 23.6 ms. A concurrent timer fired after 1.5 ms, full indexing took 17.34 s, and a warm list took 7.6 ms. Eight-entry batches keep the interface responsive throughout the full scan. Times vary with disk and CPU load. Reproduce with `node scripts/benchmark-steam-fight-archive.js 100 1000 10000`.

In a controlled loadout workload one repeat took 13 ms after a 101 ms first calculation. Two distinct comparisons took 192 ms sequentially and 102 ms across two workers with identical outputs. The two-worker process used 110 MiB RSS. The benchmark includes one deliberate repeated request. Local diagnostics show how many completed loadout comparisons were reused during the current server session. The default interactive runner continues to serialize work. Reproduce with `node scripts/benchmark-loadout-replay.js`.

For the manager test use Windows with Firefox installed, Mozilla geckodriver v0.36.0, and the signed Violentmonkey 2.50.0 XPI. Run `node scripts/check-firefox-companion.js <geckodriver.exe> <violentmonkey.xpi>`. The harness verifies the XPI checksum, starts an isolated profile, confirms installation through Windows accessibility, adds one match for the local game fixture and verifies a real forecast on an independently assigned loopback port. It never needs a live player save.

The archive resolver has reproducible controlled evidence. The complete historical web renderer and paired pre-fight snapshots with timestamped terminal outcomes remain unavailable. For Steam, one verified renderer produced the current mechanic baseline. The two-build diff test uses a changed fixture until a second verified renderer is available. Model 28 native observations cover eleven distinct setups, of which one has two repetitions. The experiment does not justify a global timing or damage adjustment.
