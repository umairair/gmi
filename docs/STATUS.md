# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A5 Natural-language chat and roles**, slice **S2 "Talk to me"** (Gate A; S1 done pending its founder playtest). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S1 "Survive the night with me": result (3 of 3 missions spent; founder playtest pending)
- **Outcome (Verified, 5f52df0):** following through a night it eats, fights zombies, skeletons, spiders and creepers (creeper hit-and-run, a creeper within 6 blocks comes first), never hits the player, stays out of lava and off cliffs while fighting, and on death respawns, says one line and resumes or drops its task. End to end: `night_follow` 4/4 (three mobs at once, hunger, then creeper + zombie). Evidence: `bench/scenarios/2026-11-27T04-00-05-159Z-t3night.json` (night_follow, hazard fights 20/20), `...03-36-36-763Z-t3death.json` (death_respawn 5/5, ambush 5/5: hurt -> combat decision <= 55.5 ms, camera turning to the attacker <= 106.3 ms), `...04-05-41-407Z-t3regress.json` (T1/T2 scenarios 16/16 after the changes), `bench/movement/2026-11-27T04-10-33-091Z-t3hazards.json` (15/15 hazard/follow movement, 0 hp lost). T1/T2 results: ROADMAP A3/A4 evidence; mission logs in `docs/archive/status-2026-11.md`.
- **Ticked in T3:** A3 hazards (P0), death/respawn (P1), reflex latency (P1) -> A3 Verified (founder criterion open); A0 general harness (P0, met since T2, now ticked).
- **Reassessment (rule 9, 2026-11-27):** A4's two open P0s can't be deferred and need skills from later slices, so they are re-budgeted, not dropped: goal decomposition + persistence into S2 (multi-step plans from chat are the first real subgoals), "typed interface covering mining, building" into S3 (A6). A4 play-style profile (P1): 1 mission inside S2 (modes switch by chat). A2's open P1s (face whoever talks: S2; idle jitter, perception-limited gaze) stay with A2. S2 starts now (A5 Active).
- **Limits:** mobs in groups of <= 3 on open ground; no caves, shields, bows or item recovery after death; a creeper preempts other targets inside 6 blocks, so a zombie gets free hits meanwhile; resume restarts skills (fine for move/eat/fight).

## Slice S2 "Talk to me" (Active: A5; mission budget 3 from 2026-11-27, +1 for A4 carry-overs)
- **Charter.** Outcome: talk to it in ordinary game chat (paraphrases, typos, multi-step requests); it answers briefly like a teammate, acts through validated skills only, changes role when asked, says it is an AI, and keeps playing without a model. Sufficient: A5 P0s (gateway with offline fallback, typed+validated skill calls, >= 30 injection attempts refused, intent >= 90% on >= 100 held-out lines scored by exact match on skill + arguments (no model grading), request -> first action p50 <= 1.5 s / p95 <= 3 s, outage handling, disclosure, budget cap) plus A4 goal decomposition/persistence for multi-step requests and A2 "faces whoever talks". Validation: unit tests for schema/validation, the intent and injection sets in the repo, latency from logs, an outage scenario, then a founder playtest with the top 1-2 models. Blocking: the provider/budget approval (below); everything else can be built against a mock provider. Deferrable: personalities, rival/independent role depth, voice.
- **Missions:** T1 gateway interface, tool schema from the skill registry, validation, keyword fallback, disclosure, intent + injection sets, mock provider (no founder input needed). T2 live provider (needs approval), latency, outage, multi-step plans with subgoals persisted (A4). T3 roles + play-style profile, founder playtest.
- **T1 progress (0288b45, 1 of 3 missions):** `adapter/src/chat/`: gateway (provider interface, `ScriptedProvider` mock, 4 s timeout, outage backoff with one notice and a recovery line, per-session hard USD cap, deterministic disclosure, reply sanitizer), 7 typed tools with a validator (`tools.ts`), keyword fallback replacing `commands.ts` (typos, labelled coords, multi-step clauses, fast path for plain commands). Agent: join line says it's an AI, all chat sanitized, `report`/`set_role`/`eat` actions, stale model replies dropped, faces the speaker on non-movement lines. **Verified** (`npm run check` at 0288b45, 52/52 TS tests): injection set 36/36 refused with a compromised mock model and offline (A5 criterion ticked); outage, timeout, budget and disclosure unit tests. **Measured** (`npm run chat:eval`): fallback held-out 101/120 = 84.2% (`bench/chat/2026-11-27T04-32-22-329Z-t1-intents.json`); dev 118/118 is not evidence (written alongside the parser). The held-out set was written by a separate agent that never saw the parser (DECISIONS 2026-11-27). **Not run:** `npm run smoke` with the new chat path: a `npm run bot` (started 23:21, before the chat change, so running the S1 code) was on the test server and the harness guard refused; run it first next session.

## Next action
1. `npm run smoke` (greet, come, follow, stop through the new gateway; expect the join line "hi, I'm Sol_AI, an AI player"). If it fails, fix before anything else.
2. **S2 T2** once the provider `[decision]` is answered: an Anthropic adapter behind `ModelProvider` (key from `ANTHROPIC_API_KEY` env only), `--provider` in `npm run chat:eval` for the held-out score (bar >= 90%), request -> first action latency from `chat_plan`/`model_call` logs, an in-world outage scenario (scripted provider that fails, then recovers), and multi-step sequences as subgoals (A4). Without the decision: do the multi-step sequences, the outage scenario on the mock, and A2 "faces whoever talks" (measure yaw within 0.5 s).
3. Founder: the S1 night playtest and the model-provider `[decision]` (below; research in `docs/research/model-provider.md`). Record playtest feedback with the `playtest-feedback` workflow.

## Milestone A1: human-like locomotion (Verified; founder criteria pending)
Our controller (`adapter/src/locomotion/`) owns keys and camera; mineflayer-pathfinder's A* and move generator are a library. The agent follows, comes and goes through open terrain, forests, tunnels, stairs, doors, ladders and caves, swims after players (other players see the swim pose), dives off cliffs into deep enough water and manages its breath as a reflex. Final saved suite `bench/movement/2026-11-27T00-56-24-726Z-full5.json` at ef64c99: 163/165; the rare 1-wide-lane follow-gap residue is backlog R8 (P1, founder approved). 4785c48 (sprint keeps going when grazing a wall) is backed only by a targeted run (`follow_tunnel`, `follow_stairs`, `under_tunnel`, `under_stairs` 5/5): if S1 play shows movement trouble, run the affected scenarios and revert it if it is the cause. Backlog with triggers: R1 head-vs-travel, R2 planning speed, R3 human recordings (also R7 sprint-swim speed), R4-R8.

## How it works (short)
Movement: time-sliced A*; each decision simulates candidate inputs with prismarine-physics and commits to the fastest safe one; fall guard every tick; camera is a rate-limited spring; follow pursues directly when a 0.8 s simulation is clear, otherwise path mode (and path mode for 5 s when pursuit stops closing in for 2 s). Swimming and breath: ARCHITECTURE "Breath". Tasks: goals go to a per-agent arbiter that grants control channels each tick; reflexes (eat, breath, combat) preempt and the interrupted goal resumes; at death everything pauses, and after respawn `planAfterRespawn` resumes or drops each task.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Chat runs offline-only (keyword fallback, 84% on the held-out set) until a provider is approved; multi-step lines run only their first goal; roles: bodyguard follows closer, independent just stops, rival refused. Rust crate is a placeholder by decision.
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
- [decision] Runtime model provider and budget for S2 (needed before S2 T2; T1 runs on a mock). Recommendation: Claude Haiku 5.5 for chat and intent -> tool calls, Claude Sonnet 5.5 for multi-step planning, about $0.28 per play-hour at list prices (Haiku alone ~$0.03/h); fallbacks GPT-6 Luna / GPT-6.1 Terra (~$0.15/h) or DeepSeek V4.1 Flash via a US/EU host (avoid DeepSeek's own API: data stored in China, may train). Caveat: Haiku's fast no-thinking latency is unmeasured; we measure it first and switch chat to Luna or DeepSeek Flash if it isn't ~1-2 s. You'd create the API key (`ANTHROPIC_API_KEY`, env only) and approve a dev budget: I suggest a $20/month hard cap during development. Evidence and conflict-of-interest note: `docs/research/model-provider.md`. You pick the final model by playing with the top 1-2.
- [playtest] Swimming (body pose now horizontal), breath trips and cliff dives: "Founder playtest" B (`npm run arena -- --player <You> --arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria. Agents: ask for both, don't wait on them.

## Open branches
None. `main` is the trunk.
