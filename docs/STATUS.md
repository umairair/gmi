# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (reopened 2026-11-28), slice **S4 "Its own player"** continued. Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

Runner (2026-11-27, merged bdd8324): `npm run dashboard` watches and controls it; prompts may carry "Runner note" or "Founder steering" blocks (AGENTS.md "Autonomous runner").

**Runner with two providers (2026-11-28, founder directive, TASTE):** Claude Code runs most sessions; Codex (ChatGPT Plus, sandboxed `codex exec`) runs reviews of Claude's work, stuck criteria, founder requests ("Ask Codex next"), fallback while Claude is limited and an occasional mission; Claude cross-reviews Codex's commits next (AGENTS.md "Autonomous runner"). Verified on real sessions of both and a fake-CLI failure simulation: `docs/reviews/2026-11-28-provider-activation.md`. First live Codex mission on main ran the A11 paired sessions below; Claude cross-reviewed it (kept, two doc fixes: `docs/reviews/2026-11-28-cross-review.md`).

**Renamed (2026-11-28, TASTE):** project **GMI**, bot **`GMI_Alpha`** (answers to "alpha"), env vars `GMI_*` (other worktrees' `.env*` still say `AI_PLAYER_*`), repo `umairair/gmi`. History keeps the old names.

**Runner self-repair (2026-11-28, founder):** `npm run runner` runs under `scripts/agent/supervisor.ts` (restart, bounded repair, rollback, hold; DEVELOPMENT "Supervisor and self-repair"). Verified: `supervisor.test.ts` and an injected-crash end-to-end run in a scratch clone; rollback and hold with the real runner unit-tested only; no reboot survival (launchd not set up).

## A11 (reopened 2026-11-28 for 2 missions, both spent)

Charter: compare Opus 5.5 and Haiku 5.5 through the same interface, at one commit, on a 10-minute grove `mind:session` (goals done, failed tasks) and a fresh blind scoring set; keep a tie or loss.

**Result: "Better model, better player" ticked** (2026-11-28, Measured, evidence in ROADMAP A11):
- Blind set 11 (`scripts/noskill/holdout11.jsonl`, written blind to `BRIEF.md` by a separate agent, committed before its runs at df35ba7): first run **Opus 17/20, Haiku 10/20**. Each run lost one case to a harness fall death at the start spot before the line (now prevented: resistance V during setup, 9cdf6d8). Haiku's other misses were its own choices (`come` for "tame that wolf", the wrong trapdoor, one stonecutter click, walking instead of boating). Table: `docs/benchmarks/noskill.md`.
- Grove pair at 9cdf6d8 (`adapter/` identical to df35ba7), run one after the other: goals done 2/2, failed tasks **Opus 6, Haiku 11**. Opus also did the give and made an iron pickaxe. Codex's 3dc0bfc pair (1/1 goals, 7/11 failed) agrees. Table: `docs/benchmarks/mind-loop.md`.
- Caveats: one run per model per half.
- **Independent review 2026-11-28** (`docs/reviews/2026-11-28-runner-review.md`): both A11 ticks reproduced on second servers. Set 11 rerun: Opus 19/20, Haiku 14/20. A third grove pair: goals 1 vs 0, failed 7 vs 7. Opus cost $3.38 per play-hour; the busiest session was $4.70, one Dragon Run leg $5.99 (that run averaged $3.06). Fixed: `dirty` ignores untracked bench output (582fbbe).

**New finding (P1, gameplay):** in both Opus grove sessions (3dc0bfc and 9cdf6d8) a "stair down" program mined the bottom layer of the grove's 4-block slab and the bot then fell about 50-60 blocks into the void and lost its gear. The last `goto` was refused ("nothing to stand on ... air under it"), but the fall had already begun during the step before it. The fixture makes this lethal; the bot stepping into a drop it just opened is the defect (caves and ravines in natural terrain do the same).

**Reassessment:** budget spent, A11 stays Active for **1 more mission**: (1) the staircase fall: replay the last stair step over a drop (a scene in the noskill harness or a scenario) and find which step walks the bot in (`mine`'s pickup chasing a drop down the shaft is the hypothesis); fix it in shared code; (2) if there's room, the two failing "Uncommon mechanics" cases (the splash potion's `approach` stops ~0.5 inside its distance; the elytra landing). The founder criterion waits on playtest E. Then A9 (persistence) per Sequencing.

**A8 Verified** after mission 8. Own goals, interruption and return, unattended gear growth and unprompted chat have named evidence in ROADMAP. Dragon Run stages 1–2 reached 3/17 across revisions and moved to R10 with founder approval. Only founder playtest E remains in A8. Mission details in `docs/archive/status-2026-11.md` and `docs/benchmarks/dragon-run.md`.

## S4 on A11 (done 2026-11-27, 5d0c417-aa635fe; detail `docs/archive/status-2026-11.md`)
Primitives for every input, programs at 20 Hz, the mind loop, give and chests, skills, lessons, sight, night shelter (`docs/benchmarks/mind-loop.md`). A11 "Cost" ticked 2026-11-27 (budget $5 per play-hour on Opus, founder-delegated, TASTE). A11 open: "Founder" (playtest E), "Uncommon mechanics", "Better model".

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. A11's last mission (above): the staircase fall first, then the splash and elytra cases of "Uncommon mechanics". Use the second server while the founder is on the main one (`MC_SERVER_DIR=.local/server-alt MC_PORT=25566 MC_RCON_PORT=25576`).
2. Founder playtest E, then A-D when available. After A11: A9, then A7.
3. From the review: future model comparisons should report failures per task and progression as well as counts, with more than one run per model; re-measure Cost after anything that grows the mind's prompt or wake rate (the margin is thin on busy play).

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); sprint-swim speed vs wiki unresolved. Bubble columns refill air on 1.21.11 (**Measured** 2026-11-28, magma and soul sand), but the reflex reaching one far off in a tight space is unshown.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception (`docs/benchmarks/perception-coverage.md`): no structured skyline past 16 blocks (`look` only), structures as wholes and threats not remembered, gifts not attributed, the 10 nearest entities only (clutter such as dropped items can crowd mobs out; `inspect` a kind lists all). Chat sometimes answers one question twice (the model's line and a fast-path report, e.g. "what are you holding", "where are you"). Sight is flat colours, entities as boxes, the head doesn't turn for a look. Last criteria ticked 2026-11-27: A8 30-minute run and unprompted chat (mission 4). Adapting: only a player's request whose line went to the model is re-decided, once per kind of change; a failed step is replanned only for `run`/`store`/`take` (a `give` of something it never got just fails); a program a reflex interrupted restarts from the top, so its first `mine` can fail on a block it already mined (the replan covers it). Input step: no lead for our own motion on arrows (a shot on the move misses at 10 blocks), the pitch spring takes ~25 ticks to look 85 degrees down, our sneak stops 0.14 past an edge (vanilla 0.3).
- Mining down: a staircase program can step the bot into a shaft it just opened (twice in grove play sessions, lethal over the grove's void; A11 next mission).
- Natural worlds (Dragon Run, `docs/benchmarks/dragon-run.md`): no suffocation reflex (seed 14 died in its own pillar); out of lava it still burns 15 s; it can wear out its iron pickaxe on cobblestone; explores for trees in 100-block hops (desert spawns); in a narrow underwater squeeze the breath reflex can snag on a corner.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat and the mind loop default to Opus 5.5 (founder, 2026-11-27; mind reaction bar 2.5 s, $5 per play-hour budget and $5 per bot session, TASTE 2026-11-27; measured ~1.5-1.7 s and ~$0.01 a chat call, mind 2.3 s p50 and $3.07 per play-hour; `GMI_CHAT_MODEL=claude-haiku-5-5` for the old default). Haiku 5.5 chat: 95.5% held-out in one fixed scene; keyword fallback offline. It sometimes answers state questions in its own words; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs, independent just stops, rival refused; roles reset on restart. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance); a mind-owned `give` stalled 46 s in `approach` once (2026-11-27 session, not reproduced). A seed placed right after tilling was refused once ("the block is still air"; set 9 tuned run, passed before).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27, last at 19:50: it now hears, notices what happens around it, remembers where it saw things (`.local/agents/GMI_Alpha/worlds/`) and can `inspect`; its own goals at 18:20; it keeps what it learns in `.local/agents/GMI_Alpha/`), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] Its own player (S4, the mind loop, now with sight): playtest E (`--arena grove`, then just watch it; build something in front of it and ask "does that look right?"). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
