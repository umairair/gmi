# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A4 Action arbiter and task lifecycle**, slice **S1 "Survive the night with me"** (Gate A). Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

## Slice S1: "Survive the night with me" (Active: A4; mission budget 3, from 2026-11-26)
- **Charter.** Outcome: the agent follows the player through a real night: eats when hungry, fights or flees zombies, skeletons, spiders and creepers, avoids hazards, dies and recovers sensibly, then resumes following. Sufficient: A4 P0s (typed tasks as goals with completion predicates, priorities, leases, cancellation, reflex interrupt/resume >= 95% of 20, `stop` within 1 tick), A0 general harness, A3 eating, mob encounters (>= 90% of 20 with iron sword and armour, creeper back-off), hazard deaths, respawn behaviour, reflex latency p95 <= 150 ms, no friendly fire; A2 looks at threats. Validation: unit tests for the task core; in-world scenarios on the disposable server (a few reps each, each run under ~10 min); one founder playtest at the end. Blocking: anything that kills it needlessly, leaves it standing still after an interruption, or makes behaviours fight over the controls. Deferrable: the play-style profile beyond Human defaults, multi-agent tests beyond agent ids (P1s, if the budget runs out), bow combat, shields, advanced PvP. Before S1 ends: ask the founder to approve a model provider and budget so S2 isn't blocked (TASTE "runtime model choice").
- **Missions:** T1 task core + eating reflex + first general-harness scenario (done); T2 night and mobs (done); T3 death/respawn, hazards, reflex latency, end-to-end night scenario, founder playtest (next).
- **T1 result (mission 1 of 3).** `adapter/src/tasks/`: goals as data with world-state predicates, a per-agent `Arbiter` (priorities, move/look/hands channel leases, cancellation, generations, snapshot/restore), skills (follow/come/goto, eat), the eating reflex, `TaskRuntime`; chat commands submit goals. Behaviour harness `npm run scenarios` (A0). Evidence: `bench/scenarios/2026-11-27T02-30-59-892Z-t1.json` (`eat_follow` 5/5, `eat_goto` 5/5, 20/20 interruptions resumed within 2 ticks), `bench/scenarios/2026-11-27T02-36-33-928Z-t1stop.json` (`stop_now` 3/3, `disconnect` 3/3). Ticked: A4 interrupt/resume, stop/disconnect, stale commands, multi-agent ready; A3 eating. Open in A4: typed interface "covering combat, mining, building" (mining/building are S3: keep open or re-scope at the S1 reassessment), goal decomposition and persistence, play-style profile (P1).
- **T2 result (mission 2 of 3).** a1b7ccf, 7ee806a, 46bd8e8: `tasks/combat.ts` (threat sensor with line of sight, threat reflex, melee skill with attack charge and reach, creeper hit-and-run, sweep guard, retreat at low health), `defeat`/`away_from` goals, an alert camera profile while fighting (`CAMERA_ALERT`, threat turn 0.6 s -> 0.45 s; normal movement untouched), harness mobs and night. Evidence (Verified): `bench/scenarios/2026-11-27T03-05-34-766Z-t2.json` (20/20 encounters, 0 explosions, creeper back-off 6-7.6 blocks after each hit, look at the mob in 9 ticks every run; `friendly_fire` 5/5 with 11/11 strikes guarded, control without the guard 0/3 with 3 sweep hits per run), `...03-08-35-535Z-t2stop.json` (`stop_now` 3/3 incl. fighting), `...03-11-46-836Z-t2follow.json` (`fight_follow` 3/3: 9/9 fights suspended the follow, resumed within 2 ticks, caught up within 41 ticks). Ticked: A3 encounters, A3 friendly fire, A2 threat gaze (A2 open criteria tagged P1). Limits: single mobs on open ground; groups, caves, baby zombies, low-health retreat in-world and reflex latency (damage -> response) not yet measured; the guard slows a fight next to a teammate (11 strikes instead of 4).
- **T3 charter (mission 3 of 3):** a real night end to end. Outcome: following the player through a night with several mobs, it survives hazards (lava, falls, drowning), and on death respawns, says so briefly in chat and resumes or abandons its task sensibly. Sufficient: A3 hazards (no deaths across navigation and survival scenarios), A3 death/respawn (P1), A3 reflex latency p95 <= 150 ms from damage to response (P1, from traces), an end-to-end `night_follow` scenario (two or three mobs at once, a few reps, < 10 min), a founder playtest script; the model-provider `[decision]` for S2 (TASTE "runtime model choice": independent benchmarks and prices, time-boxed). Deferrable: groups beyond three, caves, bows/shields.

## Next action
1. **S1 T3** (charter above): hazard and death/respawn behaviour, reflex latency from traces, the end-to-end `night_follow` scenario, then the founder playtest line and the S2 model-provider `[decision]`.
2. At the end of T3 the S1 budget (3 missions) is spent: reassess in STATUS (A4 typed interface "mining, building" and goal decomposition/persistence are still open P0s; keep, re-scope to S3, or carry with a reason).
3. Founder playtest feedback: record with the `playtest-feedback` workflow when it arrives.

## Milestone A1: human-like locomotion (Verified; founder criteria pending)
Our controller (`adapter/src/locomotion/`) owns keys and camera; mineflayer-pathfinder's A* and move generator are a library. The agent follows, comes and goes through open terrain, forests, tunnels, stairs, doors, ladders and caves, swims after players (other players see the swim pose), dives off cliffs into deep enough water and manages its breath as a reflex. Final saved suite `bench/movement/2026-11-27T00-56-24-726Z-full5.json` at ef64c99: 163/165; the rare 1-wide-lane follow-gap residue is backlog R8 (P1, founder approved). 4785c48 (sprint keeps going when grazing a wall) is backed only by a targeted run (`follow_tunnel`, `follow_stairs`, `under_tunnel`, `under_stairs` 5/5): if S1 play shows movement trouble, run the affected scenarios and revert it if it is the cause. Backlog with triggers: R1 head-vs-travel, R2 planning speed, R3 human recordings (also R7 sprint-swim speed), R4-R8.

## How it works (short)
Movement: time-sliced A*; each decision simulates candidate inputs with prismarine-physics and commits to the fastest safe one; fall guard every tick; camera is a rate-limited spring; follow pursues directly when a 0.8 s simulation is clear, otherwise path mode. Swimming and breath: ARCHITECTURE "Breath". Tasks: goals go to a per-agent arbiter that grants control channels each tick; reflexes (eat, breath, combat) preempt and the interrupted goal resumes.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Chat is a keyword parser (`adapter/src/commands.ts`). Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` is a known, skipped harness flake.

## Founder playtest (about 10 minutes)
```
npm run server:start
npm run bot
npm run arena -- --player <YourName> --arena pool
```
Minecraft launcher: release 1.21.11 -> Multiplayer -> Direct Connect `localhost`. Then in the pool:
1. Say `follow me`, then dive (look down, sprint-swim) and swim around near the bottom and under the roofed strip for 20-30 s. Watch it dive after you, keep up, and leave to breathe when it needs to (and come back down).
2. Surface and climb out; it should follow you out without a detour.
3. Say `stop` while it is deep under the roof and wait: it should go up into the air pocket notched in the roof (not out to open water).
4. Watch its body while it sprint-swims: it should now lie horizontal like a swimming player (your previous playtest saw it "walking INSIDE the water").
5. Cliff: `npm run arena -- --player <YourName> --arena cliff`, stand on the cliff top with it, say `follow me` and dive into the deep pool: it should dive after you. Then walk to the shallow pool side and jump in: it should take the stairs, not jump.
Questions: does its swimming (and body pose) look like a player using the swim mechanic? Do its breath trips look sensible (timing, where it goes)? Does the dive look like what you'd do?

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled.
- [playtest] Swimming (body pose now horizontal), breath trips and cliff dives: the script in "Founder playtest" above (`npm run server:start`, `npm run bot`, `npm run arena -- --player <You> --arena pool`, then `--arena cliff`). The next input is taste feedback from the playtest above (it ticks or rejects the two A1 founder criteria). Agents: ask for it, don't wait on it.

## Open branches
None. `main` is the trunk.
