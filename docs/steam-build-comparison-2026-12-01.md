# Steam combat comparison for v0.9772 and v0.9773

The same importer compared two original Windows Steam releases of Rejected Draft (app 4574820, depot 4574821). The base Battle Speedup capacity rose from 10 to 15 minutes. All 61 stat field definitions, six timing and status constants, five derived combat probes, 236 sketch records and 53 shop upgrades matched. The four fingerprints of minified JavaScript changed.

## Build provenance

Steam's local content log associated the installed builds with their depot manifests. The signed-in Steam client downloaded the historical depot to its separate `steamapps/content/app_4574820/depot_4574821` folder. The current build came from the existing installation. Both game archives and executables matched the SHA-1 records in their respective cached depot manifests.

| Steam build | Game patch | Depot manifest | ASAR size (bytes) | ASAR SHA-1 | Executable SHA-1 |
| --- | --- | --- | ---: | --- | --- |
| 26885190 | v0.9772 | 9075097386527575404 | 147,813,501 | `098b3f5e306637a1b6cc0603f629a3a1394cacb5` | `4e3f003ab4389294813395b42956b0ba2dac4d01` |
| 26933131 | v0.9773 | 8485148022714714099 | 147,863,821 | `0bfd5e2f6365fea7a2dd9bf5c5e025dec578d598` | `87b989e0f7762fb6e79a20a9beeb25c6f3c14a2d` |

Both manifests contained 97 entries, including nine directories and two empty placeholders. Of the 86 files with content hashes, only the executable and ASAR changed. The importer verified the sketch, game store and skill-tree assets in each ASAR against the renderer's embedded SHA-256 manifest. The freshly imported historical sketch and shop records also matched the catalog recorded in commit `2eea5f2`. Both versions declared save schema 87.

## Comparison results

The unchanged constants were 1,001 ms for regeneration, 1,002 ms for status updates, 200 ms for Counter, 0.001 per stack for Slow and Haste, and a 2× attack-delay multiplier for BananaSlip. All stat field base values, displayed decimal precision and suffixes matched. The verified skill-tree assets defined the Battle Speedup base cap in minutes. The comparison reports `fundamentals.maxBattleSpeedup.base` changing from 10 to 15. The same saved character loaded with a 15-minute cap in v0.9772 and a 20-minute cap in v0.9773.

| Probe target | Attack delay with 10 Slow, 5 Haste and BananaSlip (ms, rounded) |
| --- | ---: |
| Dark Tater | 3,517.413 |
| Cursed Marionette | 1,004.975 |
| Hyena Hulk | 1,205.970 |
| Sponge Mob | 1,909.453 |
| Transcendent Paragon | 1,708.458 |

The probes also matched on target stats, immunities and vulnerability, plus 2×-speed timings of 500.5 ms for regeneration and 501 ms for status updates.

The changed fingerprints were `consolidateCombatTick`, the extracted `resolveAttack` wrapper, `applyRegenerationTick` and `applyStatusTick`. In a separate token comparison, each pair of excerpts matched in length, operators, literal values and dot property names. The remaining token differences followed consistent one-to-one identifier substitutions. This comparison covers the four extracted excerpts.

## Paired Hyena Hulk runs

The original executables and renderers loaded copies of the same archived v0.9772 Steam save in separate Electron profiles. Each attempt started from a fresh copy of the slot. The bootstrap disabled Steamworks and the overlay and blocked external renderer requests. Auto-Challenge, Auto-Retry, Randomizer and Victory Lap were disabled before the test fight. The runs used the original universe and zero seconds of active Battle Speedup.

The game store started each fight through its `challengeSketch` action. Each pair used the same renderer-wide `Math.random` sequence, with the seed in the table and the recurrence `state = (1664525 * state + 1013904223) >>> 0`, scaled by `2 ** 32`. The real renderer clock and frame scheduling remained in use. The game's own encounter log supplied outcome, duration, event count and total damage by source.

| Seed | v0.9772 duration (s) | v0.9773 duration (s) | Native events, old / new | Renderer RNG calls, old / new | Damage totals by source |
| ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 12.462 | 12.447 | 1,090 / 1,090 | 755 / 755 | Identical |
| 2 | 12.007 | 12.008 | 1,074 / 1,074 | 748 / 748 | Identical |
| 3 | 12.454 | 11.223 | 1,089 / 1,043 | 742 / 726 | Different |

All six accepted fights ended in defeat. An earlier seed-3 pair was excluded after five player-stat differences were detected. Disabling the protocols before dismissing the splash screen recovered matching combat stats for the repeated pair. The two versions then consumed different numbers of RNG draws despite the same seed. A subsequent event-by-event replay isolated the early Lucky Bastard medal draw and reproduced both damage signatures on both builds. [Seed-3 investigation](steam-hyena-hulk-seed3.md) Each native log retained the last 500 events and fight-wide source totals. The six records include SHA-256 digests of the source totals after sorting object keys. [Paired encounter measurements](steam-hyena-hulk-26885190-26933131.jsonl)

The existing archive also identifies the v0.9772 build in its forecast metadata and preserves a historical pre-fight save. Earlier v0.9772 observations cover one prospectively timed defeat and two defeats reconstructed from a post-fight save. [Historical Hyena Hulk observations](combat-engine-accuracy-backlog.md#hyena-hulk-observations-checked-on-2026-11-30)

## Reproduce the catalog comparison

Supply the historical depot folder and current installation separately. The Steam console command `download_depot 4574820 4574821 9075097386527575404` retrieves the older depot when the account can access it. Verify the SHA-1 values above before importing. A separate depot download lacks an installation ACF manifest, so the importer's historical `buildId` is null. The depot manifest and the matching file hashes establish the historical build ID.

```powershell
Get-FileHash -Algorithm SHA1 (Join-Path $historical 'resources/app.asar')
Get-FileHash -Algorithm SHA1 (Join-Path $current 'resources/app.asar')
Get-FileHash -Algorithm SHA1 (Join-Path $historical 'Rejected Draft.exe')
Get-FileHash -Algorithm SHA1 (Join-Path $current 'Rejected Draft.exe')

$scratch = 'tmp/steam-two-builds'
$olderCatalog = Join-Path $scratch 'verified-older.json'
$newerCatalog = Join-Path $scratch 'verified-newer.json'
node src/update-data.js --steam-dir $historical --data $olderCatalog --no-offline
node src/update-data.js --steam-dir $current --data $newerCatalog --no-offline

@'
import { readFileSync } from "node:fs";
import { diffCatalogs } from "./src/catalog-history.js";
import { diffSteamCombatMechanics } from "./src/combat-mechanics-snapshot.js";
const read = file => JSON.parse(readFileSync(file, "utf8"));
const [older, newer] = process.argv.slice(2).map(read);
console.log(JSON.stringify({
  catalog: diffCatalogs(older, newer),
  mechanics: diffSteamCombatMechanics(older.combatMechanics, newer.combatMechanics)
}, null, 2));
'@ | node --input-type=module - $olderCatalog $newerCatalog
```
