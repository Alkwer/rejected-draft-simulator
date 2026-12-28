# Simulator improvement register

## Open follow-up

| Build and model | Evidence | Completion criterion |
| --- | --- | --- |
| Steam 27222381 (v0.9782), model 33 | Forty controlled native fights in five scenarios agree with the forecasts. See the [model 33 validation](docs/steam-model33-validation.md). | Extend the suite to loadouts it does not cover, such as Meditation buffs, Precise Eraser and high Varnish against other opponents. |
| Steam 27222381 (v0.9782), model 35 | The [engine parity check](docs/engine-parity.md) agrees in 422 of 423 scenarios. In the game the player loses about 1% of the Transcendent Paragon fights in this check, and never in the simulator. | Explain and fix the Transcendent Paragon losses. Rerun the native suite, last completed with model 33. |
| Future Steam patches | Encounter rules and catalog identity are versioned. | On each renderer change, review the mechanics diff surfaced on catalog refresh and rerun regression and native comparisons for affected opponents. |

## History

Delivered work, earlier audits and the original numbered proposals are kept in [the improvement history](docs/improvement-history.md).

## Best Work Order

1. After each Steam patch, refresh the catalog and run `npm run native-suite -- --out <folder>`. Investigate every scenario marked `review`. The [model 33 validation](docs/steam-model33-validation.md) documents the scenarios and the method.
2. Cross-check any resulting mechanic change with another loadout and alternate universe before using it as a general calibration.
3. After each Steam patch, keep old observations tagged with their build, review the catalog and mechanics diff on refresh, and run a fresh comparison on the new build. Track legacy web reference checks separately in the [accuracy backlog](docs/combat-engine-accuracy-backlog.md).

## Notes

The most practical value will not come from a perfect win-rate percentage, but from comparisons:

- build A vs build B,
- Duct target vs Rose target,
- finish New Tone now or redraw,
- booster Franklyn/Vinchy vs New Tone/Vinchy,
- whether the current roll makes sense for the 3rd or 4th Masterpiece.

Therefore every new mechanic should have a test and at least one CLI example showing how it changes the strategic decision.
