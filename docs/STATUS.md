# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A5 Natural-language chat and roles**, slice **S2 "Talk to me"** (Gate A; S1 done pending its founder playtest). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S1 "Survive the night with me": result (3 of 3 missions spent; founder playtest pending)
Following through a night it eats, fights zombies, skeletons, spiders and creepers, never hits the player, stays out of lava and off cliffs, and on death respawns, says one line and resumes or drops its task (Verified, 5f52df0; evidence in ROADMAP A3/A4). Limits: mobs in groups of <= 3 on open ground; no caves, shields, bows or item recovery after death; resume restarts skills. Detail: `docs/archive/status-2026-11.md`.


## Slice S2 "Talk to me" (Active: A5; mission budget 3 from 2026-11-27, +1 for A4 carry-overs)
- **Charter.** Outcome: talk to it in ordinary game chat (paraphrases, typos, multi-step requests); it answers briefly like a teammate, acts through validated skills only, changes role when asked, says it is an AI, and keeps playing without a model. Sufficient: A5 P0s (gateway with offline fallback, typed+validated skill calls, >= 30 injection attempts refused, intent >= 90% on >= 100 held-out lines scored by exact match on skill + arguments (no model grading), request -> first action p50 <= 1.5 s / p95 <= 3 s, outage handling, disclosure, budget cap) plus A4 goal decomposition/persistence for multi-step requests and A2 "faces whoever talks". Validation: unit tests for schema/validation, the intent and injection sets in the repo, latency from logs, an outage scenario, then a founder playtest with the top 1-2 models. Blocking: the provider/budget approval (below); everything else can be built against a mock provider. Deferrable: personalities, rival/independent role depth, voice.
- **Missions:** T1 gateway interface, tool schema from the skill registry, validation, keyword fallback, disclosure, intent + injection sets, mock provider (no founder input needed). T2 live provider (needs approval), latency, outage, multi-step plans with subgoals persisted (A4). T3 roles + play-style profile, founder playtest.
- **T1 (0288b45):** gateway, 7 typed tools + validator, keyword fallback, disclosure, sanitizer; injection set 36/36 refused (A5 ticked); fallback held-out 101/120 = 84.2% (Measured, `bench/chat/2026-11-27T04-32-22-329Z-t1-intents.json`). Detail: archive.
- **T2 progress (2635b62-ef1d9f4, mission 2 of 3; provider approved in TASTE 344c9d2):**
  - Multi-step lines run as `sequence` goals: one child task per step, each done only when its predicate holds; the step index persists through snapshot/restore and death; nothing after a `follow`. **Verified** by unit tests (`npm run check`, 60/60 at ef1d9f4): A4 "goals decomposable, persisted, resumed" ticked.
  - `AnthropicProvider` (`adapter/src/chat/anthropic.ts`, official SDK pinned): Haiku 5.5, strict tools, effort low, no SDK retries; key `AI_PLAYER_ANTHROPIC_API_KEY` from env or `.env.local` (redacted from chat, `doctor` notes it). `npm run chat:eval -- --provider anthropic --save` scores the held-out set and records plan latency. Unit-tested with a fake client only. A5 budget criterion ticked (founder approval + per-session cap).
  - Faces the speaker as a line arrives, before any model call (A2).
  - `npm run smoke` now also checks: AI join line, disclosure, `faces_speaker` (server-visible yaw <= 20 deg within 0.5 s), `two_step_line` (task-event order) and `model_outage` (scripted model down: one notice, fallback keeps obeying; up: recovery line). **Not run:** the founder's `npm run bot` (Sol_AI, S1 code, started 23:21) and Minecraft client were up all session, so no harness ran.
  - **Hypothesis to check on the first live call:** strict tools with `y: integer|null` may be rejected; any 400 shows as `model_error` and the fallback answers, so it fails safe.

## Next action
1. When nobody is on the test server: `npm run smoke` (now ~2 min: greet, come, follow, stop, disclosure, faces_speaker, two_step_line, model_outage). Fix failures first. Passing ticks A5 "Model outage" and "Disclosure" (P0s) and A2 "faces a chatting player" (P1); cite the artifact (copy it to `bench/` if it backs a tick).
2. When `.env.local` has the key: `npm run chat:eval -- --provider anthropic --save` (held-out bar >= 90%; p50 <= 1.5 s, p95 <= 3 s for the plan). If latency misses, try `AI_PLAYER_CHAT_EFFORT` and then a listed fallback model (TASTE 2026-11-26). One live line in-world, then tick the gateway criterion.
3. S2 T3: roles by natural language with an observable difference (bodyguard positioning), the A4 play-style profile (P1), then the founder playtest of the chat with Haiku.

## Milestone A1: human-like locomotion (Verified; founder criteria pending)
Our controller owns keys and camera (mineflayer-pathfinder's A* as a library); suite 163/165 at ef64c99 (`bench/movement/2026-11-27T00-56-24-726Z-full5.json`); residue is backlog R8. If play shows movement trouble around 1-wide lanes, suspect 4785c48 first (backed only by a targeted run). Detail: archive.


## How it works (short)
Movement: time-sliced A*; each decision simulates candidate inputs with prismarine-physics and commits to the fastest safe one; fall guard every tick; camera is a rate-limited spring; follow pursues directly when a 0.8 s simulation is clear, otherwise path mode (and path mode for 5 s when pursuit stops closing in for 2 s). Swimming and breath: ARCHITECTURE "Breath". Tasks: goals go to a per-agent arbiter that grants control channels each tick; reflexes (eat, breath, combat) preempt and the interrupted goal resumes; at death everything pauses, and after respawn `planAfterRespawn` resumes or drops each task.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Chat uses the keyword fallback (84% held-out) until the key is in `.env.local`; nothing can follow a `follow` in one line; roles: bodyguard follows closer, independent just stops, rival refused. Rust crate is a placeholder by decision.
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

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled.
- [playtest] Night survival (S1): "Founder playtest" A (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [decision] API key for chat (approved 2026-11-26, not yet on this machine): create it in the Anthropic Console with your $20/month cap and put it in `.env.local` at the repo root as `AI_PLAYER_ANTHROPIC_API_KEY=...`. Until then chat uses the keyword fallback; nothing else waits on it.
- [playtest] Swimming (body pose now horizontal), breath trips and cliff dives: "Founder playtest" B (`npm run arena -- --player <You> --arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria. Agents: ask for both, don't wait on them.

## Open branches
None. `main` is the trunk.
