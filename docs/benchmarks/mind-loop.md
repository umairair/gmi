# Mind loop (ROADMAP A11)

`npm run mind:probe -- --save` on the second server (`MC_SERVER_DIR=.local/server-alt MC_PORT=25566 MC_RCON_PORT=25576`), live Claude Haiku 5.5, effort low, no thinking pass (the default; `GMI_MIND_THINK=on` adds it). One run is about 2 minutes: alone in the grove with nothing asked; a player walks into view; "come here"; 3 damage; dusk and dawn; "stop", then an empty field for 65 s. Committed summaries: `bench/mind/probe-*.json`.

**Measured:** 5 runs, 2026-11-27, commits 74949e4 (3) and b2baa28 (2).

| | value |
|---|---|
| decisions | 62 (acted 31, said 5, nothing 26) |
| wake -> first action (decisions that acted or spoke), p50 / max | 1271 ms / 2039 ms (n = 36) |
| model call, p50 | ~1.1-1.2 s (input ~3.2k tokens, 2.7k of them cache reads; output ~150-180) |
| wake kinds that led to a decision | start, sees (player 5/5), hurt 5/5, task_done 5/5, task_failed 4/5, time 5/5, inventory 5/5, idle 5/5, timer 1/5 |
| a player's request vs its own task | "come here" ran first in 5/5; its own task stayed live (suspended, not cancelled) 5/5 |
| spend | $0.0103 for 64 calls in 533 s, about $0.07 per play-hour in this event-dense probe |

**Stronger models (2026-11-27, after the founder made Opus 5.5 the default; commit 975b739, one run each):**

| Run | Model | wake -> first action p50 / max | model call p50 | decisions | spend |
|---|---|---|---|---|---|
| `bench/mind/probe-2026-11-27T18-06-50-030Z.json` | Opus 5.5, low effort (thinking can't be turned off) | **2314 ms** / 3003 ms (n = 4) | 1820 ms | 9 (acted 3, said 1, nothing 5) | $0.123 |
| `bench/mind/probe-2026-11-27T18-09-09-265Z.json` | Sonnet 5.5, between_tools | **1872 ms** / 2858 ms (n = 6) | 1723 ms | 14 (acted 5, said 1, nothing 8) | $0.088 |

Only Haiku 5.5 (above, and 1459 ms in `bench/mind/goals-2026-11-27T18-05-52-929Z.json`) meets A11's 1.5 s bar; both bigger models kept its own task live through "come here". Reflexes never wait on any of them. The choice is the founder's (STATUS `[decision]`).

## Spend over a play session (A11 "Cost")

`npm run mind:session -- --minutes 10 --save` (second server): the full agent (mind loop, chat, sight) plays in the grove for 10 minutes of real time with the normal day cycle (noon to midnight), mobs on easy, and a player who joins, says hello, asks for "a few logs", says thanks, leaves, comes back and remarks that it's getting dark. Every model call is logged with its purpose; spend uses Haiku 5.5 list prices (cache reads at a tenth).

| Run | Code | Spend | Per play-hour | Calls | Notes |
|---|---|---|---|---|---|
| `bench/mind/session-2026-11-27T15-24-35-580Z.json` | 489e28c (summary says 67bbfb6: its commit was read at the end; the craft-reason fix in 67bbfb6 was not loaded) | $0.0211 | **$0.127** (mind $0.118) | 67 (mind 63, chat 4; 6.7 a minute), input 376k tokens of which 272k cache reads, output 16k | 62 mind decisions (acted 50, said 2, nothing 10), 0 looks, 2 deaths |
| `bench/mind/session-2026-11-27T16-48-47-802Z.json` | e972f4a (enclose, named failure reasons, chat `done_recently`) | $0.0111 | **$0.067** (mind $0.058) | 34 (mind 30, chat 4; 3.4 a minute), input 204k tokens of which 141k cache reads, output 7k | 30 mind decisions (acted 18, said 1, nothing 11), 0 looks, **0 deaths**: walled itself in at dusk (`enclose`; the first try missed one cell on a transient "must be holding an item", the second held) and stayed in through the night |
| `bench/mind/session-2026-11-27T18-11-38-301Z.json` | 975b739 plus the goal list in the summary; **Opus 5.5** | $0.512 | **$3.07** (mind $2.76) | 39 (mind 35, chat 4; 3.9 a minute), input 245k tokens of which 181k cache reads, output 9k | 34 mind decisions (acted 12, said 1, nothing 21); its own goal "get stone tools" ("inventory is empty, trees nearby") done at 87 s, then "get iron tools" ("stone tools done, iron is next"): stone pickaxe, axe and sword, furnace, mined raw iron; at night it fought zombies, tried to wall in with sand and died once (3 hp, "backing off"); said "sure, here you go" before the give was done (fixed after: chat's say goes out before its steps) |
| `bench/mind/session-2026-11-27T21-42-30-327Z.json` | 565196f's code (the summary's deaths fix landed during it); **Opus 5.5**; A8 30-minute run, 1 of 3 | $0.614 | $3.68 | see the summary | goals: stone tools, a shelter at dusk, iron tools; ends with stone tools, 12 cobblestone, coal; 20 hp; a request for logs failed (no trees in sight) |
| `bench/mind/session-2026-11-27T21-52-47-250Z.json` | 565196f, `--continue` 2 of 3 | $0.549 | $3.30 | see the summary | resumed "get iron tools": iron pickaxe; gave the logs; warned the player of a creeper; 20 hp |
| `bench/mind/session-2026-11-27T22-02-58-136Z.json` | 565196f, `--continue` 3 of 3 | $0.699 | $4.19 | see the summary | food before night (cooked chicken), then iron armour (raw iron); a bow; walled in at night, then went to help the player; 20 hp, no deaths in the 30 minutes |

**Measured:** about $0.13 per play-hour on Haiku 5.5 in ordinary play, 94% of it the mind loop (~6 decisions a minute, ~5.7k input tokens each, mostly cached). The event-dense probe above extrapolated to $0.07; real play wakes it more often (every finished or failed step of its own work is an event). On Sonnet 5.5 (20x the price) the same session would be about $2.5 per play-hour.

**What the session showed** (gameplay findings, artifacts `artifacts/mind/session-2026-11-27T15-24-35-580Z.json`, local): it chose its own work throughout (birch logs, planks, table, wooden then stone pickaxe, iron ore, coal; a shelter at dusk); it asked to craft `oak_planks` from birch logs four times in a row with only `missing_ingredients` to go on (fixed in 67bbfb6: the reason names what is missing and what it holds); its shelter attempts failed five times in a row and it died twice at night (a zombie, a husk); after "thanks!" it gave the logs a second time, and later told the player it had never given any (it had): its chat lines about its own past actions are unreliable; one unprompted line about needing coal.

**Second session (e972f4a, after the fixes):** it chose its own work again (logs, table, wooden and stone pickaxe, cobblestone, coal, furnace, smelted 2 iron), walled itself in at dusk with `enclose` and survived the night with zombies around (0 deaths, from 2). Half the model calls of the first session for the same 10 minutes (fewer failures to replan from). Remaining: the mind's own `give` of the logs started at 244 s and was still running 46 s later (the same give as a player request took 2.6 s; a stalled `approach`, the second stall of this kind after a program `goto`, not reproduced), and at 290 s the mind said "here are your 5 oak logs" while it ran; chat, seeing `done_recently`, then said truthfully it hadn't handed them over and did (fixed after: the mind is told a running task isn't done; reports of the current task are in words, not "run mine two iron ore by hand").

**Before the tuning** (same probe, commit 685c8f5 plus working changes, not saved): with a thinking pass, wake -> first action p50 1.7-1.9 s (model p50 1.3-1.8 s, 180-370 output tokens). Without the guards it re-asked a running task, retried the same failing `get cobblestone` 5 times in a row (also in the first saved 74949e4 run; the retry guard came in b2baa28, where it stopped after one refusal in 2/2), and narrated ("took some damage...", "night's coming, i'll..."), which led to the deterministic guards (DECISIONS 2026-11-27 mind loop).

**What it chose on its own** (examples from the runs): logs -> crafting table -> wooden pickaxe -> stone; after a death, walked back to where its things dropped (a run at 180966c, not kept); at dusk, stayed by the player; on a field with no stone, one try and then something else.

## Its own goals (A8)

`npm run mind:goals -- --save` (second server, about 80 s, $0.07 on Opus 5.5, $0.003 on Haiku 5.5): a fresh agent alone in the grove, a player comes over and asks "what are you up to?" and "why that?", then "can you bring me 2 logs?", then the bot is restarted with the same state directory. Checks from its goal log (`goals.jsonl`), tasks and chat. Commit 975b739, all clean.

| Run | Model | Result | Its goal and why | Asked what / why | Request, then back | After the restart |
|---|---|---|---|---|---|---|
| `bench/mind/goals-2026-11-27T18-03-08-470Z.json` | Opus 5.5 | 10/10 | "get stone tools": empty inventory, trees nearby | "right now: getting 8 log, for my goal: get stone tools" / "my inventory was empty and there are trees right here, so wood first, then stone tools" | give started 1.2 s after the line, done at 3.5 s, own task suspended then the same task running 0.1 s later | same goal, next step a wooden pickaxe |
| `bench/mind/goals-2026-11-27T18-03-59-091Z.json` | Opus 5.5 | 10/10 | same | same report / same reason | done at 4.2 s, same task resumed | same goal |
| `bench/mind/goals-2026-11-27T18-04-51-105Z.json` | Opus 5.5 | 10/10 | same | same report / "...so stone tools seemed like the best first step" | done at 3.6 s, same task resumed | same goal |
| `bench/mind/goals-2026-11-27T18-05-52-929Z.json` | Haiku 5.5 | 10/10 | "gather wood and build basic tools": no tools or materials yet | its own words (goal and progress) / "every basic tool starts with wood..." | done at 4.3 s, same task resumed | same goal |

Over a longer stretch, the Opus 10-minute session above finished its first goal and chose the next with a reason. Limits: short request (a give of logs it held); a goal ending as `dropped` for a better reason not seen in-world (unit-tested, `mind/goals.test.ts`); goals so far are early-game progression.

## A11 paired play sessions (2026-11-28)

**Measured at 3dc0bfc.** One 600-second grove session per model. Both used fresh worlds with seed `ai-player-a11-pair`, empty inventories, fresh agent memory, the same noon start, difficulty and player script. Both summaries record a clean checkout. The only gameplay setting varied was `GMI_CHAT_MODEL`.

| Model and saved run | Own goals marked done | Arbiter tasks failed | Arbiter tasks done | Player's log request | Deaths | Model spend |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| [Haiku 5.5](../../bench/mind/session-2026-11-28T07-24-08-958Z.json) | 1 | 11 | 27 | Give task completed, 3 oak logs | 0 | $0.01912 |
| [Opus 5.5](../../bench/mind/session-2026-11-28T07-24-32-795Z.json) | 1 | 7 | 11 | Give task failed, `cant_get_there` | 1 | $0.66027 |

Opus met the two play-session thresholds set before the run. Each model marked its first wood/tools and shelter goal done. Failures count every arbiter `failed` event, including a parent plan when its child failed. Four of Haiku's 11 failures came from those parents. Goals are model-reported. In particular, Opus marked its goal done after two shelter programs failed their final block checks. The task totals depend on how each model breaks up its work.

Haiku finished with a stone pickaxe and seven raw iron. Opus lost its gear and later made another stone pickaxe. At 230 s its staircase program reported air under its last destination at y=137. At 232 s it died from a fall at y=77 in the same x/z column. The grove has only three layers of dirt under the grass. The trace establishes the fall but does not identify exactly which input took the bot over the edge. This pair alone cannot establish a general model ranking. The blind request half of the criterion remains open.

**Reproduction.** Start from the gameplay revision above with the locally accepted EULA and configured runtime key. Use two previously unused server directories so that each gets a fresh world. In the checkout root run each command once, then stop any server started for it.

```sh
MC_SEED=ai-player-a11-pair MC_SERVER_DIR=.local/server-a11-haiku-3dc0bfc MC_PORT=25581 MC_RCON_PORT=25591 GMI_CHAT_MODEL=claude-haiku-5-5 npm run mind:session -- --minutes 10 --save
MC_SEED=ai-player-a11-pair MC_SERVER_DIR=.local/server-a11-opus-3dc0bfc MC_PORT=25582 MC_RCON_PORT=25592 GMI_CHAT_MODEL=claude-opus-5-5 npm run mind:session -- --minutes 10 --save
```

At `3dc0bfc` the model variable is `AI_PLAYER_CHAT_MODEL` (renamed to `GMI_CHAT_MODEL` in `93b3dbf`); with the wrong name both runs silently use the default, Opus. The two runs above overlapped on one machine (started 24 s apart); run them one after the other if tick timing matters. The grove is a slab over open air (y=137-140 over ground at y=77), so digging below its third dirt layer opens a 60-block shaft: Opus's death came from such a hole, about 3 s before its staircase program's last step was refused.

Read `goalsDone`, the length of `failedTasks`, `tasksDone` and `deaths` in each summary. The local `artifacts/mind/session-<run>.json` file retains the full event stream. **Verified** both saved summaries against their events, including task failure IDs, model calls (50 Haiku, 44 Opus), zero model errors, empty starting inventory and 600 s duration. World ticks, mobs and model responses can vary on a rerun.

### Same commit as set 11 (9cdf6d8, 2026-11-28)

**Measured.** The pair rerun at 9cdf6d8, whose `adapter/` is identical to df35ba7 (set 11's commit; `git diff df35ba7 9cdf6d8 -- adapter/` is empty), one after the other (not overlapping), fresh servers `.local/server-a11-{haiku,opus}-9cdf6d8`, the same seed and commands as above with `GMI_CHAT_MODEL`. The Opus summary says `dirty: true` only because the Haiku summary was untracked at the time.

| Model and saved run | Own goals marked done | Arbiter tasks failed | Arbiter tasks done | Player's log request | Deaths | Model spend |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| [Haiku 5.5](../../bench/mind/session-2026-11-28T08-24-14-467Z.json) | 2 (wood and tools; stone tools and shelter) | 11 | 31 | gave 4 oak logs | 0 | $0.01759 |
| [Opus 5.5](../../bench/mind/session-2026-11-28T08-34-52-750Z.json) | 2 (stone tools; iron pickaxe, made at 188 s) | 6 | 15 | got 7 logs, gave 4 | 1 | $0.78287 |

Opus met the play-session half of A11 "Better model" again; with set 11 (17/20 vs 10/20) the criterion is ticked. Haiku's failures were mostly mind programs whose checks failed (searches for iron, waiting for dawn) and crafting without a table. **Opus died the same way in both pairs:** at 468 s its "stair down for iron" program failed with "nothing to stand on at 3041 137 4069 (air under it)" and it fell to y=86. The grove's slab is four blocks thick over open air, so the bottom step of any staircase opens a shaft, and the bot then goes into it. In natural terrain the same step can meet a cave or ravine. Next action in STATUS.

### Review pair (9522084 / 582fbbe, 2026-11-28)

**Measured** by the independent review (`docs/reviews/2026-11-28-runner-review.md`): one after the other, fresh servers `.local/server-review-{opus,haiku}-27e736f`, the same seed and commands; `adapter/` identical to df35ba7, both `dirty: false`.

| Model and saved run | Own goals marked done | Arbiter tasks failed | Arbiter tasks done | Player's log request | Deaths | Model spend |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| [Opus 5.5](../../bench/mind/session-2026-11-28T08-59-38-799Z.json) | 1 (stone tools and shelter) | 7 | 10 | failed: no logs in sight, then couldn't reach the player | 0 | $0.56408 ($3.38/h) |
| [Haiku 5.5](../../bench/mind/session-2026-11-28T09-10-06-747Z.json) | 0 (dropped wood and tools at 159 s) | 7 | 21 | failed: throw refused, too far | 0 | $0.01504 |

Opus at least as well on both counts, narrowly. By failures per task ended the pairs are about even (9cdf6d8: Opus 29%, Haiku 26%); the count is what the criterion names.

### Staircase fix check (0e3d730, 2026-11-28)

**Measured.** One Opus 5.5 session after `mine` stopped breaking the floor under its own feet (STATUS, A11 last mission): `MC_SEED=ai-player-a11-pair MC_SERVER_DIR=.local/server-a11-opus-0e3d730 MC_PORT=25583 MC_RCON_PORT=25593 GMI_CHAT_MODEL=claude-opus-5-5 npm run mind:session -- --minutes 10 --save`, `dirty: false`.

| Model and saved run | Own goals marked done | Arbiter tasks failed | Arbiter tasks done | Deaths | Model spend |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Opus 5.5](../../bench/mind/session-2026-11-28T09-32-47-244Z.json) | 1 (stone tools) | 15 | 6 | 0 | $0.80448 |

Three staircase programs reached the grove slab's bottom layer (y=137). Each stopped there, refused with "nothing to stand on", and the bot didn't fall; in both earlier Opus sessions it died at this step. The extra failures are the model retrying stairs through a floor with a void under it, plus shelters it couldn't close. The bot ended with no iron tools. This is a check of one session, not a comparison.
