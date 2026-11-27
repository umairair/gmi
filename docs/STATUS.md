# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (founder direction 2026-11-27), slice **S4 "Its own player"**, mission 2 in progress (Gate A; S1-S3 done with founder playtests pending). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S4 "Its own player": charter (4 missions from 2026-11-27, ROADMAP A11)
- **Outcome:** whichever model runs it can do anything a player can (typed primitives for every input, programs at tick rate) and acts on its own (an event-driven mind loop), and keeps what works (skill library, lessons). A6 give, chests and travel digging/placing are built on the primitives.
- **Sufficient:** A11's P0s (coverage table fully exercised, mind loop with wake -> first action p50 <= 1.5 s, programs with the injection set, >= 8/10 held-out no-skill requests); A11 P1s as budget allows; founder playtest at the end.
- **Representative validation:** program scenarios and smoke chat checks in-world; a held-out no-skill request set on the live model (Haiku 5.5); a repeat-task benchmark for learning; cost from model-call logs.
- **Blocking:** none known. **Deferred:** weight fine-tuning (a later `[decision]`), PvP against players (rival role), sight beyond a rendered view.
- **Missions:** 1 action set, program interpreter, mind loop, give and chests; 2 coverage to the full table and the no-skill set; 3 skill library, experience log, lessons; 4 sight, cost, founder playtest.

**Mission 1 result (done, 5d0c417-b2baa28):** primitives, a bounded program language and its 20 Hz interpreter (`adapter/src/act/`), give and chests as programs, the chat `run` tool, and the mind loop (`adapter/src/mind/`), which acts on its own below player requests. Verified: mind probe wake -> first action p50 1271 ms (`docs/benchmarks/mind-loop.md`); A11 mind-loop and A6 give/chest P0s ticked. Detail: `docs/archive/status-2026-11.md`.

**Mission 2 (in progress), parts 1-5 done (625cb5d-3397fc0): the no-skill sets, the full action set and the replan.** `npm run noskill -- --set requests|holdout2|holdout3|holdout4|holdout5` (`scripts/noskill/`): blind 12-request sets said in chat to the full agent on Haiku 5.5, judged from world state. Results, protocol and the reassessment: `docs/benchmarks/noskill.md`.
- **Measured:** blind first runs holdout2 6/12, holdout3 8/12 (9/12 with its check fixed), holdout4 6/12, holdout5 4/12 (f9eead5; 2 of its 8 misses were check bugs). Tuned reruns 9-12/12 (holdout5 12/12, holdout4 11/12 at 6c2ee50). The criterion (>= 80%) is **not met**. A11 programs and complete-action-set P0s ticked (parts 1, 3; coverage `docs/benchmarks/action-coverage.md` 42/42).
- **Part 4 (set 5) added, general code:** perception names what tells look-alikes apart (`looks`: villager job, sheep/horse colour, cat/wolf variant from the server's synced registries); `place` puts down entity items by use (minecart on a rail, boat on water, armour stand, spawn egg) and waits for the entity; a `{pos}` target names the entity in that cell (mount the cart on that rail); `button{pattern}` picks a loom pattern by name; a click on an empty slot fails (`slot_empty`) instead of "succeeding"; `fish` casts into open water in sight (a bobber flight model picks the pitch); any open window is shut before the next (a `trade` after a right-click timed out) and the inventory is re-synced after a window (a smithing result was missing from the agent's view). Runner: `settleS` (a brew finishes after the agent goes idle), netherite judged from the server. **Verified:** scenarios 12/12 touched (`bench/scenarios/2026-11-27T12-49-05-150Z.json`), `npm run check` 93 tests.
- **Part 5 (replan once):** a player's `run` program that fails (not stopped, not a death) goes back to the model once with the line, the program, the reason, the failing step (now on the task record, `detail`) and a fresh view; its answer runs instead of the failure line (`ChatGateway.replan`, `agent.ts` `replan`). An empty model answer (thinking cut off at max_tokens: holdout4's chest-or-gold line got silence) now falls back to the keyword guess or says it lost track. **Verified:** `npm run smoke` all pass incl. new `replan_once` (scripted model, 2 calls, the second program ran; second server, 3397fc0); `npm run check` 95 tests; live holdout4 11/12 (`bench/noskill/2026-11-27T13-07-08-193Z-holdout4.json`; no program failed there, so a live replan is **untested**).
- **Reassessment (STATUS asked for it if set 5 stayed well under 80%):** the sets are written to avoid all earlier ground, so each probes new territory and finds gaps (mostly interface, perception and execution, rarely the model's judgement) rather than measuring everyday requests. From set 6 the criterion is scored by 20-request sets written blind to one fixed everyday-play brief; gap-finding sets continue alongside (ROADMAP "Criteria changes" 2026-11-27, bar unchanged).
- **Open (no-skill):** a hole (no terrain shape); smoker "when it's done"; model noise (malformed step JSON, asking instead of acting); a place refused right after a mine (once in holdout4's wool swap; 2/2 alone).

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. **Set 6, the first scoring set:** 20 requests written blind (same tool description, no earlier lines beyond exact-duplicate exclusion) to a fixed brief of everyday survival play: farming, storage, smelting, building small things, animals, doors and redstone inputs, workstations, travel. Save the brief in `scripts/noskill/BRIEF.md` with the set so every later scoring set uses the same one; review the checks before the first run. If >= 16/20, tick the criterion; then mission 3 (skill library, experience log, lessons; can reuse `mind_decision` logs).
2. Founder playtest E (the mind loop) and A-D whenever the founder is free.

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception has no terrain shape (holes, hills) and nothing out of sight.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat runs on Haiku 5.5 (95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27, last at 12:55), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] Its own player (S4, the mind loop): playtest E (`--arena grove`, then just watch it). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- Not a branch: a `Sol_AI` bot from a `roleplay` worktree (`/Users/umair/ai-player-roleplay`, started 2026-11-27 02:38) was still on the main server at 09:20; harness runs used the second server. Left alone.
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
