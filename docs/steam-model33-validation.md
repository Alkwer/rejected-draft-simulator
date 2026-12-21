# Steam model 33 validation

Forty controlled fights on Steam v0.9782 (build 27222381) agree with model 33. They ran on December 21, 2026 in isolated copies of the installed game, with Steamworks disabled and network requests blocked. Each forecast of 1,000 fights was written before its native fight started.

| Scenario | Opponent | Limit | Fights | Forecast W / L / timeout (%) | Native W / L / timeout | Duration inside forecast p10–p90 |
| --- | --- | ---: | ---: | --- | --- | ---: |
| Baseline | Ominous Sphere | 70 s | 8 | 9.4 / 89.5 / 1.2 | 1 / 7 / 0 | 7/8 |
| Counter at 100% | Ominous Sphere | 70 s | 8 | 68.5 / 31.5 / 0 | 5 / 3 / 0 | 6/8 |
| High MultiStrike, Balloon and Varnish | Draftception | 75 s | 8 | 0 / 100 / 0 | 0 / 8 / 0 | 5/8 |
| Medium 2 universe | Step Hero | 75 s | 8 | 0 / 100 / 0 | 0 / 8 / 0 | 6/8 |
| Mixed odds | Step Hero | 75 s | 8 | 30.4 / 69.6 / 0 | 4 / 4 / 0 | 6/8 |

Thirty of the forty durations fall inside the p10–p90 range, which covers 80% of simulated fights. No scenario crosses the review threshold, a two-sided exact binomial probability below 1%.

Eight fights per scenario detect large errors, such as the missing Hypnotize roll of model 30 against Ominous Sphere. They cannot rule out a win rate that is off by 10 or 20 percentage points. The results cover these opponents and stats.

The player stats repeat the archived v0.978 series. Combat speed, Flow State level and Inspiration cap come from the slot copied on the day of the run, so forecasts differ slightly from the [model 31 results](steam-model31-validation.md).

## Reproduction

```powershell
npm.cmd run native-suite -- --out native-results
```

The suite reads the scenarios in [fixtures/native-suite.json](../fixtures/native-suite.json), copies the active slot and leaves the original unchanged. `--only baseline,counter` limits the scenarios, `--repeats` changes the fights per scenario and `--parallel` runs up to four isolated games at once. The recorder clears the opponent's victory count inside the isolated copy because the game refuses to challenge a sketch at its victory limit.

The run writes `evidence.jsonl.gz` and `summary.json`. The exit code is 0 for agreement, 2 when a scenario needs review and 1 when a recording failed.

The [archive](evidence/steam-model33-v09782.jsonl.gz) holds all 105,616 native events with the pre-fight inputs and forecasts. `node scripts/check-native-series.js` checks it with the older series, and `--replay` repeats every simulated outcome.
