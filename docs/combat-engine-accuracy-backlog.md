# Combat Engine Accuracy Backlog

Priority 26 is a parity backlog for moving the simulator closer to the current game combat engine. The current slice starts with observability, because every later mechanic fix needs a way to compare one simulated fight against the game step by step.

## Full Steam edition

See the [model 30 controlled measurements](steam-audit-2026-12-02.md) for the repeated Step Hero and Ominous Sphere fights on builds 26933131 and 27080706, and Blunt Pencil on 27080706.

The catalog shipped here covers build 26933131, game v0.9773 and save schema 87. The 236 sketch records, 53 shop upgrades and modeled universe parameters match the previous reference build 26885190. Use the [Steam fight log](../README.md#compare-a-steam-fight) to extend the prospective samples below. Each completed entry pairs a pre-fight save with its target, catalog metadata, universe, seed, trial count, horizon and observed result. The archive groups repeated attempts with matching setups and shows the expected and observed counts. Keep exports and local observations private unless deliberately prepared for sharing.

The build's combat store resolves a pending Counter as a full attack, permits one queued counter per turn and prevents a counter from triggering another. Targeted traces cover these rules, the per-effect tick order across both fighters, Disease Spread, Energy Wave with Varnish and intercepted Inspiration. These comparisons use synthetic fights and the installed build's code.

### Hyena Hulk observations checked on 2026-11-30

On November 30 the local archive held three pending forecasts, and the inspected v0.9773 slot had no Hyena Hulk on its board or in its retained notifications. These sources contained zero verified repetitions at that time.

| Reference and inputs | Observed wins | Forecast wins | Observed durations | Forecast median | Forecast p10–p90 | Durations within range |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| Build 26885190, model 22 replay of a shared **post-fight** snapshot, original universe, 300 s limit | 0/2 | 0/1,000 | 6.303 s and 6.928 s | 6.280 s | 5.649–6.913 s | 1/2 (50%) |
| Build 26885190, archived model 8 forecast made 6.002 s **before** a separate fight | 0/1 | 0/1,000 | 12.410 s | 13.627 s | 12.382–14.874 s | 1/1 (100%) |

The two retrospective losses share an unverified starting setup. The separate prospective observation has a verified start and retains only the forecast summary. These form separate groups from the current build.

### Hyena Hulk prospective run on 2026-12-01

The copied Windows executable ran the original build 26933131 Electron game and its unmodified renderer with a separate user data and session directory. The test bootstrap disabled Steamworks initialization and the Steam overlay before loading the game. A copy of the active slot supplied the initial state. Game UI actions took place in the isolated process. The live game process continued its own session independently.

The archive linked five native game defeat notifications to forecasts captured before pressing Challenge. Each forecast used model 26, original universe, 2,000 trials and a 300 s horizon. The encounter setup was identical across the five accepted observations. These observations exercise the game combat engine and the monitor in an isolated Electron run. Steam client, cloud and overlay behavior remain outside the experiment.

| Attempts | Observed win / loss / timeout | Expected wins / losses / timeouts | Observed times (s) | Observed median (s) | Forecast median (s) | Inside individual forecast p10–p90 |
| ---: | --- | --- | --- | ---: | --- | ---: |
| 5 | 0 / 5 / 0 | 0 / 5 / 0 | 7.057, 7.370, 7.405, 8.599, 8.614 | 7.405 | 8.587–8.588 | 4/5 |

The forecasts' p10 values ranged from 7.359 to 7.362 s and their p90 values ranged from 9.664 to 9.789 s. The sixth defeat took 9.841 s and stayed outside the group because the slot showed a shop purchase and an attack stat change. The observed median was about 1.18 s faster than the forecast medians in this setup. Five losses cover one setup and contain no censored observations. A larger sample is needed before changing combat timing.

The notification monitor validates result-time setup, documented victory rewards and continuous notification coverage before including an observation. Historical automatic imports lacking the current setup verification remain available in the archive and are excluded from grouped calibration. Current Steam result templates and names were verified against the installed renderer's manifest for 44 sketches across 17 locales. Result matching requires the exact localized victory line or defeat line with the verified cooldown format. Training dummies and ambiguous or unsupported notices remain available for manual entry.

### Model 28 prospective run on 2026-12-01

The original renderer from build 26933131 ran in a separate Electron profile with Steamworks unavailable and external renderer requests blocked. An existing copy of a slot supplied the starting state. Auto-Challenge, Auto-Retry, Randomizer and Victory Lap were disabled for manual selection. Each 2,000-trial forecast was committed to the local observation directory before Challenge, using the combat model from commit `0849e5e` and the original universe. The extended name table was used for both series. The stricter cooldown parser was also used for Step Hero and Ominous Sphere.

| Target | Attempts / accepted | Forecast horizon | Forecast win / loss / censored among accepted | Observed terminal results and notification times (s) | Individual duration range |
| --- | ---: | ---: | --- | --- | --- |
| Dark Tater | 2 / 1 | 60 s | 100% / 0% / 0% | Win 8.017 | Within p10–p90 |
| Hyena Hulk | 2 / 2 | 60 s | 0% / 100% / 0% in each | Loss 8.533, loss 9.742 | Both within p10–p90 |
| Blunt Pencil | 2 / 1 | 60 s | 99.25% / 0.75% / 0% | Win 26.731 | Within p10–p90 |
| Cursed Marionette | 2 / 1 | 60 s | 99.35% / 0.65% / 0% | Win 9.754 | Within p10–p90 |
| Sponge Mob | 2 / 2 | 10 s | 2.35–2.85% / 0% / 97.15–97.65% | Win 18.246, win 20.908 | Both beyond horizon |
| Awakened Paragon | 2 / 2 | 5 s | 0% / 0% / 100% in each | Loss 15.694, loss 19.020 | Both beyond horizon |
| Step Hero | 2 / 2 | 75 s | 28.95–31.55% / 68.45–71.05% / 0% | Loss 28.755, loss 45.794 | One below p10, one above p90 |
| Ominous Sphere | 1 / 1 | 70 s | 48.70% / 5.15% / 46.15% | Loss 23.077 | Below p10 |

The monitor accepted 12 of 15 attempts. The first Dark Tater, Blunt Pencil and Cursed Marionette results reported setup changes and remain outside the comparison. Five of eight uncensored notification durations were inside their individual p10–p90 interval. The four horizon-censored observations count as survival past the forecast horizon, while the terminal winner and time stay available in the archive. Step Hero was the only repeated setup with two accepted fights. The ten other accepted fights each represent a distinct setup. The archive preserves the exact setup and seed for each attempt.

The native combat log supplied a second time source for 11 accepted attempts. It matched notification time within 2 ms and retained the complete action timeline only for Dark Tater (371 events). The other available logs retained the last 500 events and fight-wide labeled source totals. No manually timed fights enter this comparison.

Ominous Sphere is the next damage comparison to investigate. Its loss at 23.079 s in the native log falls below the simulated loss-only p10 of 35.081 s across 103 losses. The native log attributed about 105.75 million incoming damage to Attack and 5.04 million to Balloon. In the exact model 28 replay, the median loss attributed about 32.15 million incoming damage to direct hits and 72.17 million to status damage. The nearest simulated loss by duration attributed 86.56 million to Balloon alone. Source labels and accounting differ between the two engines, and the retained native log covers 500 of 1,605 events. Repeat the matched Ominous Sphere attempt and compare timestamped Balloon application, growth and consumption alongside the direct attacks before changing those mechanics. Step Hero’s two losses were on opposite sides of its expected duration range and both logs attributed the incoming damage to direct attacks.

### Steam build change checks

The Steam catalog import records a versioned mechanics snapshot under `combatMechanics`. It includes renderer fields and displayed units, timing and scaling constants, source fingerprints for the attack resolver and three other combat functions, and representative timing inputs for five targets. Catalog history preserves the complete snapshot for each revision. An older catalog with no snapshot reports `baseline-missing`. A changed fingerprint flags a source change, which can include minifier changes. An unrecognized extraction is stored as absent data.

Run `npm run update-data -- --history` to list previous catalog revisions and `npm run update-data -- --mechanics-diff <revision>` to compare a previous snapshot with the current one. Use the same `--data <catalog.json>` for each command if the update uses a separate catalog file.

The build 26933131 import found 61 stat field definitions, four function fingerprints and six constants including 1001 ms regeneration, 1002 ms status updates, 200 ms Counter delay and the 2× BananaSlip attack delay. A second import reproduced the baseline. A controlled candidate changed the status interval from 1002 to 1010 ms and the Slow scale from 0.001 to 0.002 per stack. The comparison reported both changes, the affected derived timing fixtures and changes to a displayed unit and selected function fingerprints. Imports of the verified v0.9772 and v0.9773 renderers also detected a change in the base Battle Speedup capacity from 10 to 15 minutes. [Build comparison and paired fights](steam-build-comparison-2026-12-01.md)

### Steam archive scaling

Run `node scripts/benchmark-steam-fight-archive.js` to build disposable synthetic archives and time a cold list, warm list, comparisons and monitor refresh. The Windows runs below used archives with one completed forecast and one result per entry. Times are milliseconds and vary with background I/O.

| Entries | Previous warm list | Indexed warm list | Previous comparisons | Indexed comparisons | Previous monitor refresh | Indexed monitor refresh |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 94.2 | 0.3 | 101.1 | 1.6 | 90.4 | 0.6 |
| 1,000 | 881.6 | 0.5 | 899.6 | 5.9 | 1,165 | 1.0 |
| 10,000 | 8,627.2 | 2.5 | 12,789.2 | 57.2 | 7,869.3 | 8.7 |

Publishing captures and result revisions through the running server updates the affected index entry. Direct detail reads verify the saved files and cause repairs or unreadable entries to surface in the list. A background recheck starts after one minute and reads external file changes and corruption in batches. A cold scan still opens each entry. At 10,000 entries the observed cold reads took 8.3–15.3 s across the two runs.

## Archived web reference

- Source: https://kuzzigames.com/rejected_draft/
- Captured: 2026-05-23
- Main asset: `main-B8xwsW5G.js`
- Sketch data asset: `data-sketches-BTox30FG.js`
- Store asset: `game-store-fxPIKm8H.js`
- Save version: `52`
- Reference extraction: `docs/combat-engine-reference.md`
- Simulator parity map: `docs/combat-engine-parity-map.md`

With the captured main and store assets in the ignored `tmp/` directory, rebuild the archived reference and parity map using the pinned capture metadata:

```powershell
npm.cmd run combat-reference -- --metadata docs/combat-engine-reference-source.json
npm.cmd run combat-parity
```

## Started Slice

- Added status-state delta tracing per fight event.
- Added optional ordered RNG tracing for one fight.
- Added RNG decision metadata for percent rolls, range rolls and status stack rolls.
- Added mechanic trace entries for Leap blocking, Remedy clears, Balloon pops and Hot Potato branch/pass transitions.
- Added defensive mechanic trace entries for dodge, parry, block, armor and absorb.
- Added offensive mechanic trace entries for base damage roll, Inspiration, execute, crit, glancing blow and golden luck.
- Added damage modifier trace entries for Curse, Frailty, Brittle and Electrocute, including before/after damage values.
- Added post-hit trace entries for Energy Wave on-hit damage, Brittle stack growth and lifesteal healing.
- Added survival/reactive trace entries for Varnish restores, Counter damage and Thorns damage.
- Added post-hit status mutation trace entries for Exacerbate, Resonance and Purge.
- Added tick trace entries for regen, freeze damage, Energy Wave periodic ticks and status growth.
- Added per-hit `damageEvents` trace entries with requested/applied/overkill damage, side/source and source tags for direct modifiers, periodic status damage and reflected damage.
- Added Markdown/CLI trace formatting for `damageEvents` so direct/status/reflected damage applications are visible outside raw JSON.
- Added Markdown/CLI before/after rendering for regen and status growth mechanics so tick traces show the starting value, delta and final value.
- Added a generated combat reference document from the current minified `game-store-fxPIKm8H.js` bundle, covering status caps, Varnish survival, direct damage resolution and full attack resolution.
- Added a generated combat parity map that compares the extracted game reference against `src/combat.js` and lists current matched mechanics, gaps and mechanics that still need real-fight confirmation.
- Fixed Hypnotize so it redirects into a normal mitigated self-attack path instead of applying raw attack self-damage.
- Fixed Curse so it is end-of-turn reflection after Bleed recoil and before Lifesteal, not a direct-hit damage multiplier.
- Fixed Hot Potato turn order so Multistrike count is rolled before the Hot Potato branch, matching the extracted attack resolver.
- Fixed direct damage modifier order so Electrocute is calculated from post-mitigation damage before Frailty and Brittle are added.
- Fixed Energy Wave so hits grant stacks only; damage is dealt by periodic stack consumption.
- Replaced elapsed-time combat ticks with game-like regen/status tick clocks: regen every 1001ms and status every 1002ms in simulator seconds.
- Fixed Haste and Slow timing scale to 0.1% per stack, matching the bundle attack delay formula.
- Moved Inspiration stack rolls from post-hit self-buffs to the status tick, matching the current `qn` status tick block.
- Replaced immediate Counter damage with a delayed pending effect scheduled 0.2s after the triggering hit, then resolved through the direct damage pipeline.
- Matched the archived web periodic effect sequence, including EnergyWave before Inspiration and both sides before advancing to the next effect.
- Routed archived web Counter through the flagged attack turn, with one queue entry per triggering turn and no follow-up Counter from the queued turn.
- Added `--trace-rng` to the CLI so a trace can show random decisions without changing normal simulation output.
- Added a `--fight-fixture` single-fight parity comparator that runs one deterministic simulator trace against an observed fight fixture and compares outcome, duration, final HP, damage breakdown and optional intermediate events.
- Added a read-only companion endpoint and Tampermonkey button for `Capture fight fixture`, which builds a downloadable fixture and runs the same parity comparison from the live game page.
- Added a companion save-history fallback: with `Combat Logging` enabled the endpoint prefers saved combat logs, and without a log it can still infer a basic observed win/loss from recent save deltas.
- Added capture diagnostics to downloaded fixtures and tightened the companion save-history sampler to 250ms plus read-only save-write observation.
- Added focused tests for trace status deltas, RNG output, offensive/defensive mechanic traces, damage modifiers, detailed damage events, Markdown damage event output, post-hit mechanics, survival/reactive mechanics, post-hit status mutations, tick mechanics, combat reference extraction, combat parity map generation, CLI export behavior and single-fight parity fixtures.

This does not claim full combat parity yet. It gives us the instrumentation needed to verify later fixes against real fights.

## How To Use

Run a one-fight trace with RNG decisions:

```powershell
npm.cmd run simulate -- --save C:\path\to\save.txt --target duct --trace-fight --trace-rng --trace-seconds 10 --export json
```

Run a real/observed single-fight parity fixture:

```powershell
npm.cmd run simulate -- --save C:\path\to\save.txt --target duct --fight-fixture C:\path\to\fight-fixture.json --trace-rng --trace-seconds 20 --export markdown
```

From the live game page, install `companion/rejected-draft-companion.user.js`, start the local server, enable `Combat Logging` in game options, finish or attempt a fight, then press `Capture fight fixture`. The companion sends the current save, read-only combat-log candidates and recent in-memory save history to `/api/companion/fight-fixture`, shows the parity result, and exposes a `Download fixture JSON` link.

Minimal fixture shape:

```json
{
  "id": "duct_observed_attempt_001",
  "targetId": "duct_taped_banana",
  "observed": {
    "outcome": "loss",
    "seconds": 37.42,
    "playerHp": 0,
    "enemyHp": 1.28e12,
    "damageBreakdown": {
      "player": { "direct": 9.8e12, "total": 9.8e12 },
      "enemy": { "direct": 2.1e12, "status": 4.5e11, "total": 2.55e12 }
    },
    "events": [
      { "event": "attack", "time": 1.9, "enemyHp": 3.29e12 },
      { "event": "tick", "time": 2.004, "enemyHp": 3.28e12 }
    ]
  }
}
```

If the fixture also contains `player` and `enemy`, those stats override the save/target stats for the parity run. Without those fields, the comparator uses the selected save stats and target data.

Relevant JSON fields:

- `events[].statusDelta.player` and `events[].statusDelta.enemy` show status changes since the previous event.
- `events[].rng[]` lists ordered RNG calls made during that event.
- Each RNG entry has `index`, `label`, and `value`.
- Percent rolls also include `chance`, `threshold`, and `success`.
- Range rolls also include `min`, `max`, and `result`.
- Status stack rolls also include `totalChance`, `guaranteedStacks`, `fractionalChance`, and `stacks`.
- `events[].mechanics[]` lists important combat decisions such as Leap blocking, Remedy clearing, Balloon popping, Hot Potato branch/pass transitions, dodge/parry resolution, block/armor/absorb mitigation, offensive multipliers, direct damage modifiers, post-hit effects, survival rolls, reactive damage, post-hit status mutations and tick mechanics.
- `events[].damageEvents[]` lists each HP-changing damage application with `side`, `source`, `requestedDamage`, `appliedDamage`, `overkillDamage`, HP before/after values and tags such as `direct`, `crit`, `execute`, `frailty`, `brittle`, `electrocute`, `periodic`, `Burn`, `reflected`, `counter`, `thorns` and `overkill`.
- Counter now appears in two trace steps: `counter_scheduled` during the triggering attack, then a later `pending_effect` event with the actual Counter damage.

Markdown traces include `Damage Events`, `Mechanics` and `RNG` columns, limited to the first few entries per event so the table stays readable. Regen and status growth mechanics render as `before +delta ->after` when the trace includes the starting value.

## Known Limitations

- RNG labels are simulator-side labels. The random order is now visible, but still needs to be compared against the current minified bundle.
- Each static map result covers a named check. A check is unverified when its required extracted code is missing.
- The simulator advances one tick deadline at a time. The archived web loop processes all due attacks before regen and status catch-up batches, so delayed frame handling can produce different event order.
- The static and regression checks cover the archived web periodic sequence and flagged Counter dispatch. Exact RNG consumption and lethal interactions still require comparison with observed fights.
- Mechanic traces do not yet cover every system. Remaining trace gaps should be found from current bundle extraction and real fight comparisons.
- Each landed direct or Counter damage event carries ordered simulator stages with before, after and delta values. The effective split is marked unresolved after overkill or Varnish, where clipping or healing changes the applied amount. Sequential deltas reflect the simulator's order of operations. The game telemetry can use different source labels.

## Legacy web verification tasks

This section preserves the findings and open questions from the original audit. Active combat verification covers the Steam edition.

The 2026-12-01 check found 41 exported schema-52 saves and five relevant game modal captures from the later `main-Dmswlyp_.js` build. The saves contain zero matching structured combat logs. The modals preserve reverse event indices and some damage labels, with no verified pre-fight setup or individual event timestamps. Four exports attributed to the pinned `main-B8xwsW5G.js` build lack completed fight evidence. Outcome and event evidence from the later assets stays separate from the pinned engine reference.

| Target | Observed in the later web build | Remaining evidence for the pinned build |
| --- | --- | --- |
| Duct-Taped Banana | One loss in 22 s, 256/256 event indices, including six Banana Peel slips | Pre-fight setup, RNG and post-slip timing |
| Rose Window | One loss in 81.7 s, 394/500 event indices retained | Complete sequence and pre-fight setup |
| Mobius Strip | Two losses in 2.9 and 39.1 s, 56/56 and 418/500 event indices | Complete sequences and pre-fight setups |
| Abe Linkin | No local observation found | Completed fight with pre-fight setup |
| Vinchy | One loss in 16.8 s, 193/193 event indices | Pre-fight setup and event timing |
| Joan of Art | No local observation found | Completed fight with pre-fight setup |
| Freedraw Kahlo | No local observation found | Completed fight with pre-fight setup |
| Transcendent Paragon | No local observation found | Completed fight with pre-fight setup |

The original main and store modules reproduced all seven extracted sections. The extraction is sufficient for static checks. Running the exact old browser renderer requires missing dependencies, including the skill tree, sketch and locale modules. Git history did not have these bundle files. The official asset URLs returned 404 for the pinned main, store and sketch modules. Wayback has a nearby HTML capture and some vendor files, with no successful capture found for the pinned sketch or skill-tree modules. Local Chrome, Edge and Firefox cache reads returned `EPERM` while checking asset keys.

### Controlled execution of the archived web resolver

Run the check with local copies of the pinned game store and vendor assets.

```powershell
node scripts/check-archived-web-combat.js --store C:\path\to\game-store-fxPIKm8H.js --vendor C:\path\to\vendor-CVzstabW.js
```

The script verifies both decoded SHA-256 digests before execution and accepts gzip copies of the inputs. It uses no game saves, makes no downloads and writes no files. The report lists each target and the eight assertions, and the command exits nonzero if an asset or assertion fails. The game assets are supplied separately from the repository and CI. Add `--trace` to print the original events for all eight targets, grouped by the supplied frame timestamp, with HP after each frame and the RNG probe call sites. Supply `--seed` to replay a different controlled random sequence. The report totals effective HP lost when a single game-labeled damage event explains the change to that fighter and counts mixed damage frames separately. Individual multipliers of an archived game hit remain unattributed.

The original store's `consolidateCombatTick` and 34 dependent declarations were extracted by JavaScript scope. The test used the original Decimal export from the archived vendor asset, the repository's later `main-Dmswlyp_.js` catalog as the encounter input and a getter for controlled state. The original resolver, attack functions and tick functions ran unchanged. The runner supplies frame timestamps, a fixed processing clock and a seeded random stream. Two complete runs with the default seed produced byte-identical trace reports. [Archived vendor asset](https://web.archive.org/web/20260522221241id_/https://kuzzigames.com/rejected_draft/assets/vendor-CVzstabW.js)

All eight named targets produced events under the original resolver with a controlled player and 20 ms frames, up to 15 simulated seconds. These are execution checks of the archived combat code with supplied inputs. The game UI, original sketch catalog, final outcome handler and verified historical starting states remain outside their scope.

| Mechanic | Static or observed evidence | Pending |
| --- | --- | --- |
| Catch-up after a delayed frame | A frame at 3006 ms ran six due attacks before three regeneration ticks per side, then set the regeneration and status deadlines to 3003 and 3006 ms. The simulator schedules individual deadlines. | Measure the effect of real delayed frames in a timestamped game trace. |
| RNG consumption | The probe recorded both Multistrike draws before the Hot Potato draw. The same stream supplied the damage presentation ID before Counter and for repeated hits. Duct's modal independently records Banana Peel slips in the later build. | Compare the complete game RNG sequence across more branches and states. |
| Simultaneous hits | Controlled exact ties ran the player attack first and a due Counter before a scheduled attack. With lethal hits on both sides, the first attack ended resolution before the tied enemy attack. | Verify real concurrent events and the final outcome handler with a timestamped game trace. |
| Lethal periodic effects | A single original status tick ran both sides' lethal Burn and skipped their later Plague damage, leaving both raw HP values below zero. Duct, Mobius, Rose and Vinchy have named periodic or recoil damage in their later logs. | Observe final outcome selection and the last effects in full game traces. |
| Counter and Thorns | A controlled hit applied Bleed and triggered Thorns. Counter fired 200 ms later at 1× speed, applied its attack and recoil, and queued no further Counter. | Compare dispatch and lethal reflection with matched starting stats in full game traces. |
| Side-specific caps | With 119 Inspiration and three stacks added on each side, a player cap bonus of 20 yielded player 120 and enemy 122. The checked simulator rules agree. | Verify caps and the player fundamentals bonus against observed stack changes. |

The generated map now reproduces 14 matches. Its cadence and BananaSlip checks run controlled simulator fights, and the regular test suite compares the generated document with the committed report. The event scheduling distinction under delayed frames still applies. The recorded web modals preserve damage for named applications such as Burn and Bleed Recoil. Exact allocations among stacked historical direct-hit multipliers require finer game telemetry.
