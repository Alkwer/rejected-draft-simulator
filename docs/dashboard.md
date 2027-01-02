# Dashboard guide

[Quintessence and redraws](quintessence.md) covers redraw timing, presets and the run journal.

## Views

- **Now**: the next move and the current board.
- **Plan**: your target, whether you are ready to fight it, and the planners.
- **Redraw & Q**: when to redraw, and the tools for finding boards and earning Quintessence.
- **Tools**: settings, comparisons, other pages and diagnostics.

Watched matches and a running search or audit stay visible above every view. Until a save is loaded, **Plan** shows only the target.

Sketch drawings come from your installed game and are not copied into the project. Without the game, a card shows the initial instead. Set `REJECTED_DRAFT_STEAM_DIR` if the game is in an unusual place.

**Try an example** loads a made-up save. Goals and targets you choose in it are dropped when you leave it. To see the first-visit tips again, open **Tools → Shortcuts and glossary** and select **Show tips again**.

## Next move and board odds

The board lists the opponents the game has revealed. Select a name for its odds, fight time and how long repeated attempts take to win.

- **Win chance** means a fight started at full health.
- **Auto Challenge** shows the odds when health and statuses carry over from the last win. It appears when the two differ by at least five points.
- **Enemy HP left** shows how close the fights you did not win came. Opponents without a sampled win are sorted by it, and fold into one row when there are at least eight.
- **≥** marks a lower bound.

**Goal** decides what **Next move** recommends:

- **Farm the current board** picks among the safest opponents the one with the best rewards for its time. It suggests up to 25 wins, then reload the save. It also plans the Q you have at your redraw. See [Q before your redraw](#q-before-your-redraw).
- **Beat the selected target** finds the farm or purchases that improve your chance against one opponent. If short farms do not help, it checks longer routes, and recommends a redraw when nothing wins.
- **Beat the Artist** plays the run for the Artist. See [The Artist](#the-artist).

The same save and settings always give the same odds. Under **Tools**, **Draw new sample** rolls new fights and a higher trial count narrows the range. **Why this result?** explains the forecast.

In **Active run**, assumed victories show what the board looks like after more wins. Loading another save, or a redraw in the same slot, clears them together with the route and hidden sketches.

### Universe checklist

The **Universe** row names the next step in the current universe: unlocking and beating the Artist, then buying the skill levels you keep. Once the Artist is unlocked it also shows your win chance. At 90% or more, **Next move** recommends the fight when the goal is **Farm the current board**, unless you entered a **Pending Q goal**.

### Follow the active slot

**Update after each Steam save**, next to **Other save**, repeats the analysis when Steam writes a new save, at most every 15 seconds. Updates wait while you type, while another view is open or a calculation runs, and while assumed victories or a route are set. They clear comparisons made from the older save. If a second window takes over with other settings, turn the switch off and on to take it back.

### Small window

**Open small window** shows the next move, its odds and the goal at `http://127.0.0.1:5173/overlay`, and updates after every save. It uses the settings of the dashboard that last followed the slot. The browser cannot keep it above a full-screen game. The desktop app can.

### Desktop app

Download **Rejected-Draft-Simulator-Setup** from the [latest release](https://github.com/Alkwer/rejected-draft-simulator/releases/latest) and run it. The installer is not signed, so Windows may ask you to choose **More info → Run anyway**. From source, `npm.cmd run desktop` starts the same app and downloads Electron, about 150 MB, the first time.

- Drag the window to move it, or its side edges to change the width.
- **Ctrl+Shift+F9** hides and shows it. **Ctrl+Shift+F10** lets clicks through to the game.
- The tray menu has the same commands, and also the goal, opacity, the dashboard and **Quit**. Closing the window only hides it.

Use borderless or windowed mode, because exclusive full screen covers the window. The app updates itself when you quit, and `SIMULATOR_UPDATE_CHECK=off` turns that off.

It keeps its data in `%APPDATA%\Rejected Draft Simulator\data`, also after you remove it. To bring data over from the ZIP or a source folder, quit the app and copy the contents of that folder's `.local` there.

## Target forecast

Choose a target under **Plan**, then open **Target forecast**. It needs a full Steam save and starts from your saved build, without assumed victories.

- **Compare meditations** estimates the win chance after meditating on each eligible sketch. It assumes gold hits in the minigame.
- **Find what I need** looks for the smallest raise that reaches the win chance you choose: in attack and max HP together, and in each alone. The chance in the table comes from new fights, so it can land slightly off the goal.
- **Draw curve** shows the odds as one stat grows from half to 32 times its value. The shaded area is the 95% range.
- **Compare all stats** gives each stat 10% more, one at a time, and lists those that clearly help. Against an opponent you never beat, it goes by the health the opponent keeps. Attack speed and stats at 0 are left out.
- **Starting buffs** sets the Haste, Inspiration, Leap, Energy Wave and Thorns stacks you hold when a fight begins. Use it to see whether building up stacks with Auto Challenge is worth the time. It applies to the last three comparisons and not to the board odds. **Find what I need** also shows the chance from a fresh start.
- **Buff stacking** plans an Auto-Advance chain of safe sketches (0% death risk, no debuffs) to carry Haste, Inspiration, Leap and Thorns through Portfolio Review into the selected target. It compares Victory Lap off vs on, warns about Clean Slate buff loss or missing buff sources, and exports a `priorities.json` preset. On the board table, difficult opponents that become much easier with capped buffs show a `Buffed` note.
- **Fight details** shows when the simulated fights ended. **Tools → Diagnostics → Fight trace** replays a typical one.

## Farm for a target

**Plan → Farm route** has three tools for the current board:

- **First win this session** estimates your chance to beat the target before a deadline by fighting now, buying upgrades first or winning one helper fight first. It marks a choice as tentative when too few wins were sampled.
- **Long farm on this board** finds which helpers to beat, how often and what to buy. **Track route in Steam** follows your saved victories and says when to attack early. Buying, boosters and waiting are up to you.
- **Before and after farming** pins the active slot and compares it with a later save.

**Try your own route** shows the odds after wins you assume. **Boards to redraw for** lists the sketches to draw together for the target, the order to fight them and the chance of drawing the set. It checks up to six routes, so it can miss a combination.

## Fight order

**Plan → Plan the whole run → Fight order** looks for the sketch priorities that max the current board soonest. It needs a full Steam save with Portfolio Prioritization.

**Find the best order** plays out Auto-Advance with the game's own rules, including Review Audit, rewards and purchases along the way. It assumes you buy every shop upgrade you can afford. New numbers are suggested only when they max more sketches, earn more victories or save at least 2% of the time.

**Download priorities.json** saves them as a priority preset that you import in the game's glossary. Your guarantees, banishes and other sketches stay as they are.

The planner skips sketches you win less than 1 time in 10, because they would hold up Auto-Advance. The game accepts numbers only for sketches you have beaten before, so if a new one blocks the run, hide it in the game. Meditation, Creative Pivot and waiting for income are not included.

## Q before your redraw

With the goal **Farm the current board**, open **Redraw & Q options** and enter the minutes until your planned redraw, or leave the field blank for the optimal time. **Compare pending Q at redraw** then compares synthesis alone, repeating one opponent, switching between two and clearing the board, by pending Q at the redraw. Enter a **Pending Q goal** to rank them by the chance of reaching it. Fights that add less than 1% are not recommended. **Clear the board** is a rougher estimate than the others.

## Redraw watch

Under **Redraw & Q → Watch for sketches → Edit targets**, add sketches and turn on **Watch active Steam slot**. Matches appear above every view, and **Plan** beside one makes it the target. The watch is off by default.

## Automatic redraw

For Windows Steam with the English game UI.

1. In the game, set your rarity minimums in **Archive → Redraw**, enable automatic redraw summaries, turn off **Auto-Redraw** and **Find New Sketch**, and open **View Last Redraw Summary**.
2. In the simulator, open **Redraw & Q → Automatic redraw** and add sketches under **Edit targets**.
3. Click **Start automatic redraw** when you are ready to leave unmatched boards, and leave the game on that screen.

It operates the game's own controls through Windows accessibility and keeps a board that meets your target count and optional projected Q minimum. **Stop automatic redraw** prevents another search. **Stop Targeting** in the game stops one already running.

## Adaptive Audit Threshold

For Windows Steam. Unlock Review Audit, enable Portfolio Review and Auto-Challenge, turn Randomizer off and keep the game's Audit Threshold slider visible. Then choose **Start audit on current board**, or check **Run Adaptive Audit Threshold after a match** before an automatic redraw.

The slider starts at 150 victories, drops to 5 for Opuses, then rises to **Max Victories**. You can change the first two. The simulator lists unfinished hidden or priority 0 sketches, which you need to enable yourself. It never spends Temporal Skips. A different board, a manual slider change or a stale save stops the audit.

## The Artist

**Check the Artist** simulates 1,000 fights with your saved stats. Below a 90% win chance it shows how much more attack and max HP you need, and which opponents and Gold Meditations on this board bring you closest. It also lists the price of the unlocking tool and the skill levels you keep after a win. The ranking leaves out upgrades bought from the currency you earn.

With the goal **Beat the Artist**, **Next move**:

- recommends the fight once a win should take at most 10 minutes of trying,
- otherwise names the opponent that brings the Artist closest, and how long to go on,
- plays for Q when even four more hours would not be enough.

On the command line, use `npm.cmd run simulate -- --save latest --artist`.

## Tools

- **Compare loadouts**: up to five sets, or a search over boosters, erasers, guarantees and meditations. **No clear change at this sample** means the difference may be luck, so raise **Trials per fight**.
- **Targets and history**: your chance on every target, and the last 12 results. **Repeat analysis** needs the original save.
- **Sketch encyclopedia**: search by name, reward or mechanic, also in archived game data.
- **Save snapshots and fight observations**: private records in `.local/research-library`. Imports accept JSON, JSONL or CSV.
- **Diagnostics**: how a result was calculated. **Copy local diagnostics** collects what a bug report needs.

## Running the server

- To move the simulator, copy the project with `data` and the `.local` history you want to keep.
- If port 5173 is busy, use the address the launcher prints.
- It uses a quarter of your logical processors, at most four threads, at low priority. Change that with `SIMULATOR_THREADS` and `SIMULATOR_PRIORITY=normal`.
- It answers only requests to `localhost` or an IP address. If you set `HOST` to share it on your network, open it by IP address.

For archived game data, `npm run update-data -- --history` lists revisions, `--diff <revision>` shows changes and `--mechanics-diff <revision>` compares combat rules.
