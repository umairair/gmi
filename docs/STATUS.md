# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (founder direction 2026-11-27), slice **S4 "Its own player"**, mission 1 in progress (Gate A; S1-S3 done with founder playtests pending). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S4 "Its own player": charter (4 missions from 2026-11-27, ROADMAP A11)
- **Outcome:** whichever model runs it can do anything a player can (typed primitives for every input, programs at tick rate) and acts on its own (an event-driven mind loop), and keeps what works (skill library, lessons). A6 give, chests and travel digging/placing are built on the primitives.
- **Sufficient:** A11's P0s (coverage table fully exercised, mind loop with wake -> first action p50 <= 1.5 s, programs with the injection set, >= 8/10 held-out no-skill requests); A11 P1s as budget allows; founder playtest at the end.
- **Representative validation:** program scenarios and smoke chat checks in-world; a held-out no-skill request set on the live model (Haiku 5.5); a repeat-task benchmark for learning; cost from model-call logs.
- **Blocking:** none known. **Deferred:** weight fine-tuning (a later `[decision]`), PvP against players (rival role), sight beyond a rendered view.
- **Missions:** 1 action set, program interpreter, mind loop, give and chests; 2 coverage to the full table and the no-skill set; 3 skill library, experience log, lessons; 4 sight, cost, founder playtest.

**Mission 1 result (done, 5d0c417-b2baa28):** primitives, a bounded program language and its 20 Hz interpreter (`adapter/src/act/`), give and chests as programs, the chat `run` tool, and the mind loop (`adapter/src/mind/`): events and a timer wake Haiku 5.5, which acts (its own tasks, below player requests), talks or does nothing. A11 mind-loop P0 and A6 give/chest P0 ticked. Detail of part 1: `docs/archive/status-2026-11.md`.
- **Verified:** mind probe 5 runs (`bench/mind/`, table `docs/benchmarks/mind-loop.md`): wake -> first action p50 1271 ms (n = 36), every wake kind decided on in-world, "come here" ahead of its own task 5/5; smoke 14/14 after the executor change (`bench/smoke/smoke-2026-11-27T09-53-25-433Z.json`, b2baa28); program scenarios 15/15 (`bench/scenarios/2026-11-27T09-13-52-826Z.json`); `npm run check` 88 tests.
- **Open:** coverage 14 of 29 rows (`docs/benchmarks/action-coverage.md`); no held-out no-skill set yet (a 5-line probe on Haiku wrote valid programs, not run in-world); mind decisions without a thinking pass are plain (DECISIONS 2026-11-27 mind loop), with repeats, retries and chatter held back by guards; cost about $0.07 per play-hour in the probe; research `docs/research/skill-libraries.md`.

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
- **S1 "Survive the night with me"** (A3/A4): eats, fights the common mobs, never hits the player, avoids lava and cliffs, respawns and resumes (Verified, 5f52df0). Founder playtest A pending.
- **S2 "Talk to me"** (A5): chat through Haiku 5.5 behind one validated `act` tool, offline fallback, disclosure, budget cap, roles, play styles (held-out 105/110, line -> first move p50 1.16 s). Founder playtest C pending.
- **S3 "Let's get iron"** (A6): from empty, chat `get` chops, crafts, mines, finds iron by tunnelling (no x-ray), smelts and crafts an iron pickaxe (`iron_pickaxe` 3/3 129-148 s at bef8591). Open in S4: travel digging/placing, protected-region test, natural-seed iron. Founder playtest D pending.
- **A1 locomotion** (Verified; founder criteria pending): suite 163/165 at ef64c99; residue backlog R8.
- **How it works:** ARCHITECTURE (movement, tasks/arbiter, reflexes, breath, full control).

## Next action
1. **S4 mission 2: coverage and the no-skill set** (ROADMAP A11 P0s): a held-out set of >= 10 requests no skill covers (written by an agent that sees only the `run` tool description, not `program.ts`), run in-world through chat on Haiku 5.5, target >= 8/10; fix what fails in primitives/programs, not with per-request skills. Then the missing coverage rows (inventory clicks, furnace slots, workstations, trade, swap-hands) and the implemented-but-unrun ones (sneak, sprint, attack, use, ride, entity interactions, craft, fishing), each exercised in-world once.
2. Founder playtest E (the mind loop, below) and C/D whenever the founder is free.
3. Mission 3 (skill library, experience log, lessons) can reuse `mind_decision` logs as the experience record.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight; an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat runs on Haiku 5.5 (95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes.

## Founder playtest
Minecraft launcher: release 1.21.11 -> Multiplayer -> Direct Connect `localhost`. Start the server and the bot first (`npm run server:start`, then `npm run bot` in another tab). The bot now also acts on its own between requests; for A-D, `AI_PLAYER_MIND=off npm run bot` if that gets in the way.

**E. Its own player (S4, about 10 minutes):** `npm run arena -- --player <YourName> --arena grove`, then stay out of sight for a minute and ask it nothing: it should pick its own work (wood, a table, tools). Walk up to it (one short greeting at most), ask it for something mid-task (yours goes first, then it goes back to its own work), stand around at dusk. Questions: does it feel like it is doing what it wants, or like a script? Too chatty or too quiet? Any dumb choices?

**A. Night survival (S1, about 10 minutes):** `npm run arena -- --player <YourName> --arena field --night` (dusk, mobs spawning, iron sword, armour and bread for you and the bot; real nights last ~7 minutes).
1. Say `follow me` and walk around the field as it gets dark. It should fight whatever comes for it, eat when hungry at a pause, and keep following you.
2. When a creeper comes, watch it hit and back off rather than stand next to a hissing creeper.
3. Fight alongside it: it should never hit you, sword sweeps included.
4. If it dies, it should respawn, say one short line in chat and come back to you (or ask for coords if it can't see you).
Questions: competent, or suicidal or cowardly? Any moment where it looked like it was fighting itself (stutter, turning back and forth)? Is the death line OK?

**B. Swimming (A1, about 10 minutes):** `npm run arena -- --player <YourName> --arena pool`. Then in the pool:
1. Say `follow me`, then dive (look down, sprint-swim) and swim around near the bottom and under the roofed strip for 20-30 s. Watch it dive after you, keep up, and leave to breathe when it needs to (and come back down).
2. Surface and climb out; it should follow you out without a detour.
3. Say `stop` while it is deep under the roof and wait: it should go up into the air pocket notched in the roof (not out to open water).
4. Watch its body while it sprint-swims: it should now lie horizontal like a swimming player (your previous playtest saw it "walking INSIDE the water").
5. Cliff: `npm run arena -- --player <YourName> --arena cliff`, stand on the cliff top with it, say `follow me` and dive into the deep pool: it should dive after you. Then walk to the shallow pool side and jump in: it should take the stairs, not jump.
Questions: does its swimming (and body pose) look like a player using the swim mechanic? Do its breath trips look sensible (timing, where it goes)? Does the dive look like what you'd do?

**D. Gathering (S3, about 5 minutes):** `npm run arena -- --player <YourName> --arena grove` (trees and a stone mound with some iron showing).
1. Say `get me 6 logs`, then `make a wooden pickaxe`, then `get a stone pickaxe`, standing near it. Watch it chop, put a table down, craft, and walk to the mound for stone.
2. Say `mine some iron`: it takes the ore it can see; ask for more (`get me 6 iron`) and it tunnels into the mound until it finds the buried vein.
3. Say `make an iron pickaxe`: furnace, smelting (it waits by the furnace about 30 s), then the pickaxe.
4. Say `give me 3 logs` (it walks over, throws them at your feet and steps back), then put a chest down near it and say `put the cobble in the chest`, then `take 2 cobble from the chest`.
Questions: does the work look purposeful (sensible tree, no dithering), and is the pace like a player's? Is chopping from the bottom up and leaving the top logs OK? Does the tunnelling look like how you'd look for iron? Does handing items over feel like a player doing it?

**C. Chat and bodyguard (S2, about 5 minutes; chat goes to Claude Haiku 5.5 with the key in `.env.local`):** `npm run arena -- --player <YourName> --arena field --night`.
1. Ask it "are you a bot?" while it faces away: it should turn to you quickly and say it is an AI.
2. Say `come here then go to <x> <z>` (two steps, in order), then `be my bodyguard` and walk off from it as mobs come: it should go for mobs heading at you, not only those near it.
3. Say `ok back to normal mode`, then `go all out` and fight beside it (instant camera, no reaction delay), then `play like a human again`. Questions: are its replies short and teammate-like? Does the bodyguard read as protective? Do Human and Unrestrained feel different in a fight, and is Human's slower reaction OK?

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled.
- [playtest] Its own player (S4 mission 1, the mind loop): "Founder playtest" E (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena grove`, then just watch it). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): "Founder playtest" A (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming (body pose now horizontal), breath trips and cliff dives: "Founder playtest" B (`npm run arena -- --player <You> --arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria. Agents: ask for both, don't wait on them.

- [playtest] Gathering and crafting (S3 mission 1): "Founder playtest" D (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena grove`; restart the bot first if it was started before 2026-11-27 07:00). Say `get me 6 logs`, `make a wooden pickaxe`, `get a stone pickaxe`, `mine some iron`, `make an iron pickaxe`, then `give me 3 logs` and the chest lines in step 4 (restart the bot first if it was started before 2026-11-27 09:20). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): "Founder playtest" C (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`); talk to it in your own words, multi-step too. Restart `npm run bot` first if it was started before 2026-11-27 06:00 (new chat code and play styles: try `go all out` / `play like a human again`). Feeds the A5 founder criterion, the last open one.

## Open branches
- Not a branch: a `Sol_AI` bot from a `roleplay` worktree (`/Users/umair/ai-player-roleplay`, started 2026-11-27 02:38) was still on the main server at 09:20; harness runs used the second server. Left alone.
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
- `direction/full-control` is merged into `main` (00461b6); nothing to do.
