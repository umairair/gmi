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
| requestFinished | it holds the 10 logs |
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
