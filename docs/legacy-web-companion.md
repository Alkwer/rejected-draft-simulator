# Legacy web companion

The browser edition of Rejected Draft is archived. The Steam edition is the maintenance target; see the [README](../README.md).

The original browser game has its own save format and balance. Recognized web saves use the archived web catalog. The Tampermonkey overlay below is for that edition. [Developer announcement on save compatibility](https://steamcommunity.com/app/4574820/allnews/)

For a read-only integration with the live game page, install the Tampermonkey script:

```text
companion/rejected-draft-companion.user.js
```

Start the local simulator first, then open `https://kuzzigames.com/rejected_draft/`. The overlay reads `localStorage["unnamed-battler-save"]`, sends it to the local endpoint `/api/companion/analyze`, and shows a short recommendation directly on the game page.

Enable `Combat Logging` in the game options before collecting parity data. After a fight, `Capture fight fixture` sends the current save, read-only combat-log candidates, and a short in-memory save history to `/api/companion/fight-fixture`. The simulator compares an observed fight with a deterministic trace when it can identify the original player stats and combat settings. Other captured observations remain downloadable with the status `unverified_setup`. The JSON includes `captureDiagnostics` to help identify missing evidence.

New companion fixtures include the simulation seed, fight time limit and trace settings. Running the downloaded file with `--fight-fixture` reproduces the captured simulation on the same simulator version.

The companion is intentionally read-only: it does not write to game storage, does not click game buttons and does not mutate the save.
