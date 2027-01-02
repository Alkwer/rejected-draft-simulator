# What the model covers

The simulator plays individual fights with the combat rules of the Steam edition:

- Attacks: crit, execute, multi strike, golden luck, glancing blow, varnish, damage ranges, vulnerability and immunities.
- Defense: dodge, parry, counter, armor, block, absorb, opacity, regen, lifesteal, remedy, leap and thorns.
- Statuses: bleed, burn, poison, black flame, electrocute, plague, irradiate, hot potato, balloon, curse, brittle, frailty, freeze, hinder, slow, banana peel, hypnotize, haste, inspiration, energy wave and surrealism.
- Rewards between fights: victory caps, reward decay, Reward Booster, Precise Eraser, Sketch Swapper, meditation, Secret Stash, currency multipliers, generators and shop upgrades.

[Engine parity check](engine-parity.md) compares the results with the game's own combat code.

## Known approximations

- Steam fights use the effective `playerStats` saved by the game. Planned rewards start from the battle stats, shop levels, glossary, skills and universe in the save. Partial saves fall back to the effective stats.
- Displayed win chances describe a fight started at full health. With Auto Challenge on, farm times use runs of 25 fights that carry over health and statuses, including Clean Slate.
- Flow State counts only when the save shows it active, or an automatic challenge within five seconds of a victory.
- The Artist check covers all 19 Artists of build 27222381. Ten recorded fights cover the original universe only.
- Full counterattack ordering, Overkill and Victory Lap reward batches and resuming a fight in progress are approximate or left out.
- An enemy whose Haste outpaces the game loop (250 combat events per 33 ms) counts as an unfinished fight, and so does a win that would come after that point.
- In mv-brutal-2 and Madman, farm forecasts subtract the stats and currency lost in the expected defeats. A timeout counts as fleeing and costs half. Planned routes and assumed victories count only wins.
- Redraw odds are estimates from sampled draws, and the exact weights are inferred from the game's data. The build advisor is heuristic, so check close calls with a simulation.
- A catalog refresh updates data. Changed combat rules need a simulator update.
- Calculations use ordinary JavaScript numbers. The dashboard warns when a stat or balance is out of range.

## Reading the results

- A 95% range that crosses your goal means the sample is too small to decide. Run more trials.
- **≥** before a time marks a lower bound caused by the time limit.
- **Current specs** shows saved and projected stats side by side when you assume victories.

## Calibration

`--calibrate` compares logged fights with the model. A fight is used for tuning when its patch matches the catalog and the entry includes player health, attack, attack interval and the pre-fight `combatAssumptions` from `combatAssumptionsFromSave(preFightSave)`. Each encounter ID counts once and conflicting copies are excluded. Other entries stay available for diagnostics, and the report gives the reasons. A tuning multiplier needs at least two comparable samples.
