# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A5 Natural-language chat and roles**, slice **S2 "Talk to me"** (Gate A; S1 and S2 budgets spent, founder playtests pending; S3 "Let's get iron" is next). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S1 "Survive the night with me": result (3 of 3 missions spent; founder playtest pending)
Following through a night it eats, fights zombies, skeletons, spiders and creepers, never hits the player, stays out of lava and off cliffs, and on death respawns, says one line and resumes or drops its task (Verified, 5f52df0; evidence in ROADMAP A3/A4). Limits: mobs in groups of <= 3 on open ground; no caves, shields, bows or item recovery after death; resume restarts skills. Detail: `docs/archive/status-2026-11.md`.


## Slice S2 "Talk to me": result (3 + 1 missions spent; founder playtest C pending)
Talk to it in ordinary chat (paraphrases, typos, multi-step): Claude Haiku 5.5 behind one validated `act` tool, keyword fallback offline, disclosure, budget cap, outage notice; roles (bodyguard intercepts mobs going for its player); play styles. Measured: held-out intent 105/110 = 95.5%, line -> first move p50 1.16 s in-world, injections 36/36 refused (evidence in ROADMAP A5). A5 is 8/9 (only the founder chat criterion open); A4 7/8 (mining/building in the typed interface waits for S3). Progress log: `docs/archive/status-2026-11.md`.
- **A4 play-style profile (last S2 mission, 5cf0690-481c4c0):** Human/Expert/Unrestrained are one `PlayStyle` record per agent (`adapter/src/playstyle.ts`) read by the camera spring, planner budget, threat reflex and melee skill; chat `set_mode` ("go expert mode", "go all out", "play like a human"). Measured, same fights: engage 5/3/0 ticks after a mob appears, yaw on it 14/9/2 ticks; A3 encounters re-run under Human 20/20. Cost: Human's 5-tick reaction makes the lava-lane creeper explode in most runs (no death, no lava; backlog R9). Live held-out unchanged at 105/110 with the new tool.

## Next action
1. Start slice S3 "Let's get iron" (A6): charter it in STATUS (outcome, sufficient, validation, blockers, deferrable), make A6 the Active milestone in ROADMAP with a mission budget, and carry A4's open P0 (mining and building in the typed task interface) into it. Read ROADMAP A6 and "Sequencing" first.
2. Founder playtest C (chat, bodyguard and now play styles) whenever the founder is free; it feeds the last A5 criterion.

## Milestone A1: human-like locomotion (Verified; founder criteria pending)
Our controller owns keys and camera (mineflayer-pathfinder's A* as a library); suite 163/165 at ef64c99 (`bench/movement/2026-11-27T00-56-24-726Z-full5.json`); residue is backlog R8. If play shows movement trouble around 1-wide lanes, suspect 4785c48 first (backed only by a targeted run). Detail: archive.


## How it works (short)
Movement: time-sliced A*; each decision simulates candidate inputs with prismarine-physics and commits to the fastest safe one; fall guard every tick; camera is a rate-limited spring; follow pursues directly when a 0.8 s simulation is clear, otherwise path mode (and path mode for 5 s when pursuit stops closing in for 2 s). Swimming and breath: ARCHITECTURE "Breath". Tasks: goals go to a per-agent arbiter that grants control channels each tick; reflexes (eat, breath, combat) preempt and the interrupted goal resumes; at death everything pauses, and after respawn `planAfterRespawn` resumes or drops each task.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat runs on Haiku 5.5 (95.5% held-out, measured in one fixed scene; keyword fallback offline); it sometimes answers state questions in its own words instead of a report; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs going for you, independent just stops, rival refused; roles reset when the bot restarts. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` is a known, skipped harness flake.

## Founder playtest
Minecraft launcher: release 1.21.11 -> Multiplayer -> Direct Connect `localhost`. Start the server and the bot first (`npm run server:start`, then `npm run bot` in another tab).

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

**C. Chat and bodyguard (S2, about 5 minutes; chat goes to Claude Haiku 5.5 with the key in `.env.local`):** `npm run arena -- --player <YourName> --arena field --night`.
1. Ask it "are you a bot?" while it faces away: it should turn to you quickly and say it is an AI.
2. Say `come here then go to <x> <z>` (two steps, in order), then `be my bodyguard` and walk off from it as mobs come: it should go for mobs heading at you, not only those near it.
3. Say `ok back to normal mode`, then `go all out` and fight beside it (instant camera, no reaction delay), then `play like a human again`. Questions: are its replies short and teammate-like? Does the bodyguard read as protective? Do Human and Unrestrained feel different in a fight, and is Human's slower reaction OK?

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled.
- [playtest] Night survival (S1): "Founder playtest" A (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming (body pose now horizontal), breath trips and cliff dives: "Founder playtest" B (`npm run arena -- --player <You> --arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria. Agents: ask for both, don't wait on them.

- [playtest] Chat on Haiku 5.5 and bodyguard (S2): "Founder playtest" C (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`); talk to it in your own words, multi-step too. Restart `npm run bot` first if it was started before 2026-11-27 06:00 (new chat code and play styles: try `go all out` / `play like a human again`). Feeds the A5 founder criterion, the last open one.

## Open branches
None. `main` is the trunk.
