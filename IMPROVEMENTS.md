# Simulator improvement register

## Open follow-up

| Build and model | Evidence | Completion criterion |
| --- | --- | --- |
| Steam 27222381 (v0.9782), model 33 | Combat and synthesis rules updated through PR #79; last full controlled native combat series covered model 31 on build 27080706 (four loadouts, including one alternate universe). | Collect repeated native v0.9782 attempts under model 33 across representative loadouts and compare outcome counts, durations and damage sources before claiming full calibration for the new build. |
| Future Steam patches | Encounter rules and catalog identity are versioned. | On each renderer change, review the mechanics diff surfaced on catalog refresh and rerun regression and native comparisons for affected opponents. |

## History

Delivered work, earlier audits and the original numbered proposals are kept in [the improvement history](docs/improvement-history.md).

## Best Work Order

1. Collect a fresh controlled native series on Steam v0.9782 (build 27222381) under model 33 to validate the post-model-31 combat and planner parity changes (including Creative Pivot, Meditation and Temporal Skips). The [model 31 validation report](docs/steam-model31-validation.md) documents the recording harness and baseline comparison format.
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
