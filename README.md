# Rejected Draft Simulator

A local companion for the full Steam edition of Rejected Draft. It reads your active save slot, simulates fights and tells you what to do next. It never writes to your save.

- The next move, and the odds for every opponent on your board
- Farms, redraws and loadouts that make a chosen target beatable
- The preset and redraw time that earn the most Quintessence
- Your real fights and runs compared with their forecasts

![Current board with win chances and the recommended next move](docs/images/now.png)

![Win chance against one opponent as attack grows](docs/images/win-chance-by-stat.png)

The screenshots use a made-up save. With the game installed, the dashboard shows its sketch drawings instead of letters.

The included data covers **v0.9782, Steam build 27222381**.

## Install

Pick one from the [latest release](https://github.com/Alkwer/rejected-draft-simulator/releases/latest):

- **Installer** (`Rejected-Draft-Simulator-Setup`): keeps the next move in a small window above the game and updates itself. It is not signed, so Windows may ask you to choose **More info → Run anyway**. See [Desktop app](docs/dashboard.md#desktop-app).
- **Portable ZIP**: extract it into a writable folder and run **Start Simulator.cmd**. Keep the console window open. **Simulator Status.cmd** shows the address, output and controls in a window instead.

Both include Node.js. To run from source, install Node.js 22 or newer and use `npm.cmd run dev:open`, or double-click **Start Simulator.cmd**.

Then click **Use active Steam slot**, or **Try an example** to look around first. For a file or pasted export, expand **Other save**.

## Guides

- [Dashboard](docs/dashboard.md): next move, target planning, fight order, redraw watch and long farms
- [Quintessence and redraws](docs/quintessence.md): redraw timing, presets, run journal, alerts and skills
- [Steam fight log](docs/steam-fight-log.md): real fights against their forecasts
- [Command line](docs/command-line.md): saves, routes, redraws and batch comparisons
- [What the model covers](docs/model-scope.md): mechanics and known approximations
- [Development](docs/development.md): tests, benchmarks and releases

## After a Steam patch

The dashboard says when Steam has installed another build. Use **Refresh Steam data**, or run:

```powershell
npm.cmd run update-data
npm.cmd run update-data -- --steam-dir "D:\SteamLibrary\steamapps\common\Rejected Draft"
npm.cmd run update-data -- --check --fail-if-stale
```

The second line selects a custom game folder. You can also set `REJECTED_DRAFT_STEAM_DIR`. The check exits with 0 for matching data, 2 for stale data and 1 if it fails. The refreshed catalog goes to `.local/steam-catalog.json`, or to the path in `REJECTED_DRAFT_CATALOG_CACHE`.

Quintessence forecasts stay off for a new game version until you select **Check against the game**, which compares the simulator with the installed game in under a minute. If they differ, wait for a simulator update. On the command line, use `node scripts/check-engine-parity.js --groups production --record`.

## Privacy

Saves stay on your computer. At most once a day the dashboard asks GitHub for a newer release, and the request contains nothing about you or your save. Set `SIMULATOR_UPDATE_CHECK=off` to turn it off.

## Legacy web companion

The original browser game is archived. Its saves still open with the archived data, and [Legacy web companion](docs/legacy-web-companion.md) describes its read-only overlay.

## AI disclosure

This project was developed with the help of AI coding assistants (primarily OpenAI Codex).

## License

The simulator code is available under the [MIT License](LICENSE). Game data and source excerpts from Rejected Draft are excluded. See [Third-party notices](THIRD_PARTY_NOTICES.md).
