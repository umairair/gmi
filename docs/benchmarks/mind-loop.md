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

**Before the tuning** (same probe, commit 685c8f5 plus working changes, not saved): with a thinking pass, wake -> first action p50 1.7-1.9 s (model p50 1.3-1.8 s, 180-370 output tokens). Without the guards it re-asked a running task, retried the same failing `get cobblestone` 5 times in a row (also in the first saved 74949e4 run; the retry guard came in b2baa28, where it stopped after one refusal in 2/2), and narrated ("took some damage...", "night's coming, i'll..."), which led to the deterministic guards (DECISIONS 2026-11-27 mind loop).

**What it chose on its own** (examples from the runs): logs -> crafting table -> wooden pickaxe -> stone; after a death, walked back to where its things dropped (a run at 180966c, not kept); at dusk, stayed by the player; on a field with no stone, one try and then something else.
