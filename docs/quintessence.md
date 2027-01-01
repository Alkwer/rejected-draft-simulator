# Quintessence and redraws

Spend, compare and time runs for more Quintessence. The commands run from the repository folder.

## When to redraw

Open **Redraw & Q**. The first line says whether to redraw now, wait or keep the run. While the game keeps saving, it counts down from the last save. The chart shows Quintessence per hour for other redraw times. Point at it or move the slider to read what each one pays. It compares Quintessence per hour of the whole run at each possible end, including the time to find the next board. The forecast covers synthesis, Concept milestones, Temporal Skips and the softcap. Ready Temporal Skips count at once, or at the redraw when keeping them pays more, and the panel says which. It assumes no further wins, upgrades or Concept milestones you would buy yourself, so keep playing while the run still wins fights. At the start of a run the panel says to keep playing instead of naming a time: the run lacks a Concept that earlier runs had, and its board forecast with the wins to come earns at least 25% more Quintessence per hour than redrawing soon. The run journal makes that forecast after the first 10 wins. Without it, the payout is compared with your average redraw. The next move then recommends a fight you can win.

```powershell
npm.cmd run simulate -- --save latest --redraw-timing
```

**Q if you close the game** forecasts a stretch with the game closed, such as a night or a trip. A closed game keeps synthesizing but buys no Concept milestones, so the forecast holds them at the levels in the last save. It also shows the Q with the game left running and when Steam would buy each missed milestone. If the first one is close, keep the game open until then. On the command line, add the hours:

```powershell
npm.cmd run simulate -- --save latest --redraw-timing --closed-hours 48
```

### Brushes

The timing keeps the Brushes equipped in the save for the whole forecast. When another Brush in your inventory could change Q, the panel says so. Preset timers exist only in the running game, so the simulator cannot see them.

The next move, also in the small window, adds one line when a change of Brushes clearly pays, from about 1.5x the Q. It needs the Advanced Brush Settings reward, because without it every swap is manual work:

- Another Brush makes more Q over the next 10 minutes. The line stays away while the worn Brush collects currency for a Concept milestone within reach or for the locked Artist tool.
- A reward Brush brings the next Concept milestone of its currency much sooner. The line says how long to wear it before you switch back. It counts only opponents on the board that you can already beat.
- The Brush preset that a redraw loads makes less Q in the new run. Presets that raise Graphite rewards, or that the run needs to reach a milestone again, are left alone.

It names the preset when one holds exactly those Brushes. Nothing appears while your presets switch by themselves. The line updates with the next game save.

**Brush swaps** plans which Brushes to wear, and when to switch. **Most Q at a redraw** plans until a redraw you choose. It covers two Brushes at once when you have unlocked Ambidextrous. With Advanced Brush Settings, save each choice as a preset and enter its minutes under **Equip in X minutes**. For a redraw more than an hour away, swap times are rounded to 1/60 of the wait. Swaps worth under 1% together are left out. The plan ignores Temporal Skips and the currency rewards on Brushes.

```powershell
npm.cmd run simulate -- --save latest --redraw-timing --brush-minutes 90
```

**Next softcaps soonest** plans the fastest way past the number of softcaps you enter. It compares the wait with the best single choice and with the Brushes equipped now, and looks up to three days ahead.

```powershell
npm.cmd run simulate -- --save latest --redraw-timing --brush-softcaps 3
```

## Run journal

While the simulator is open, it reads the active Steam slot and records each finished run: Quintessence, length, wins, maxed sketches, loadout and the search that led to it. Boards rejected during a redraw search count as search time. Name a loadout to compare its median Quintessence per hour with others. **Actual / forecast** compares the result with a forecast made from the save right after the redraw. **At least** marks a run whose end the simulator did not see. The journal stays in `.local/run-journal`.

## Phone and webhook alerts

Under **Redraw & Q → Phone and webhook alerts**, add a Discord webhook, an [ntfy](https://ntfy.sh) topic or any JSON endpoint. Alerts cover a matched redraw, a finished audit, errors and the moment to redraw. If the redraw alert does not get through, the simulator checks again after five minutes. They are off until you save an address. The address is stored in `.local/notifications.json` and the dashboard never shows it in full. Anyone who knows an ntfy topic name can read it, so choose one that is hard to guess.

## Compare presets and Targeted Redraw settings

Compare Targeted Redraw settings and loadout presets for the most Q:

```powershell
npm.cmd run simulate -- --save latest --plan-q-presets --preset-files "Auto-Max-Q.json~old=Auto-Teslah.json" --boards 12
```

No target is needed. A preset file replaces whichever of the save's guarantees, banishes, auto Reward Boosters and auto Precise Erasers it defines; without `--preset-files` the save's own loadout is used. With `--redraw-candidates` only those minimums are compared. Otherwise, for each Framed and Opus minimum, the planner takes the highest Rough minimum that Targeted Redraw allows. A setting is blocked when its chance is below the game's threshold or its guarantees exceed the unlocked slots.

Every allowed setting farms the same number of boards drawn for the next redraw, with the same seeds for every setting. Before rolling boards, the forecast collects the save's pending Q (using Steam's redraw payout rules) and models buying permanent Skill Tree upgrades with the combined Q wallet (`--skill-buy-mode cheapest`, `buy-all-max`, `buy-all-percent`, or `none`; default `cheapest`, respecting skill priorities, prerequisites, rarity/sketch locks, and multiverse constraints), so newly bought rarity odds, Targeted Redraw thresholds, guarantee/banish slots, starting stats, generators, and Concept boosts all feed into the next redraw. A farm starts from the next redraw's stats. The first Free Tools in the game's shop order start unlocked, including their generators, and the other run tools stay locked until the board's rewards pay for them. The Graphite milestone carries over the redraw, as in the game, and so do the Concept milestones a multiverse perk or universe preserves. Buying Victory Lap switches it on, so later wins credit 2 + Extra Victories per win. Auto Swapper acts once Sketch Swapper is unlocked and swaps sketches that are still unbeaten. A board you have already drawn uses the pivots the game pre-selected at that redraw. Each pass, in catalog order, maxes every sketch the lookahead has revealed and that it wins at least half the time. Overkill payouts count at their smallest sampled amount. Slow fights that time out above 60s re-probe up to 1800s and credit wins within a 30-minute per-sketch budget so milestone-unlocking bosses are counted without assuming multi-hour maxing. After each sketch the farm buys shop upgrades with the rewards and the generator income earned during those fights. When the save includes synthesis state, each board's farm phases are forecast through the continuous Steam Q model over `--q-horizon-hours` (default 24h) including Concept milestones, generators, Temporal Skips and softcap, and settings are ranked by geometric mean Q; saves without synthesis state fall back to Pinnacle and rarity victory boost multipliers.

The **95% range** column shows each setting's Q as a share of the leader's, from board-by-board differences and corrected for the number of settings compared. A setting marked **tied** is within sampling error of the leader. Raise **Boards per setting** (`--boards`) to separate them. The range covers luck between sampled boards, not errors in the model.

## Improve a preset

Open **Redraw & Q → Redraw presets → Improve a preset**, choose a starting preset and select **Search for a better preset**. The search tries single changes to guarantees, banishes, auto boosters, erasers and swappers, fight priorities and rarity minimums. It keeps a change only when the gain holds on boards the search has not seen, then compares the result with the starting preset on another separate set. **Keep the starting preset** means no change passed. Small gains can stay undetected, and a longer search checks more changes.

```powershell
npm.cmd run simulate -- --save latest --optimize-preset --preset-files "Auto-Max-Q.json" --optimize-minutes 10 --out Auto-Improved.json
```

Without `--preset-files` the search starts from the save's loadout and fight priorities. `--redraw-candidates` fixes the starting minimums. Presets have no minimums of their own, so set the reported ones in the game.

## Find the best next skills

Load a full Steam save, open **Redraw & Q → Skill Tree → Best next levels** and select **Rank skills**. The simulator plays your next run on 12 sampled boards, then plays the same boards again with one more level of each skill you can buy. It lists two goals:

- **More Quintessence** shows how much Q one level adds to a run of the chosen length.
- **Closer to the Artist** shows how much less ATK and max HP you would still need for an even fight with the Artist at the end of the run.

The lists cover every unlocked skill you can pay for after a redraw now, and the ten cheapest you cannot pay for yet. They start with the most gain for the share of your Q, and leave out a gain that could be luck between boards. Each level is valued on its own, so the forecast misses skills that pay off only together. It cannot value conveniences, or skills whose only use is to unlock others.

```powershell
npm.cmd run simulate -- --save latest --rank-skills
npm.cmd run simulate -- --save latest --rank-skills --q-horizon-hours 8 --boards 24
```

More boards separate closer skills and take longer. The default takes about half a minute, or a minute while the computer is busy.

## Plan Skill Tree purchases with ALL %

Load a full Steam save, open **Redraw & Q → Skill Tree → ALL % purchases**, then select **Plan purchases**. The default uses the current Q wallet. **After redraw (estimate)** includes the payout for redrawing now. Check the actual wallet again after the game saves, especially in universes with random payouts.

In the game, set **Budget** to each percentage in order and click **ALL** once per step. Repeat a percentage when it appears twice. Each click sets a per-skill limit from the balance at the start of that click. If you have already bought something or changed priorities, refresh the save and plan again. The simulator never spends Q in the game.

```powershell
npm.cmd run simulate -- --save latest --plan-all-percent
npm.cmd run simulate -- --save latest --plan-all-percent --after-redraw --json
```

The planner aims for the same final skill levels as `cheapest` within the saved priorities. It searches ALL 1% through ALL 9% in breadth-first order. An exact match uses the fewest clicks. Otherwise it maximizes matching levels without buying unwanted levels, breaks ties by fewer clicks, and lists the manual purchases left. If the search reaches its 1,500-state expansion limit, the result is marked `limited` and a better sequence may exist.

## Framed farming and the next Q softcap

Load a full Steam save, choose **Plan → Goals and farm settings → Q farm**, then set **Custom farm settings → Farm window (s)** to the time you can spend (for example, `600` for ten minutes). The **Framed farming and the next Q softcap** comparison appears immediately below the settings. Both routes start at the saved pending Q and target the same next tier. Each reports its pending Q at the deadline. When only some sampled paths cross the softcap, the comparison shows their share and their average arrival time. The verdict favors the route more likely to reach the cap, then the faster route. The **Softcap (s)** field belongs to the separate wait-vs-redraw comparison.

The Framed route uses visible opponents on the current board, starting with the highest sampled win chance and breaking ties by fight time. It estimates retries, credits completed fights including Overkill and Victory Lap, and samples fights again as stats improve. Expand the route for credited victories and battle earnings. If the entire board cannot be finished within the window, the planner also models an instant payout of all remaining Framed rewards when that hypothetical clear is possible in the chosen order. That scenario skips fight time and grants each sketch's remaining victories in a single batch.

Both strategies run Concept Synthesis during the whole window, claim newly affordable milestones immediately, use each unlocked Temporal Skip as soon as it is ready, and use the current skills, shop upgrades and tools. Like Steam, a skip adds its minutes of production at once and checks milestones only afterwards. The softcap and Q goal forecasts in the strategy plan make the same assumption. The forecast targets **pending Q** on the current redraw. Fight times are estimates and exclude player input time. Use the CLI for the same comparison:

```powershell
npm.cmd run simulate -- --save latest --target sharper --strategy-plan --strategy-profile farm-q --farm-seconds 600
```
