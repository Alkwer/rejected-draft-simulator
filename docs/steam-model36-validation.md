# Steam model 36 validation

Sixty-four controlled fights on Steam v0.9782 (build 27222381) agree with model 36. They ran on December 28, 2026 in isolated copies of the installed game, with Steamworks disabled and network requests blocked. Each forecast of 1,000 fights was written before its native fight started.

| Scenario | Opponent | Limit | Fights | Forecast W / L / timeout (%) | Native W / L / timeout | Duration inside forecast p10–p90 |
| --- | --- | ---: | ---: | --- | --- | ---: |
| Baseline | Ominous Sphere | 70 s | 8 | 9.1 / 89.1 / 1.9 | 1 / 7 / 0 | 6/8 |
| Counter at 100% | Ominous Sphere | 70 s | 8 | 68.2 / 31.8 / 0 | 6 / 2 / 0 | 7/8 |
| High MultiStrike, Balloon and Varnish | Draftception | 75 s | 8 | 0 / 100 / 0 | 0 / 8 / 0 | 7/8 |
| Medium 2 universe | Step Hero | 75 s | 8 | 0 / 100 / 0 | 0 / 8 / 0 | 6/8 |
| Mixed odds | Step Hero | 75 s | 8 | 29.6 / 70.3 / 0 | 2 / 6 / 0 | 6/8 |
| Block grades | Stonehenge | 75 s | 8 | 96.4 / 0 / 3.6 | 8 / 0 / 0 | 6/8 |
| Frailty vulnerability | Nervous Rock | 75 s | 8 | 49.5 / 50.5 / 0 | 3 / 5 / 0 | 7/8 |
| Block and Brittle | Joan of Art | 75 s | 8 | 45.3 / 54.7 / 0 | 3 / 5 / 0 | 8/8 |

Fifty-three of the sixty-four durations fall inside the p10–p90 range, which covers 80% of simulated fights. No scenario crosses the review threshold, a two-sided exact binomial probability below 1%.

## New scenarios

The last three scenarios test rules added in models 35 and 36. Their player stats were chosen before the fights so that the old and new rules give different forecasts. The table gives the old rules' result for the same fights, from 4,000 simulated fights each.

| Opponent | Old rules: wins | Native wins | Old rules: p10–p90 | Model 36: p10–p90 | Native durations |
| --- | ---: | ---: | --- | --- | --- |
| Stonehenge | 100% | 8/8 | 11.5–18.5 s | 40.2–67.5 s | 45.0–69.0 s |
| Nervous Rock | 0% | 3/8 | 4.1–5.5 s | 9.6–13.8 s | 9.7–12.7 s |
| Joan of Art | 99.8% | 3/8 | 5.8–11.6 s | 10.4–16.0 s | 14.7–15.6 s |

None of these 24 fights ended inside the old rules' range.

Eight fights per scenario detect large errors. They cannot rule out a win rate that is off by 10 or 20 percentage points. The series does not test the Surrealism bonus, the Varnish exemptions or the Purge conversion on purpose. The [engine parity check](engine-parity.md) covers those rules.

## Reproduction

```powershell
npm.cmd run native-suite -- --out native-results --repeats 8 --parallel 4
```

The [model 33 validation](steam-model33-validation.md) describes the method and the options. Five trial recordings of the new scenarios, made while fixing the recorder, are not part of the series. Every scenario now sets its universe, so the results no longer depend on the universe of the active slot. Combat speed, Flow State level and the Inspiration cap still come from the slot.

The [archive](evidence/steam-model36-v09782.jsonl.gz) holds all 159,432 native events with the pre-fight inputs and forecasts. `node scripts/check-native-series.js` checks it with the older series, and `--replay` repeats every simulated outcome.
