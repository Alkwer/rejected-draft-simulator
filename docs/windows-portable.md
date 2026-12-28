# Rejected Draft Simulator for Windows

Extract the entire ZIP into a writable folder. Choose one launcher. **Start Simulator.cmd** runs the dashboard from a console. Press Ctrl+C in that console to stop it. **Simulator Status.cmd** starts its own server and shows its address, output, restart and stop controls. Closing that window stops its server. If both launchers are open, each owns a separate process and address. The package includes Node.js.

## Analyze a Steam save

Choose **Use active Steam slot** on the dashboard or import a save export. Select an opponent and inspect its forecast, assumptions and game build. In **Next move**, choose the current board, a target, or Quintessence. **Advanced settings and tools** includes loadout comparisons, saved observations and the research library.

The simulator keeps your observations and refreshed catalog in the extracted folder's `.local` directory. Keep that folder when upgrading. Steam slots are read-only. The dashboard asks GitHub at most once a day for a newer release. Set `SIMULATOR_UPDATE_CHECK=off` to turn that off.

## Command line

Run these commands in the extracted folder.

```powershell
.\runtime\node.exe src/cli.js --patch-sanity --json
.\runtime\node.exe src/cli.js --save latest --target hyena_hulk --trials 1000
.\runtime\node.exe src/update-data.js --check
.\runtime\node.exe src/update-data.js
```

The check compares the local catalog with the installed game. The last command refreshes the local copy. After a patch to a new game version, refresh the data and select **Check against the game** on the dashboard to turn Quintessence forecasts back on. Additional CLI options are listed by `.\runtime\node.exe src/cli.js --help`.

## Automatic redraw

For automatic redraw, open **Steam redraw watch → Automatic redraw**. With the English Steam game open on **Archive → Redraw**, set the rarity minimums, enable automatic redraw summaries, open **View Last Redraw Summary**, and turn off the game’s own **Auto-Redraw** and **Find New Sketch**. Add watched sketches under **Edit targets** (the search uses the rarity minimums configured in the game, or custom minimums from the Q presets planner) and click **Start automatic redraw**. The helper uses Windows accessibility to operate the game and reads the active slot after each completed search. **Stop automatic redraw** ends the helper search.

[Third-party notices](THIRD_PARTY_NOTICES.md) · [License](LICENSE)
