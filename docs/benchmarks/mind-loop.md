# Mind loop (ROADMAP A11)

`npm run mind:probe -- --save` on the second server (`MC_SERVER_DIR=.local/server-alt MC_PORT=25566 MC_RCON_PORT=25576`), live Claude Haiku 5.5, effort low, no thinking pass (the default; `AI_PLAYER_MIND_THINK=on` adds it). One run is about 2 minutes: alone in the grove with nothing asked; a player walks into view; "come here"; 3 damage; dusk and dawn; "stop", then an empty field for 65 s. Committed summaries: `bench/mind/probe-*.json`.

**Measured:** 5 runs, 2026-11-27, commits 74949e4 (3) and b2baa28 (2).

| | value |
|---|---|
| decisions | 62 (acted 31, said 5, nothing 26) |
| wake -> first action (decisions that acted or spoke), p50 / max | 1271 ms / 2039 ms (n = 36) |
| model call, p50 | ~1.1-1.2 s (input ~3.2k tokens, 2.7k of them cache reads; output ~150-180) |
| wake kinds that led to a decision | start, sees (player 5/5), hurt 5/5, task_done 5/5, task_failed 4/5, time 5/5, inventory 5/5, idle 5/5, timer 1/5 |
| a player's request vs its own task | "come here" ran first in 5/5; its own task stayed live (suspended, not cancelled) 5/5 |
| spend | $0.0103 for 64 calls in 533 s, about $0.07 per play-hour in this event-dense probe |

## Spend over a play session (A11 "Cost")

`npm run mind:session -- --minutes 10 --save` (second server): the full agent (mind loop, chat, sight) plays in the grove for 10 minutes of real time with the normal day cycle (noon to midnight), mobs on easy, and a player who joins, says hello, asks for "a few logs", says thanks, leaves, comes back and remarks that it's getting dark. Every model call is logged with its purpose; spend uses Haiku 5.5 list prices (cache reads at a tenth).

| Run | Code | Spend | Per play-hour | Calls | Notes |
|---|---|---|---|---|---|
| `bench/mind/session-2026-11-27T15-24-35-580Z.json` | 489e28c (summary says 67bbfb6: its commit was read at the end; the craft-reason fix in 67bbfb6 was not loaded) | $0.0211 | **$0.127** (mind $0.118) | 67 (mind 63, chat 4; 6.7 a minute), input 376k tokens of which 272k cache reads, output 16k | 62 mind decisions (acted 50, said 2, nothing 10), 0 looks, 2 deaths |
| `bench/mind/session-2026-11-27T16-48-47-802Z.json` | e972f4a (enclose, named failure reasons, chat `done_recently`) | $0.0111 | **$0.067** (mind $0.058) | 34 (mind 30, chat 4; 3.4 a minute), input 204k tokens of which 141k cache reads, output 7k | 30 mind decisions (acted 18, said 1, nothing 11), 0 looks, **0 deaths**: walled itself in at dusk (`enclose`; the first try missed one cell on a transient "must be holding an item", the second held) and stayed in through the night |

**Measured:** about $0.13 per play-hour on Haiku 5.5 in ordinary play, 94% of it the mind loop (~6 decisions a minute, ~5.7k input tokens each, mostly cached). The event-dense probe above extrapolated to $0.07; real play wakes it more often (every finished or failed step of its own work is an event). On Sonnet 5.5 (20x the price) the same session would be about $2.5 per play-hour.

**What the session showed** (gameplay findings, artifacts `artifacts/mind/session-2026-11-27T15-24-35-580Z.json`, local): it chose its own work throughout (birch logs, planks, table, wooden then stone pickaxe, iron ore, coal; a shelter at dusk); it asked to craft `oak_planks` from birch logs four times in a row with only `missing_ingredients` to go on (fixed in 67bbfb6: the reason names what is missing and what it holds); its shelter attempts failed five times in a row and it died twice at night (a zombie, a husk); after "thanks!" it gave the logs a second time, and later told the player it had never given any (it had): its chat lines about its own past actions are unreliable; one unprompted line about needing coal.

**Second session (e972f4a, after the fixes):** it chose its own work again (logs, table, wooden and stone pickaxe, cobblestone, coal, furnace, smelted 2 iron), walled itself in at dusk with `enclose` and survived the night with zombies around (0 deaths, from 2). Half the model calls of the first session for the same 10 minutes (fewer failures to replan from). Remaining: the mind's own `give` of the logs started at 244 s and was still running 46 s later (the same give as a player request took 2.6 s; a stalled `approach`, the second stall of this kind after a program `goto`, not reproduced), and at 290 s the mind said "here are your 5 oak logs" while it ran; chat, seeing `done_recently`, then said truthfully it hadn't handed them over and did (fixed after: the mind is told a running task isn't done; reports of the current task are in words, not "run mine two iron ore by hand").

**Before the tuning** (same probe, commit 685c8f5 plus working changes, not saved): with a thinking pass, wake -> first action p50 1.7-1.9 s (model p50 1.3-1.8 s, 180-370 output tokens). Without the guards it re-asked a running task, retried the same failing `get cobblestone` 5 times in a row (also in the first saved 74949e4 run; the retry guard came in b2baa28, where it stopped after one refusal in 2/2), and narrated ("took some damage...", "night's coming, i'll..."), which led to the deterministic guards (DECISIONS 2026-11-27 mind loop).

**What it chose on its own** (examples from the runs): logs -> crafting table -> wooden pickaxe -> stone; after a death, walked back to where its things dropped (a run at 180966c, not kept); at dusk, stayed by the player; on a field with no stone, one try and then something else.
