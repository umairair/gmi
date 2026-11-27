# No skill needed (ROADMAP A11 P0)

Requests no chat skill covers, said in chat to the full agent on the live model (Haiku 5.5, mind loop
off) in the field arena, judged from world state. `npm run noskill -- --set <set> [--case ids] [--save]`
(`scripts/noskill/run.ts`; use the second server while anyone is on the main one). Each set's lines,
scenes and success checks are in `scripts/noskill/<set>.jsonl`. They were written by a separate agent
that saw only the `run` tool's description, never `act/program.ts`, and each set was committed before
its first run. **A set's first run is its score**. After that the set is tuned on: failures were fixed
in the primitives, perception or validator, never with per-request skills or per-request prompt
lines. About $0.0035 per 12-request run.

| Set | Run | Commit | Result | Note |
|---|---|---|---|---|
| requests (set 1) | first runs, not saved | 9046fe5 + fixes | 0/6, 3/6, 3/6, 2/6 (halves) | baseline 0/6: blocks other than containers invisible, op steps rejected |
| requests | `bench/noskill/2026-11-27T10-10-32-395Z.json` | 625cb5d | 7/12 | tuned |
| requests | `bench/noskill/2026-11-27T10-20-02-840Z.json` | d8fc496 | 9/12 | tuned; breed then fixed alone (5097284) |
| **holdout2** | `bench/noskill/2026-11-27T10-27-13-439Z-holdout2.json` | 1e7435e | **6/12 (first run, scored)** | furnace slots, chest by a landmark, drops not picked up, spider, chat cue re-sent to the model, shovel |
| holdout2 | `bench/noskill/2026-11-27T10-32-56-002Z-holdout2.json` | 57e3115 | 9/12 | tuned |
| holdout2 | `bench/noskill/2026-11-27T10-39-59-407Z-holdout2.json` | 739cd0c (dirty: runner only) | 9/12 | tuned; gate and shovel then passed alone (18743c2) |
| **holdout3** | `bench/noskill/2026-11-27T10-49-24-645Z-holdout3.json` | 34b9461 | **8/12 as scored; 9/12 with the note check fixed** | the note block reached note 5 (pass); the check compared the string "5" with a number. Failed: "the post behind you" (didn't know its own facing), leash (a soft-item bug), the smoker (scene bug: never cooked; the model also declined) |
| holdout3 | case reruns, not saved | 03f1730-d38e392 | lantern, leash, note pass; smoker fails | smoker: the model waits for 1 cooked beef, not 3 |
| requests, holdout2 | case reruns, not saved | 701df51 | pillar_on_red_wool, kill_spider_by_chest pass | new `pillar` and `kill` steps; the chest 19 blocks off had been invisible (mineflayer `findBlocks` skips diagonal chunk sections) and the reflex no longer hits a daylight spider |
| **holdout4** | `bench/noskill/2026-11-27T11-24-21-735Z-holdout4.json` | a797700 | **6/12 (first run, scored)** | armour stand (no interact-at), swap (stood in the cell it placed into), chest branch (model timeout at 4 s, keyword fallback), stone beside obsidian (plain blocks invisible), bonemeal (`times: 3`, not until grown), husk then door (`close{pos}` rejected) |
| holdout4 | `bench/noskill/2026-11-27T11-31-29-427Z-holdout4.json` | 8ce4171 (dirty) | 10/12 | tuned; misses: item frame named by position (fixed in 8783d25, then passed alone), chest branch (malformed JSON from the model: noise) |
| holdout3 | `bench/noskill/2026-11-27T11-34-52-982Z-holdout3.json` | 8783d25 (dirty) | 9/12 | regression check: emerald bricks (a 2-block `goto` stalled 86 s; passed 2/2 alone; walks now time out by distance), lantern (model asked which post), smoker (as before) |

**Status (not met):** the criterion is >= 8/10 (80%). The blind first runs give 50% (holdout2),
75% (holdout3, with its check fixed) and 50% (holdout4). Tuned reruns reach 75-83%. Each set's
first-run failures have mostly been missing primitives or perception gaps, fixed in general code;
the blind first-run rate has not risen yet. Open across the sets:
- **Rotten flesh into a hole:** no terrain-shape perception.
- **Smoker "when it's done":** model judgement (waits for 1 of 3).
- **Model output noise:** malformed JSON in a stringified step list (holdout4 chest branch), a clarifying question instead of acting (holdout3 lantern), `times: N` where "till it grows" needs `until`.

The next score must come from a fresh blind set (5) on the current code.
