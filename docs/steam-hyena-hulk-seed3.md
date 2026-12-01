# Why the seed-3 Hyena Hulk fights ended 1.231 s apart

A background check for the **Lucky Bastard** medal consumed one value from the renderer-wide random stream before the 668 ms combat tick. Moving that draw into or out of the stream reproduced either historical damage signature on **both** Steam builds. The later startup tip and medal checks changed a few logged rolls but did not change the damage totals or lethal event in this experiment.

The original seed-3 pair retained elapsed times, event counts, RNG counts and SHA-256 digests of the native damage and healing totals. Its full events were never written to disk. The first divergence below is directly observed in the new recordings. Its attribution to the historical pair is an inference from the matched signatures and the controlled interventions. [Original measurements](steam-hyena-hulk-26885190-26933131.jsonl)

## Where the fights diverged

Two natural runs on build 26885190 had the same combat inputs at Challenge and the same sequence of player-stat changes during combat. The deferred medal check used draw 18 after 28 logged events in the short run. The corresponding draw in the long run went to the combat renderer. The native call stack pointed to the medal's `checkTrigger` through the game store's 500 ms medal-check timer. The check tests `Math.random() < 1 / 15555554`. It consumed the draw even though the medal did not unlock.

| Native event | Resolution time | Long trajectory | Short trajectory |
| --- | ---: | --- | --- |
| 1–29 | Through the start of the first status tick | All recorded fields identical | All recorded fields identical |
| 30, Inspiration | 668 ms | Roll 27.977%, failed | Roll 30.502%, failed |
| 40, enemy Attack | 800 ms | 417,185 damage to player | 344,028 damage to player |
| 45, Bleed | 800 ms | Hyena added 5 stacks, bringing the player to 14 | Hyena added 4 stacks, bringing the player to 13 |
| 62, Dodge | 1,200 ms | Player rolled 67.194% and took the hit | Player rolled 0.444% and dodged |
| Final damage | 12,446.165 / 11,203.788 ms | Event 1,088, 39.83 million Bleed Recoil to player | Event 1,042, 31.76 million Bleed Recoil to player |

Both trajectories ended in defeat from the player's own Bleed Recoil. The short run recorded 12 recoil applications to the player. The long run recorded 10. The differing random stream changed hits, Bleed and subsequent attacks throughout the fight.

## Cross-build intervention

Both original Windows renderers ran in isolated Electron profiles with copies of the same archived v0.9772 save (SHA-256 `84978b560c5b4c95e2eccbf280983bdefdb44e2d35d3541c2ffc51335cfb2577`). The runs used the original universe, zero active Battle Speedup, seed 3 and the original rendering clock. The separate historical-setup pair matched both setup digests recorded before the original challenges. Automatic shop purchases could still change combat stats between that sample and the first attack. The intervention disabled automatic purchases and applied the same recorded player stats in all eight fights, with two updates after event 1 and one each after events 28 and 30. The archive includes the initial stats and the individual changes.

The experiment varied two things independently. It inserted the early medal draw and moved the later tip and medal draws by two combat-stream draws. For these controls, the recorder isolated the real background callbacks from the seeded stream and consumed the designated values at the specified positions. Combat, presentation draws inside attacks, damage, statuses and terminal events ran through the original game code. The table gives one-based seeded draw positions, including the inserted draws. The first medal check was common to all four schedules.

| Early medal | Later checks | Background draw positions | Events per build | RNG draws through terminal / at readout | Wall time in ms, 26885190 / 26933131 | Historical source totals matched |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Absent | Later | 1, 36, 75, 76 | 1,089 | 741 / 742 | 12,452 / 12,479 | Long |
| Present | Later | 1, 18, 37, 76, 77 | 1,043 | 725 / 726 | 11,231 / 11,236 | Short |
| Absent | Earlier | 1, 36, 73, 74 | 1,089 | 741 / 742 | 12,468 / 12,464 | Long |
| Present | Earlier | 1, 18, 37, 74, 75 | 1,043 | 725 / 726 | 11,227 / 11,229 | Short |

Within each row, **every event matched across builds**, including order, action ID, game timestamp, roll, damage and status fields. Moving only the later checks changed the roll at event 110 in the long trace and the rolls at events 110–111 in the short trace. Their outcomes stayed the same. In all eight controls, one further medal check ran after the tracker finalized the fight and before the result was read. Including it reproduces the historical readout counts.

The terminal game events are **1,242.377 ms** apart. The tracker stores the later of wall-clock finalization and the last resolved event. Relative to the reproduced terminal times, the original 12,454 ms and 11,223 ms logs have finalization delays of 7.835 ms and 19.212 ms. That 11.377 ms difference accounts for the historical **1,231 ms** gap. The tests give no reason to change a Steam combat interval or apply a build-specific timing correction.

## Inspect the evidence

The archive contains 13 independently captured runs: the eight controls, three natural recordings selected for the two trajectories, and one additional natural pair selected by historical setup digest. The additional pair illustrates why a setup digest and an event count alone cannot identify a trajectory. The archive includes every emitted event, the original tracker's retained-tail digest, source locations and seeded draws. The control records also preserve the native source totals in the Decimal representation used for the original digests. [Compressed JSONL evidence](evidence/hyena-hulk-seed3.jsonl.gz)

Run the verifier from the repository root. The second command prints every event of the short trajectory on the newer build. The long reference uses `no-early-medal/late`.

```sh
node scripts/check-hyena-hulk-traces.js
node scripts/check-hyena-hulk-traces.js --events early-medal/early 26933131
```

The recorder attached before Challenge, observed the native tracker's `beginEncounter`, `setResolutionTime`, `beginAction` and `recordOutcome`, then read `getEncounter` after finalization. Each full stream was checked against the native event count and the last 500 retained events. In each JSONL record, `draws` entries contain the source-site index, number of events already emitted, wall-clock milliseconds since start, and sampled value. Site `-1` identifies an inserted control draw. Encounter events carry the game's resolution time in `elapsedMs`. The timing, source locations and draw schedules apply to the two verified build archives. [Build provenance](steam-build-comparison-2026-12-01.md#build-provenance)
