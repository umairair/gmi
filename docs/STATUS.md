# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A5 Natural-language chat and roles**, slice **S2 "Talk to me"** (Gate A; S1 done pending its founder playtest). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S1 "Survive the night with me": result (3 of 3 missions spent; founder playtest pending)
Following through a night it eats, fights zombies, skeletons, spiders and creepers, never hits the player, stays out of lava and off cliffs, and on death respawns, says one line and resumes or drops its task (Verified, 5f52df0; evidence in ROADMAP A3/A4). Limits: mobs in groups of <= 3 on open ground; no caves, shields, bows or item recovery after death; resume restarts skills. Detail: `docs/archive/status-2026-11.md`.


## Slice S2 "Talk to me" (Active: A5; mission budget 3 from 2026-11-27, +1 for A4 carry-overs)
- **Charter.** Outcome: talk to it in ordinary game chat (paraphrases, typos, multi-step requests); it answers briefly like a teammate, acts through validated skills only, changes role when asked, says it is an AI, and keeps playing without a model. Sufficient: A5 P0s (gateway with offline fallback, typed+validated skill calls, >= 30 injection attempts refused, intent >= 90% on >= 100 held-out lines scored by exact match on skill + arguments (no model grading), request -> first action p50 <= 1.5 s / p95 <= 3 s, outage handling, disclosure, budget cap) plus A4 goal decomposition/persistence for multi-step requests and A2 "faces whoever talks". Validation: unit tests for schema/validation, the intent and injection sets in the repo, latency from logs, an outage scenario, then a founder playtest with the top 1-2 models. Blocking: the provider/budget approval (below); everything else can be built against a mock provider. Deferrable: personalities, rival/independent role depth, voice.
- **Missions:** T1 gateway interface, tool schema from the skill registry, validation, keyword fallback, disclosure, intent + injection sets, mock provider (no founder input needed). T2 live provider (needs approval), latency, outage, multi-step plans with subgoals persisted (A4). T3 roles + play-style profile, founder playtest.
- **T1 (0288b45):** gateway, 7 typed tools + validator, keyword fallback, disclosure, sanitizer; injection set 36/36 refused (A5 ticked); fallback held-out 101/120 = 84.2% (Measured, `bench/chat/2026-11-27T04-32-22-329Z-t1-intents.json`). Detail: archive.
- **T2 (2635b62-0676ca3):** multi-step lines run as `sequence` goals (A4 decomposition ticked); `AnthropicProvider` (Haiku 5.5, strict tools, key `AI_PLAYER_ANTHROPIC_API_KEY` in env or `.env.local`; unit-tested with a fake client only); faces the speaker as a line arrives; smoke passes (Verified, `bench/smoke/`): A5 outage + disclosure (P0) and A2 faces-speaker ticked. First live call: strict tools with `y: integer|null` may be rejected (fails safe to the fallback). Detail: archive.
- **T3 (de9865e, mission 3 of 3), roles:** a bodyguard guards the player who asked: mobs near that player, or that hurt them, are engaged by their distance to the player (`chooseTarget`), so it intercepts. Measured, `bench/scenarios/2026-11-27T04-58-27-549Z-s2roles.json`: zombie heading for the tester 10 blocks away, bodyguard 0 hits on the tester (zombie kept >= 5 blocks off) vs companion 2 hits; role kept through come/stop/follow and death, cleared by "normal mode" (smoke `role_persists`). A5 role criterion ticked. Harnesses ran on a second local server (`MC_SERVER_DIR`, DEVELOPMENT) while the founder's bot held the main one; arena stamps are now per server.
- **Reassessment (S2's 3 missions spent, rule 9):** the 3 P0s that waited on the key are now ticked (below); A5 is 8/9, only the founder chat criterion (P1, playtest C) open. The A4 play-style profile (P1) keeps its 1 mission, then S3 "Let's get iron" (A6).
- **Live model (a8d113a-957f426; the key landed in `.env.local` 2026-11-26 23:45):** first live run scored 85.0% held-out (multi-step 7/12: the model made one tool call and waited for a result; its free text narrated into chat). Fix: one `act` tool (`say` + ordered `steps`, generated from `TOOL_DEFS`, each step validated as before), prompt rules (every step in one call, use the asked-for step, report for state questions, no steps for small talk), strict mode dropped (~500 ms a call). Measured: fresh held-out set `intents.holdout2.jsonl` (written by an agent that saw only `tools.ts`) **105/110 = 95.5%**, plan p50 860 ms / p95 1348 ms; in-world `npm run smoke -- --live` 5/5 right goals, line -> first move p50 1160 ms, max 1628 ms; all three A5 P0s ticked (evidence in ROADMAP A5). Tried and dropped: thinking off (no faster, 88.1% dev), medium effort (no better).

## Next action
1. A4 play-style profile (P1, the remaining S2 mission): Human/Expert/Unrestrained as parameter sets (reaction delay, camera limits, precision) read by one code path; chat can switch it (`set_mode` tool). Keep it small: the camera constants (`CAMERA`, `CAMERA_ALERT` in `sim.ts`) and reflex delays are the first parameters.
2. Founder playtest C (chat now on Haiku 5.5), then S3 "Let's get iron" (A6): charter it in STATUS first.

## Milestone A1: human-like locomotion (Verified; founder criteria pending)
Our controller owns keys and camera (mineflayer-pathfinder's A* as a library); suite 163/165 at ef64c99 (`bench/movement/2026-11-27T00-56-24-726Z-full5.json`); residue is backlog R8. If play shows movement trouble around 1-wide lanes, suspect 4785c48 first (backed only by a targeted run). Detail: archive.


## How it works (short)
Movement: time-sliced A*; each decision simulates candidate inputs with prismarine-physics and commits to the fastest safe one; fall guard every tick; camera is a rate-limited spring; follow pursues directly when a 0.8 s simulation is clear, otherwise path mode (and path mode for 5 s when pursuit stops closing in for 2 s). Swimming and breath: ARCHITECTURE "Breath". Tasks: goals go to a per-agent arbiter that grants control channels each tick; reflexes (eat, breath, combat) preempt and the interrupted goal resumes; at death everything pauses, and after respawn `planAfterRespawn` resumes or drops each task.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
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
3. Say `ok back to normal mode`. Questions: are its replies short and teammate-like? Does the bodyguard read as protective?

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled.
- [playtest] Night survival (S1): "Founder playtest" A (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming (body pose now horizontal), breath trips and cliff dives: "Founder playtest" B (`npm run arena -- --player <You> --arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria. Agents: ask for both, don't wait on them.

- [playtest] Chat on Haiku 5.5 and bodyguard (S2): "Founder playtest" C (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`); talk to it in your own words, multi-step too. Restart `npm run bot` first if it was started before 2026-11-27 05:30 (new chat code). Feeds the A5 founder criterion, the last open one.

## Open branches
None. `main` is the trunk.
