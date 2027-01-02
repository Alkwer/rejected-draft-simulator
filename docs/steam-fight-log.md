# Compare a Steam fight

## Automatic comparison

In the game, unlock the **Combat Log** and enable **Victory** and **Defeat** in the notification settings. While the simulator runs, it takes your fights from each new save and compares them with a forecast. Open **Tools → Steam fight log** to see the totals. The slot is only read.

- **Forecast wins** adds up the win chances. It is a range when your stats changed around the fight.
- **Fewer wins than forecast** and **More wins than forecast** need at least five fights and a result that luck explains less than 1% of the time. The check repeats with every fight, so treat one as a reason to look closer.
- **Too few fights** makes no claim either way.

**Are the win chances right?** groups the fights of all opponents by their forecast. Dots near the diagonal mean the forecasts hold up.

Fights are skipped when their starting health is unknown, when **Battle Speedup** was switched around them or when the opponent is not in the catalog. Older fights stay in `.local/fight-journal/fights.jsonl`.

## Compare one fight in detail

1. Enable the notifications above and save the active slot just before the fight.
2. In **Tools → Steam fight log**, select the opponent and click **Save pre-fight state**. You can also use an exported save.
3. Fight that opponent with the same setup and keep the simulator running. **Steam result** fills in after the next save.

The simulator takes the first matching fight after the capture. It asks for a new capture or a manual result when your stats or the game version changed in between, when Battle Speedup ran differently than forecast, or when the notifications were off or have rolled over. **Enter or correct a result manually** works for any opponent. If you stop timing a running fight, select **Still fighting at cutoff**.

The result shows how often the simulations ended that way and whether the time fell between their 10th and 90th percentiles. **≥** marks a lower bound. The in-game Combat Log can show a slightly different duration.

Reopen entries under **Saved fights**. They live in `.local/steam-fights/`. **Compare recorded fights by setup** adds up repeated fights with the same opponent, build, game version, model and time limit. Judge win rates within such a group.

For calibration results and event logs, see the [Steam validation series](steam-audit-2026-12-02.md).
