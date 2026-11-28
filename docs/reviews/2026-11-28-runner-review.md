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
