# Compare a Steam fight

Record your setup before a fight, then compare the result with the forecast.

1. For automatic results from the 233 named opponents in the v0.9782 full Steam catalog, unlock the **Combat Log** and enable **Victory** and **Defeat** in the game's notification settings. Save the active Steam slot just before starting the fight.
2. Open **Advanced settings and tools → Steam fight log**, select your opponent and click **Save pre-fight state**. The simulator copies the slot from disk and stores a forecast alongside it. You can also choose an exported Steam save. The default forecast runs 1,000 fights with a 300-second limit.
3. Fight that opponent with the captured setup and keep the simulator server running. After Steam writes its next save, the simulator reads the original slot and fills in **Steam result**. You can close the simulator tab while playing. The entry shows the start time and the source of the result.

The Steam slot contains recent victory and defeat notifications. Each linked notification identifies the encounter and records its start and notification timestamps. The simulator compares their difference (**≈**) with the forecast at millisecond precision. The in-game Combat Log finalizes the encounter separately, so its displayed duration can differ slightly.

The monitor accepts the first matching fight it sees that started after the capture and finished before the next capture for the same opponent and slot. Older Marie Blurry entries and exports use manual results. If an intervening save shows different combat stats, assumptions or game version, or prevents the setup from being verified, the monitor requires a new capture or manual result. The monitor checks Battle Speedup against the confirmed start time. If the countdown or expiry changes the speed available during the forecast horizon, the original forecast is preserved and the automatic comparison is excluded. If an intervening save has Victory or Defeat notifications disabled, automatic matching stops for that capture even if notifications are enabled again later. The result snapshot is also checked for changes incompatible with this fight. Ambiguous changes require manual verification. Steam retains up to ten notifications in docked mode and five in basic mode. If the saved history has rolled over or lacks timing, the entry explains how to proceed. **Enter or correct a result manually** also works with exports and other opponents.

Each Steam forecast records its simulator model version, catalog build, simulation seed, trial count and time limit. Earlier forecasts show “Not recorded” for the model version. Group attempts by model version, game build, universe and setup when checking predicted win rates.

The comparison shows how often the observed outcome occurred in the simulations, the difference from their median duration and whether the time fell between the 10th and 90th percentiles. If you stop timing a fight that is still running, select **Still fighting at cutoff**. A **≥** marks a lower bound wherever the time limit prevents an exact duration.

Reopen the entry under **Saved fights** to review it, correct the observed result or download the original pre-fight save. The local archive lives in `.local/steam-fights/` and survives server restarts and slot changes. Capturing another fight creates a separate entry. If an entry is unreadable, the archive shows its ID and you can still open the other fights.

Open **Compare recorded fights by setup** to compare observed and expected counts across repeated attempts. Each fight contributes one observation and its forecast probabilities. Groups share a target, effective combat setup, game patch, catalog build, model version and time limit. Changes to post-fight victory credits alone keep fights in the same group. Fights that reach the limit count as timeouts. A fight stopped earlier with an unknown outcome cannot contribute. Correcting a result updates its group.

Each group shows observed and expected outcome percentages, the share of comparable durations within the individual forecasts’ p10–p90 ranges, and the number of timings from Steam notifications and manual entries. If the time limit prevents a duration comparison, the group counts it as indeterminate and excludes it from the coverage percentage.

For the model 30 calibration results, complete event logs and recorder instructions, see the [Steam validation series](steam-audit-2026-12-02.md).
