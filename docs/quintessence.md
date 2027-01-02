# Quintessence and redraws

The commands run from the repository folder and do the same as the dashboard.

## When to redraw

**Redraw & Q** says whether to redraw now, wait or keep the run. The chart shows Quintessence per hour for other redraw times, including the time to find the next board. The forecast covers synthesis, Concept milestones, Temporal Skips and the softcap. It assumes no further wins or upgrades, so keep playing while the run still wins fights.

At the start of a run the panel may only say to keep playing. That happens when the run lacks a Concept earlier runs had and its board should still earn at least 25% more per hour than redrawing soon.

**Q if you close the game** forecasts a night or a trip. A closed game keeps synthesizing but buys no Concept milestones. If the next one is close, keep the game open until then.

```powershell
npm.cmd run simulate -- --save latest --redraw-timing
npm.cmd run simulate -- --save latest --redraw-timing --closed-hours 48
```

### Brushes

The timing assumes you keep the Brushes equipped in the save. With the Advanced Brush Settings reward, the next move adds one line when another Brush clearly pays: for Q, for the next Concept milestone, or for the preset a redraw loads. Nothing appears while your presets switch by themselves.

**Brush swaps** plans which Brushes to wear and when to switch:

- **Most Q at a redraw** plans until the redraw you choose. Save each choice as a preset and enter its minutes under **Equip in X minutes**.
- **Next softcaps soonest** finds the fastest way past a number of softcaps, up to three days ahead.

The plans ignore Temporal Skips and the currency rewards on Brushes.

```powershell
npm.cmd run simulate -- --save latest --redraw-timing --brush-minutes 90
npm.cmd run simulate -- --save latest --redraw-timing --brush-softcaps 3
```

## Run journal

While the simulator is open, it records each finished run: Quintessence, length, wins, maxed sketches, loadout and search time. Name a loadout to compare its median Quintessence per hour with others. **Actual / forecast** uses a forecast made right after the redraw. **At least** marks a run whose end the simulator did not see. The journal stays in `.local/run-journal`.

## Phone and webhook alerts

Add a Discord webhook, an [ntfy](https://ntfy.sh) topic or any JSON endpoint to hear about a matched redraw, a finished audit, an error or the moment to redraw. The address is stored in `.local/notifications.json`. Anyone who knows an ntfy topic name can read it, so choose one that is hard to guess.

## Compare presets and Targeted Redraw settings

**Redraw & Q → Redraw presets** farms the same number of sampled boards with each setting and ranks them by Q. A preset file replaces the guarantees, banishes, auto boosters, auto erasers and sketch priorities it defines. The rest comes from your save.

```powershell
npm.cmd run simulate -- --save latest --plan-q-presets --preset-files "Auto-Max-Q.json~old=Auto-Teslah.json" --boards 12
```

- `--redraw-candidates` compares only those minimums. Otherwise the planner tries the highest Rough minimum allowed for each Framed and Opus minimum.
- `--skill-buy-mode` sets how your Q is spent before the redraw: `cheapest` (default), `buy-all-max`, `buy-all-percent` or `none`.
- `--q-horizon-hours` sets the run length, 24 hours by default.

The forecast spends your pending Q first, starts the next run with its stats and free tools, and buys shop upgrades along the way. It fights sketches it wins at least half the time and spends at most 30 minutes on a very slow one.

The **95% range** column compares each setting with the leader. Settings marked **tied** differ by less than the sampling error, so raise **Boards per setting** to separate them. The range covers luck between boards, not errors in the model.

## Improve a preset

**Search for a better preset** tries single changes to a preset's guarantees, banishes, tools, priorities and minimums. It keeps a change only when the gain holds on boards the search has not seen. **Keep the starting preset** means none did. A longer search checks more changes. Presets have no minimums of their own, so set the reported ones in the game.

```powershell
npm.cmd run simulate -- --save latest --optimize-preset --preset-files "Auto-Max-Q.json" --optimize-minutes 10 --out Auto-Improved.json
```

## Find the best next skills

**Skill Tree → Best next levels → Rank skills** plays your next run on sampled boards, with and without one more level of each skill. **More Quintessence** ranks them by Q. **Closer to the Artist** ranks them by the attack and max HP you would still need.

Each level is valued on its own, so skills that pay off only together, unlock others or only add convenience are missed. More boards separate closer skills and take longer.

```powershell
npm.cmd run simulate -- --save latest --rank-skills --q-horizon-hours 8 --boards 24
```

## Plan Skill Tree purchases with ALL %

**Skill Tree → ALL % purchases → Plan purchases** finds the fewest **ALL** clicks that buy the cheapest levels within your saved priorities. In the game, set **Budget** to each percentage in order and click **ALL** once per step. Repeat a percentage when it appears twice. If you have bought something or changed priorities since, refresh the save and plan again.

**After redraw (estimate)** includes the payout for redrawing now. A result marked `limited` means a better sequence may exist.

```powershell
npm.cmd run simulate -- --save latest --plan-all-percent
npm.cmd run simulate -- --save latest --plan-all-percent --after-redraw --json
```

## Framed farming and the next Q softcap

Choose **Plan → Goals and farm settings → Q farm** and set **Custom farm settings → Farm window (s)** to the time you have. The comparison shows whether farming Framed sketches or synthesis alone is more likely to reach the next softcap in that time, and how soon. Fight times are estimates without your input time. The **Softcap (s)** field belongs to the separate wait-or-redraw comparison.

```powershell
npm.cmd run simulate -- --save latest --target sharper --strategy-plan --strategy-profile farm-q --farm-seconds 600
```
