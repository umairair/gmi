# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (founder direction 2026-11-27), slice **S4 "Its own player"**, mission 3 in progress (part 1 done) (Gate A; S1-S3 done with founder playtests pending). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S4 "Its own player": charter (4 missions from 2026-11-27, ROADMAP A11)
- **Outcome:** whichever model runs it can do anything a player can (typed primitives for every input, programs at tick rate) and acts on its own (an event-driven mind loop), and keeps what works (skill library, lessons). A6 give, chests and travel digging/placing are built on the primitives.
- **Sufficient:** A11's P0s (coverage table fully exercised, mind loop with wake -> first action p50 <= 1.5 s, programs with the injection set, >= 8/10 held-out no-skill requests); A11 P1s as budget allows; founder playtest at the end.
- **Representative validation:** program scenarios and smoke chat checks in-world; a held-out no-skill request set on the live model (Haiku 5.5); a repeat-task benchmark for learning; cost from model-call logs.
- **Blocking:** none known. **Deferred:** weight fine-tuning (a later `[decision]`), PvP against players (rival role), sight beyond a rendered view.
- **Missions:** 1 action set, program interpreter, mind loop, give and chests; 2 coverage to the full table and the no-skill set; 3 skill library, experience log, lessons; 4 sight, cost, founder playtest.

**Mission 1 result (done, 5d0c417-b2baa28):** primitives, a bounded program language and its 20 Hz interpreter (`adapter/src/act/`), give and chests as programs, the chat `run` tool, and the mind loop (`adapter/src/mind/`), which acts on its own below player requests. Verified: mind probe wake -> first action p50 1271 ms (`docs/benchmarks/mind-loop.md`); A11 mind-loop and A6 give/chest P0s ticked. Detail: `docs/archive/status-2026-11.md`.

**Mission 2 result (done, 625cb5d-e712240): the full action set, the no-skill runner and sets, the replan, two scoring sets.** A11 complete-action-set and programs P0s ticked (coverage `docs/benchmarks/action-coverage.md` 42/42). The no-skill P0 is **not met**: scoring sets written blind to the fixed brief `scripts/noskill/BRIEF.md` scored **11/20** (set 6) and **13/20** (set 7, `bench/noskill/2026-11-27T13-57-14-495Z-holdout7.json`) on their first runs against a 16/20 bar; 18/20 each after tuning in general code. Five earlier gap-finding sets 4-8/12. What each set found and fixed: `docs/benchmarks/noskill.md`; the mission log: `docs/archive/status-2026-11.md`.
- **Set 7's fixes (e712240):** 2048 output tokens for chat plans (1024 cut off a long program, giving an empty answer); a `store`/`take` refused at a non-container gets the one replan; `interact` opens chest minecarts/boats; `goto` in a minecart pushes it; `open` on an already-open door/gate/trapdoor fails `already_open`; perception gives a built thing's extent and the gaps in a flat one (flood fill from the listed blocks). **Verified:** `npm run check` 96 pass; `npm run smoke` all pass (second server, after the flood fill); set 7's misses rerun 5/7. Runner: `--dry` builds and judges scenes before a set's scored run.
- **Open (no-skill, criterion stays open; scoring sets continue alongside later missions):** placing into a hole's bottom; furnaces (forgets fuel; what it loaded is not perceived afterwards, so a replan thinks it is gone); model noise (an off-by-one y, a replan timing out at 7 s, a question instead of acting); the chiseled bookshelf (a cursor-aimed use on a face slot).

**Mission 3 charter (skill library, experience, lessons; A11 P1s "Skill learning" and "Experience"):**
- **Outcome:** it keeps what works (a program that met its check is a skill it reuses, faster and cheaper) and learns from what failed (every mind decision logged as observation, decision, outcome; failures become lessons shown on a later similar decision).
- **Sufficient:** the repeat-task benchmark shows a measurable gain and an in-world demotion; experience written outside the prompt for every mind decision; one scenario where a lesson changes a later decision.
- **Validation:** `npm run noskill -- --repeat --demote` (live Haiku 5.5); a mind probe or scripted scenario for lessons. **Deferred:** embeddings for retrieval (word overlap until hundreds of skills), parameterised skills beyond a moved anchor, fine-tuning on the experience data (a later `[decision]`).

**Mission 3 part 1 result (done, f0b9a17-7e88bd4): skill library; A11 "Skill learning" ticked.** `adapter/src/learn/library.ts`: a model's program that ends with its own check met is saved per agent (`.local/agents/<id>/skills.json` for `npm run bot`; memory only in harnesses) and offered as `known_skills` to chat and the mind; the model calls it as a `skill` step (moved by `at`, entity targets re-resolved, validated again); two failures in a row demote it. **Measured** (`docs/benchmarks/skill-learning.md`, `bench/noskill/2026-11-27T14-44-24-087Z-holdout7.json`): 7/7 learned, 7/7 repeats used the skill (6 passed), output tokens 486 -> 347, answer 2622 -> 1633 ms, done 4.2 -> 3.3 s; in-world demotion and re-learning. On the way, general fixes: a program's check gets 10 ticks to hold (milking read as `check_failed` before the server's inventory update); chat `act` steps require only `tool` (output tokens; chat eval holdout2 105/110 unchanged, p50 924 -> 820 ms); goto keeps y null for "x z"; the run grammar asks for a check always (Haiku wrote one in about 6 in 10 programs before, 7/7 after). **Verified:** `npm run check` 103 pass. **Not run:** `npm run smoke` and a no-skill scoring set after these changes (the "check always" wording could turn a wrong check into a false failure; set 8 will show it).

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. **S4 mission 3 part 2: experience log and lessons** (A11 P1 "Experience", charter above). Every mind decision as (observation, decision, outcome) to `.local/agents/<id>/experience.jsonl` (outcome joined from the task it started: done/failed and why); a failed own task or player program becomes a lesson (what was tried, in what situation, why it failed) kept per agent and shown on a later decision that shares words with it (like `known_skills`); one scenario (mind probe or a noskill-style scene) where a lesson changes the later decision. The mind already logs `mind_decision` (`adapter/src/mind/wire.ts`) and refuses a just-failed repeat for 60 s; lessons make that durable. Also run `npm run smoke` once (not run since this part's changes).
2. Alongside (cheap): the open no-skill gaps above in general code when one is on the way; a scoring set 8 later (same brief) to re-measure.
3. Founder playtest E (the mind loop) and A-D whenever the founder is free.

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception: the ground near it (water, holes and depth, crops) and the extent of built things, all in sight only; no hills or terrain beyond 10 blocks, and nothing out of sight (no memory). Last A11 criterion ticked 2026-11-27 (complete action set, mission 2 part 3).
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat runs on Haiku 5.5 (95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27, last at 14:15), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] Its own player (S4, the mind loop): playtest E (`--arena grove`, then just watch it). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- Not a branch: a `Sol_AI` bot from a `roleplay` worktree (`/Users/umair/ai-player-roleplay`, started 2026-11-27 02:38) was still on the main server at 09:20; harness runs used the second server. Left alone.
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
