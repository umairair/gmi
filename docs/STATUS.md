# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (founder direction 2026-11-27), slice **S4 "Its own player"**, mission 4 done and the slice budget reassessed (Gate A; S1-S3 done with founder playtests pending). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S4 "Its own player": charter (4 missions from 2026-11-27, ROADMAP A11)
- **Outcome:** whichever model runs it can do anything a player can (typed primitives for every input, programs at tick rate) and acts on its own (an event-driven mind loop), and keeps what works (skill library, lessons). A6 give, chests and travel digging/placing are built on the primitives.
- **Sufficient:** A11's P0s (coverage table fully exercised, mind loop with wake -> first action p50 <= 1.5 s, programs with the injection set, >= 8/10 held-out no-skill requests); A11 P1s as budget allows; founder playtest at the end.
- **Representative validation:** program scenarios and smoke chat checks in-world; a held-out no-skill request set on the live model (Haiku 5.5); a repeat-task benchmark for learning; cost from model-call logs.
- **Blocking:** none known. **Deferred:** weight fine-tuning (a later `[decision]`), PvP against players (rival role), sight beyond a rendered view.
- **Missions:** 1 action set, program interpreter, mind loop, give and chests; 2 coverage to the full table and the no-skill set; 3 skill library, experience log, lessons; 4 sight, cost, founder playtest.

**Mission 1 result (done, 5d0c417-b2baa28):** primitives, a bounded program language and its 20 Hz interpreter (`adapter/src/act/`), give and chests as programs, the chat `run` tool, and the mind loop (`adapter/src/mind/`), which acts on its own below player requests. Verified: mind probe wake -> first action p50 1271 ms (`docs/benchmarks/mind-loop.md`); A11 mind-loop and A6 give/chest P0s ticked. Detail: `docs/archive/status-2026-11.md`.

**Mission 2 result (done, 625cb5d-e712240):** the full action set (coverage 42/42, `docs/benchmarks/action-coverage.md`), the no-skill runner, the one replan, two scoring sets written blind to `scripts/noskill/BRIEF.md`: **11/20** (set 6) and **13/20** (set 7) first run against a 16/20 bar, 18/20 each after general fixes (`docs/benchmarks/noskill.md`). Open no-skill gaps: placing into a hole's bottom; furnaces (fuel; contents not perceived after loading); model noise; the chiseled bookshelf.

**Mission 3 result (done, f0b9a17-2f97861):** skill library, experience log and lessons (`adapter/src/learn/`; A11 "Skill learning" and "Experience" ticked; `docs/benchmarks/skill-learning.md`): repeats 486 -> 347 output tokens and 2622 -> 1633 ms, in-world demotion, a lesson changed the repeat 3/3. Detail of missions 2-3: `docs/archive/status-2026-11.md`.

**Mission 4 result (done, 2809f6f-67bbfb6): sight; cost measured; playtest E ready. A11 "Sight" ticked.**
- **Sight:** `adapter/src/act/sight.ts`, our own ray caster (DECISIONS 2026-11-27: no native deps, no shipped textures, no x-ray by construction); chat and the mind get a `look` tool: a look renders a 480x270 picture (~0.2-0.4 s, yields to the tick loop), the same request is asked again with it, and that answer is used. **Verified:** `npm run noskill -- --set sight` 9/9 over three saved runs (hole in a wall; reading an H in wool; a diamond sealed in a stone-brick hut absent from pixels and answer), `docs/benchmarks/sight.md`; unit tests `act/sight.test.ts`; it looked once in 20 holdout7 requests (13/20, same as that set's first run; misses are the known no-skill gaps and model noise).
- **Cost:** `npm run mind:session -- --minutes 10 --save`: **$0.127 per play-hour** on Haiku 5.5 in ordinary play, 94% the mind loop (`bench/mind/session-2026-11-27T15-24-35-580Z.json`, `docs/benchmarks/mind-loop.md`). Criterion open until the founder sets the budget (`[decision]` below).
- **General fixes on the way:** a tool call the model writes out as text never reaches chat (only its say); a failed craft names what it lacks and what it holds ("oak_planks needs 1 oak_log; you have birch_log x4"); model calls are logged by purpose. **Verified:** `npm run check` 112 pass; `npm run smoke` 15/15 (second server, after sight).
- **Session findings, not fixed (P1, next missions):** its shelter attempts failed five times in a row and it died twice at night on easy (a zombie, a husk); after "thanks!" it gave the logs again and later said it had never given any (its lines about its own past actions are unreliable). Artifacts: `artifacts/mind/session-2026-11-27T15-24-35-580Z.json` (local; the summary is in bench).

**S4 reassessment (budget of 4 missions spent, ROADMAP rules 9-10):** A11 has 6/9. The open P0 "No skill needed" (scoring sets 11/20 and 13/20 first run vs 16/20) keeps A11 open with **2 more missions**: scoring set 8 first, then the general gaps it and the play session show. "Cost" (P1) waits only on the founder's budget number; "Founder" (P1) on playtest E. No P1 is deferred. After those 2 missions S4 goes on to A8 (its own goals) per ROADMAP Sequencing.

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. **A11 no-skill P0, re-budgeted mission 1 of 2:** write no-skill scoring set 8 (same brief `scripts/noskill/BRIEF.md`, written blind by a fresh agent that sees only the brief and the tool description; commit it before its first run; `--dry` first), score its first run, then fix what it finds in general code. Open gaps: placing into a hole's bottom, furnaces (fuel; contents not perceived after loading), model noise, the chiseled bookshelf.
2. Mission 2 of 2: the play-session findings (night deaths while a shelter keeps failing; chat lines about its own past actions), re-measured with `npm run mind:session`; then reassess A11 and start A8.
3. Founder: the budget `[decision]` and playtest E (now with sight), then A-D whenever free.

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception: the ground near it (water, holes and depth, crops) and the extent of built things, all in sight only; no hills or terrain beyond 10 blocks, and nothing out of sight (no memory). Sight is flat colours (no textures or light), entities as boxes, and the head doesn't turn for a look at a point. Last A11 criterion ticked 2026-11-27 (sight, mission 4).
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat runs on Haiku 5.5 (95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27, last at 15:40, sight added; it now keeps what it learns in `.local/agents/Sol_AI/`), then the arena line from `docs/PLAYTESTS.md`.
- [decision] Model spend per play-hour (A11 "Cost"): measured $0.13 per play-hour on Haiku 5.5 in an ordinary 10-minute session (94% of it the mind loop; `docs/benchmarks/mind-loop.md`). Recommendation: a budget of **$0.25 per play-hour** for the default model, with the $20/month dev cap and the $0.50 per-bot-session cap kept (about 150 play-hours a month); Sonnet 5.5 for the mind would be ~$2.5/hour, so only for occasional planning. Reply with a number or "approve".
- [playtest] Its own player (S4, the mind loop, now with sight): playtest E (`--arena grove`, then just watch it; build something in front of it and ask "does that look right?"). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- Not a branch: a `Sol_AI` bot from a `roleplay` worktree (`/Users/umair/ai-player-roleplay`, started 2026-11-27 02:38) was still on the main server at 09:20; harness runs used the second server. Left alone.
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
