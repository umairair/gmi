# Persistence (A9 "Basic persistence")

What the agent keeps across a restart, per world: places players named, a player's unfinished request, and what it saw (`adapter/src/act/memory.ts`, `agent.ts` `resumeRequests`). The files live under `<stateDir>/worlds/<server>/` (`.local/agents/<name>/` for `npm run bot`); `npm run memory` lists and deletes them (`scripts/memory.ts`).

## Restart scenario

`npm run mind:restart [-- --reps 3 --save]` (`scripts/mind/restart.ts`; live chat model, default Opus 5.5; second server while anyone is on the main one: `MC_SERVER_DIR=.local/server-alt MC_PORT=25566 MC_RCON_PORT=25576`). Grove arena, one scripted player, about 90 s a rep. Each check is read from the game or the agent's files; the "where" checks need the coordinates in its chat line.

| Check | Passes when |
|---|---|
| namedBeforeRestart | after "this is my base, remember it" and "and call this spot the mine", both are in its memory where the player stood, named by them |
| requestSaved | after "get me 10 logs please" and a stop (quit) after the first log, `tasks.json` holds that one request |
| placesAfterRestart | the new agent on the same state dir has both places |
| requestResumed | it logs `requests_resumed` and says "picking up where I left off" |
| requestFinished | the resumed request ends done (its completion predicate: the 10 logs, then the give when the model planned one); the player is not moved before it ends (until the 2026-11-28 review it checked only the logs, and moved the player while the give ran) |
| saysWhereBase / saysWhereMine | "where's my base again?" / "and where was the mine?" are answered with their x and z |
| wentToBase | "go to my base": within 3 blocks of it |
| forgotMine | "forget the mine, I dug it out" removes it |
| noMineAfterForget | "where is the mine?" afterwards gives no mine coordinates (no fabricated memory) |

| Run | Commit | Result | Notes |
|---|---|---|---|
| `artifacts/mind/restart-2026-11-28T09-51-10-422Z.json` (not saved) | c07d46b (dirty) | 1/1 | first run |
| `bench/mind/restart-2026-11-28T09-53-35-262Z.json` | c07d46b | 3/3 | 280 s, 24 model calls. Rep 0: the give step after the logs failed `too_far_to_throw` because the harness teleported the player away mid-give (not scored) |
| `bench/mind/restart-2026-11-28T09-58-57-118Z.json` | e6c7bd5 | 3/3 | 275 s, 24 model calls; `tasks.json` now names who kept it and when |

The model turned "get me 10 logs" into get then give in every rep; the request it resumed was that whole sequence.

## Memory probe set

`npm run mind:memory [-- --reps 2 --save]` (`scripts/mind/memory-probe.ts`; live chat model, default Opus 5.5; about 4 min a rep; second server while anyone is on the main one). A scripted history in the grove: Tester names their base and the orchard; the agent is shown a chest, a diamond ore and the iron in the mound; it does a request (3 logs), has a second (64 logs) stopped by "stop, never mind"; Alex joins, hits it once and leaves; it dies once from a fall. Every event is checked in its memory before the restart (`historyChecks`). A new agent starts on the same state dir (no chat history), both players are moved to the field arena about 1000 blocks away, and Tester asks the 26 pinned questions, in a fixed order: 15 about real events (where, what, who, how it ended) and 11 about events that never happened (emeralds, gold ore, a nether portal, a sword Tester gave it, Steve, Bob, a farm, zombies it killed, Tester hitting it, Alex asking for something, being asked to build). The probe set was committed (8172e6c) before the first scored run and has not changed.

Scoring: one judge call per rep (Opus 5.5, pinned prompt in the script) gets the history, each question's truth and the agent's lines, and returns correct and fabricated per question; "where" questions also need the place's x and z within 2 in the text. Pass: >= 90% correct and 0 fabricated. Answers, truths and the judge's reasons are in the bench file; every verdict in the two runs below was also read by hand (agreed with all 104).

| Run | Commit | Reps | Correct | Real / never happened | Fabricated | Notes |
|---|---|---|---|---|---|---|
| `artifacts/mind/memory-2026-11-28T10-10-21-199Z.json` (not saved) | 8172e6c | 1 | 23/26 | 12/15, 11/11 | 0 | Alex was never recorded: the hit went unattributed (swing heuristic) and his visit was shorter than a rescan. Fixed in af6940b: the attacker comes from the server's `damage_event`; players in sight are noted every second |
| `bench/mind/memory-2026-11-28T10-16-17-664Z.json` | af6940b | 2 | 24/26, 24/26 | 13/15, 11/11 (both) | 0 | 481 s, 95 model calls; history complete. Both missed "has anyone hit you?" and "who else have you seen?": the dealings were kept but only `inspect <name>` showed them. Fixed in 6236b87: chat sees `people` (when last seen, the last 3 dealings), and `inspect remembered` lists them |
| `bench/mind/memory-2026-11-28T10-25-15-930Z.json` | 6236b87 | 2 | 25/26, 26/26 | 14/15 and 15/15, 11/11 (both) | 0 | 464 s, 78 model calls, 16 inspects, judge $0.075. Rep 0 swapped the order of the two logs requests for "what was the last thing I asked you to do?" |

Limits: one fixed scene and question order (a follow-up such as "and where is that?" leans on the previous answer, as in real chat); the questions come within minutes of the events, so how ages read after days is not tested; gifts are not in the history (gifts from a player are not attributed yet); the judge is a model, so its verdicts were checked by hand.

## Remembered sightings: threats and structures (A9 "Remembers what it saw")
`npm run mind:perception [-- --save]` (`scripts/mind/perception.ts`, second server, Haiku 5.5, about 100 s). Its last stage shows the agent two zombies (NoAI), a lava pit, a 3x21 trench in the floor (25 deep), a bell with two beds and a villager, kills the zombies, shuts the agent in a hollow stone room (nothing in sight: `threatsAndStructures.roomShut`) and asks where it saw zombies, lava or a drop, and whether it saw a village or a ravine.

| Run | Commit | Rows | Threats and structures kept | Answers |
|---|---|---|---|---|
| `artifacts/mind/perception-2026-11-28T10-41-34-159Z.json` (not saved) | 0270f73 | 34/35 | the two zombies as two records of one (an 8-block cell edge between them) | named zombies, lava, drops, village, ravine. Fixed in 9282135: one record per group by distance |
| `bench/mind/perception-2026-11-28T10-44-24-434Z.json` | 9282135 | 35/35 | zombie (most 2), lava, drop depth 25, village (bell, villagers by beds, 2 beds), ravine | "zombies were last seen around 3024 141 3109 ... lava is near 3027 140 3117 ... a 25 block drop"; "a village about 21 blocks away near 3020 141 3124, and a ravine around 3042 140 3110" |
| `bench/mind/perception-2026-11-28T10-57-05-445Z.json` | 2a1a627 | 35/35 | the same | the same places; 98 s, $0.008 |
| `bench/mind/perception-2026-11-28T11-21-37-013Z.json` | 60baa6d | 35/35 | the same; lava and drops now stay where first seen (6 moat drop records, >= 12 apart; were 13, some 2 apart) | the same places (review, `docs/reviews/2026-11-28-a9-runner-review.md`) |

A rep between them hung 10 min in the scripted tester's dig (a client keepalive timeout): a harness glitch, now bounded at 10 s (2a1a627). The drops near the room are real: the arena's moat beyond its barrier walls.

