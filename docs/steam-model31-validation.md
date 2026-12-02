# Steam model 31 validation

## Ominous Sphere

The renderer on Steam build 27080706 independently rolls a 25% chance of Hypnotize after a successful Balloon pop. The stack award is sampled uniformly from zero through the smaller of 100 and the floored cube root of the popped stacks. Hypnotize immunity blocks the award, and the total is capped at 1,000. Model 30 simulated the pop damage but omitted this roll. A redirected player attack can deal far more damage than the Sphere's own attack.

All twelve archived Sphere fights were checked. The native tracker labels both ordinary incoming hits and player self-attacks as Attack. We distinguished the attacker and recipient and used the damage event's requested amount, including overkill, for comparison with the model's trace. The following values are mean incoming damage per fight, in millions. The last column counts individual stack awards across each series.

| Build and series | Fights | Enemy Attack | Player Attack to self | Balloon damage | Balloon → Hypnotize events |
| --- | ---: | ---: | ---: | ---: | ---: |
| 26933131, archived | 4 | 31.73 | 51.47 | 16.36 | 18 |
| 27080706, archived | 8 | 24.72 | 101.62 | 13.45 | 38 |
| 27080706, independent baseline | 6 | 25.83 | 78.88 | 15.54 | 28 |
| 27080706, Counter control | 4 | 18.43 | 8.58 | 11.42 | 12 |

## Independent measurements

Each forecast was written before starting the native fight. All 16 attempts used the installed renderer and a fresh copy of the slot, with zero changes to effective player stats during a combat tick. The baseline reproduces the player and encounter assumptions from the archived v0.978 Sphere series. The Counter control changes only player Counter, from 1.29575% to 100%. The Draftception stress case sets player MultiStrike to 200%, Balloon to 12,000% and Varnish to 250%. The Step Hero case uses the Medium 2 universe. These are controlled experimental setups. Multiple changes in the stress case preclude attribution to a single stat.

| Setup | Limit | Attempts | Forecast W / L / timeout (%) | Native W / L / timeout | Duration inside forecast p10–p90 |
| --- | ---: | ---: | --- | --- | ---: |
| Ominous Sphere, baseline | 70 s | 6 | 7.85 / 87.92 / 4.23 | 0 / 6 / 0 | 5/6 |
| Ominous Sphere, Counter control | 70 s | 4 | 68.05 / 31.95 / 0 | 4 / 0 / 0 | 3/4 |
| Draftception, high stacks and Varnish | 75 s | 3 | 0.03 / 99.97 / 0 | 0 / 3 / 0 | 3/3 |
| Step Hero, Medium 2 | 75 s | 3 | 0 / 100 / 0 | 0 / 3 / 0 | 2/3 |

Model 30 forecast 4.94% losses for the original v0.978 Sphere series. The model 31 result and its timing are substantially closer for this loadout. Three to six attempts per setup leave considerable sampling uncertainty. The results apply to the stated builds and loadouts.

## Reproduction

The [model 31 archive](evidence/steam-model31-v0978.jsonl.gz) contains all 48,155 native events, the effective pre-fight inputs and the pre-fight forecasts. The [original model 30 series](steam-audit-2026-12-02.md) remains available. Run `node scripts/check-native-series.js` to validate both archives and nine [versioned duration and damage references](../fixtures/native-combat-regressions.json). Add `--replay` to rerun all 46,000 simulated outcomes. CI runs the short check on changes and the full replay weekly.

To repeat a native control, use the recorder command in the model 30 report with an unaltered copy of a native Steam slot. The optional final argument is a JSON file with numeric `playerStats` overrides and an optional `universeId`. Use the numeric fields of the corresponding archived forecast's player and its recorded universe. The recorder applies experimental settings only in its temporary runtime and retains the actual setup and clocks used.
