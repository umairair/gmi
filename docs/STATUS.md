# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (founder direction 2026-11-27), slice **S4 "Its own player"**, mission 2 in progress (Gate A; S1-S3 done with founder playtests pending). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S4 "Its own player": charter (4 missions from 2026-11-27, ROADMAP A11)
- **Outcome:** whichever model runs it can do anything a player can (typed primitives for every input, programs at tick rate) and acts on its own (an event-driven mind loop), and keeps what works (skill library, lessons). A6 give, chests and travel digging/placing are built on the primitives.
- **Sufficient:** A11's P0s (coverage table fully exercised, mind loop with wake -> first action p50 <= 1.5 s, programs with the injection set, >= 8/10 held-out no-skill requests); A11 P1s as budget allows; founder playtest at the end.
- **Representative validation:** program scenarios and smoke chat checks in-world; a held-out no-skill request set on the live model (Haiku 5.5); a repeat-task benchmark for learning; cost from model-call logs.
- **Blocking:** none known. **Deferred:** weight fine-tuning (a later `[decision]`), PvP against players (rival role), sight beyond a rendered view.
- **Missions:** 1 action set, program interpreter, mind loop, give and chests; 2 coverage to the full table and the no-skill set; 3 skill library, experience log, lessons; 4 sight, cost, founder playtest.

**Mission 1 result (done, 5d0c417-b2baa28):** primitives, a bounded program language and its 20 Hz interpreter (`adapter/src/act/`), give and chests as programs, the chat `run` tool, and the mind loop (`adapter/src/mind/`), which acts on its own below player requests. Verified: mind probe wake -> first action p50 1271 ms (`docs/benchmarks/mind-loop.md`); A11 mind-loop and A6 give/chest P0s ticked. Detail: `docs/archive/status-2026-11.md`.

**Mission 2 (in progress), part 1 done (625cb5d-d38e392): the no-skill set.** `npm run noskill -- --set requests|holdout2|holdout3` (`scripts/noskill/`): 12-request blind sets (written by an agent that saw only the `run` description, committed before their first run), said in chat to the full agent on Haiku 5.5 and judged from world state. Results and protocol: `docs/benchmarks/noskill.md`.
- **Measured:** first-run scores holdout2 6/12, holdout3 8/12 as scored (9/12 with a broken note-block check fixed); tuned reruns 9/12 (set 1, holdout2). The criterion (>= 80%) is **not met**. The A11 programs P0 is ticked: live-model programs with repeat, wait_until, wait_for a chat cue and contains passed in-world, and the injection set is still 51/51.
- **Fixed in general code (from the failures):** perception (any non-terrain block, `next_to`, its own and players' facing, sight over a chest's top); programs (op steps wrapped into a program, string step lists repaired, `collect`, cond `contains`, take/store aliases, bare positions, waits cut to the bound); hands (walk into reach, jump-place, standing-spot goto, furnace slots, interact on blocks, mine picks up its drops); a program's chat cue isn't re-sent to the model; `store`/`take` take `at`. Regression: scenarios 6/6 (`bench/scenarios/2026-11-27T10-37-04-498Z.json`, no x-ray), `npm run check` 90 tests.
- **Open (findings, not yet fixed):** a 3-high pillar needs climbing (the model plans the impossible); a hole is invisible (no terrain shape); "kill the spider by the chest": no kill step (single swings), and the combat reflex attacks any nearby hostile-type mob, including a NoAI daytime spider (A3 behaviour, consider: neutral spiders by day); smoker "when it's done" (model waits for 1 of 3). Coverage now 18 of 29 rows (`docs/benchmarks/action-coverage.md`).

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. **S4 mission 2, part 2:** score a fresh blind set 4 (same protocol: a new agent writes 12 that avoid sets 1-3, commit scenes before running, the first run is the score) on the current code; fix what fails in general code. Cheap first: a `kill{target}` program step (combat skill on one entity) and the reflex leaving non-aggressive mobs alone; climbing for builds (pillar up under itself). Target >= 80% on a first run.
2. Then the remaining coverage rows: inventory clicks, swap-hands, anvil/enchanting/brewing/other workstations, trade selection; run sneak, sprint, attack, use, the craft primitive and fishing in-world once each.
3. Founder playtest E (the mind loop) and A-D whenever the founder is free. Mission 3 (skill library, experience log, lessons) can reuse `mind_decision` logs.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception has no terrain shape (holes, hills) and nothing out of sight.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat runs on Haiku 5.5 (95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes.

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27 10:00-10:55), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] Its own player (S4, the mind loop): playtest E (`--arena grove`, then just watch it). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- Not a branch: a `Sol_AI` bot from a `roleplay` worktree (`/Users/umair/ai-player-roleplay`, started 2026-11-27 02:38) was still on the main server at 09:20; harness runs used the second server. Left alone.
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
