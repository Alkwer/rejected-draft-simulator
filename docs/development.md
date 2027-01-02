# Development

Checks, benchmarks and limits of the local HTTP API.

Quality and performance checks:

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run benchmark -- --trials 1000
npm.cmd run benchmark -- --trials 1000 --json
npm.cmd run benchmark -- --scenario direct --trials 1000
npm.cmd run benchmark -- --scenario regen-wall --max-seconds 120 --trials 100
npm.cmd run benchmark:dashboard
```

For a same-machine dashboard performance check, run `npm run benchmark:dashboard -- --write-baseline baseline.json` before a change and `npm run benchmark:dashboard -- --compare-baseline baseline.json` after it. Use the same Node runtime and game catalog. The comparison checks decision latency, complete render time and the worker comparison stage. A median above 135% of the baseline plus 50 ms fails the check.

`npm run lint` runs ESLint with its recommended rules over Node, browser and userscript code. It reports syntax errors and undeclared identifiers. `npm run benchmark` measures simulations per second. The default `status` scenario exercises status effects. Use `direct` for a short fight won by direct hits or `regen-wall` for a fight prolonged by enemy healing. Use the same scenario, seed, trial count and time limit when comparing performance.

`npm run benchmark:dashboard` measures time from clicking **Run simulation** until four stages appear in the browser: the opponent list, fight odds, first recommendation and completed analysis. It uses headless Chrome (or `PLAYWRIGHT_CHANNEL`), a local server and three synthetic saves. It prints the median and three individual timings after one warm-up for each scenario, with the catalog build and simulated fight duration. The report also gives median worker time after the first decision for diagnostics, comparisons, strategy and redraw planning.

`npm run test:browser` checks save imports and the displayed confidence interval in headless Chrome. To use Edge on Windows, set `$env:PLAYWRIGHT_CHANNEL = "msedge"` in PowerShell.

The local HTTP API accepts up to 1 MiB of JSON, or 16 MiB for a companion fight fixture with snapshots. Dashboard and companion analysis accept 1–4,000 trials or `auto`. Each worker queue runs one job and holds two waiting jobs. Oversized requests return HTTP 413, invalid settings return 400 and a full queue returns 503 with `Retry-After`. Canceling a dashboard request releases its place.

`POST /api/slot-feed` follows the active Steam slot for local pages. Send the `/api/analyze` settings as `settings` and the save already shown as `seen: { slotName, savedAt }`. The response stays open and sends one JSON object per line. Its `state` is `current`, `updating`, `waiting` (with a `message`), `failed`, `superseded` or `result`, whose `data` matches a completed `/api/analyze` response. Closing the connection stops the following. The last settings win: a request with different ones ends the earlier streams with `superseded`. A request without `settings` receives the results for whichever settings apply and never ends another stream. `POST /api/slot-goal` with `{ goal, targetId }` changes the goal of those settings to `board`, `artist`, `pending_q` or `target`. The server keeps the settings in `slot-settings.json` in its data folder.

## Desktop app

The Electron app in `desktop` has its own `package.json`, so the simulator and its Windows ZIP do not depend on it. `npm run desktop` installs and starts it. `npm run test:desktop` opens it against a pretend Steam slot, after `npm ci --prefix desktop`. The app runs `src/dev-server.js` with Electron's own Node as a child process.

`npm run build:desktop` builds the Windows installer in `.local/packages/desktop`, after `npm ci --prefix desktop`. Add `-- --dir` for an unpacked app, and test it with `npm run test:desktop -- --app <exe>`. The version comes from the main `package.json`. The server and its files are in `resources/simulator`. `REJECTED_DRAFT_DATA_DIR` sets where the server keeps its data instead of `.local`. In CI, `scripts/check-installer.js` installs an older build, lets it update itself and removes it.

## Engine parity check

`npm run engine-parity` runs the combat code of the installed Steam game beside this simulator and compares the results. See [Engine parity check](engine-parity.md).

## Type checks

`npm run typecheck` runs TypeScript over the files in `src`, `web` and `desktop` that start with `// @ts-check`. Nothing is compiled. Add the line to a file once it passes, and describe shared shapes with JSDoc `@typedef`.

## Release a Windows package

1. Set the new version in `package.json` and `package-lock.json`, for example with `npm version 0.2.0 --no-git-tag-version`, and merge it to `main`.
2. Tag that commit with the same version and push the tag:

   ```powershell
   git tag v0.2.0
   git push origin v0.2.0
   ```

The Release workflow checks that the tag matches the version and belongs to `main`. It also runs the whole CI workflow on that commit, builds and tests the package, and creates a draft release with the ZIP, the desktop installer and their SHA-256. Installed apps update once the release is published. They need its `.yml` and `.blockmap` files, so keep those. A version with a hyphen, such as `0.2.0-beta.1`, becomes a pre-release. Running the workflow again for the same tag replaces the files in the existing draft and keeps its notes. It stops if that release is already published. Review the draft on GitHub and publish it.
