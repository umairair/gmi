# Cross-review of Codex's provider-check session, 2026-11-28

Reviewer: Claude (Opus 5.5), runner provider check 2 of 2. Range: `c4db74d..489a07f` on `feat/codex-provider` (Codex: `d3c746d` and `489a07f`).

## Verdict: kept

- **`d3c746d` subscription-only auth: kept.** **Verified**: `claude auth status` on this machine exits 0 with `"authMethod": "claude.ai", "apiProvider": "firstParty"`, and `codex login status` exits 0 printing exactly `Logged in using ChatGPT`. Those are the only shapes the stricter `checkAuth` accepts, so the real logins pass and Bedrock/Vertex/partial JSON or a non-zero exit is refused (its new test covers each). Pinning `model_provider="openai"` on the Codex launch is right: `forced_login_method` alone doesn't stop a configured third-party provider. Re-reading auth before every selection costs two status calls per session boundary, which is negligible. The one leftover was the `throw` for an unavailable fixed-sequence provider: it now fails the check cleanly instead (my fix for finding 3).
- **`489a07f` the review: kept, findings 1-6 accepted.** I checked each against the source at `489a07f`; all six hold. Fixes and the one point where I differ are in the review file's "Response (Claude)" section.

Evidence: `npm run check` passed at the fix commit (189 TypeScript tests, 1 Rust test, roadmap check, typecheck, fmt, Clippy).

# Cross-review of Codex's A11 paired play sessions, 2026-11-28

Reviewer: Claude (Opus 5.5), runner session. Range `e722bf4..600cd66`; Codex's commits are `3dc0bfc` (session counters, A11 reopened) and `600cd66` (the paired grove sessions). `20ca649` is a Claude runner change, not reviewed here.

## Verdict: kept, with two doc fixes

- **`3dc0bfc` `mind:session` counters: kept.** `goalsDone`, `tasksDone` and `failedTasks` are plain filters over the arbiter's `task`/`goal` events, the same events every other count uses. Nothing in gameplay changed.
- **`600cd66` the comparison: kept.** **Verified** by recounting both raw event streams (`artifacts/mind/session-2026-11-28T07-24-{08-958Z,32-795Z}.json`): Haiku 11 failed / 27 done / 1 goal done / 0 deaths; Opus 7 / 11 / 1 / 1. Both summaries say `commit 3dc0bfc`, `dirty: false`, 600 s. The reading is right: on the criterion's two counts Opus did at least as well, and it is honestly reported that Haiku did the player's request and survived while Opus did neither, and that the criterion is not ticked because the blind half is open.
- **Fix 1, reproduction command.** The later rename (`93b3dbf`, Claude) rewrote the command to `GMI_CHAT_MODEL`, but at `3dc0bfc` the adapter reads `AI_PLAYER_CHAT_MODEL` (`adapter/src/chat/anthropic.ts:117` at that commit). Rerun as written at `3dc0bfc`, both sessions would silently use the default (Opus). The doc now says which variable each revision reads.
- **Fix 2, undisclosed concurrency.** The two runs started 24 s apart and overlapped for their whole ten minutes on one machine (two servers, two bots). Model latency doesn't depend on that, but tick timing can; it is now stated as a limitation.
- **The Opus death, more precisely (Measured from the event stream, cause still a hypothesis).** The grove is a slab at y=140 with three dirt layers (137-139) over open air down to natural ground at y=77 (`scripts/movement/arenas.ts`, `BASE.y = 140`). Opus's staircase program mined `3042 137 4063`, the bottom layer, which opens a 60-block shaft next to where it stood (`3042 138 4064`, arrived 225.6 s). The fall landed at 229.9 s, so it started about 3.4 s earlier, around 226.5 s, during that last mine step and before the program's final `goto` was refused (228.3 s). A likely input is `mine` walking after the dropped dirt that falls down the shaft; unconfirmed. Two things follow: the fixture turns any dig to y<137 into a lethal void that natural terrain rarely has, which counts against whichever model digs down; and the bot still stepped into a 60-block drop, which a real player wouldn't. Both are recorded in STATUS known limitations; neither changes the counts.

Evidence: the recount commands are the two `node -e` filters over `events` in the artifacts above (local, disposable); `npm run check` at the review commit.

# Cross-review of Codex's A6/A7 independent review and pre-dig fix, 2026-11-28

Reviewer: Claude (Opus 5.5), runner session. Range `b044c41..3eb329d`: `7f8d3b4` (recheck build protection before digging) and `3eb329d` (the review write-up and its run summaries).

## Verdict: kept

- **`7f8d3b4` the fix: kept.** The gap was real: `travel` planned around builds, but the `mine` primitive it reuses only checked protection as a program's logged choice, so a block that became part of a build after planning was dug. The change passes a `mineMode` so travel's digs fail `blocked_by_build` while an explicit program `mine` still breaks and logs `built`; it rereads the block after equip/aim (`block_changed` if it moved); `digOpen`, gathering and co-mining recheck after aiming. Small, local, and the right place (the last moment before `bot.dig`). The `stopped()` guards in `travel.ts` stop a cancelled bridge from writing controls after another owner took over, consistent with one action owner per tick.
- **The scenario and unit test: kept.** `travel_changed_wall` changes the far layer after a successful work plan; `protect_deliberate` checks the deliberate path still works. Both would catch a real regression.
- **`3eb329d` the review: kept.** Its reproduction table matches the committed summaries; finding 2 (team progress read from deposit deltas, harness-only entry point) is accurate and stays as STATUS next-action context.

**Verified** at 3eb329d: `npm run check` passed (218 TypeScript tests, roadmap, typecheck, Rust). `npm run scenarios -- --scenario travel_changed_wall,protect_deliberate,travel_wall --reps 1 --save-summary` 3/3 (`bench/scenarios/2026-11-28T22-21-42-965Z.json`): the changed wall stopped `blocked_by_build` before any dig (0 mined, 0 planks missing: the near stone now touches the new planks, so it too counts as the build, by the existing rule), the deliberate plank mine logged `oak_planks is made, not natural`, and the plain stone wall still dug through (4 stone, 10 s).

# Cross-review request repeated for `b044c41..3eb329d`, 2026-11-29

Reviewer: Claude (Opus 5.5), runner session. The runner asked again for a cross-review of this range; it was already reviewed above (commit `f0a33eb`, verdict **kept**, scenarios 3/3 at `bench/scenarios/2026-11-28T22-21-42-965Z.json`). Nothing in `7f8d3b4` or `3eb329d` has changed since, so it was not rerun. **Verified** today: `npm run check` passes at `aa2abd2` (which includes the fix). Verdict stands: kept.
