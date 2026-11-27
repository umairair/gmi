# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A8 Independent initiative** (from 2026-11-27), slice **S4 "Its own player"** continued. Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## A8 charter (3 missions from 2026-11-27, ROADMAP A8)
- **Outcome:** with nobody asking, it pursues long-term goals it chose itself, for reasons it can say, keeps them across bot restarts, drops them for a player's request and goes back to them after; it doesn't narrate.
- **Sufficient:** A8's P0s (its own goals; interrupt and return) verified in-world on the live model; P1s as budget allows (the unattended 3 x 10-minute run with gear growth and every goal choice logged with a reason; unprompted chat <= 1 per 5 minutes; Dragon Run stages 1-2 on unknown seeds); founder playtest E at the end.
- **Representative validation:** a goals scenario on the live model (Haiku 5.5): fresh agent picks a goal with a reason, is asked what it is doing and why, is asked for something, goes back to its goal, is restarted and carries on with the same goal; then `npm run mind:session` back to back with one state dir.
- **Blocking:** none known. **Deferred:** remembered places beyond a goal (A9), team goals (A7, B13).
- **Missions:** 1 its own goals (persisted goal record and log with reasons, shown to chat and the mind, back to it after a request) plus blind no-skill set 10 on Haiku and Sonnet (A11's carried P0); 2 the unattended run and chat rate; 3 Dragon Run stages 1-2 on unknown seeds.

**Mission 1 (in progress):** charter written.

## S4 on A11 (done 2026-11-27, 5d0c417-aa635fe; detail `docs/archive/status-2026-11.md`)
Primitives for every input (42/42), programs at 20 Hz, the mind loop (wake -> first action p50 1271 ms), give and chests, skill library, experience log and lessons, sight, night shelter (`enclose`); cost $0.127 and then $0.067 per play-hour on Haiku 5.5 (`docs/benchmarks/mind-loop.md`). A11 6/9. Its P0 "No skill needed" is open and carried by A8: first-run 11/20, 13/20, 13/20, 11/20 over four blind scoring sets (80% needed; tuned 18-20/20; run-to-run variance about +-3 in 20; `docs/benchmarks/noskill.md`). Each set finds 4-7 mechanics the small model doesn't apply unprompted, so more primitives alone won't close it: set 10 is scored on Haiku 5.5 and on Sonnet 5.5 at one commit; if Sonnet clears 16/20 where Haiku doesn't, a `[decision]` on a stronger planner for `run` programs. "Cost" (P1) waits on the founder's budget; "Founder" (P1) on playtest E. Open leads (not reproduced): a mind-owned `give` stalled 46 s in `approach` once.

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. **A8 mission 1:** a persisted goal record per agent (`.local/agents/<name>/goals.json`, every choice and end logged with its reason in `goals.jsonl`), the mind's tool takes `goal`, `why` and `goal_done`, chat sees the goal and why, a finished request reminds the mind of its goal, a restart resumes it; then a goals scenario on the live model (second server).
2. **Within mission 1 (about 15 min, $0.15): blind no-skill set 10 on two planners.** Written as sets 8 and 9 were (writer sees only `/tmp` copies of `BRIEF.md` and the dumped act tool text; replace exact duplicates; commit; code its cases; `--dry`), scored at one commit with `AI_PLAYER_CHAT_MODEL=claude-haiku-5-5` and then `claude-sonnet-5-5` (`--save`, second server).
3. Founder: the budget `[decision]` and playtest E, then A-D whenever free.

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception: the ground near it (water, holes and depth, crops) and the extent of built things, all in sight only; no hills or terrain beyond 10 blocks, and nothing out of sight (no memory). Sight is flat colours (no textures or light), entities as boxes, and the head doesn't turn for a look at a point. Last A11 criterion ticked 2026-11-27 (sight, mission 4).
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat and the mind loop default to Opus 5.5 since 2026-11-27 (founder; ~1.5-1.7 s and ~$0.01 a chat call, live, not yet measured in-world or on the scoring sets; `AI_PLAYER_CHAT_MODEL=claude-haiku-5-5` for the old default and comparable numbers). Per-bot-session cap $5 (founder, TASTE 2026-11-27); Opus spend per play-hour is unmeasured: next `mind:session -- --minutes 10 --save` measures it (the A11 "Cost" number); keep bulk scoring runs few or on Haiku, since Opus is ~40x the spend. Measured on Haiku 5.5: 95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance); a mind-owned `give` stalled 46 s in `approach` once (2026-11-27 session, not reproduced). A seed placed right after tilling was refused once ("the block is still air"; set 9 tuned run, passed before).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27, last at 17:55 (set 9 fixes: perception of separate structures and islands, cooking with fuel, planting; night shelter at 17:05, sight at 15:40); it now keeps what it learns in `.local/agents/Sol_AI/`), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] Its own player (S4, the mind loop, now with sight): playtest E (`--arena grove`, then just watch it; build something in front of it and ask "does that look right?"). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- Not a branch: a `Sol_AI` bot from a `roleplay` worktree (`/Users/umair/ai-player-roleplay`, started 2026-11-27 02:38) was still on the main server at 09:20; harness runs used the second server. Left alone.
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
