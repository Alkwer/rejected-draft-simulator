# Rejected Draft Simulator

Local Monte Carlo combat simulator for the full Steam edition of Rejected Draft. The included catalog covers **v0.9782, Steam build 27222381, save schema 88**. It contains 233 sketches, four training dummies and 53 stat upgrades.

The Steam edition is the maintenance target. The original browser game and its companion are archived. The local browser dashboard remains the interface for Steam saves.

The dashboard reads your active Steam slot and never writes to it. It shows:

- the next move and the odds for every opponent on your board
- farms, redraws and loadouts that make a chosen target beatable
- which preset, redraw settings and redraw time earn the most Quintessence
- how recorded fights and runs compare with their forecasts

![Current board with win chances and the recommended next move](docs/images/now.png)

![Win chance against one opponent as attack grows](docs/images/win-chance-by-stat.png)

The screenshots use a made-up save. With the game installed, the dashboard shows its sketch drawings instead of letters.

## Requirements

- Node.js 22 or newer for the simulator. For development and linting, use Node.js 22.13+, 24+ or 26+. Node.js 20 reached end of life in April 2026 and is no longer tested.

## Start

Run the local web UI on Windows by double-clicking:

```text
Start Simulator.cmd
```

The portable Windows x64 ZIP is attached to each [release](https://github.com/Alkwer/rejected-draft-simulator/releases) and to successful Windows CI runs. It includes Node and the runtime catalog. Extract it into a writable directory and run **Start Simulator.cmd**. **Simulator Status.cmd** provides a separate window with the selected address, server output and controls. Closing it stops the process it started. To build the ZIP from source, run `.\\scripts\\package-windows.ps1` in PowerShell. Use `-RuntimeArchive <zip>` for an offline build with the pinned official Node distribution.

The launcher starts the local server and opens the browser automatically. Keep the console window open while using the UI.

Or run it manually:

```powershell
npm.cmd run dev
```

To open the browser automatically from the command line:

```powershell
npm.cmd run dev:open
```

To keep the next move in a small window above the game, install the [Desktop app](docs/dashboard.md#desktop-app). It includes the simulator and updates itself.

Open the printed local URL, usually `http://127.0.0.1:5173`. Click **Use active Steam slot** to see the recommended next move and the odds for opponents on your current board. To look around first, choose **Try an example**, which loads a made-up save. For a file or pasted export, expand **Other save**. Further simulations using Steam follow the active slot on disk. Changing slots in Steam clears the previous slot’s assumed victories, route and manually hidden sketches on the next analysis. The simulator reads saves locally. Win chances are for a fight started at full health. With Auto Challenge on, the board also shows the odds when health and statuses carry over from the last win.

## Guides

- [Dashboard](docs/dashboard.md): next move, target planning, redraw watch, automatic redraw and long farms
- [Quintessence and redraws](docs/quintessence.md): presets, redraw timing, run journal, phone alerts and skill purchases
- [Steam fight log](docs/steam-fight-log.md): compare real fights with their forecasts
- [Command line](docs/command-line.md): saves, routes, redraws, strategy and batch comparisons
- [What the model covers](docs/model-scope.md): implemented mechanics and known approximations
- [Development](docs/development.md): tests, benchmarks, type checks and releases

## After a Steam patch

The dashboard compares the installed game with its data when it opens and every five minutes, and says when Steam has installed another build, including hotfixes that keep the version number. After a Steam patch, use **Refresh Steam data** or run `npm.cmd run update-data`. The import checks the sketch, store and skill-tree assets against the installed renderer manifest and refreshes `.local/steam-catalog.json`. The bundled `data/steam-catalog.json` seeds a new cache and supplies the regression fixtures. Set `REJECTED_DRAFT_CATALOG_CACHE` to use another cache path. Archived catalog revisions support replay. It works offline. To select a custom installation:

```powershell
npm.cmd run update-data -- --steam-dir "D:\SteamLibrary\steamapps\common\Rejected Draft"
```

You can also set `REJECTED_DRAFT_STEAM_DIR` for both the UI and CLI. `npm.cmd run update-data -- --check` compares the catalog with the installed build. Add `--fail-if-stale` for automated checks. The exit code is 0 for a matching catalog, 2 for a stale catalog and 1 if the comparison fails. The check requires access to the installation. Simulation can use the included snapshot on its own.

Quintessence forecasts work only for game versions whose Q production has been compared with the simulator. After a patch to a new version they stay off and the dashboard offers **Check against the game**. The check runs the installed game's production code beside the simulator in under a minute. If they agree, forecasts turn on for that version on this computer. If they differ, wait for a simulator update. From the command line, use `node scripts/check-engine-parity.js --groups production --record`.

The dashboard also asks GitHub at most once a day whether a newer simulator release is out, and shows a link if so. The request contains nothing about you or your save. Set `SIMULATOR_UPDATE_CHECK=off` to turn it off.

## Legacy web companion

The original browser game has its own save format and balance. Recognized web saves use the archived web catalog. The read-only Tampermonkey overlay for that edition and its fight-fixture capture are described in [Legacy web companion](docs/legacy-web-companion.md). [Developer announcement on save compatibility](https://steamcommunity.com/app/4574820/allnews/)

## AI disclosure

This project was developed with the help of AI coding assistants (primarily OpenAI Codex).

## License

The original simulator code is available under the [MIT License](LICENSE).
Game data and source excerpts from Rejected Draft are excluded from that license;
see [Third-party notices](THIRD_PARTY_NOTICES.md) for their provenance and scope.
