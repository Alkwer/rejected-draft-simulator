# Engine parity check

`npm run engine-parity` runs the combat code of the installed Steam game beside this simulator and compares the results. The [native suite](steam-model36-validation.md) plays a few fights in the real game. This check plays thousands without opening it.

```powershell
npm.cmd run engine-parity
npm.cmd run engine-parity -- --groups sketches --only stonehenge --fights 5000
npm.cmd run engine-parity -- --fights 2000 --out parity.json
npm.cmd run engine-parity -- --groups production
```

The default run takes 75 to 95 seconds with 12 processes and compares 1,000 fights per scenario. Use `--fights 2000` to find smaller differences. The exit code is 0 for agreement, 2 when a scenario needs review and 1 when the check fails.

## What it compares

| Group | Scenarios |
| --- | --- |
| `suite` | The eight scenarios of the native suite |
| `stats` | Each player stat raised on its own, Precise Eraser and Flow State, against two opponents |
| `universes` | Every universe against three opponents |
| `sketches` | All 237 sketches in the catalog |
| `artists` | The Artist of each of the 19 universes, and the Artist of the original universe after 20 wins |
| `chains` | Auto Challenge chains of ten fights against eight opponents, with and without Flow State, and with Clean Slate |
| `production` | Concept synthesis and pending Q: 169 states, including the active save |

Outside `suite`, the player's stats are scaled until this simulator wins about half of its fights. A certain win or loss would hide most differences.

Each scenario compares the shares of wins, losses and timeouts, the distribution of fight times, and the health both sides have left. **REVIEW** means at least one of these differs. The threshold allows one false alarm in about a hundred complete runs. Artist scenarios also compare the Artist's stats with the game's own. A difference stops the check with an error. In a chain, the fight after a win starts with the health and statuses the player has left. Fights in one chain depend on each other, so the check compares whole chains: the last fight's result and health, the total time and the number of wins. **KS** is the largest gap between two distributions, from 0 to 1.

### Quintessence production

The `production` group takes a few seconds and has no luck in it, so each scenario runs once. The game produces Q in two ways, and the check compares both with the forecast:

- **Temporal Skip** solves the whole stretch at once, as the game also does for time spent closed. The limit is a gap of 0.0001%.
- **Live play** (`-live`) drives the tick of the open game in its own steps of 33 ms for up to 30 minutes. The limit is 1%, because the game adds up steps and the forecast solves the equations.

Both compare pending Q, every Concept and every earned currency. Milestone levels must match exactly. The scenarios cover all milestone levels, Concept boosts, Brushes, victory boosts, generators, softcap tiers, universes, the Q time limit, easy mode and Conceptual Bridge. They replace everything in the save that affects production. Only `production/save` uses your slot as it is.

Q forecasts stay off for a game version the simulator has not been checked against. `--groups production --record` turns them on for the installed version when every scenario agrees, by writing `.local/verified-game.json`. The record counts only for the analysis model that made it. The dashboard runs the same command from **Check against the game**.

## How it runs the game's code

- The script copies the store module and its imports from `app.asar` to a temporary folder, checks them against the game's build manifest and removes them afterwards. They are the developer's property, so never commit them.
- The game's code runs in separate Node processes under Node's permission model. They can read that folder and the runner script. They cannot write files, start programs or use the network.
- The active slot is copied first. It supplies combat speed, stack caps and skill effects. The player's stats come from `fixtures/native-suite.json`.
- The game starts each fight through its own Challenge action and resolves it with its own combat tick.

## Limits

- Seppuku is switched off. The game checks it on every frame, while this check jumps from event to event.
- A chain leaves out rewards, so player stats stay the same between its fights.
- Battle Speedup, Artist fights in Easy mode, rewards from victories, the redraw payout and the forecast's own purchases are not covered.
- A universe scenario changes only the current universe. Collectible effects stay as they are in the save.
- If production outgrows pending Q more than a billion times within one Temporal Skip, the game's solver steps over softcap tiers and pays more than the forecast. The scenarios stay below that.
- A tick of a second or longer takes another path in the game, which leaves out Time Acceleration. That happens when the game stalls. The forecast ignores it.
- After a patch that renames the store's functions, the script stops with an error instead of comparing the wrong code.

## First results

On December 28, 2026, model 34 differed from build 27222381 in 35 of 423 scenarios at 2,000 fights each. The catalog stats matched. The differences came from six rules missing in `src/combat.js`:

| Rule in the game | Model 34 |
| --- | --- |
| A successful Block rolls Block Chance up to four more times. The blocked amount is 1, 1.8, 2.4, 2.8 or 3 times Block Amount. | Always 1 times |
| A critical hit that meets Glancing Blow deals half damage. | Normal damage |
| A Surrealism hit deals 1.25 times more damage for each defense it bypasses. | No bonus |
| Frailty damage is multiplied by a Frailty vulnerability. | Not multiplied |
| Varnish does not save a side from Thorns, Curse, Bleed recoil, Balloon, Hot Potato or reflected Parry damage. | Saves from all damage |
| Exposure after Paralysis also doubles Brittle damage. | Not doubled |

Model 35 adds these rules for Steam fights. Archived web fights keep their earlier behavior. One scenario still differed: the player lost about 1% of the Transcendent Paragon fights in the game and never in the simulator.

Model 36 adds the missing Purge rule. In the game each purged buff stack has a 1% chance to become Plague, Curse or Brittle, with equal odds. Transcendent Paragon purges on nearly every hit, and a single stack of Brittle can then double with each hit the player takes. At 2,000 fights each, no scenario needs review, and three more seeds at 10,000 fights each agree for Transcendent Paragon.

The Artist scenarios were added with model 36. All 20 agree at 5,000 fights each, and the stats of all 19 Artists match the game.

The chain scenarios were added next, also with model 36. In a one-time run, chains against all 237 sketches, with and without Flow State, agreed at 300 chains each. Dropping the carried health, the carried statuses or Flow State from the simulator makes the check fail.

Model 39 corrects Q right after a jump in production, such as a new milestone. The open game charges each step of 33 ms at the softcap tier it started in, so the first steps can pass many tiers at the old penalty. The forecast charged every tier in turn. In the test states, half an hour after Graphite milestone 8 the game had 9 to 35 times more pending Q than model 38 in the four universes with a harsher softcap. In the original universe the two agreed at that level and differed 15 times at level 11. The forecast now follows the game's steps until production settles. All 169 production scenarios agree.

Model 38 changes farm times only: the wait after a lost fight is halved during Battle Speedup, and the speedup ends when its saved time runs out. Fights are the same as in model 37.

Model 37 adds Clean Slate to the chains. After a win it can remove part of the player's buffs and debuffs before the next fight. Without this rule, the simulator differed from the game in 10 of 16 chain scenarios with 75% chance and 75% debuff removal, and in 2 of 16 with the starting values. With it, all chain scenarios agree. Single fights are the same as in model 36.
