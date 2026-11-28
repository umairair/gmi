# Independent review: A11 "Cost" and "Better model, better player", 2026-11-28

Reviewer: Claude (Opus 5.5), runner review session. Range `8ebe33f..27e736f` (60 commits), centred on the two A11 criteria ticked in it: **Cost** (`0c499f4`) and **Better model, better player** (`27e736f`). The rest of the range (A8 mission 8, the runner's second provider, the supervisor, the rename, README) was already reviewed (`2026-11-28-cross-review.md`, `2026-11-28-provider-activation.md`, `2026-11-28-codex-provider-review.md`) or is docs only; I didn't redo it.

A founder playtest was on the main server the whole time (`GMI_Alpha` online from `.local/playtest/checkout`). Every real-server run below used separate disposable servers (`.local/server-alt` on 25566, `.local/server-review-*` on 25583/25584), so the playtest wasn't touched.

## Verdict: both criteria kept

| Claim | Result |
|---|---|
| `npm run doctor`, `npm run check` at 27e736f | **Reproduced**: environment OK; 197 TypeScript tests, roadmap check, typecheck, Rust test pass |
| Cost: Opus 5.5 mind loop fits $5 per play-hour | **Reproduced** (records and a new run, below) |
| Better model, blind half: set 11 Opus > Haiku at one commit | **Reproduced**: Opus 19/20, Haiku 14/20 at 27e736f |
| Better model, play half: Opus at least as well in a 10-minute grove session | **Reproduced, narrowly**: goals 1 vs 0, failed tasks 7 vs 7 (below) |

## Cost

- **Reproduced from the records** (**Measured**: a `node -e` loop over every `bench/mind/session-*.json` whose `provider` is Opus, printing `usdPerPlayHour`). 64 Opus 5.5 ten-minute summaries before this review (975b739 to 9cdf6d8, grove sessions and Dragon Run legs): 63 are under $5 per play-hour, lowest $0.47. The busiest grove session is **$4.70** (`session-2026-11-28T08-34-52-750Z.json`, the 9cdf6d8 pair). One Dragon Run leg is over: **$5.99** (`session-2026-11-27T23-50-45-614Z.json`, a9db7c1); its 30-minute run (three legs, $0.41 + $0.12 + $1.00) averaged $3.06, so as an hourly average it fits.
- **New run:** the Opus grove session below spent **$0.56 in 600 s, $3.38 per play-hour** (`bench/mind/session-2026-11-28T08-59-38-799Z.json`). **Reproduced.**
- **Challenge.** The ticked text cited $3.07-4.19 and the 30-minute run averages; it didn't mention the $4.70 session or the $5.99 leg. Both are now in the criterion's evidence. The budget holds as an hourly average, with little margin on busy play: a bigger prompt or more wake events would cross it. Not a reason to untick.

## Better model, blind half

- **Set 11 provenance holds.** `holdout11.jsonl` was committed in df35ba7 at 08:10:07 UTC, 11 s before the first run started (08:10:18). Both first runs record `commit df35ba7`. The Haiku run's `dirty: true` is the Opus result file sitting untracked in `bench/noskill/` (the noskill harness counts any `git status --porcelain` line, untracked output included); no code differed.
- **The post-run judge change can only help Opus's first run.** 9cdf6d8 relaxed `build_fill_hole_planks` (grass may spread onto the hole's floor) after the first runs. Opus's first-run miss there had all nine cells planked and 11 planks left. It failed on a condition the detail didn't record, and grass spread is only a hypothesis (`docs/benchmarks/noskill.md`). The relaxation can only raise Opus's score, so the recorded 17/20 is the conservative number. Haiku's miss there is real: it left the cells as air.
- **Rerun at 27e736f** (harness with the setup resistance and the relaxed judge, `adapter/` identical to df35ba7), on the second server, one after the other:
  - `MC_SERVER_DIR=.local/server-alt MC_PORT=25566 MC_RCON_PORT=25576 npm run noskill -- --set holdout11 --save`: **Opus 5.5 19/20**, $0.31 (`bench/noskill/2026-11-28T08-48-27-399Z-holdout11.json`). Miss: `cook_beef_in_smoker` (it put beef and fuel in, then left before it cooked).
  - the same with `GMI_CHAT_MODEL=claude-haiku-5-5`: **Haiku 5.5 14/20**, $0.011 (`...08-53-57-972Z-holdout11.json`). Misses: chest minecart, shulker (stored then took it back out), torch on the fence post (only walked there), hole (planks a layer too low), trapdoor (the wrong one), cobble tower (`goto` instead of pillaring). All model choices; no harness fall deaths this time.
  - The set is no longer blind after its first run, so this is a reproducibility check, not a second blind score. The gap held (7 then 5 cases).

## Play half

A third matched pair, one after the other, on fresh servers with the recorded seed and commands (`MC_SEED=ai-player-a11-pair MC_SERVER_DIR=.local/server-review-{opus,haiku}-27e736f MC_PORT=2558{3,4} MC_RCON_PORT=2559{3,4} GMI_CHAT_MODEL=claude-{opus,haiku}-5-5 npm run mind:session -- --minutes 10 --save`). Opus ran at 9522084 and Haiku at 582fbbe; between them only the runner and the harnesses' `dirty` line changed, and `adapter/` is identical to df35ba7. Both summaries say `dirty: false`.

| pair | goals done Opus / Haiku | failed tasks Opus / Haiku | deaths Opus / Haiku |
|---|---|---|---|
| 3dc0bfc (Codex) | 1 / 1 | 7 / 11 | 1 / 0 |
| 9cdf6d8 | 2 / 2 | 6 / 11 | 1 / 0 |
| **9522084 / 582fbbe (this review)** | **1 / 0** | **7 / 7** | **0 / 0** |

(`bench/mind/session-2026-11-28T08-59-38-799Z.json` Opus, `...09-10-06-747Z.json` Haiku.) **Reproduced, narrowly:** Opus did at least as well on both counts, as the criterion asks, in all three pairs. This time the failed tasks tied and the goal lead was one. Opus also had stone tools and a shelter by 160 s; Haiku dropped its wood-and-tools goal at 159 s without marking it done. Neither did the player's give: Opus found no logs it could see (`no_source`), then couldn't reach the player (`cant_get_there`); Haiku's throw was refused (`too_far_to_throw`). Opus did that give in the 9cdf6d8 pair. Neither died, so the staircase fall didn't recur in this run.

**Challenge: failed tasks is a raw count.** Opus does fewer, longer tasks. Measured as failures per task ended, the 9cdf6d8 pair is about even: Opus 6 of 21 (29%), Haiku 11 of 42 (26%). The criterion's text is the count, and Opus met it. The progression lead is the stronger signal: an iron pickaxe at 192 s in the 9cdf6d8 pair against Haiku's stone tools at 232 s. That lead is real but rests on single runs. I don't untick; the next comparison should report failure rate and progression as well as the count.

## Defects found

1. **Fixed (582fbbe): misleading `dirty` flags.** `noskill` and `mind:session` counted any `git status --porcelain` line, so the other model's untracked result file made a clean run say `dirty: true`. That happened twice in this criterion's evidence (set 11 Haiku, the 9cdf6d8 Opus grove session). Both now look only at `adapter`, `scripts` and the package files, the way `perception.ts` and `goals.ts` already did. Verified: the Haiku session above ran with this review's untracked file present and says `dirty: false`.
2. **Not a defect, recorded:** the 9cdf6d8 judge relaxation for `build_fill_hole_planks` came after the first runs. At most, Opus's recorded 17/20 undercounts it by one.
3. **Seen, not chased (bounded):** a grove player's "give me logs" failed for both models in this pair, each for a different reason. Opus asked for `log` with none in sight; Haiku's throw was refused at that distance. Single occurrences; listed for the next play session to watch.

## Recommendations

- The comparison is three single-run pairs that all point the same way, and the blind set gap reproduced (17-10 first run, 19-14 rerun). That is enough for this criterion. A future model comparison (B3) should add failure rate and progression, and more than one run per model.
- Cost: keep the $5 per play-hour ceiling in view. Busy grove sessions reach $4.70, and a 10-minute burst can exceed it. Anything that grows the mind's prompt or wake rate should re-measure it.
- The A11 next mission in STATUS (the staircase fall, then the two uncommon-mechanics cases) is unchanged by this review.

Also in this session (founder steering, not part of the review): 0d8bf7f, the supervisor's first dashboard start opens the browser, and the address is printed by the supervisor and by `runner:status`.

---

# Independent review of A6 protection, travel and the A7 team task

Codex runner review of `f50157f..b044c41`, 2026-11-28. The scope was the three requested roadmap ticks and the nearby co-mining regression. I ran the world checks on Minecraft 1.21.11 in the default Human style. Each command was bounded below 10 minutes. The review used one rep per scenario and one run of each team configuration, and checked the original five-run team medians directly from the committed summaries.

The default server initially reported stopped, but its world lock belonged to a live Java process. The first harness attempt stopped at server startup. RCON reported zero players online. I restored the default server PID file, which the attempted start had overwritten, and ran the gameplay checks on a separate disposable server using `MC_SERVER_DIR=.local/server-review-a6-a7-b044c41 MC_PORT=25583 MC_RCON_PORT=25593`. The default server kept running throughout. I checked for players before each new harness command.

## Reproduction at b044c41

`npm run doctor` reported environment OK. `npm run check` passed the roadmap check, typecheck, 217 TypeScript tests, Rust lint and one Rust test. The gameplay harnesses mark a tree dirty once a previous summary is untracked. The baseline run code stayed at b044c41.

| Command | Result | Run ID |
|---|---|---|
| `npm run scenarios -- --scenario protect_logs,protect_stone --reps 1 --save-summary` | **Reproduced.** 2/2. Eight logs and six cobblestone collected in their respective scenarios. All 62 build blocks intact in each run. | `2026-11-28T21-46-58-304Z` |
| `npm run scenarios -- --scenario travel_pit,travel_pit_program,travel_wall,travel_ledge --reps 1 --save-summary` | **Reproduced.** 4/4. Both pit routes dug six dirt blocks, the wall route dug four stone blocks, and the ledge used a two-block pillar. | `2026-11-28T21-48-10-142Z` |
| `npm run scenarios -- --scenario travel_gap,travel_planks,travel_refused --reps 1 --save-summary` | **Reproduced.** 3/3. Five-block bridge, no health lost. All 196 planks intact. Adventure mode refused the first planned dig and the stone wall stayed intact. | `2026-11-28T21-49-09-155Z` |
| `npm run scenarios -- --scenario travel_pit_come --reps 1 --save-summary` | **Reproduced.** 1/1. Climbed out and stopped 2.29 blocks from the tester. | `2026-11-28T21-49-29-350Z` |
| `npm run scenarios -- --scenario eat_goto,program_basics,program_stair_drop,program_aquifer,approach_distance,protect_stone,stone_pickaxe,co_mine --reps 1 --save-summary` | **Reproduced.** 8/8. Co-mining took 20 lane cells in parallel with the tester, made a pickaxe, had zero intrusions and resumed 1.95 game seconds after combat. | `2026-11-28T21-49-48-999Z` |
| `npm run movement -- --impl ours --scenario blocked,gaps,obstacles,hazards --reps 1 --save-summary` | **Reproduced.** 4/4. | `2026-11-28T21-53-50-074Z` |
| `npm run team -- --agents 2 --save-summary` | **Reproduced.** 258.2 s, 64 logs and 32 cobblestone, zero clashes, 99 blocks mined. | `2026-11-28T21-54-54-686Z` |
| `npm run team -- --agents 1 --save-summary` | **Reproduced.** 484.2 s, 64 logs and 32 cobblestone, 99 blocks mined. | `2026-11-28T21-59-17-623Z` |
| `npm run team -- --agents 2 --kill-after 90 --save-summary` | **Reproduced.** The server logged `GMI_Team2 was killed` at 90.1 s. Its eight-cobblestone lease expired and the survivor filled the chest at 410.6 s. | `2026-11-28T22-07-25-317Z` |

The fresh solo and pair times give **1.88×** on the same arena and start. The original medians independently recalculate to 480.2 s solo and 256.6 s paired, or **1.87×**. All ten original runs delivered the full request with zero recorded clashes. The fresh pair also mined the same 99 blocks as the solo run. The clash metric covers nearby mining over a 20-second window. It does not measure every possible obstruction at the chest.

`npm run chat:eval -- --set dev --tag comine` reproduced the 5/5 offline fallback cases. The existing Opus intent result was **Not checked** with a new model call. The gameplay regression submitted the same typed goal directly.

## Findings and follow-up

1. **P0, fixed in this review. A route could destroy a newly protected build after planning.** I added an earthworks case that changes the far layer of the stone wall to oak planks after the work planner returns a route. At b044c41 with only the fixtures added, the agent completed travel and removed two of the 98 planks. The explicit program mine in the same run succeeded and logged why its target was built. **Not reproduced** for preservation of a newly protected wall on the reviewed code. See `bench/scenarios/2026-11-28T22-14-59-769Z.json`. The tunnel unit test also failed before the fix because it dug once after a neighboring plank made the stone part of a build during aim.
2. **P1, before the A7 founder playtest.** The team harness is the only caller of the coordinator and workers. It validates the final chest against the server, while the in-process coordinator ends from deposit deltas. Add a regular player request entry point and reconcile progress against the chest before relying on it with players or other inventories changing the contents. The scripted A7 criterion holds for the recorded task.
3. **Limits of the A6 evidence.** Protection covers recognized builds. Natural-only structures the bot never saw placed remain a known limitation. The server refusal case uses adventure mode, and the test covers one refused dig. Claim-plugin behavior and interruption mid-bridge were **Not checked** in-world.


## Verification of the fix

Commit `7f8d3b4` rechecks the current block and build protection just before an incidental dig. Travel keeps its planned edits separate from an explicit program mine. Gathering and co-mining revalidate targets after aiming, and bridge travel stops writing drive and look controls when its task has been cancelled. The old wall scenario and the changed-wall check read the planks from a second client's view.

- `npm run scenarios -- --scenario travel_changed_wall,protect_deliberate,protect_logs,protect_stone,travel_wall,travel_gap,travel_planks,travel_refused,co_mine --reps 1 --save-summary` **passed 9/9** in `bench/scenarios/2026-11-28T22-15-35-280Z.json`. The changed-wall run stopped with `blocked_by_build` and all 98 planks intact. It had already started one stone dig before the update. The deliberate mine removed the targeted plank and logged `built`. The A6 protection scenarios each kept all 62 blocks intact.
- `npx --no-install tsx --test adapter/src/act/built.test.ts` failed on the new pre-fix assertion (one dig instead of zero). With the fix, `npm run check` passed all 218 TypeScript tests, the roadmap and type checks, Rust lint and the Rust test.

All three requested ticks stand after the fix. No criterion moved to the backlog during this review. The existing race rules deferral remains documented under R11 with its Gate A trigger. A6 mission 3 remains the next milestone work after the next runner session reviews the patch.
