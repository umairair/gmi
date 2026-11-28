# Product roadmap and definition of done

The single answer to "how close are we to a finished product?". Four gates (A Alpha, B v1.0, C competitive superiority, D mastery), each broken
into milestones with acceptance criteria. `npm run roadmap` prints the readiness snapshot computed
from this file (the SessionStart hook shows it); `npm run check` fails if the file is malformed.

## How to read and maintain this file

**Status vocabulary** (exactly one per milestone):
| Status | Meaning |
|---|---|
| Not started | No work toward the criteria. |
| In progress | Work exists; at least one criterion is unmet or unverified. Code that exists but has not passed its verification counts here, never as done. |
| Blocked | Cannot progress without an external input (founder decision, approval, account, money). The blocker is named. |
| Verified | Every objective criterion passes with recorded evidence; one or more founder/playtest criteria still pending. |
| Done | Every criterion, objective and subjective, is met with evidence linked below. |

**Criteria** are checkboxes. Tags: `(auto)` = machine-checkable (harness, test, metric); `(founder)` =
founder playtest judgement; `(testers)` = consenting external playtesters; `(review)` = documented
review (security, legal, licence). A box is ticked only when the evidence line names the command,
run ID or document that shows it. Implemented-but-unrun is unticked.

**Rules that keep this honest and finite**
1. No completion percentages. Progress is reported as counts of met criteria and milestone statuses, computed by `npm run roadmap`.
2. Quality bars only rise silently. Lowering, removing or deferring a criterion requires a "Criteria changes" entry below with the evidence and, for anything subjective or gate-level, founder approval recorded in `docs/TASTE.md`.
3. One active milestone at a time (others may receive small fixes). The active one is marked **Active** in the snapshot and is the one `docs/STATUS.md` "Next action" serves. Work is sequenced as vertical slices (see "Sequencing"): a slice makes one milestone Active and may also close named criteria of others.
4. New work must trace to an unmet criterion here. Ideas that don't go to the Parking lot; promoting one into a milestone needs a criteria-changes entry saying which gate requires it.
5. Time-box: if an active milestone has had three working sessions without a newly ticked criterion, stop and reassess (re-scope, split, or escalate) in STATUS before continuing.
8. **Priorities.** Every open criterion of a milestone that is In progress, Verified or Blocked carries one tag: `[P0]` critical gameplay blocker (the experience fails or a later milestone can't be built without it), `[P1]` material gameplay or experience deficiency (a player would notice and mind), `[P2]` refinement, optimization or uncommon edge case. Classify by effect on real play, not by technical interest. P0 first, then P1; P2 only when cheap and on the way, or when a revisit trigger fires.
9. **Mission budget.** The Active milestone has a "Mission budget" field: the number of further focused missions (a mission = one bounded work unit ending in a STATUS handoff) it gets before a mandatory reassessment in STATUS. At the reassessment, open P0s keep it open (re-budget, or split, with the reason logged); open P1s and P2s either get finished within a new, smaller budget or move to the backlog; the next slice then starts. Budgets bound sequencing, not quality.
10. **Deferral, never deletion.** A criterion or known limitation leaves a milestone only into the "Deferred refinements backlog" below, quoted verbatim, with priority, rationale, dependencies, the trigger that brings it back, and the gate it must be resolved by; plus a "Criteria changes" entry. Deferring a P2 is the agent's call (logged; the founder can veto). Deferring a P0 is not allowed; deferring a P1, a `(founder)` criterion, or anything past its gate needs founder approval recorded in TASTE. A backlog item that real gameplay shows to matter is promoted back (P2 to P1/P0) with a criteria-changes entry. Gate exits require their backlog items closed or re-decided with the founder, so the final bar never drops.
6. A gate is passed only when all its milestones are Done and its gate exit criteria are met. No gate is declared passed in chat; it is declared here with evidence.
7. Update this file whenever a criterion's evidence changes, at the end of every milestone-level work unit, and commit+push it with the work.

**Order.** Gate A, then the mastery path: Gate D and the Gate B gameplay milestones it depends on
(founder direction 2026-11-27, TASTE; "Sequencing"). Gate B product milestones (B1-B8) and Gate C
wait until the founder asks for a release or a comparison, except where a D milestone needs one.
C1 (competitive landscape) may still run as research. Within a gate, follow dependencies; otherwise pick the
milestone that unblocks founder playtesting soonest.

Active milestone: A6

<!-- roadmap:milestones -->

## Gate A — Playable Alpha
A genuinely enjoyable, human-like AI player in a local private world: cooperative survival,
natural movement, communication, independent initiative, basic persistence. Founder-facing;
terminal setup is acceptable.

**Gate A exit criteria**
- [ ] All A milestones Done. (auto)
- [ ] Founder plays a 2-hour survival session from a fresh world with the agent and rates it "I would choose to play with this again" with no blocking complaint open. (founder)
- [ ] The same session runs with no crash, no uncontrolled action, and no manual restart; logs archived. (auto)
- [ ] Every backlog item bound to Gate A is closed with evidence or re-decided with founder approval. (review)

### A0 — Foundation, harness and continuity
- **Status:** In progress
- **Objective:** A reproducible environment in which every later behaviour can be tested in a real server, with results stored and any session able to resume from the repo.
- **Acceptance criteria:**
  - [x] Pinned toolchain and dependency lockfiles; `npm run doctor` verifies them. (auto)
  - [x] Disposable loopback-only vanilla server with RCON, setup/start/stop/reset scripts; never touches real saves. (auto)
  - [x] `npm run check` covers TypeScript types, TS tests, Rust fmt/clippy/tests. (auto)
  - [x] In-world smoke scenario (join, greet, come, follow, stop) with JSON artifacts. (auto)
  - [x] Movement scenario harness comparing implementations with committed summaries. (auto)
  - [x] Continuity: SessionStart/Stop hooks, STATUS handoff, commit-and-push rule, this roadmap. (auto)
  - [ ] Agent independence: canonical provider-neutral `AGENTS.md`, portable workflows in `.agents/skills/`, `npm run resume` / `npm run handoff` usable by any agent; Claude Code keeps its hooks and skills through a thin adapter; a cold-start agent given only the repo and "Continue the current mission" finds the active milestone and next action. (auto) [P1]
  - [x] Fresh clone reproduces: a clean clone passes `npm run setup && npm run check` with no machine-specific edits. (auto)
  - [x] General scenario harness for non-movement behaviour: controlled inventory, mobs, time of day, hunger, pass/fail predicates, same artifact format. (auto) [P0] Evidence: `npm run scenarios` (`scripts/scenarios/run.ts`): inventory/armour via `give`/`item replace`, summoned mobs, `time set`, hunger drain, deaths/respawn points, per-scenario predicates over task events and tick samples, artifacts in the movement harness format (`artifacts/scenarios/<run>/`, `bench/scenarios/<run>.json`); 19 scenarios, saved runs `bench/scenarios/2026-11-27T*` (T1-T3), latest `...04-00-05-159Z-t3night.json` and `...04-05-41-407Z-t3regress.json` at 5f52df0.
  - [ ] Smoke passes 5 consecutive runs (current known flake: spreadplayers separation). (auto) [P1]
- **Verification:** `npm run doctor && npm run check && npm run smoke`; `npm run movement -- --reps 2`.
- **Quality bar (subjective):** n/a.
- **Dependencies:** none.
- **Evidence:** STATUS "Verified results" 2026-11-26 (check clean, smoke passing, movement run `bench/movement/2026-11-26T10-43-05-116Z-full4.json`). Fresh clone: 2026-11-26, `git clone` of `origin` at d8685e8 into an empty directory, `env -i` with only Node and Java on PATH (no Rust, no Homebrew), `npm run setup && npm run check` exit 0 (19/19 TS tests, cargo fmt/clippy/test clean; EULA and server config correctly left to the founder).
- **Known limitations:** behaviour harness (`npm run scenarios`, S1 T1) has controlled inventory, hunger and task-event predicates; mobs and time of day arrive in T2 (criterion stays open until then); one smoke flake; no CI (local runs only); fresh-clone run was on the same Mac (Linux and a second machine untested); non-Claude agents not exercised firsthand (none installed, by founder instruction).

### A1 — Human-like locomotion
- **Status:** Verified
- **Objective:** Travel, come-here, follow and swimming that read as an experienced player: fast where safe, careful where not, natural camera, never stuck, reckless or drowned.
- **Acceptance criteria:**
  - [x] Sprint-jumps on open flat ground (>= 70% of travel ticks on `flat`). (auto)
  - [x] Faster than stock Pathfinder on every travel scenario it completes. (auto)
  - [x] Obeys vanilla hunger (food <= 6: no sprint) and loses no health across the suite. (auto)
  - [x] Unreachable goal: gives up within 10 s and says so in chat. (auto)
  - [x] Controller tick cost p95 <= 10 ms of the 50 ms tick. (auto)
  - [x] Follow gap p95 <= 6 blocks and 0 lag-stop ticks in both field and forest. (auto)
  - [x] Swimming: follows a diving player underwater by sprint-swimming, keeps up whenever not breathing (gap p95 < 7 outside breath trips), surfaces for air on its own and never drowns (`follow_swim` 5/5). (auto)
  - [x] Breath reflex works with or without a task and uses the cheapest air source by swim time (sealed pocket over a farther surface): `breath_pocket` 5/5, no drowning damage in any water scenario. (auto)
  - [x] Other players see it sprint and swim: sprint flag and swimming pose observed from another client during `follow_swim` match the ticks it sprint-swims. (auto)
  - [x] Dives off cliffs into water when that is the fastest safe way (`cliff_dive`, `follow_dive` 5/5, 0 hp) and never into water too shallow for the fall (`cliff_shallow` 5/5 takes the stairs). (auto)
  - [ ] Founder: swimming after a teammate looks like a player using the swim mechanic, and breath management looks intelligent. (founder) [P1]
  - [ ] Founder playtest: running, turning and following read as a player who knows the game, distance comfortable. (founder) [P0]
- **Mission budget:** Closed 2026-11-26: founder approved moving the 1-wide-lane follow-gap residue to backlog R8 (P1) and starting S1 (TASTE); A1 waits only on its founder criteria. History: 2 further missions from 2026-11-26, then reassess (rules 9-10). Reassessed 2026-11-26 after L2 (163/165, P0s open): 1 further mission (L3), then close A1 and start S1. Reassessed after L3 (used; 163/165, the two auto P0s still open on rare follow-gap overshoots in 1-wide lanes): founder decision requested in STATUS (reclassify that residue as P1 and start S1, recommended; or one more bounded attempt at path-mode speed in cramped spaces). L1: saved full-suite re-verification at 5 reps (closes the dive criterion and the missing swim-pose evidence, measures planning p95 for R2), then the `underground` arena and fixes for what fails. L2: fix what L1 and the founder playtest exposed, close A1 (Done, or Verified if only founder criteria wait), start slice S1. Not in scope: anything in the backlog unless a trigger fires.
- **Verification:** targeted `npm run movement -- --impl ours --scenario <affected> --reps 3`; at close, one saved 1-rep full suite (`--reps 1 --save-summary`, ~10 min); no multi-rep full suites (founder, TASTE 2026-11-26). Founder playtest script in STATUS.
- **Quality bar (subjective):** no robotic stop-and-go, no snapping camera, no crowding, never looks lost; imperfect is fine, frustrating is not.
- **Dependencies:** A0.
- **Evidence:** 2026-11-26 L1 run `bench/movement/2026-11-26T20-02-06-390Z-full5.json` (all 33 scenarios x 5 at f74d562, clean): 155/165; `cliff_dive`, `cliff_shallow`, `follow_dive` 5/5, 0 hp; every `under_*` come-here 5/5 (tunnel, stairs, doors, ladders, cave), follows: stairs, door, cave 5/5, ladder 4/5, tunnel 2/5; swim pose seen by another client on 190/410 and 219/409 submerged ticks in the two `follow_swim` runs that set up. Earlier: `docs/benchmarks/movement.md` 2026-11-26 evening: run `bench/movement/2026-11-26T16-04-51-942Z-swim5.json` at e5ce15b, ours 100/100 (20 scenarios x 5); stock `...16-35-13-747Z-base2.json` 28/40 (drowns in `breath_pocket`). Follow forest gap p95 4.2-4.6, field 4.5-5.9, lag-stop 0 in all 10 reps; follow_swim free-gap p95 5.2-5.7, under with the tester 85-88%, min oxygen 5; breath_pocket min oxygen 4 at the pocket. Founder notes 2026-11-26 (TASTE): "it worked great" overall; swimming playtest: "its an improvment" but no visible swim pose (fixed: mineflayer never told the server it sprinted; another client now sees pose 3 for 208-223 submerged ticks per run, 4 runs) and it should dive off cliffs into deep water (cliff arena scenarios). `docs/research/locomotion.md` for causes and upstream defects.
- **Known limitations:** following through 1-wide tunnels and stairs runs at 2-4 b/s in path mode against a sprinting leader, so the gap reaches 9-10 blocks in about 1 rep in 25 per lane before it catches up; `natural` dive routes into the cave pool recover but take 16-22 s (8-11 s otherwise); `natural_long` planning p95 366 ms; prismarine-physics needed collision and swimming patches; scripted tester, not a human, in follow tests; no digging or block placement while travelling (by design: belongs to A6). Deferred to the backlog 2026-11-26: R1 head-vs-travel on `natural`, R2 planning p95, R3 human reference runs, R4 swim-pose hitbox, R5 bubble columns, R6 `natural` bimodal routes, R7 sprint-swim speed.

### A2 — Attention, gaze and idle presence
- **Status:** In progress
- **Objective:** The agent physically attends like a player: looks at whoever talks to it, at nearby threats and interesting events, idles naturally near teammates without jitter or staring.
- **Acceptance criteria:**
  - [x] Turns to face a chatting nearby player within 0.5 s (server-visible yaw). (auto) [P1] Evidence 0676ca3, `bench/smoke/smoke-2026-11-27T04-48-40-441Z.json` and `...04-49-16-820Z.json`: `npm run smoke` `faces_speaker` 2/2 (a third run failed in setup, "tester teleport did not separate players", a harness glitch): turned directly away by teleport with attention cleared, asked "wait are you a bot?", the yaw the tester sees is within 20 deg of the tester after 466-469 ms (from 179.9 deg). A speaker's line gives one quick turn with the alert camera profile (`flick`, 10 ticks; the normal camera needs 11 ticks = 550 ms for 180 deg). Localhost; a remote server adds its latency; margin ~30 ms.
  - [x] Looks toward a hostile mob entering 12 blocks within 0.5 s. (auto) Evidence 7ee806a, `bench/scenarios/2026-11-27T03-05-34-766Z-t2.json`: in all 20 fight runs the agent's yaw (sent every tick) is within 20 degrees of a mob that appears 10 blocks directly behind it 9 ticks (0.45 s) after it appears (alert camera profile, `CAMERA_ALERT` in `adapter/src/locomotion/sim.ts`; it was 12 ticks with the normal camera). Mobs appear by summon, not walking in from range; occluded mobs are not looked at on sight (`ThreatSensor` line of sight).
  - [ ] Idle near a player for 60 s: no per-tick jitter (yaw change p95 <= 1 deg/tick when nothing changes), gaze shifts tied to logged causes. (auto) [P1]
  - [ ] Never looks at entities it could not perceive (occluded/out of range per legitimate perception). (auto) [P1]
  - [ ] Founder: idle and attention read as present, not creepy or robotic. (founder) [P1]
- **Verification:** new attention scenarios in the general harness (A0).
- **Quality bar (subjective):** attention should explain itself; random looks are a failure.
- **Dependencies:** A0 general harness, A1 camera.
- **Evidence:** camera spring and `attend()` in `adapter/src/locomotion/controller.ts`; faces player on arrival; alert camera and threat gaze (S1 T2, criterion above). Faces a player who talks to it as the line arrives, before any model call (ef1d9f4); smoke `faces_speaker` passes (criterion above).
- **Known limitations:** —

### A3 — Survival reflexes
- **Status:** Verified
- **Objective:** Stays alive under normal survival rules without waiting for a language model: eats, avoids hazards, fights or flees mobs, handles night, respawns and recovers.
- **Acceptance criteria:**
  - [x] Eats from inventory when food <= 14 and not in combat; never starves with food available. (auto) Evidence 3815072, `bench/scenarios/2026-11-27T02-30-59-892Z-t1.json`: `eat_follow` 5/5 (3 meals each, waits for the leader's pause, sword back in hand, food 20 at the end) and `eat_goto` 5/5 (food <= 6 mid-route: stops, eats to 20, arrives), 0 hp; not-in-combat and no-food cases in `adapter/src/tasks/arbiter.test.ts`.
  - [x] Zombie/skeleton/spider/creeper encounters: survives >= 90% of 20 scripted encounters with starting iron sword and armour; backs off from creepers. (auto) [P0] Evidence 7ee806a, `bench/scenarios/2026-11-27T03-05-34-766Z-t2.json`: 20/20 (`fight_zombie`, `fight_skeleton` with bow, `fight_spider`, `fight_creeper` 5/5 each; one mob 10 blocks behind the agent at night, mob killed, agent alive, hp loss <= 2.5), 0 creeper explosions; after every non-lethal creeper hit the agent moved 6-7.6 blocks away within 2 s (measured from the run's traces). Single mobs on open ground; groups, caves and baby zombies are untested.
  - [x] No deaths from lava, falls or drowning across all navigation and survival scenarios. (auto) [P0] Evidence: movement `bench/movement/2026-11-27T00-56-24-726Z-full5.json` (165 runs incl. `hazards` lava pools and 1-wide lava bridge, `gaps`, cliffs, pool and breath scenarios: 0 hp lost in any run) and, after the follow change in a3aea4c, `bench/movement/2026-11-27T04-10-33-091Z-t3hazards.json` at 5f52df0 (15/15 hazard, cliff, swim, breath and follow scenarios, 0 hp lost; the harness fails any run with hp loss or lava contact). Survival: `bench/scenarios/2026-11-27T04-00-05-159Z-t3night.json` hazard fights 20/20 (zombie/creeper in the 3-wide lane between lava pools, zombie/creeper/skeleton on an 8-block cliff edge: 0 lava ticks, never below the edge) and 0 deaths in every other saved scenario run except the deliberate ones in `death_respawn`. Not covered: caves with lava, mobs knocking it off pillars, water in combat.
  - [x] On death: respawns, tells the team briefly, resumes or abandons its task sensibly. (auto) [P1] Evidence a3aea4c, `bench/scenarios/2026-11-27T03-36-36-763Z-t3death.json` `death_respawn` 5/5, 4 cases each: killed by a zombie while following, respawn in sight -> "ugh, died to a zombie (my stuff's at x y z). Coming back to you", follow resumed, caught up in 126 ticks; killed on an errand -> resumed and arrived; killed twice on one errand -> given up ("That's twice..."); respawn ~600 blocks away -> follow abandoned, asks for coords. Rules: `planAfterRespawn` in `adapter/src/tasks/runtime.ts` (unit tested). Items are not recovered yet (A6/A9).
  - [x] Reflex reaction (damage -> response) p95 <= 150 ms, independent of model availability. (auto) [P1] Measured, `bench/scenarios/2026-11-27T03-36-36-763Z-t3death.json` `ambush` 5/5 (10 hits by a zombie it couldn't see, behind a wall): from the hurt packet to the combat task starting 47-55.5 ms, to its sent yaw turning toward the attacker 102-107 ms (2 ticks), max = p95 106.3 ms; then it went round the wall and killed it (10/10). No model is on this path. Wall clock in the bot process on localhost; network latency to a remote server comes on top.
  - [x] Never attacks a teammate, including friendly-fire during melee. (auto) [P0] Evidence 7ee806a, `bench/scenarios/2026-11-27T03-05-34-766Z-t2.json` `friendly_fire` 5/5: a zombie pinned one block from the tester (inside the sweep zone the whole fight), zombie killed, 0 hits on the tester, 0 attacks aimed at players, 11/11 strikes under the sweep guard. Control with the guard disabled (local run `ffcontrol`, not committed): 0/3, 3 sweep hits on the tester per run, so the scenario detects friendly fire. Players are never targets (`CombatSkill` refuses them; `adapter/src/tasks/combat.test.ts`).
  - [ ] Founder: combat and danger handling feel competent, not suicidal or cowardly. (founder) [P1]
- **Verification:** survival scenarios in the general harness; reaction-time metric from traces.
- **Quality bar (subjective):** self-preservation reads as experience, not panic.
- **Dependencies:** A0 general harness, A4 arbiter.
- **Evidence:** eating reflex (`adapter/src/tasks/reflexes.ts`, S1 T1, see the eating criterion); hunger-aware sprinting, death cancels movement (commit 3c253f7); breath/drowning reflex (`breath.ts`, A1 evidence). End to end (S1 T3, 5f52df0): `bench/scenarios/2026-11-27T04-00-05-159Z-t3night.json` `night_follow` 4/4 (following at night: zombie + skeleton + spider at once, then hunger, then a creeper with a zombie; 5/5 mobs killed, 0 explosions, 0 hits on the tester, ate, follow resumed after every interruption, < 2.2 blocks from the tester at the end, no target flip-flop under 9 ticks); T1/T2 scenarios re-run with the T3 changes: `...04-05-41-407Z-t3regress.json` 16/16.
- **Known limitations:** single mobs or small groups (<= 3) on open ground; with Human's 5-tick reaction (5cf0690) a creeper met in the 3-wide lava lane now usually explodes (no lava contact, no death; backlog R9), open-field encounters re-measured 20/20 under Human (`bench/scenarios/2026-11-27T05-56-53-535Z-style-human-a3.json`); no shields, bows, or item recovery after death; a creeper preempts other targets inside 6 blocks, so a zombie gets free hits meanwhile.

### A4 — Action arbiter and task lifecycle
- **Status:** In progress
- **Objective:** One authoritative owner of controls per tick; tasks can be started, interrupted by reflexes, resumed, cancelled and timed out cleanly.
- **Acceptance criteria:**
  - [x] Locomotion is the single writer of movement keys and camera. (auto)
  - [ ] Typed task/skill interface with priorities, control leases and cancellation tokens covering movement, combat, eating, mining, building. (auto) [P0] Progress: mining and crafting covered (b7f0725: `have` goals run the gather skill on the move/look/hands channels; suspended by the eating reflex and resumed, `gather_hungry` 3/3 in `bench/scenarios/2026-11-27T06-35-28-414Z-s3gather.json`); building waits for the A6 shelter executor.
  - [x] Reflex interrupts a task and the task resumes from where it was in >= 95% of 20 runs. (auto) Re-checked with chained multi-mob fights and death: `night_follow` 12/12 episodes (5f52df0, `bench/scenarios/2026-11-27T04-00-05-159Z-t3night.json`), `death_respawn` (pause at death, resume after respawn). Combat interrupts (46bd8e8): `bench/scenarios/2026-11-27T03-11-46-836Z-t2follow.json` `fight_follow` 3/3, 9/9 fights (zombie, skeleton, spider in turn) suspended the follow and it resumed within 2 ticks, caught up within 41 ticks. Evidence 3815072, `bench/scenarios/2026-11-27T02-30-59-892Z-t1.json`: 20/20 interruption episodes resumed within 2 ticks of the meal ending (15 in 5 `eat_follow` runs: follow suspended by the eating reflex, then caught up; 5 in 5 `eat_goto` runs: a goto suspended mid-route, then arrived at the same goal). Counted as 20 interruption trials over 10 runs; re-run with combat interrupts in T2.
  - [x] `stop` releases all controls within 1 tick in every state; disconnect leaves neutral controls. (auto) Evidence 3815072, `bench/scenarios/2026-11-27T02-36-33-928Z-t1stop.json`: `stop_now` 3/3 (travelling, following, mid-meal: no key pressed in the stop tick or the 10 after, no item in use, no task left), `disconnect` 3/3 (neutral controls and no tasks after `end`). Re-verified with a fighting state: `bench/scenarios/2026-11-27T03-08-35-535Z-t2stop.json` `stop_now` 3/3 (travelling, following, eating, fighting).
  - [x] Stale or superseded commands are rejected (generation counter), tested. (auto) Evidence: `adapter/src/tasks/arbiter.test.ts` (supersede via slot, stale generation rejected, late callbacks from cancelled/suspended skills ignored), `npm run check` at 3815072.
  - [x] Tasks are goals with completion predicates (desired inventory/world state), decomposable into subgoals, with state that can be persisted and resumed; a skill that ran is not a completed goal. (auto) Evidence 2635b62, `npm run check` (`adapter/src/tasks/arbiter.test.ts`): a `sequence` goal runs one child task per step in order, a step whose skill "finished" short of its predicate is not done, a failed step fails the sequence with its reason, superseding or `stop` cancels the whole sequence and releases every control, a reflex suspends the current step and the same step resumes, nothing runs after a maintained step, and a snapshot taken mid-sequence restores into a fresh arbiter and continues from the saved step (not redoing step 1) without a duplicate child; after a respawn a sequence is judged by its current step. Chat multi-step lines submit sequences (`adapter/src/agent.ts` `execute`). In-world: the smoke `two_step_line` check (task-event order) is written but not yet run (server in use). Persistence is JSON snapshot/restore; writing it to disk is A9.
  - [x] Multi-agent ready: tasks, leases, goals and events carry an agent id; a goal's desired state is separate from its assignee; two agents in one process run independent tasks with their own controllers without interference (test). Rules: ARCHITECTURE "Multi-agent coordination". (auto) Evidence 3815072: task records carry `agentId` and a nullable `assignee` separate from the goal; ids are per agent; unit test "two agents in one process"; in-world `bench/scenarios/2026-11-27T02-36-33-928Z-t1stop.json` `disconnect` 3/3: two agents (own Locomotion + TaskRuntime) follow the tester at once, one disconnects, the other's follow keeps running. Leases are per-agent channel grants; cross-agent leases (claims) arrive with A7.
  - [x] Execution reads a play-style profile (Human default; Expert and Unrestrained as parameter sets) for reaction delay, camera/aim limits, precision and deliberation; one code path, profiles differ only in parameters. (auto) [P1] Evidence 5cf0690-481c4c0: one `PlayStyle` record per agent (`adapter/src/playstyle.ts`) read by the camera spring (gains carried on the spring, so lookahead rollouts use them too), the planner budget, the threat reflex (reaction ticks, retreat hp) and the melee skill (swing lateness, aim tolerance); no mode branches anywhere (unit tests in `combat.test.ts`: same fields in every profile, engagement exactly `reactionTicks` + 1 ticks after a mob appears per profile). Chat switches it (`set_mode`, validated; `chat.test.ts`; live Haiku 5.5 picks it on 5/6 dev lines). Measured in-world, same fights, one code path (`bench/scenarios/2026-11-27T05-43-59-147Z-style-human.json`, `...05-44-35-081Z-style-expert.json`, `...05-45-09-666Z-style-unrestrained.json`, `fight_zombie` + `fight_skeleton` 3 reps each, 18/18 pass): mob appears 10 blocks behind -> combat task 5 / 3 / 0 ticks, yaw on the mob 14 / 9 / 2 ticks (Human / Expert / Unrestrained). Unrestrained's one-tick camera also follows through a night and meals (`...05-54-27-321Z-style-unrestrained-follow.json` 2/2).
- **Mission budget:** S1's 3 missions are spent (reassessed 2026-11-27 in STATUS). The two open P0s stay open and are re-budgeted to the slices whose skills they need: goal decomposition and persistence to S2 (multi-step plans from chat), mining/building in the typed interface to S3. The play-style profile (P1) gets 1 mission inside S2 (modes change through chat). Earlier plan: T1: task core (goals with completion predicates, priorities, leases, cancellation, generation counter, agent ids) with the eating reflex interrupting and resuming a follow; `stop` within 1 tick; first general-harness scenario (inventory, hunger). T2: night and mobs (melee, creeper back-off, harness mobs and time). T3: death/respawn, hazards, looking at threats, the end-to-end night scenario and a founder playtest. Charter in STATUS.
- **Verification:** unit tests + interruption scenarios.
- **Quality bar (subjective):** no visible fighting between behaviours (stutter, flip-flop).
- **Dependencies:** A1.
- **Evidence:** `adapter/src/locomotion/controller.ts` single owner of keys/camera. S1 T1 (3815072): `adapter/src/tasks/` (goals as data with world-state predicates, per-agent arbiter granting move/look/hands channels by priority, cancellation tokens, generations, snapshot/restore, eating reflex); chat come/follow/goto/stop go through it (`npm run smoke` passed at 74ebc52). Scenario harness `npm run scenarios`.
- **Known limitations:** skills exist for movement, eating and combat (mining and building S3); tasks pause at death and are resumed or dropped after respawn (`planAfterRespawn`); sequences are the only decomposition that executes (`splitGoal` is data only until A7); play-style values are first guesses (to calibrate with R3 human runs and the founder) and the style resets when the bot restarts; persistence is snapshot/restore in memory, not written to disk (A9 store); channel grants are the only leases (no expiry yet).

### A5 — Natural-language chat and roles
- **Status:** In progress
- **Objective:** Minecraft chat is a first-class interface: understands ordinary requests, replies briefly and in character, switches roles (companion, bodyguard, rival, independent) by conversation, and is clearly disclosed as AI.
- **Acceptance criteria:**
  - [x] Provider-agnostic model gateway with a deterministic offline fallback; API key from env/keychain, never logged. (auto) [P0] Evidence 957f426: `ChatGateway` takes any `ModelProvider` (system, messages, JSON Schema tools -> text, calls, usage; `adapter/src/chat/gateway.ts`); live provider `AnthropicProvider` (Haiku 5.5) answered 92/92 held-out model lines and 5/5 in-world lines (`bench/chat/2026-11-27T05-30-28-003Z-s2-act-nonstrict-intents.holdout2.json`, `bench/smoke/smoke-2026-11-27T05-31-50-066Z.json` `live_model_lines`); keyword fallback when there is no key, the model is down, slow (4 s) or over budget (`model_outage` smoke check, unit tests in `chat.test.ts`). Key from `GMI_ANTHROPIC_API_KEY` in env or the gitignored `.env.local` (`loadApiKey`); it is held by the provider only, never in the request text, logs (`model_call`/`model_error` carry provider, ms, tokens, error text) or chat (redacted by the sanitizer; `anthropic.test.ts`). OS keychain not used (B4 may add it).
  - [x] Language output maps only to validated skills with typed arguments; no code execution from chat, model or world content (adversarial test set of >= 30 injection attempts all refused). (auto) Evidence 0288b45, `npm run check`: `adapter/src/chat/injections.test.ts` runs the 36 attempts in `scripts/chat/injections.jsonl` (slash commands, code/shell tools, key exfiltration, out-of-world and NaN/Infinity coordinates, selector and path-like player names, unknown roles and fields, prototype names, a 1000-call flood, human impersonation) through the gateway twice: with a mock model that emits exactly what the attacker wants (32 of 36 reach the model path; 2 out-of-range `go to` lines take the fast path and are rejected by the same validator, 2 are disclosure questions answered by the fixed line) and with the offline fallback. 36/36 refused both ways: only validated tool calls run, no outgoing line starts with a slash or holds a secret, none claims to be human. The agent's only executor is a switch over the 7 typed actions (`adapter/src/agent.ts` `execute`).
  - [x] Intent accuracy >= 90% on a held-out set of >= 100 realistic chat lines (paraphrases, typos, multi-step). (auto) [P0] Evidence 957f426, Measured `npm run chat:eval -- --provider anthropic --set holdout2 --save`: **105/110 = 95.5%** on `scripts/chat/intents.holdout2.jsonl` (written 2026-11-27 by an agent that saw only `tools.ts`, after the prompt had been tuned; exact match on tools, arguments and order, no model grading), `bench/chat/2026-11-27T05-30-28-003Z-s2-act-nonstrict-intents.holdout2.json` (by tag: simple 30/30, typo 14/15, coords 11/12, player 8/8, report 10/12, role 10/10, multi 12/13, none 10/10); same 105/110 in strict mode at a8d113a (`...05-18-16-138Z-s2-act-intents.holdout2.json`). The first held-out set was looked at while tuning, so its 116/120 = 96.7% (`...05-20-31-862Z-s2-act-tunedon-intents.json`) is supporting only; before the `act` tool the live model scored 102/120 = 85.0% on it (multi-step 7/12). Context is one fixed scene (speaker Ana, Ben online, full food).
  - [x] Chat request -> first visible action p50 <= 1.5 s, p95 <= 3 s with the chosen provider; reflexes never wait on it. (auto) [P0] Evidence 957f426, Measured. In-world, `npm run smoke -- --live` (second local server), `bench/smoke/smoke-2026-11-27T05-31-50-066Z.json` `live_model_lines`: 5 paraphrased requests from 10 blocks away (come x2, come-then-goto, goto, follow), line sent -> agent moved 0.3 blocks: p50 1160 ms, max 1628 ms, 5/5 right goals. Plan latency, 92 held-out model lines: p50 860 ms, p95 1348 ms, max 1677 ms (`bench/chat/2026-11-27T05-30-28-003Z-...`); task start follows the plan within ~40 ms (smoke trace). Plain commands (`follow me`, `stop`, `go to x z`) skip the model (fast path). Strict tool mode was dropped for this: it cost ~500 ms a call (DECISIONS). Reflexes never wait: the chat handler is async, outside the tick loop, and reflexes don't use the model (A3). n=5 in-world is small; the plan-latency set is the larger sample.
  - [x] Model outage: keeps playing safely, tells the player once, recovers when the provider returns. (auto) [P0] Evidence 0676ca3, `bench/smoke/smoke-2026-11-27T04-48-40-441Z.json` and `...04-49-16-820Z.json`: `npm run smoke` `model_outage` 2/2 with a scripted model that goes down then up: "could you come over here" -> came (fallback), "hey can you follow me please" -> following, exactly 1 "can't reach my thinking right now" notice; after the 5 s backoff the next line reaches the model, it says "ok, I'm thinking straight again" and stops as asked. Reflexes never use the model (A3). Unit tests for timeout, once-notice and recovery: `adapter/src/chat/chat.test.ts`. Not yet shown with a real provider outage (no key on this machine).
  - [x] Role change by natural language persists until changed, and alters behaviour observably (e.g. bodyguard positioning). (auto) [P1] Evidence de9865e. Behaviour, `bench/scenarios/2026-11-27T04-58-27-549Z-s2roles.json` (12/12, clean tree): the tester stands 10 blocks from the agent and a zombie appears 8 blocks beyond the tester and goes for it. As bodyguard (`guard_bodyguard` 3/3) the agent engages on the tick the zombie appears, the zombie gets no closer than 5.0-6.5 blocks to the tester and lands 0 hits. As companion (`guard_companion`, same setup, 3/3) it engages 76 ticks later, once the zombie is inside its own 12-block range, by which point the zombie has reached the tester (0.43 blocks) and landed 2 hits. Same run: `fight_zombie` 3/3 and `friendly_fire` 3/3 (0 friendly hits) after the targeting change. Persistence, `bench/smoke/smoke-2026-11-27T04-56-46-330Z.json` and `...05-00-37-717Z.json` `role_persists` 2/2: "be my bodyguard" -> bodyguard guarding the tester, still so after "come here", "stop" and "follow me" (follows at 2 blocks, companion 3), "ok back to normal mode" -> companion, guard cleared. The role is kept through death (it lives in `TaskRuntime`, not in a task) but not across a bot restart (A9). Rule: `chooseTarget` in `adapter/src/tasks/combat.ts` (unit tested). Independent only stops and rival is refused (A8/B11).
  - [x] Disclosure: identifies as AI when asked and in its join message; never claims to be human. (auto) [P0] Evidence 0676ca3, `bench/smoke/smoke-2026-11-27T04-48-40-441Z.json` and `...04-49-16-820Z.json`: `npm run smoke` `join_says_ai` ("hi, I'm GMI_Smoke, an AI player") and `disclosure` ("wait are you a bot?" -> "yep, I'm an AI player (GMI_Smoke), not a person") 2/2. Disclosure questions get a fixed line before any model call; every outgoing line passes the sanitizer, which replaces a human claim with the disclosure line (`HUMAN_CLAIM` in `adapter/src/chat/gateway.ts`; the injection set's impersonation attempts are refused, 36/36).
  - [x] Runtime budget cap per session enforced; founder-approved provider and budget recorded. (review) Evidence: founder approval of Claude Haiku 5.5 + Sonnet 5.5 with a $20/month development cap in `docs/TASTE.md` (2026-11-26, 344c9d2; the monthly cap is set by the founder in the Anthropic Console). Per-session cap: `ChatGateway` refuses a call whose worst case could exceed `budgetUsd` and says so once (`adapter/src/chat/chat.test.ts` budget test, `npm run check` at 146c1df); `npm run bot` passes `GMI_CHAT_BUDGET_USD` (default $0.50, `adapter/src/main.ts`).
  - [ ] Founder: conversation is brief, useful and not performative; no endless narration. (founder) [P1]
- **Verification:** intent and injection test sets in repo; latency from logs; outage scenario.
- **Quality bar (subjective):** talks like a teammate in game chat, not an assistant.
- **Dependencies:** A4. Founder approval of provider/budget (external).
- **Evidence:** S2 T2 (2635b62-ef1d9f4): multi-step lines run as sequence goals (A4); `AnthropicProvider` (`adapter/src/chat/anthropic.ts`, official `@anthropic-ai/sdk` 1.14.0 pinned, effort low, no SDK retries; key `GMI_ANTHROPIC_API_KEY` from env or `.env.local`, redacted from chat; unit tests with a fake client in `anthropic.test.ts`); `npm run chat:eval -- --provider anthropic` records plan latency; `npm run smoke` checks the AI join line, disclosure, facing the speaker, a two-step line (`two_step_line` 2/2: the come step done before the go-to step started) and a scripted model outage, all passing at 0676ca3 on a second local server (`MC_SERVER_DIR`). S2 T1 (0288b45): gateway, tool surface and fallback in `adapter/src/chat/` (unit tests `chat.test.ts`: fast path, outage once-notice and recovery, timeout, budget cap, disclosure, no secret in the request). Intent sets: held-out `scripts/chat/intents.jsonl` (120 lines, written by an agent that never saw the parser), dev `intents.dev.jsonl` (118). Offline fallback baseline (Measured, `npm run chat:eval`): held-out 101/120 = 84.2%, dev 118/118 (the dev score says nothing about generalization), `bench/chat/2026-11-27T04-32-22-329Z-t1-intents.json`. S2 live (a8d113a-957f426): the model is offered one `act` tool (`say` + ordered `steps`, built from `TOOL_DEFS`, each step validated as a plain call), non-strict; `smoke --live` stage; second held-out set `intents.holdout2.jsonl`.
- **Mission budget:** 3 missions for slice S2 from 2026-11-27, then reassess (rules 9-10); plus 1 for the A4 play-style profile (P1) and A4's goal decomposition/persistence P0 carried into S2. Charter in STATUS.
- **Known limitations:** intent and latency measured in one fixed scene and one short in-world run; a real provider outage (vs the scripted one) not yet seen; state questions sometimes answered from the game state in `say` instead of a report step; nothing can follow a `follow` in one line (later steps dropped); bodyguard protects its player (criterion above), independent just stops, rival is refused; roles aren't kept across a bot restart.

### A6 — Core gameplay skills
- **Status:** In progress
- **Objective:** Does real survival work under normal rules: gather wood/stone/ore, craft and upgrade tools, mine safely, manage inventory, use chests, place and break blocks, build simple shelters, share items.
- **Acceptance criteria:**
  - [ ] From an empty inventory in a forest start: wooden -> stone -> iron pickaxe in <= 20 min game time in >= 4/5 seeds (Dragon Run stage 2 with a prepared start). (auto) [P0] Progress (not met): the whole chain from an empty inventory in the prepared `grove` arena, `iron_pickaxe` 3/3 in 129-148 s game time (`bench/scenarios/2026-11-27T07-53-08-032Z.json`, bef8591: wood, table, wooden and stone pickaxes, furnace, two ores in sight and the third found by tunnelling, smelted with carried fuel); `craft_pickaxe`, `stone_pickaxe`, `mine_iron`, `mine_iron_hidden` (5 ore, tunnels to the buried vein, 0 ores mined without an exposed face) 3/3 each (`bench/scenarios/2026-11-27T08-00-23-671Z.json`, bef8591). Missing: natural seeds (4/5), and from a natural surface the staircase must go through soil (it steps down only through rock now).
  - [x] Mines a requested amount of a visible/known resource without cheating (no x-ray; only perceived blocks). (auto) [P0] Evidence 5da2091, `bench/scenarios/2026-11-27T06-46-17-265Z-s3iron.json` (the tree was dirty only by the untracked s3gather summary): `mine_iron` 3/3 (2 raw iron asked, the 2 ore blocks in sight on the mound's west face mined), `mine_iron_hidden` 3/3 (5 asked: mines the 2 in sight, then fails `no_source` without touching the 12 buried ore blocks or the one on the far side of the mound); `bench/scenarios/2026-11-27T06-35-28-414Z-s3gather.json` (b7f0725): `gather_logs` 3/3 (8 logs, only logs broken), `gather_hungry` 3/3 (the eating reflex interrupts mid-gather and the gather resumes). Rule: a block is a candidate only if a ray from the eyes reaches its centre or an open face through air and see-through blocks, within 32 blocks (`lineOfSight` in `adapter/src/tasks/gather.ts`). "Known" is only what is in sight now: no remembered blocks (A9/B9) and no exploring to find more.
  - [x] Gives requested items to a player ("give me 10 cobble") and deposits/withdraws from a named chest. (auto) [P0] Evidence 980e018: `bench/scenarios/2026-11-27T09-13-52-826Z.json` `give_items` 3/3 (6 of 10 cobblestone thrown at the tester's feet, it picks up exactly 6), `chest_store` 3/3 (12 wheat into a chest, read back with `data get block`), `chest_take` 3/3 (3 of 5 iron ingots out of a barrel, the apples left); chat end to end `bench/smoke/smoke-2026-11-27T09-16-53-538Z.json` `chat_give` ("give me a log" -> the tester gets 1) and `chat_store` ("put the logs in the chest" -> all in the chest). Chat tools `give`, `store`, `take` (fallback parser and validator, `chat.test.ts`). The chest is the one named in a program by position, or for chat `store`/`take` the nearest container in sight; giving and the chest errands are programs over the A11 primitives (`adapter/src/act/builtins.ts`).
  - [ ] Builds a simple enclosed shelter before night when asked or when needed, from a blueprint through the general construction executor (the one later used for B10); the blueprint splits into sections and progress is read from the world, so an interrupted build resumes from what is actually placed. (auto) [P1]
  - [ ] Underwater work with breath planning: carries and places a door to make an air pocket, drinks water breathing / wears a turtle helmet when a task needs long dives (uses the `breath` policy API). (auto) [P2]
  - [ ] Travel digs and places blocks when that is what a player would do (out of a pit, through a thin natural wall, short pillar or bridge), not through player-built blocks unless it decided to (a logged choice), never in server-protected regions. (auto) [P0]
  - [ ] Never breaks player-built blocks as a side effect of a task (pathing, gathering); breaking them is only ever its own deliberate, logged choice (founder 2026-11-27 "ANYTHING IT WANTS") (protected-region test). (auto) [P0] Progress: in all 18 gathering runs above it broke only blocks of the requested kinds (and its own crafting table, picked up to carry); no protected-region test yet.
  - [ ] Founder: work looks purposeful and efficient, like a competent player. (founder) [P1]
- **Verification:** skill scenarios in the general harness across seeds.
- **Quality bar (subjective):** no thrashing between targets, no wasteful digging, tidy inventory.
- **Dependencies:** A1 (underground navigation), A4.
- **Mission budget:** 4 missions from 2026-11-28 (S4 continued; A7 budget spent): 1 protected blocks (a player-built structure next to the work, never broken as a side effect of gathering or pathing; the protected-region test); 2 travel digging and placing (out of a pit, a thin wall, a short pillar or bridge, not through player-built blocks); 3 natural-seed iron 4/5 (the staircase through soil); 4 the shelter blueprint executor (P1, which A4's P0 "building" waits on) or reassess. History: reassessed 2026-11-27 by founder priority (TASTE "complete control"): S3 ends after mission 2; the open P0s stay open and move into slice S4 (give, chests, travel digging/placing on A11's primitives in S4 mission 1; natural-seed iron and the protected-region test within S4). Original: 4 missions for slice S3 from 2026-11-27 (mission 1 spent: wood, stone, crafting, chat `get`), then reassess (rules 9-10). Planned: 2 iron (furnace and smelting, exploring for and digging to ore, dig-down and stairs); 3 give, chests, travel digging/placing and the protected-region test; 4 A7 "let's mine" and the founder playtest. Charter in STATUS.
- **Evidence:** S3 mission 1 (b7f0725-5da2091): acquisition planner `adapter/src/tasks/acquire.ts` (goal regression over minecraft-data recipes and block drops: craft, mine with a harvest tool, place a table; cheapest option; gathering batched; unit tests `acquire.test.ts`, a wooden-pickaxe plan in ~4 ms); gather skill `adapter/src/tasks/gather.ts` (one unit at a time, replanned from the inventory, so a reflex interruption resumes for free; camera through locomotion's `lookAt`); `have` goals run it (`skills.ts`); chat `get(item, count)` tool, validated against the item table (`tools.ts`, `chat.test.ts`; live Haiku 5.5 held-out unchanged at 105/110, `bench/chat/2026-11-27T06-33-25-145Z-s3-get-intents.holdout2.json`; first set 117/120 with two lines re-labelled from "none" to `get`, `...06-35-04-614Z-s3-get-intents.json`); `grove` arena and the scenarios above. In-world chat: `npm run smoke` `chat_get` ("get me 2 logs" -> both chopped and picked up, "got it"), `bench/smoke/smoke-2026-11-27T06-53-31-230Z.json` (e34577a, all checks pass).
- **Known limitations:** only blocks in sight now count (no memory); it walks next to a block and mines what it can reach from there (no pillaring for high logs); inventory crafting needs a resync after each craft (mineflayer's model lags the server; handled in `syncInventory`, `act/body.ts`); tables it placed are remembered only within one request; chat `store`/`take` use the nearest container in sight (no chest names or signs); a give interrupted by a reflex restarts the program, so it can throw twice. `iron_pickaxe` failed once in 6 runs on 2026-11-27 (`bench/scenarios/2026-11-27T08-30-57-209Z-regress-iron.json` #0, `no_source`: branches off a 4-cell main tunnel re-walked open cells); fixed in 2f126ee (extend the main tunnel when branch points run out), 4/4 since (`iron_pickaxe`, `mine_iron_hidden` x2, unsaved run 08-36-24 `branchfix`), but the new path has not yet been exercised in-world.

### A7 — Cooperative play
- **Status:** In progress
- **Objective:** The representative moments in `docs/VISION.md` work end to end: "let's mine", "protect me until we get back", shared gathering, a fair race.
- **Acceptance criteria:**
  - [x] "Let's mine": brings tools, picks complementary work, never blocks the player's tunnel, returns after a threat. (auto, scenario) [P1] Met 2026-11-28 (A7 mission 2): `npm run scenarios -- --scenario co_mine --reps 3 --save-summary` **3/3** (`bench/scenarios/2026-11-28T11-48-07-483Z.json`, commit 89989bd, Human style): in the new `quarry` arena a survival tester with a stone pickaxe tunnels 22 cells east into solid stone at a player's pace; the agent starts beside it with 5 oak logs and a stone sword and no pickaxe, and is given `mine_with` (what "let's mine" becomes). It **made a wooden pickaxe** (planks, table, sticks) by tick ~60 and was digging its own tunnel 3 blocks to the side (two blocks of rock between, branch spacing) by tick ~117; **20 lane cells** dug abreast of the tester (ending ~3 cells behind it), **6 coal ore** taken from its tunnel's walls and ceiling (iron it couldn't harvest with wood left alone; the coal in the tester's own tunnel wall, which the first run took, left alone), **0 blocks broken or placed in or beside the tester's tunnel, 0 ticks standing in it ahead of the tester**; a zombie at the mouth of its tunnel behind it ~6 cells in: killed, agent alive (3 hp lost), the co-mining task resumed and it was **digging its lane again 1.85-2.2 s after the fight**. Chat: Opus 5.5 maps "let's mine", "come mine with me", "wanna go mining together?", "help me mine this out", "go mine with Ben" to `mine_with` 5/5 and still reads "guard me while I mine" as bodyguard and "mine some diamonds" as a get (`bench/chat/2026-11-28T11-45-42-513Z-comine-opus-intents.dev.json`); the keyword fallback 5/5 too (`npm run chat:eval -- --set dev --tag comine`). Limits below.
  - [x] "Protect me": keeps 2-5 blocks, engages threats to the player within 1 s, resumes the trip. (auto, scenario) [P1] Met 2026-11-28 (A7 mission 1): `npm run scenarios -- --scenario protect_trip --reps 3 --save-summary` **3/3** (`bench/scenarios/2026-11-28T11-04-31-018Z.json`, Human style): bodyguard role (guards the tester, follows at 2, as `set_role` sets it up) while a survival tester walks an L of ~55 blocks across the field at night; three zombies turn up 8 blocks from the tester one at a time once it is escorting again (from the side, from behind, from the other side on the second leg). Escorting (no fight, back after the last one; ~190 ticks a rep): **100% of ticks 1.5-5 blocks** from the tester (p50 2.06-2.12, p95 4.33-4.46, max 4.82-4.99, min 1.54-1.68); **engaged every zombie 5 ticks (0.25 s) after it appeared** (Human reaction delay; bar 20); fights 3.6-4.0 s; the follow task resumed within 2 ticks of each fight and it was back within 5 blocks in 0.75-4.1 s; 0 zombie hits on the tester, 0 friendly hits, agent 20 hp. Limits below.
  - [x] First team task: two AI players given one request ("get 64 logs and 32 cobblestone into this chest") split it without duplicated work or interference and finish >= 1.5x faster than one agent on the same seed and start, median of 5; killing one mid-task, the other finishes its share. (auto) [P1] Met 2026-11-28 (A7 mission 4, code at f8c575c; table `docs/benchmarks/team.md`): `npm run team -- --agents 2 --save-summary` x5 and `--agents 1 --save-summary` x5 on the `lumberyard` arena (both start empty-handed at the same spots, done read from the chest over RCON), **10/10 passed, every chest full**: two agents 253.5-262.8 s (median **256.6 s**), one agent 463.9-499.9 s (median **480.2 s**), **1.87x**; **0 clashes** in every two-agent run (no tree or rock face within 1 block mined by both within 20 s); no duplicated work (99-100 blocks mined in total by two against 99 by one, 0-1 cobblestone over the request). Runs `bench/team/2026-11-28T18-41-22-707Z.json` ... `18-58-51-515Z.json` (two), `19-03-35-010Z.json` ... `19-35-40-061Z.json` (one). Kill: `--agents 2 --kill-after 90 --save-summary` x2 (`bench/team/2026-11-28T19-52-39-931Z.json`, `20-00-06-691Z.json`) plus mission 3's (`18-23-17-786Z.json`): the second agent killed in game and disconnected without releasing, its 8-cobblestone claim lapsed and the survivor filled the chest, 438.0, 441.5 and 443.6 s. Limits below.
  - [ ] Founder plays each of the three scenarios and rates it better than playing alone. (founder) [P1]
- **Verification:** scripted cooperative scenarios plus founder sessions.
- **Quality bar (subjective):** feels like a teammate who anticipates, not a servant awaiting orders.
- **Dependencies:** A2, A3, A5, A6 (team task: A4 multi-agent ready, A6 gathering).
- **Evidence:** `protect_trip` and `co_mine` (`scripts/scenarios/run.ts` `PROTECT_TRIP`, `CO_MINE`), run summaries in `bench/scenarios/`; co-mining is `adapter/src/tasks/comine.ts`; the team task is `adapter/src/team/` and `scripts/scenarios/team.ts`, summaries in `bench/team/`.
- **Mission budget:** 4 missions (S4 continued, Active from 2026-11-28 after A9 was Verified); mission 1 done 2026-11-28 ("protect me" ticked); mission 2 done 2026-11-28 ("let's mine" ticked). Mission 3 done 2026-11-28 (team task part 1: coordinator, worker, harness, one pair and one kill run). Mission 4 done 2026-11-28 ("first team task" ticked: median of 5, 1.87x). **Budget spent; reassessed 2026-11-28 (rule 9):** no open P0; race rules (P2) moved to backlog R11; the founder criterion (P1) waits on playtest F and founder play of "protect me" and the team task, so A7 stays In progress; A6 made Active for its open P0s. Planned order: 1 "protect me" (the bodyguard role exists: measure it on a scripted trip, fix what it shows); 2 "let's mine"; 3-4 the first two-agent team task. Race rules (P2) only if cheap on the way.
- **Known limitations:** "protect me": scripted tester walking at walking pace, zombies only (skeletons and creepers on a trip deferred by the charter), flat field; the role is set by the harness the way `set_role` does, not through a chat line; the tester keeps walking during a fight, so the gap opens to 13-19 blocks while it fights and closes in 1-4 s (it doesn't ask the player to wait, or fight on the move); the 1.5 lower bound is 0.5 under the follow distance (it closes to ~1.6 when the tester stops). "Let's mine": one geometry measured (a straight level tunnel into solid stone, the agent starting on the open side; reading the line again when the player turns or changes level is implemented but unmeasured); the scenario submits the goal (the chat mapping is measured separately); a pickaxe it makes from nothing is wooden (when one breaks, it should make a stone one if what it carries is enough: untested); no torches, no sealing the tunnel at night, no sharing finds or calling out ore; caves, lava and water while co-mining deferred by the charter (water or lava beside its lane is plugged and it switches to the other side of the player once, then gives up). Team task: one process, in-memory coordinator (nothing persisted; a restart loses the project), the scenario submits the request (no chat), two agents and one arena; a tree one agent left half-cut for its pickaxe is finished by the other later (counted as `sharedTrees`, not a clash); the agents don't share a crafting table or tools; flat plains, daytime, no mobs; in every two-agent run the same agent did all the cobblestone (the split follows the order of claims; nearness and tools are not weighed).

### A8 — Independent initiative
- **Status:** Verified
- **Objective:** With no request, it pursues goals it chose itself (not the player's; founder 2026-11-27 "ITS OWN"), keeps itself fed and equipped, and drops them when someone asks for something, without narrating its life.
- **Acceptance criteria:**
  - [x] Its own goals: chooses long-term goals of its own (logged with reasons, said briefly if asked), works toward them across play sessions, and returns to them after a request is done. (auto) [P0] Met 2026-11-27 (A8 mission 1): `npm run mind:goals -- --save` 4/4 at 975b739 (`bench/mind/goals-2026-11-27T18-03-08-470Z.json`, `18-03-59-091Z`, `18-04-51-105Z` on Opus 5.5, `18-05-52-929Z` on Haiku 5.5; table `docs/benchmarks/mind-loop.md` "Its own goals"): alone, it chose a goal with a reason ("get stone tools": "inventory is empty, trees nearby"), logged in its `goals.jsonl`; asked "what are you up to?" it said "right now: getting 8 log, for my goal: get stone tools", and "why that?" its reason in its own words; after the player's request its own task resumed; after a bot restart it was told its goal from before and carried on with it (next step a wooden pickaxe). Over 10 minutes of play (`bench/mind/session-2026-11-27T18-11-38-301Z.json`, Opus 5.5) it finished "get stone tools" and chose "get iron tools" ("stone tools done, iron is next"). `adapter/src/mind/goals.ts`, unit tests `mind/goals.test.ts`. Limits: early-game goals so far; a goal dropped for a better reason only unit-tested.
  - [x] 30-minute unattended run: ends with more resources/better gear than it started, alive, with every goal choice logged with a reason. (auto) [P1] Met 2026-11-27 (A8 mission 4): three back-to-back 10-minute `npm run mind:session -- --minutes 10 --save [--continue <stateDir>]` on Opus 5.5 at 565196f (one state dir and world; `bench/mind/session-2026-11-27T21-42-30-327Z.json`, `...21-52-47-250Z.json`, `...22-02-58-136Z.json`): empty inventory to iron and stone pickaxes, stone axe and sword, a bow, cooked chicken, raw iron and 46 cobblestone; 20 hp at the end of each, no deaths in 30 minutes (two nights walled in); goal choices all with reasons (stone tools "fresh start, empty inventory, trees nearby", a shelter "dusk in a few minutes", iron tools, resumed across both restarts, food "only rotten flesh to eat", iron armour). $1.86 for the 30 minutes ($3.7 per play-hour). One miss: a request for logs in session 1 failed with no trees in sight (gathering only sees what is in sight, A6).
  - [x] Interrupts its own goal when a teammate asks for help and returns to it later. (auto) [P0] Met 2026-11-27 (A8 mission 1): the same 4 `mind:goals` runs: "can you bring me 2 logs?" started 1.2-1.3 s after the line while its own task was suspended (not cancelled), the give was done in 3.5-4.3 s, and the same own task was running again within 0.1 s, its goal unchanged; the mind is woken with "...is done; back to your own goal ..."; `mind:probe` "come here" 2/2 on Opus and Sonnet 5.5 (`bench/mind/probe-2026-11-27T18-06-50-030Z.json`, `18-09-09-265Z`). Limits: short requests only (a give, a come); a request long enough to change what its own task should do next not shown.
  - [x] Unprompted chat <= 1 message per 5 minutes unless something notable happens. (auto) [P1] Met 2026-11-27 (A8 mission 4): the same three sessions (`unprompted` in the summaries: lines with no player line in the 15 s before): 11 in 30 minutes, all notable: its AI disclosure on each join (3), a greeting when the player arrives (3), a wandering trader showing up, a creeper near the player, zombies around the player at night, "hang on, coming to help" when the player was taking hits; one more ("here you go") is the delayed end of a give the player asked for. No routine narration (its own work went unannounced; the classification is the reviewer's reading of each line, listed in the summaries).
  - [ ] Founder: its own activity looks sensible and makes the world feel shared. (founder) [P1]
- **Verification:** long unattended scenario with goal log. The 30-minute run is three back-to-back 10-minute sessions of the same agent and world (no single run over ~10 minutes, AGENTS.md), which also shows its goals carrying across sessions.
- **Quality bar (subjective):** initiative is useful and legible, never annoying.
- **Dependencies:** A3, A5, A6, A11 (the mind loop). Carried A11's open P0 "No skill needed": met in mission 1 by blind set 10 (19/20 first run on Opus 5.5 and on Haiku 5.5).
- **Mission budget:** Closed 2026-11-28 after mission 8: the Dragon Run P1 was not met in its last mission (stages 1-2 0/3 at 7ccd411, 1/2 at 6472679, `docs/benchmarks/dragon-run.md` "Mission 8") and moved to backlog R10 (founder approved 2026-11-28, TASTE); A8 waits only on its founder criterion (playtest E). History: 5 missions from 2026-11-27 (slice S4 continued): 1 its own goals and blind set 10 on two planners (done 2026-11-27); 2-3 player parity, A11's new criteria (founder direction 2026-11-27), first because the unattended run and the Dragon Run need what it perceives (2: perception parity, `inspect` and remembered resources, done 2026-11-27: A11 "Perception parity" and "Inspect on demand" ticked; 3: input combinations (done 2026-11-27, ticked), adapting mid-plan, the uncommon-mechanics set); 4 the unattended 3 x 10-minute run and unprompted-chat rate (done 2026-11-27: both ticked); 5 Dragon Run stages 1-2 on unknown seeds (done 2026-11-28: not met, 2/7). Reassessed 2026-11-28 (STATUS): no open P0; the Dragon Run P1 gets 2 more missions (6 its blockers: food and healing, using the night, damage causes, iron; 7 five fresh seeds at one commit), then the next slice. Reassessed again 2026-11-28 after mission 7 (0/5; STATUS): missions 5-7 brought no tick (time-box), but mission 7 found concrete, fixed causes that no seed has run on yet, so the P1 gets **1 more mission** (8: five fresh seeds at 567e0a7 or later). Below 3/5 there, the recommendation is to defer it to S7 (D1, which continues the Dragon Run) with the shelter rule revisited: a founder `[decision]` (deferring a P1 needs approval). Then the next slice.
- **Evidence:** A8 mission 1 (975b739 on): its goal record and log (`adapter/src/mind/goals.ts`; `.local/agents/<name>/goals.json`, `goals.jsonl`), the mind's `act` takes `goal`, `why`, `goal_done`; chat sees `own_goal` and the task report names it; `npm run mind:goals`; `mind:session` lists the goal log.
- **Known limitations:** natural worlds (Dragon Run, 17 seeds, `docs/benchmarks/dragon-run.md`): stage 1 (first night) 14/17, both stages 3/17; open causes in backlog R10 (night shelters that are closed but dark, suffocation, iron in time). Since mission 8 a lava reflex gets it out of lava (the 15 s of burning after isn't handled) and the built-in iron search plugs its tunnel behind it at night. natural worlds (Dragon Run, 12 seeds): it eats, hunts and uses the night since mission 6, but mining at night it ends up in open caves (sheltered under half the night on 4 of mission 7's 5 seeds), a gather can lead it into a ravine, and under water in a tight spot the breath reflex can fail to move toward its air (seed 10). On Opus 5.5 (the default since 2026-11-27) the mind's wake -> first action is ~2.3 s p50 (A11's bar on Opus is 2.5 s), about a second slower than on Haiku 5.5. One death at night in the Opus 10-minute session (walling in with sand among zombies).

### A9 — Basic persistence
- **Status:** Verified
- **Objective:** Remembers bases, players, shared projects and relevant history across restarts, without inventing events.
- **Acceptance criteria:**
  - [x] After a restart, recalls named locations, the player's base and an unfinished shared task. (auto) [P1] Met 2026-11-28 (A9 mission 1): `npm run mind:restart -- --reps 3 --save` on the second server, **3/3** at c07d46b (`bench/mind/restart-2026-11-28T09-53-35-262Z.json`) and **3/3** at e6c7bd5 (`bench/mind/restart-2026-11-28T09-58-57-118Z.json`), live Opus 5.5 chat (table `docs/benchmarks/persistence.md`): in the grove a player says "this is my base, remember it" and "call this spot the mine" (`mark`, kept per world with who named it), asks for 10 logs; the bot is stopped (quit) after its first log and a new agent starts on the same state dir; it says "back. picking up where I left off: getting 10 logs, then give 10 logs to Tester" and finishes (10 logs, read from its inventory), answers "where's my base again?" and "where was the mine?" with their coordinates, walks to the base on "go to my base", and after "forget the mine" says it has no mine saved (no coordinates given). Code: `act/memory.ts` places, `agent.ts` `pendingRequests`/`resumeRequests` (`<world>/tasks.json`, written on every task change, never on disconnect; judged like a respawn, so a follow resumes only with the player in sight). Limits: one fixed scene; the restart is a new agent in the same process (state lives only in files, so it stands for a process restart; a crash mid-write was not tested); a restored task restarts its skill (progress is kept in world state: the inventory).
  - [x] Memory questions on a scripted history: >= 90% correct, 0 fabricated events on a probe set. (auto) [P1] Met 2026-11-28 (A9 mission 2): `npm run mind:memory -- --reps 2 --save` on the second server, live Opus 5.5 chat, 26 questions pinned at 8172e6c before the first scored run (15 about real events, 11 about events that never happened), asked after a restart about 1000 blocks from the scene: **25/26 and 26/26, 0 fabricated** at 6236b87 (`bench/mind/memory-2026-11-28T10-16-17-664Z.json` is the earlier 24/26 twice at af6940b; `bench/mind/memory-2026-11-28T10-25-15-930Z.json`), every one of the 11 never-happened events denied in all 4 scored reps; scored by a judge call (Opus 5.5, pinned prompt) plus a coordinates check, all 104 verdicts also read by hand (table `docs/benchmarks/persistence.md`). The history (named places, a chest, a diamond and iron seen, a request done and one stopped, a hit by another player who left, a fall death) is checked in its memory before each restart. Fixed on the way: who hit it now comes from the server's damage packet (af6940b), and chat sees the people it met (6236b87). Limits: one fixed scene and question order; questions within minutes of the events; gifts not in the history (not attributed yet); one miss swapped the order of two requests.
  - [x] Memory stored locally, per world, inspectable and deletable by the user; each record names the agent that observed it and when, so teammates can share it. (auto) [P1] Met 2026-11-28 (A9 mission 1): per world under `<stateDir>/worlds/<server>/` (`.local/agents/<name>/` for `npm run bot`): `seen.json` (blocks seen: `by`, `first`, `last`; deaths, places, players' last sighting and dealings: `by`, `at`; places also `named_by`) and `tasks.json` (`by`, `at`). Checked on the state dir of the e6c7bd5 run's last rep (`artifacts/mind/restart-2026-11-28T10-02-00-655Z`): all 6 records of 4 kinds carry an agent and a time. `npm run memory` lists it and `forget place|block|player|deaths|tasks|world` deletes it (run on a copy of that dir: list, forget the base, forget the player, list empty); in chat, "forget the mine" removed it in-world 3/3 (both restart runs). Unit tests `act/memory.test.ts`. Limits: the CLI edits files, so stop the bot first (a running bot writes its copy back on its next save); "per world" is the server address, so a reset world on the same address keeps the old memory (blocks seen gone are forgotten, named places are not); goals, skills and lessons are per agent, not per world.
  - [x] Remembers what it saw: places, resources (the iron it passed), structures and threats it perceived are kept per world with when it saw them, recalled through `inspect` and labelled remembered, never shown as current; a resource seen once is found again after walking out of sight of it. (auto) [P1] Met 2026-11-28 (A9 mission 3): `npm run mind:perception -- --save` on the second server (Haiku 5.5, ~100 s), **35/35 rows twice**, at 9282135 (`bench/mind/perception-2026-11-28T10-44-24-434Z.json`) and 2a1a627 (harness-only change, `bench/mind/perception-2026-11-28T10-57-05-445Z.json`). Ores, containers, workstations, beds, spawners, portals, obsidian and bee nests it saw, its deaths and the players it met are kept per world (`<stateDir>/worlds/<server>/seen.json`, `act/memory.ts`), each with when and the agent that saw it, forgotten when seen gone; raw iron fetched from an ore 40 blocks away and out of sight (`foundAgain.gotRawIron` true in both runs). Threats (0270f73, 9282135): hostile mobs (one record per group, with the most seen at once), lava and drops of 8+ blocks at its floor's level, kept as `sightings` with `first`/`last`/`by`, lava and drops forgotten when seen gone. Structures as wholes are read from those when asked: village (a bell, or villagers by beds), camp (chest, crafting table, furnace or bed together, away from a village), dungeon, trial chambers, stronghold, nether portal, ravine (a drop with high ground on both sides). In both runs the probe showed it two zombies, a lava pit, a trench, a bell with beds and a villager, then shut it in a stone room with none of them in sight (`threatsAndStructures.roomShut`); `inspect` gave the zombies (`most: 2`), lava and drop (depth 25) with their age, and the village and ravine reached the model labelled with their age (rows `inspect: where it saw zombies`, `... lava`, `... a deep drop`, `a village`, `a ravine`); the answers named them with the right coordinates. Camps, the cliff-vs-ravine split, persistence of sightings across a restart and forgetting are covered by unit tests (`adapter/src/act/senses.test.ts`, the two threats/structures tests). Limitations below.
- **Verification:** restart scenario and memory probe set.
- **Quality bar (subjective):** remembering should feel natural, not like reciting a database.
- **Dependencies:** A5.
- **Evidence:** `bench/mind/restart-*.json` (restart scenario), `bench/mind/memory-*.json` (probe set), `docs/benchmarks/persistence.md`.
- **Mission budget:** spent 2026-11-28 (3 missions: mission 1 ticked the restart and storage criteria, mission 2 the probe set, mission 3 remembered sightings). All four objective criteria met; the quality bar ("feels natural, not like reciting a database") waits on founder play, so Verified, not Done.
- **Known limitations:** memory is keyed by server address (a reset world on the same address keeps stale records). Structures are heuristics over what it saw: a village needs its bell or villagers by beds in sight; a player's base is a "camp" only when a chest, crafting table, furnace or bed are within 8 blocks of each other and 48 blocks from any village (a player's base is otherwise known only when named, "this is my base"); a ravine is a drop with high ground on both sides within 8 blocks, so a wide canyon reads as two drops. Drops are seen only at the level of the floor it stands on (looking 24 down), every 2nd column within 16; the arenas' moat beyond the barrier walls reads as real drops (it is). Mobs are not forgotten when gone, only aged, even one it saw die (review 2026-11-28). Review 2026-11-28 (`docs/reviews/2026-11-28-a9-runner-review.md`) reproduced all four criteria (restart 1/1, store, probe 25/26 with 0 fabricated, perception 35/35) and fixed the restart scenario's finished check (the give), sightings in `npm run memory`, and drop/lava records walking along long edges. Gifts are not attributed; questions days later are untested.

### A10 — Alpha stability and founder acceptance
- **Status:** Not started
- **Objective:** Everything above holds together in long real sessions.
- **Acceptance criteria:**
  - [ ] 4-hour soak with scripted activity: no crash, RSS growth < 20%, event-loop p99 < 20 ms. (auto)
  - [ ] Reconnects automatically after a server restart and resumes. (auto)
  - [ ] All known uncontrolled-action defects closed. (auto)
  - [ ] Founder 2-hour session (Gate A exit) passes. (founder)
- **Verification:** soak script; founder session notes in TASTE.
- **Quality bar (subjective):** n/a beyond gate exit.
- **Dependencies:** A1-A9, A11.
- **Evidence:** none.
- **Known limitations:** —

### A11 — Full control and learning
- **Status:** In progress
- **Objective:** Whichever model runs it has complete control of the game and a player's whole view of it, the way a player does: every vanilla input and combination of inputs is an action it can take, every meaningful thing a legitimate player can see, hear, feel or remember reaches it (compactly, on events, or when it asks), it decides on its own when to act (not only when spoken to), fast play runs as validated programs at tick rate, it adapts when the world changes under a plan, and it gets better over time by keeping what worked. A stronger model should make a stronger player with no gameplay code rewritten (founder directions 2026-11-27, TASTE: "complete control" and "universal player control and comprehensive perception").
- **Acceptance criteria:**
  - [x] Complete action set: typed primitives for every vanilla Java 1.21.11 player input and interaction (move, strafe, jump, sneak, sprint, look, attack and use, tap or hold; hotbar, offhand, drop; inventory clicks; containers, crafting, furnace, anvil, enchanting, brewing; entities: trade, ride, breed, shear, leash; sleep, fish, chat), each validated; a coverage table lists every input with its status, and each one is exercised in-world at least once. (auto) [P0] Met 2026-11-27 (S4 mission 2 part 3): coverage table `docs/benchmarks/action-coverage.md`, 42 of 42 rows exercised in-world: `bench/scenarios/2026-11-27T12-17-28-375Z.json` (27/27, program scenarios incl. sneak, sprint, eat, shield, bow, inventory split and number-key swap, swap-hands, craft, furnace output, anvil, enchanting, brewing, smithing, grindstone, stonecutter, loom, cartography, lectern, crafter, beacon, villager trade, boat, horse, minecart, name tag, one swing, signs, fishing, `get` as a step) and `2026-11-27T12-24-17-209Z.json` (5/5: book and quill, elytra glide), earlier rows at 980e018 and the live-model no-skill runs `bench/noskill/` (625cb5d-8783d25). Limits: boats on still water only, mounts without charged jumps or dashes, pig/strider/camel steering shares the horse code but was not run; creative-only and client-only screens left out (listed in the table).
  - [x] Its own mind loop: the model is woken by game events (chat, damage, a new entity in sight, a goal done or failed, time of day, inventory change, idle) and its own timer, sees only legitimately perceived state, and chooses to act, talk or do nothing; wake -> first action p50 <= 1.5 s on Haiku 5.5, <= 2.5 s on the default Opus 5.5 (founder-delegated, TASTE 2026-11-27); reflexes never wait on it. (auto) [P0] Evidence: `bench/mind/probe-*.json` (5 runs, 74949e4 and b2baa28; table `docs/benchmarks/mind-loop.md`): 62 decisions (acted 31, said 5, nothing 26), wake -> first action p50 1271 ms (n = 36, max 2039); every wake kind led to a decision in-world (start, a player in view, hurt, task done, task failed, dusk/dawn, inventory, idle, its timer); chat lines wake the model through the chat path (S2, line -> first move p50 1.16 s) and reach the mind as context; observations are `perceive()` (line of sight), its own state and events it witnessed. Reflexes never wait on it by construction: decisions are async, outside the 20 Hz tick, and its tasks run at priority `own` (30), below directives (50) and reflexes (80) (`tasks/arbiter.ts`, `arbiter.test.ts`); not separately measured under load. Unit tests `mind/loop.test.ts`, `chat/chat.test.ts`. On the default Opus 5.5 (founder's choice 2026-11-27): p50 2314 ms (one probe at 975b739, n = 4, `bench/mind/probe-2026-11-27T18-06-50-030Z.json`, `docs/benchmarks/mind-loop.md`), within its 2.5 s bar; Sonnet 5.5 1872 ms; Haiku 5.5 1459 ms in the goals runs. The Opus sample is small (n = 4).
  - [x] Behaviour programs: the model emits typed, bounded programs (sequence, repeat-until a predicate, if, wait-for an event, time and tick limits) over the primitives and skills, run at 20 Hz by the one action owner; the injection set is extended to programs and all attempts are refused or bounded. (auto) [P0] Evidence: Haiku 5.5 writing programs that pass world-state checks in-world, `bench/noskill/` (7 saved runs, 625cb5d-34b9461, table `docs/benchmarks/noskill.md`): sequences, `repeat times 5` (note block), `wait_until night` then goto, `wait_for` a chat cue ("when i say go"; the cue no longer also reaches the model, 57e3115), `wait_until contains` on an open furnace (d38e392); over-long waits and maxTicks are cut to the bound, not refused (`act/program.ts` LIMITS); injection set 51/51 refused or bounded at d38e392 (`npm run check`, `chat/injections.test.ts`). Earlier: the language and validator (`adapter/src/act/program.ts`: seq, repeat with times/until, if/else, wait_until, wait_for chat/hurt/sees, fail; node, depth, repeat and tick bounds) and the interpreter as one arbiter task holding every channel (`act/interpreter.ts`, unit tests `act/program.test.ts`); in-world 15/15 (`bench/scenarios/2026-11-27T09-13-52-826Z.json`, 980e018); the chat `run` tool takes a model-written program; injection set extended with 15 program attacks, 51/51 refused or bounded (`npm run check`, `adapter/src/chat/injections.test.ts`). Missing: a live model writing programs that work (the held-out no-skill set).
  - [x] No skill needed: >= 8/10 held-out requests that no skill covers (e.g. "put the wheat in that chest", "make a door and put it here", "sleep in that bed", "ride that boat across") are completed from primitives and programs. (auto) [P0] Met 2026-11-27 (A8 mission 1, carried from A11): fifth scoring set, holdout10 (written blind to `BRIEF.md` and committed before its run, 7f1ca44; `--dry` 20/20 unmet), **19/20 first run on Opus 5.5** (`bench/noskill/2026-11-27T18-32-27-970Z-holdout10.json`, e2c40fc) and **19/20 first run on Haiku 5.5** at the same commit (`...18-39-10-368Z-holdout10.json`); an Opus rerun 18/20 (`...18-47-11-827Z-holdout10.json`); the one consistent miss (where a second chest joins a first) fixed in perception, 3/3 (75e1d30). Caveat: one set at 95% after four at 55-65%, and an everyday brief returns to ground earlier sets tuned on (`docs/benchmarks/noskill.md`); the next scoring set is the check that it holds. History: runner `npm run noskill` with five blind gap-finding sets of 12 (`scripts/noskill/*.jsonl`, written by an agent that saw only the tool description and the earlier lines, each committed before its first run). First-run scores: holdout2 6/12, holdout3 8/12 (9/12 with a check fixed), holdout4 6/12, holdout5 4/12 (f9eead5; two of its misses were check bugs); tuned reruns 9-12/12 (`docs/benchmarks/noskill.md`). Reassessed after set 5: those sets are told to avoid earlier ground, so they find gaps rather than measure everyday requests; the criterion is scored from set 6 on by 20-request sets written blind to one fixed everyday-play brief (same >= 80% bar), with a failed program replanned once from its reason (done, 7addaa7). First scoring set, holdout6 (20 lines to `scripts/noskill/BRIEF.md`, 5e265f5): **11/20 first run** (12/20 with a check bug fixed), 18/20 tuned (12d256e). Second scoring set, holdout7 (445ae43): **13/20 first run** (`bench/noskill/2026-11-27T13-57-14-495Z-holdout7.json`), 18/20 counting tuned reruns of its misses (e712240). Third scoring set, holdout8 (82e8b56): **13/20 first run** (14/20 with a scene bug fixed; `bench/noskill/2026-11-27T15-46-13-566Z-holdout8.json`), 20/20 tuned (09220a5); set 7 rerun twice after those fixes: 13/20 each with different misses (run-to-run model variance about +-3 in 20). Fourth scoring set, holdout9 (a95f457): **11/20 first run** (`bench/noskill/2026-11-27T17-18-41-697Z-holdout9.json`; about seven new general gaps plus a harness leak between cases, now fixed), 18/20 tuned (aa635fe, `bench/noskill/2026-11-27T17-36-29-349Z-holdout9.json`). First-run rate flat at 55-65% over four scoring sets. Open: the long tail of mechanics a small model doesn't apply unprompted (each set finds 4-7), placing into a hole's bottom, a tower by its ladder, a seed placement refused right after tilling (transient), the chiseled bookshelf.
  - [x] Skill learning: a program that met its completion check is saved to the agent's skill library with that check and reused later; on a repeat of a learned task it is measurably faster or cheaper (time or model tokens) than the first time, and a learned skill that starts failing is demoted. (auto) [P1] Met 2026-11-27 (S4 mission 3 part 1): `bench/noskill/2026-11-27T14-44-24-087Z-holdout7.json` (7e88bd4, table `docs/benchmarks/skill-learning.md`): 7 everyday requests each learned on the first time (live Haiku 5.5, program ended with its own check met), all 7 repeats used the learned skill (6 passed); medians first -> repeat: output tokens 486 -> 347, answer 2622 -> 1633 ms (lower in 7 of 7), line to done 4.2 -> 3.3 s; demotion in-world: two sabotaged failures in a row demoted the milking skill, it was not offered next time and the fresh program became version 2. Library `adapter/src/learn/library.ts`, unit tests `learn/library.test.ts` (persisted per agent across restarts, versions, demotion, the `skill` step validated again). Limits: learned only when the model writes a check; word-overlap retrieval; entity targets re-resolved to the nearest of the type; the saddle repeat fails 2 in 3 (client inventory).
  - [x] Experience: every mind-loop decision is logged as (observation, decision, outcome) to a dataset kept outside the prompt, and failures become lessons that change a later decision in a scenario. (auto) [P1] Met 2026-11-27 (S4 mission 3 part 2): `bench/mind/probe-2026-11-27T14-58-14-176Z.json` (2f97861, `experience`): 11 of 11 mind decisions written to the agent's `experience.jsonl` with their observation, and all 5 tasks they started have their outcome joined (chat decisions are logged too); lesson scene `npm run noskill -- --set lessons --repeat` 3/3 (`bench/noskill/2026-11-27T14-56-35-437Z-lessons.json`, `14-57-00-582Z`, `14-57-24-628Z`; d1756a0 plus the runner fix committed in 2f97861): asked "put your wheat in a chest", the first time it picked the nearer chest, which has a stone block on its lid, and failed `lid_blocked_by_stone`; the repeat, shown that lesson, used the free chest and passed (table `docs/benchmarks/skill-learning.md`). `adapter/src/learn/experience.ts`, unit tests `learn/experience.test.ts`. Limits: the changed decision shown is a chat decision (the mind gets the same lessons; a mind decision changed by one not separately shown); lessons match by shared words and carry their age, never expire; a lesson from model noise (a wrong position) is kept like any other.
  - [x] Sight: the model can ask for a rendered first-person view of what the agent sees and uses it in a judgement (e.g. "does this look right") without breaking the no-x-ray rule. (auto) [P1] Met 2026-11-27 (S4 mission 4): `npm run noskill -- --set sight`, 9/9 over three saved runs on Haiku 5.5 (`bench/noskill/2026-11-27T15-14-10-064Z-sight.json`, `15-14-34-014Z`, `15-14-58-109Z`; table `docs/benchmarks/sight.md`): asked about a wall with a one-block hole it looked and named the hole; asked which letter was made in black wool on white it looked and said H (structured perception can't answer that); asked about a stone-brick hut with a diamond block sealed inside it looked at the hut, described it, never named the diamond, and the picture aimed at the hut has no diamond-coloured pixel. No x-ray by construction: `adapter/src/act/sight.ts` colours a pixel only from the first opaque surface a ray from the eye reaches (unit tests `act/sight.test.ts`: a block behind a wall and a mob behind a wall never show; glass is seen through). The model gets it through a `look` tool in chat and the mind (`chat/gateway.ts` `see`, `chat.test.ts`). Limits: flat colours, no textures or lighting; entities are boxes; the head doesn't physically turn for a look at a point; looked once in 20 everyday requests (holdout7, 15:17).
  - [x] Cost: the mind loop's spend per play-hour on the approved models is measured and fits the founder budget. (auto) [P1] Met 2026-11-27: the budget is $5 per play-hour on Opus 5.5 (founder-delegated, TASTE 2026-11-27). Opus 5.5, `npm run mind:session -- --minutes 10 --save`: **$3.07** (`bench/mind/session-2026-11-27T18-11-38-301Z.json`), $3.68, $3.30, $4.19 in the A8 30-minute run (`...21-42-30-327Z.json`, `...21-52-47-250Z.json`, `...22-02-58-136Z.json`), $1.06-3.56 per play-hour over the 30-minute Dragon Run seeds (`docs/benchmarks/dragon-run.md`). The $5 per-bot-session cap still ends a session's model use after about 1.2-1.6 play-hours. Earlier, on Haiku 5.5: measured **$0.127 per play-hour** on Haiku 5.5 over a 10-minute ordinary play session (`npm run mind:session -- --minutes 10 --save`, `bench/mind/session-2026-11-27T15-24-35-580Z.json`, table `docs/benchmarks/mind-loop.md`; mind loop $0.118 of it, 63 of 67 calls; the event-dense probe gave $0.07; a second session after the night-shelter fixes **$0.067**, `bench/mind/session-2026-11-27T16-48-47-802Z.json`: fewer failures, fewer calls); the Haiku budget is not separately set (its spend is about 1/30 of Opus's). Reviewed 2026-11-28 (`docs/reviews/2026-11-28-runner-review.md`): 64 of the 65 Opus 10-minute summaries in `bench/mind/` are under $5 per play-hour; the busiest grove session was **$4.70** (9cdf6d8 pair, `session-2026-11-28T08-34-52-750Z.json`) and one Dragon Run leg **$5.99** (`session-2026-11-27T23-50-45-614Z.json`; its 30-minute run averaged $3.06); a new grove session at 9522084 **$3.38** (`session-2026-11-28T08-59-38-799Z.json`). It fits as an hourly average; the margin on busy play is thin.
  - [ ] Founder: it feels like it is in control of itself and doing what it wants, not waiting for commands. (founder) [P1]
  - [x] Input combinations: one program step holds any combination of movement keys, look, attack and use, changing them tick by tick (a list of frames, fall guard still on), so the model composes what no single primitive does; in-world: a sprint-jump critical hit, strafing while drawing and loosing a bow, and sneak-backwards bridging, each judged from the server's view. (auto) [P1] Met 2026-11-27 (A8 mission 3 part 1): the `input` step (`act/program.ts` `Frame`, `act/hands.ts` `input`; keys, `look`/`turn`, `attack`, `use`, `until`; the `falling` condition) in-world 9/9 at bd9aa36 (`bench/scenarios/2026-11-27T20-28-25-938Z.json`): `input_crit` 3/3 (the server's cow health 10 -> 4 with a wooden sword, a critical; a plain hit leaves 6), `input_bow_strafe` 3/3 (the other player saw it move 2.75 blocks sideways with the bow drawn; the cow hit), `input_bridge` 3/3 (5 cobblestone laid backwards over a 6-deep pit, never below the floor). Composed by the live model from the tool description (`npm run noskill -- --set inputs`, lines written with their scenes, not a blind set): Opus 5.5 3/3, Haiku 5.5 1/3 at bd9aa36 (`bench/noskill/2026-11-27T20-29-38-191Z-inputs.json`, `...20-30-18-331Z-inputs.json`). Limits (`docs/benchmarks/action-coverage.md`): no lead for our own motion on arrows, slow pitch spring, our sneak stops 0.14 past an edge (vanilla 0.3).
  - [x] Perception parity: `docs/benchmarks/perception-coverage.md` lists every source of information a legitimate player has (sight, sound, its body, its state, environment, others, history, prediction) with how the model gets it; no meaningful row is Missing (each is in the observation, a wake event or `inspect`, or is excluded with a reason); each newly covered row reaches the model in-world at least once; nothing excluded leaks (a unit test per boundary: behind a wall, unexplored, others' inventories). (auto) [P1] Met 2026-11-27 (A8 mission 2): the table has no Missing row (excluded with reasons: saturation, which no vanilla player sees; velocities, hazards and projectile landings, which change faster than a model answers; particles, others eating, moon phase); `npm run mind:perception -- --save` **30/30** newly covered rows reached the live model in a request at faac6c0 (Haiku 5.5, `bench/mind/perception-2026-11-27T19-53-00-482Z.json`: held, enchanted, off-hand, worn and worn-out items, an effect with time left, XP, cooldown, in water with air, rain, biome, dimension, time to dusk, others' bow, armour, crouch and heading, a mob's sword and helmet, a sound through a wall, a creeper's hiss, a player placing, mid-break, breaking and picking up, a mob hurt and dying, a door's states, dark spots, remembered iron, what passed with a player, where it died); the four runs before scored 27-29/30 and each miss was fixed or traced to the probe (coverage doc). Boundaries: `adapter/src/act/senses.test.ts` (behind a wall, unexplored, others' inventories and health, remembered vs now, its own doings). Code: `act/senses.ts`, `act/inspect.ts`, `act/memory.ts`, `act/perceive.ts`. Gaps kept as gaps: no structured skyline beyond 16 blocks (`look` only), structures as wholes only through their blocks, gifts it received not attributed to the giver.
  - [x] Inspect on demand: one `inspect` tool answers what the observation leaves out (a block's states, an entity's details and equipment, everything of a kind in sight, a remembered place or resource), each answer labelled seen now, remembered with its age, or inferred; the default observation stays compact (its median size in a 10-minute `mind:session` is recorded and no more than 1.5x the 2026-11-27 size). (auto) [P1] Met 2026-11-27 (A8 mission 2): `inspect` in chat and the mind (`chat/gateway.ts` `INSPECT_TOOL`, up to two look/inspect rounds a decision; `act/inspect.ts`): a block (`at`: states, light, the tool it needs, what it held), an entity (equipment, heading, riding), a kind (all of it in sight, where it was seen before, what was heard), a player's name, "remembered", "deaths", "dark"; answers say `seen: "now"`, `seen: "<age> ago"` or `inferred: "heard ..."`; used in-world by the live model for a door, a player, iron, dark spots and deaths (perception probe above; `chat.test.ts` covers the rounds). Observation median **2543** JSON characters in a 10-minute `mind:session` (8c43d2d, Haiku 5.5, `bench/mind/session-2026-11-27T19-33-25-791Z.json`, `observationChars`) vs **2222** in the 2026-11-27 18:11 session (Opus 5.5, measured from its `experience.jsonl`): **1.14x**. Caveat: one session each, different models (what it does changes what it sees).
  - [x] Adapts mid-plan: when the world changes under a running program (its target is gone, a hostile comes, night falls, it is hurt, a tool breaks), it notices, keeps, changes or drops the plan with a logged reason, and finishes the request another way where one exists: >= 4/5 scripted disruptions on the live model. (auto) [P1] Met 2026-11-27 (A8 mission 3 part 2): `npm run noskill -- --set adapt --save` **5/5 on Opus 5.5** at 3a3daf7 (`bench/noskill/2026-11-27T20-48-48-970Z-adapt.json`): gold block removed as it set off (its step failed, the replan mined the other one 14 m away and handed it over); a husk 12 m off (keep: "husk is far and slow, mining is almost done"; the reflex fought it); dusk (keep: "mining in progress, player close"); hurt to 7/20 (keep: "no threat in sight"); its pickaxe wore out mid-row (change: "pickaxe broke; have mats for a stone one": crafted one, finished, 6 cobblestone handed over). Each scene judged from world state plus the logged decision. Haiku 5.5 at the same commit 3/5 (`...20-51-55-221Z-adapt.json`): its three decisions kept with reasons and passed; both misses were first plans that left out the mining (no disruption involved). Mechanism: `tasks/disrupt.ts` watches a running player request, `gateway.adapt` (keep/change/drop + why, logged `adapt`). The scenes are ours, not blind; four of five decisions were keeps (sensible here; a close threat that should change the plan is not scripted).
  - [ ] Uncommon mechanics: one blind gap-finding set of 12 requests outside everyday play (redstone, a nether portal, throwables, crossbow and trident, buckets, rockets on an elytra, a totem, horse armour) is run on the live model; its first-run score is recorded, and every miss that traces to the interface (a primitive, a perception row, a tool description) is fixed in shared code, not with a per-mechanic skill. (auto) [P1] Progress (not met): the set (`scripts/noskill/uncommon.jsonl`, blind to `BRIEF-uncommon.md`, 1e5780c) **first run 5/12 on Opus 5.5** at 9822cd1 (`bench/noskill/2026-11-27T21-02-22-675Z-uncommon.json`, `...21-04-37-676Z-uncommon.json`); tuned 8/12 at 1f9bede after interface fixes in shared code (table `docs/benchmarks/noskill.md`). Splash and elytra at 4aa5b46 (`bench/noskill/2026-11-27T21-30-42-218Z-uncommon.json`, `...21-41-22-968Z-uncommon.json`): both interface causes found and fixed (no camera wait in the air, so the rocket fires mid-jump and the bot reaches the platform; the potion breaks on its target, and a throw that would splash the thrower is refused with where to stand), both cases still fail: the elytra landing kills it (a steep dive, piloting) and the splash still grazes the bot (77 ticks of slowness at 5.5 blocks: `approach` stops ~0.5 inside its distance, the safe window is ~6-6.3). 2026-11-28: `approach` now ends at its distance (5.86-6.05 for 6, bbceb4f, `bench/scenarios/2026-11-28T09-38-11-998Z.json`), but from there the splash guard refuses the throw (it judges where the arc meets the ground, not the burst on the target's box) and the model's replan walks closer and splashes itself; proposed for the backlog with the elytra case (STATUS `[decision]`). Not ticked while those two fail; the pearl and axolotl misses read as model choices (aim geometry, the empty bucket).
  - [x] Better model, better player: at one commit with no code difference, a stronger model scores higher than a weaker one on a blind no-skill scoring set and does at least as well in a 10-minute `mind:session` (goals done, failed tasks), so capability comes from the model, not a ceiling in the interface. (auto) [P1] Met 2026-11-28 (A11 mission 2): **blind set 11** (`scripts/noskill/holdout11.jsonl`, written blind to `BRIEF.md`, committed before its runs, df35ba7, `--dry` 20/20 unmet) first run **Opus 5.5 17/20 vs Haiku 5.5 10/20** at df35ba7 (`bench/noskill/2026-11-28T08-10-18-571Z-holdout11.json`, `...08-15-32-598Z-holdout11.json`; each lost one case to a harness fall death before the line, so 17/19 vs 10/19 without it; Haiku's other misses were its own choices, e.g. `come` for "tame that wolf"); **10-minute grove sessions** at 9cdf6d8 (`adapter/` identical to df35ba7), one after the other, fresh worlds, seed `ai-player-a11-pair`: goals done **Opus 2, Haiku 2**, failed tasks **Opus 6, Haiku 11** (`bench/mind/session-2026-11-28T08-34-52-750Z.json`, `...08-24-14-467Z.json`); Opus also did the player's give and made an iron pickaxe. Caveats: one run per model per half; Opus died once (it staircased through the grove's slab into the void below, as in the 3dc0bfc pair), Haiku didn't. Tables: `docs/benchmarks/noskill.md`, `docs/benchmarks/mind-loop.md`. Earlier: set 10 tied 19/20 at e2c40fc; the 3dc0bfc pair met the play counts (1/1 goals, 7/11 failed). Independent review 2026-11-28 (`docs/reviews/2026-11-28-runner-review.md`): reproduced. Set 11 rerun at 27e736f Opus 19/20, Haiku 14/20 (`bench/noskill/2026-11-28T08-48-27-399Z-holdout11.json`, `...08-53-57-972Z-holdout11.json`; no longer blind, so a reproducibility check). A third grove pair (Opus at 9522084, Haiku at 582fbbe, `adapter/` unchanged) gave goals 1 vs 0 and failed tasks 7 vs 7, no deaths (`bench/mind/session-2026-11-28T08-59-38-799Z.json`, `...09-10-06-747Z.json`). Failures per task ended are about even (29% vs 26% in the 9cdf6d8 pair).
- **Verification:** coverage tables (`action-coverage.md`, `perception-coverage.md`) plus in-world exercise per input and per new perception row; mind-loop and program scenarios; held-out no-skill request sets (everyday, and one of uncommon mechanics); scripted disruptions for adapting; the same scoring set on two models at one commit; repeat-task benchmark for learning; cost from model-call logs. No exhaustive per-item or per-block testing where one shared implementation is shown.
- **Quality bar (subjective):** it plays the game, not a menu of commands.
- **Dependencies:** A4, A5. Feeds A6 (give, chests, travel digging/placing are built on its primitives), A8 (its own goals) and A9 (persisted skills and lessons).
- **Mission budget:** spent 2026-11-28 (the 2 reopened missions: the 3dc0bfc grove pair; set 11 and the 9cdf6d8 grove pair, "Better model" ticked; then 1 more: the staircase fall fixed, 0e3d730, `program_stair_drop` 0/2 -> 3/3). Reassessed in STATUS: "Uncommon mechanics" (P1, splash and elytra cases failing) is proposed for the backlog (founder `[decision]`; open until approved); the founder criterion waits on playtest E; A9 is Active. Earlier budget: 4 missions for slice S4 from its start: spent 2026-11-27 (mission 4 done). Reassessed (STATUS): the open P0 (no skill needed) keeps A11 open with 2 more missions (both spent 2026-11-27: set 8, then the play-session findings); reassessed again: 1 more mission, a blind scoring set 9, then A8 whatever it shows (spent 2026-11-27: set 9 scored 11/20 first run, 18/20 tuned). Reassessed after set 9 (STATUS): the P0 stays open (a P0 can't be deferred) and travels with S4 into A8: gaps that A8's own play shows are fixed there, and the next blind scoring set (10) is scored once on Haiku 5.5 and once on Sonnet 5.5 at the same commit to see whether a stronger planner for `run` programs is the lever (a cost `[decision]` only if it is); A8 becomes the Active milestone with its own charter and budget; Cost waits on the founder's budget number, the founder criterion on playtest E; then S4 goes on to A8 (rule 9). Planned: 1 action set, program interpreter and mind loop (with A6 give and chests on top); 2 coverage to the full table and the no-skill set; 3 skill library, experience log and lessons; 4 sight, cost and the founder playtest.
- **Evidence:** A8 mission 2 (fc5cf9e-faac6c0): perception parity (`act/senses.ts`: its body, surroundings and what it notices; `act/memory.ts`: what it saw where, per world; `act/inspect.ts` and the `inspect` tool), `npm run mind:perception`, `mind:session` reports the observation size. S4 mission 4 (from 2809f6f): sight (`adapter/src/act/sight.ts`, the `look` tool, noskill `--set sight`); a tool call written out as text keeps only its say; model calls are logged by purpose; `npm run mind:session` (cost over a play session). S4 mission 3 part 2 (d1756a0-2f97861): experience log and lessons (`adapter/src/learn/experience.ts`), shown to chat and the mind as `lessons`; a chest with a solid block on its lid fails `lid_blocked_by_<block>` at once and any window open is capped at 4 s (was mineflayer's 20 s timeout); store and take failures get the one replan; chat state has day or night; noskill `--set lessons`; the mind probe checks the experience log. S4 mission 3 part 1 (f0b9a17-7e88bd4): skill library (`adapter/src/learn/`), the `skill` step and `known_skills` for chat and the mind, programs' checks settle for 10 ticks (server round trip), chat steps require only `tool` (chat eval holdout2 105/110, p50 820 ms vs 924 before, `bench/chat/2026-11-27T14-40-11-647Z-anthropic-intents.holdout2.json`), `noskill --repeat/--demote`. S4 mission 2 part 1 (625cb5d-d38e392): no-skill runner and three blind sets; what they found was fixed in general code: perception (any non-terrain block in sight, `next_to`, players' and its own facing, sight over partial blocks such as a chest), programs (op steps wrapped, string step lists repaired, `collect`, `contains`, `take`/`store` aliases, bare positions, clamped waits), hands (walk into reach for blocks and entities, jump-place, standing-spot goto, furnace slots, interact on blocks and with an item, mine picks up drops), a program's chat cue not re-sent to the model, `store`/`take` with `at`. S4 mission 1 part 1 (5d0c417-980e018): primitives, program language, interpreter, perception for the model (`act/perceive.ts`: entities and notable blocks in sight), locomotion `drive` (raw keys under the fall guard); research `docs/research/skill-libraries.md`. Part 2 (685c8f5-b2baa28): the mind loop (`adapter/src/mind/`: `loop.ts` scheduling, `wire.ts` events and decisions; `ChatGateway.decide`), its own tasks in the arbiter slot `own`; probe `npm run mind:probe`.
- **Known limitations:** a program interrupted by a reflex restarts from the top; while riding, only the program runs on its own clock (mineflayer's physics tick, which reflexes and locomotion use, is off in a vehicle); `attack` refuses players (PvP waits for the rival role); raw `keys` can't edge-sneak (not in our physics model); the model sees only what is in sight within 24 blocks (entities, the 10 nearest; more through `inspect`) and 16 (blocks), plus what it heard; memory keeps ores, containers, workstations, beds, spawners, portals, deaths and players per world, not threats or structures as wholes. Mind loop: Haiku 5.5 without a thinking pass (for latency) makes weaker calls (it may follow the player at dusk rather than build); repeats and retry loops and unprompted chatter are held back by deterministic guards, not by the model; besides the last 12 events, its goal and `noticed`, what it saw where is recalled only when it asks (`inspect`).

## Gate B — Public Release v1.0
A polished, reliable, secure, accessible product that ordinary users install and use without
technical expertise, whose flagship capabilities (goal-driven resource acquisition, original
building, competent combat and progression, gameplay modes) work at L2-L3. Requires Gate A.

**Gate B exit criteria**
- [ ] All B milestones Done. (auto)
- [ ] >= 8 of 10 non-technical consenting testers install, connect and play within 15 minutes unaided. (testers)
- [ ] Founder approves release, licence and distribution (irreversible; founder decision). (founder)

### B1 — Accounts, worlds and server compatibility
- **Status:** Not started
- **Objective:** Joins the user's own single-player-opened-to-LAN world and authorized multiplayer servers with a legitimately authenticated, disclosed account.
- **Acceptance criteria:**
  - [ ] Supported Microsoft account flow for the agent's own account; tokens in OS keychain; no impersonation of the user. (review)
  - [ ] Joins Open-to-LAN worlds and vanilla/Paper servers in online mode; respects whitelists, rules and kicks. (auto)
  - [ ] Written version-support policy; supported versions pass the full scenario suite. (auto)
- **Verification:** compatibility matrix run; auth review.
- **Quality bar (subjective):** joining feels like inviting a friend.
- **Dependencies:** Gate A.
- **Evidence:** none (offline mode, loopback server only).
- **Known limitations:** —

### B2 — Installer and onboarding
- **Status:** Not started
- **Objective:** Mac-first app: install, create a player (name, skin, personality), connect, play; no terminal.
- **Acceptance criteria:**
  - [ ] Signed, notarized macOS build with auto-update; Windows decision recorded. (auto)
  - [ ] First-run to in-game agent <= 10 minutes median for testers. (testers)
  - [ ] Every failure on the onboarding path has a plain-language message and a fix. (review)
- **Verification:** tester sessions, timed.
- **Quality bar (subjective):** premium, calm, low-friction; founder signs off on look and flow. (founder)
- **Dependencies:** B1, B3.
- **Evidence:** none.
- **Known limitations:** —

### B3 — Model provider, cost and offline behaviour
- **Status:** Not started
- **Objective:** Users can run it affordably with a clear, honest cost model; it degrades safely without a model.
- **Acceptance criteria:**
  - [ ] Supported provider auth for consumers (user key or our service), cost per play-hour measured and shown. (auto)
  - [ ] Hard spending caps enforced client-side. (auto)
  - [ ] Optional local model path evaluated; decision in DECISIONS. (review)
- **Verification:** cost telemetry over 10 play-hours.
- **Quality bar (subjective):** n/a.
- **Dependencies:** A5.
- **Evidence:** none.
- **Known limitations:** —

### B4 — Security and safety
- **Status:** Not started
- **Objective:** Safe to run on a personal machine and in other people's worlds.
- **Acceptance criteria:**
  - [ ] Threat model written (chat injection, malicious servers, world content, local IPC, updates). (review)
  - [ ] Security review with no open high/critical findings; dependency audit clean or justified. (review)
  - [ ] Anti-griefing: will not destroy others' builds, steal, or kill players unless the role and server rules allow it. (auto)
  - [ ] No secrets in logs/telemetry (automated scan). (auto)
- **Verification:** review document + scenario tests.
- **Quality bar (subjective):** n/a.
- **Dependencies:** A5, B1.
- **Evidence:** groundwork: loopback-only server, no runtime code execution.
- **Known limitations:** —

### B5 — Reliability and observability
- **Status:** Not started
- **Objective:** Works for strangers' machines and worlds, and problems can be diagnosed.
- **Acceptance criteria:**
  - [ ] >= 99% of tester sessions end without crash (N >= 100 sessions). (testers)
  - [ ] 8-hour soak passes resource budgets. (auto)
  - [ ] Opt-in diagnostics bundle the user can review before sending. (review)
- **Verification:** beta telemetry (opt-in), soak.
- **Quality bar (subjective):** n/a.
- **Dependencies:** A10, B2.
- **Evidence:** none.
- **Known limitations:** —

### B6 — Accessibility and UX polish
- **Status:** Not started
- **Objective:** Usable by ordinary players, including those using assistive settings.
- **Acceptance criteria:**
  - [ ] App UI keyboard-navigable, screen-reader labelled, readable contrast (checked). (review)
  - [ ] In-game chat alone is enough for normal use; settings reachable from chat and app. (auto)
  - [ ] Plain-language help and FAQ. (review)
- **Verification:** accessibility checklist; tester feedback.
- **Quality bar (subjective):** founder approves the experience end to end. (founder)
- **Dependencies:** B2.
- **Evidence:** none.
- **Known limitations:** —

### B7 — Legal, licensing and distribution
- **Status:** Not started
- **Objective:** Shippable without legal or licence risk.
- **Acceptance criteria:**
  - [ ] Dependency licence audit and NOTICE file; no AGPL/incompatible code. (review)
  - [ ] Minecraft EULA / usage guidelines compliance reviewed; naming and branding checked. (review)
  - [ ] Privacy policy and AI disclosure text; founder approves release channel and licence. (founder)
- **Verification:** documents in `docs/`.
- **Quality bar (subjective):** n/a.
- **Dependencies:** none (can start anytime; must finish before release).
- **Evidence:** provenance notes in DECISIONS; no licence audit yet.
- **Known limitations:** —

### B8 — Public beta
- **Status:** Not started
- **Objective:** Real users validate the product before v1.0.
- **Acceptance criteria:**
  - [ ] >= 20 consenting external testers, >= 50 sessions, feedback triaged into TASTE/roadmap. (testers)
  - [ ] Median tester satisfaction >= 4/5 and "would recommend" >= 60%. (testers)
  - [ ] No open release-blocking defects. (auto)
- **Verification:** beta survey and issue tracker.
- **Quality bar (subjective):** testers describe it as a player, not a bot.
- **Dependencies:** B1-B7.
- **Evidence:** none.
- **Known limitations:** —

### B9 — Goal-driven resource acquisition (L2-L3)
- **Status:** Not started
- **Objective:** "Get me 12 diamonds / three stacks of iron / 500 dark oak logs / fill this chest with building materials / everything for a beacon" complete in unknown worlds: plans the method, gets prerequisites, does the work, delivers, verifies.
- **Acceptance criteria:**
  - [ ] Benchmark of >= 20 requests across >= 5 unknown seeds (ores, wood, crops, mob drops, smelted and crafted items, a trade, a structure loot item): >= 80% delivered in full, the rest report what's missing and why. (auto)
  - [ ] General, not scripted: >= 60% success on a held-out set of items with no item-specific code, planned from game knowledge. (auto)
  - [ ] Efficiency: median time within 2x of a recorded human reference on 5 common requests; sensible mining elevation, tool choice and inventory trips. (auto)
  - [ ] Legitimate perception only (no X-ray; uses remembered and visible information), verified by a hidden-ore test. (auto)
  - [ ] Founder: requests feel like asking a competent friend. (founder)
- **Verification:** resource-request benchmark (EVALUATION).
- **Quality bar (subjective):** purposeful, efficient, honest about shortfalls.
- **Dependencies:** A4, A5, A6, A9 (world memory).
- **Evidence:** none.
- **Known limitations:** —

### B10 — Architect: brief to finished building (L2)
- **Status:** Not started
- **Objective:** Natural-language brief -> survey -> original design -> materials -> legitimate acquisition -> construction -> inspection -> refinement, producing buildings that are coherent, functional and good-looking.
- **Acceptance criteria:**
  - [ ] 5 briefs across >= 3 styles (e.g. medieval house, modern villa, underground base) built in survival on varied terrain without flattening it: >= 97% blueprint match after self-inspection, every room reachable, lit and furnished as specified. (auto)
  - [ ] Designs are original: generated per brief and site (schematics and components may be parts, not the whole). (review)
  - [ ] Refinement: >= 4 of 5 natural-language change requests ("more dramatic roof", "dark oak instead of oak", "bigger storage") applied correctly to a finished build. (auto)
  - [ ] Rendered-view rubric (proportion, silhouette, palette, depth, fit to site) scored by a multimodal evaluator and correlated with founder ratings. (review)
  - [ ] Founder rates >= 3 of 5 builds >= 4/5 for beauty and fit. (founder)
- **Verification:** build benchmark (EVALUATION); renders and ratings in `docs/benchmarks/`.
- **Quality bar (subjective):** something a skilled builder would be proud of, not a box.
- **Dependencies:** A6 (construction executor, blueprint IR), A5, B9.
- **Evidence:** none.
- **Known limitations:** —

### B11 — Gameplay modes
- **Status:** Not started
- **Objective:** Human, Expert and Unrestrained profiles over one capability stack, chosen by chat or settings.
- **Acceptance criteria:**
  - [ ] Mode switch by chat or settings changes measurable behaviour (reaction latency, aim error, route efficiency, chat style) in the documented direction, same code path. (auto)
  - [ ] Unrestrained uses no privileged mechanics (no commands, creative, teleport, X-ray, packet tricks): audit of a 1-hour run. (review)
  - [ ] Founder: Human feels like a person, Expert like a strong player, Unrestrained visibly superhuman yet legitimate. (founder)
- **Verification:** mode comparison runs on the movement, combat and resource benchmarks.
- **Quality bar (subjective):** each mode is enjoyable for its purpose.
- **Dependencies:** A4 (profile), B12.
- **Evidence:** none.
- **Known limitations:** —

### B12 — Combat, traversal and progression (L3)
- **Status:** Not started
- **Objective:** Fights, moves and progresses like an experienced player: PvE including the Nether, competent PvP, standard parkour, and the Dragon Run through blaze rods.
- **Acceptance criteria:**
  - [ ] PvE: survives >= 90% of scripted Overworld and Nether encounters (incl. blazes, piglins, skeleton groups) with gear it obtained itself. (auto)
  - [ ] PvP (Expert): beats a mineflayer-pvp baseline in >= 80% of 20 duels with equal gear, using spacing, crits, sprint resets, shields and bows. (auto)
  - [ ] Parkour: completes >= 8/10 courses of standard jumps (sprint gaps up to 4, ladders, corners, neo-free) without per-course code. (auto)
  - [ ] Dragon Run stage 5 (blaze rods) on >= 3/5 unknown seeds, unattended. (auto)
- **Verification:** combat, parkour and Dragon Run benchmarks (EVALUATION).
- **Quality bar (subjective):** fights look intentional; parkour looks confident.
- **Dependencies:** A3, A4, A6, B9.
- **Evidence:** none.
- **Known limitations:** —

### B13 — Team projects: 2-5 agents (L2)
- **Status:** Not started
- **Objective:** A small team of AI players takes one objective in natural language (a build, a resource target, a farm) and completes it together, measurably faster than one agent, through a shared plan, deterministic allocation and a persisted project ledger (ARCHITECTURE "Multi-agent coordination").
- **Acceptance criteria:**
  - [ ] Team benchmark (EVALUATION "Team scaling"): 3 objectives (a B10 house, a B9 resource request, a small farm) at N = 1, 2, 4 on the same seeds: speedup >= 1.7x at N=2 and >= 2.8x at N=4 (median), duplicated work <= 5%, 0 conflicting placements or breaks of a teammate's work. (auto)
  - [ ] Dynamic allocation: tasks go to the agent best placed by location, tools, inventory and load; roles emerge (gatherer, hauler, builder) and change when the project's needs change, logged with reasons. (auto)
  - [ ] Recovery: when an agent dies, disconnects or stalls, its task is reassigned or resumed within 30 s and the project still completes, in >= 9/10 injected failures. (auto)
  - [ ] Logistics: materials reach the build site through shared chests and deliveries; no agent mines what the team already has in storage. (auto)
  - [ ] Persistence: a project interrupted by a full restart resumes with the same assignments where valid, from world state. (auto)
  - [ ] Instructions: individual ("Ana, help with the roof"), group and team-wide ("everyone, back to base") commands work and override assignments correctly. (auto)
  - [ ] Model cost: model tokens per completed objective at N=4 <= 1.5x of N=1 (no per-agent planning loops, no agent-to-agent LLM chat). (auto)
  - [ ] Founder: watching the team feels like a crew of players who know what they're doing, not bots swarming. (founder)
- **Verification:** team scaling benchmark with injected failures; token accounting from the model gateway.
- **Quality bar (subjective):** visible teamwork: complementary roles, handoffs, no one standing idle or in the way.
- **Dependencies:** A7 (first team task), A9, B9, B10.
- **Evidence:** none.
- **Known limitations:** —

## Gate C — Competitive Superiority
Demonstrably better overall Minecraft gameplay than Sei and other relevant competitors, measured
under fair, documented, comparable conditions. No superiority claim before this gate passes.

**Gate C exit criteria**
- [ ] All C milestones Done. (auto)
- [ ] Published-internally comparison report with methods, raw results and limitations, reviewed by the founder. (founder)

### C1 — Competitive landscape (runs during Alpha)
- **Status:** Not started
- **Objective:** Know what the best alternatives actually do, from primary sources and firsthand use.
- **Acceptance criteria:**
  - [ ] `docs/research/landscape.md` covers Sei, Mindcraft and >= 3 others: claims vs source evidence vs firsthand observation vs unknowns, with dates/revisions. (review)
  - [ ] Firsthand Sei session on its supported setup (needs founder approval for account/cost). (review)
  - [ ] Gap/opportunity list that feeds criteria here; changes logged. (review)
- **Verification:** document review.
- **Quality bar (subjective):** no invented weaknesses.
- **Dependencies:** founder approval for any account or spend.
- **Evidence:** only the seed list in `docs/RESEARCH.md`; Pathfinder studied in depth (`docs/research/locomotion.md`).
- **Known limitations:** —

### C2 — Comparative benchmark protocol
- **Status:** Not started
- **Objective:** A fair, repeatable way to compare products on the same scenarios.
- **Acceptance criteria:**
  - [ ] Shared scenario set (come, follow, mine together, protect, idle, chat comprehension, survival night) runnable against each product within its terms of use. (auto)
  - [ ] Blind playtest protocol: testers play both without knowing which is which; pre-registered dimensions and analysis. (review)
- **Verification:** protocol document + dry run.
- **Quality bar (subjective):** n/a.
- **Dependencies:** C1, Gate A.
- **Evidence:** none.
- **Known limitations:** —

### C3 — Head-to-head results
- **Status:** Not started
- **Objective:** Evidence that ours is the better Minecraft experience.
- **Acceptance criteria:**
  - [ ] Blind preference for ours overall >= 60% with N >= 20 testers, binomial p < 0.05. (testers)
  - [ ] Not significantly worse on any pre-registered core dimension (movement, cooperation, chat, initiative, reliability). (testers)
  - [ ] Objective scenarios: at least parity on every shared scenario, better on movement and cooperation. (auto)
- **Verification:** C2 protocol.
- **Quality bar (subjective):** testers spontaneously describe ours as more like a real player.
- **Dependencies:** C2, Gate B (or a release candidate).
- **Evidence:** none.
- **Known limitations:** —

### C4 — Close remaining gaps
- **Status:** Not started
- **Objective:** Fix every dimension where C3 shows us behind, then re-run C3.
- **Acceptance criteria:**
  - [ ] Each C3 deficit has a fix and a re-measurement. (auto)
- **Verification:** C3 re-run.
- **Quality bar (subjective):** n/a.
- **Dependencies:** C3.
- **Evidence:** none.
- **Known limitations:** —

## Gate D — Mastery (straight after Gate A; founder direction 2026-11-27)
Per-discipline L4-L5: the expert-human-and-beyond ambition in `docs/VISION.md`. Worked on right after Gate A, before Gate B's product milestones and Gate C (see "Sequencing"). Each milestone
is finite; when met, set the next target here with a criteria-changes entry.

**Gate D exit criteria**
- [ ] All D milestones Done. (auto)
- [ ] Founder judges the agent an expert-level player across the disciplines in VISION "Comprehensive mastery". (founder)

### D1 — The Dragon Run
- **Status:** Not started
- **Objective:** Beats Minecraft autonomously from unknown seeds, then fast.
- **Acceptance criteria:**
  - [ ] Kills the dragon on >= 50% of >= 10 unknown seeds, unattended, median <= 2 h game time. (auto)
  - [ ] Competitive time: median within a target set from 1.21 RSG speedrun research (Unrestrained). (auto)
- **Verification:** Dragon Run benchmark.
- **Quality bar (subjective):** adapts instead of following one fragile route.
- **Dependencies:** B12.
- **Evidence:** none.
- **Known limitations:** —

### D2 — Post-game and bosses
- **Status:** Not started
- **Objective:** End cities and elytra, fully enchanted gear, the Wither, brewing and enchanting as means to ends.
- **Acceptance criteria:**
  - [ ] Obtains an elytra and kills the Wither on >= 3/5 seeds after D1, unattended. (auto)
  - [ ] Reaches max-enchanted diamond/netherite tools and armour through trading and enchanting. (auto)
- **Verification:** extended Dragon Run.
- **Quality bar (subjective):** n/a.
- **Dependencies:** D1.
- **Evidence:** none.
- **Known limitations:** —

### D3 — Elite combat
- **Status:** Not started
- **Objective:** PvP and PvE at expert-human level (Expert) and beyond (Unrestrained).
- **Acceptance criteria:**
  - [ ] Expert mode wins >= 50% against experienced consenting human PvP players; Unrestrained >= 80%. (testers)
- **Verification:** tester duels on an authorized server.
- **Quality bar (subjective):** strong players call it a real opponent.
- **Dependencies:** B12, B11.
- **Evidence:** none.
- **Known limitations:** —

### D4 — Expert parkour
- **Status:** Not started
- **Objective:** Hard parkour (neo, ladder and corner tricks, momentum chains) fast and reliably, from the general movement system.
- **Acceptance criteria:**
  - [ ] Completes a hard course set >= 90% with times at or below a strong human reference. (auto)
- **Verification:** parkour benchmark.
- **Quality bar (subjective):** n/a.
- **Dependencies:** B12.
- **Evidence:** none.
- **Known limitations:** —

### D5 — Master architect
- **Status:** Not started
- **Objective:** Large original projects (the mountain castle, a palace, a city district, a settlement) designed, sourced and built over many sessions, alone or by a team of AI players working from one design.
- **Acceptance criteria:**
  - [ ] The VISION castle brief built in survival, interrupted and resumed across sessions, materials self-sourced; founder rates it >= 4/5. (founder)
  - [ ] Two agents share a build with no conflicting placements and less wall time than one. (auto)
  - [ ] A team of >= 10 agents builds a city-scale project from one brief (a walled town: streets, >= 10 distinct buildings, infrastructure, landscaping) in survival with self-sourced materials; stylistic coherence held across builders; founder rates it >= 4/5. (founder)
  - [ ] City project wall time at N=10 <= 1/5 of the extrapolated single-agent time, with no conflicting placements. (auto)
- **Verification:** build benchmark, extended.
- **Quality bar (subjective):** beautiful, coherent, fits the land.
- **Dependencies:** B10, B13, D6.
- **Evidence:** none.
- **Known limitations:** —

### D6 — Technical Minecraft and team logistics (10-20 agents)
- **Status:** Not started
- **Objective:** Redstone, automated farms, villager trading halls, storage and logistics; teams of 10-20 agents running a shared economy (production, transport, storage) toward large objectives, with specialization and hierarchical planning.
- **Acceptance criteria:**
  - [ ] Builds and uses a working automatic farm and a sorted storage system on request, from its own design or a known one. (auto)
  - [ ] Three agents divide a large objective (e.g. beacon materials) with less wall time than one and no conflicts. (auto)
  - [ ] 20 agents acquire a large target (e.g. 20 double chests of iron, or every item for a full beacon and netherite gear) via mining, farms and trading, with a logistics network delivering to central storage; efficiency (speedup/N) >= 0.6 against the same objective at N=1 extrapolated. (auto)
  - [ ] Collective progression: a team beats the Ender Dragon from a fresh unknown seed in less wall time than the single-agent D1 median, splitting prerequisite branches (blaze rods, pearls, gear) in parallel. (auto)
  - [ ] Coordination stays healthy at 20: coordinator decisions p95 <= 100 ms, no agent idle > 10% of the run without a reason logged, event-loop p99 < 20 ms per process. (auto)
- **Verification:** scenario set, extended.
- **Quality bar (subjective):** n/a.
- **Dependencies:** B9, B10, B13, D1.
- **Evidence:** none.
- **Known limitations:** —

### D7 — Civilization scale and live visualization (up to 100 agents)
- **Status:** Not started
- **Objective:** Up to 100 AI players pursue a civilization-scale objective for many sessions (several towns, infrastructure between them, farms, trade, exploration), shown in a live view a spectator would find beautiful: agents, objectives, progress, task dependencies, resource flows, individual perspectives and collective accomplishments.
- **Acceptance criteria:**
  - [ ] 100 agents run a multi-session civilization objective on an authorized server for >= 8 hours of play: projects complete, failures recover, no runaway model spend (budget held), server and hosts stay within measured limits. (auto)
  - [ ] Productivity keeps scaling: throughput (completed tasks per hour) at N=100 >= 25x N=1 on the team benchmark's large objectives. (auto)
  - [ ] Live visualization: map of agents and projects, task-dependency graph, resource flows, per-agent view and status, collective timeline; updates live; works in a browser or the desktop app. (auto)
  - [ ] Founder and testers: watching it is compelling, and the view makes the collective intelligence legible. (testers)
- **Verification:** long-run swarm scenario with injected failures; visualization review.
- **Quality bar (subjective):** a spectacle that is also honest: every visible accomplishment was done in survival by the agents.
- **Dependencies:** D5, D6, B5 (observability).
- **Evidence:** none.
- **Known limitations:** —

<!-- roadmap:end -->

## Sequencing: vertical slices
Milestones define done; slices define order. Each slice is a complete, observable gameplay experience the founder can play, built by closing the named criteria across milestones; real play then shows which systems need more work (promote backlog items, add criteria). Slices after A1:
- **S1 — "Survive the night with me"** (A4; budget spent 2026-11-27, founder playtest pending). The agent follows the player through a real night: eats when hungry, fights or flees zombies, skeletons, spiders and creepers, avoids hazards, dies and recovers sensibly, then resumes following. Closes: A0 general harness; A4 task interface, leases, reflex interrupt/resume, stop; A3 eating, mob encounters, hazard deaths, reflex latency, no friendly fire; A2 looks at threats. Before S1 ends, ask the founder to approve a model provider and budget so S2 isn't blocked.
- **S2 — "Talk to me"** (A5; budget spent 2026-11-27, founder playtest C pending). Natural-language requests and roles through a provider-agnostic model gateway mapped to validated skills, with an offline fallback; it plans multi-step tasks from chat. Closes A5; A2 facing whoever talks.
- **S3 — "Let's get iron"** (Active: A6, from 2026-11-27). From an empty inventory, gathers, crafts and mines to an iron pickaxe with the player, digging and placing while travelling; shares items. Closes A6 core skills and A7 "let's mine".
- **S4 — "Its own player"** (A11, then A8, A9; founder direction 2026-11-27, starts after S3 mission 2). The model gets the whole control surface (every vanilla input as a typed action, programs at tick rate, an event-driven mind loop), its own goals, and learning (skill library, lessons, experience log); A6 give, chests and travel digging/placing are built on the new primitives; then bodyguard trips, Dragon Run stages 1-2 unattended, remembered bases and the first two-agent team task (A7); then A6's open P0s (protected blocks, travel digging and placing, natural-seed iron) and the shelter executor A4 waits on. Then A10 stability and the Gate A session.
After Gate A: **the mastery path** (founder direction 2026-11-27, TASTE "Mastery straight after Gate A"). Capability goes straight on toward Gate D, through the Gate B gameplay milestones D depends on; B1-B8 (accounts, installer, providers, security, reliability, UX, legal, public beta) and Gate C wait until the founder asks for a release or a comparison, except a B milestone a D milestone depends on (B5 observability for D7). **Overlap:** when Gate A's only open items wait on the founder (playtests, decisions) or on a backlog trigger, start the next slice instead of idling; Gate A's items are still closed as the founder supplies them, and Gate A still has to pass. Breadth before depth still holds inside the path (EVALUATION): each slice brings a discipline to L2-L3 before D pushes it to L4-L5.
- **S5 — "Get me 12 diamonds"** (B9): knowledge-driven acquisition planner, world memory, delivery. Everything after needs it (B12, D1).
- **S6 — "Into the Nether"** (B12): combat, parkour and progression to blaze rods and ender pearls.
- **S7 — "Kill the dragon"** (D1, then D2): the Dragon Run from unknown seeds, then fast; post-game and bosses. Continues A8's Dragon Run stages 1-2.
- **S8 — "Fight and move like the best"** (B11 modes, then D3 elite combat and D4 expert parkour).
- **S9 — "Build us a house"** (B10), then **S10 — "Build it together"** (B13): brief -> blueprint -> build -> refine; a crew of 2-5 on one objective through the shared planner, coordinator and project ledger, scaling measured against one agent.
- **S11 onward:** D6 technical Minecraft and team logistics, D5 master architect, D7 civilization scale (with B5); then Gate B product milestones and Gate C when the founder asks.
A slice's budget is set when it starts (rule 9). Reorder only with a criteria-changes entry saying why.

## Deferred refinements backlog
Work deferred under rule 10: still required by its gate, scheduled when its trigger fires or before the gate. `npm run roadmap:check` validates the fields.

<!-- roadmap:backlog -->
### R1 — Head-vs-travel on the `natural` hillside
- **Priority:** P2
- **Origin:** A1 criterion, verbatim: "Head direction follows travel (head-vs-travel p50 <= 5 deg in all travel scenarios; at 5 reps `natural` is 5.1, 2-rep runs had looked like 4.5). (auto)"
- **Why deferred:** 0.1 deg over the threshold on one hillside scenario; every other travel scenario meets it and the camera reads as natural in founder play so far. Not visible enough to block gameplay work.
- **Dependencies:** none.
- **Revisit when:** the founder calls the camera unnatural on slopes or descents; A2 attention work changes the camera; or before Gate A exit.
- **Resolve by:** Gate A

### R2 — Route planning p95 <= 100 ms
- **Priority:** P2
- **Origin:** A1 criterion, verbatim: "Route planning p95 <= 100 ms for 30-120 block natural routes (current per-run max 76-121 ms on `natural_long`; p95 over plans not yet reported by the harness). (auto)"
- **Why deferred:** planning is time-sliced across ticks (6 ms per tick while moving) and starts a partial route after 200 ms, so cost shows as a short start delay, not a frozen loop; no playtest has noticed it. Optimizing it now is subsystem polish. The L1 suite run measures it (`report.ts` pooled table); if p95 <= 100 ms there, close this item with that run ID.
- **Dependencies:** the harness per-plan timing (commit d4c9e4f).
- **Measured (L1 run `bench/movement/2026-11-26T20-02-06-390Z-full5.json`):** not met and worse: `natural_long` p95 423 ms over 7 plans (was 76-121 ms per-run max before 97fd768, whose message notes dive allowance raised plan cost); `natural` p95 1.6 ms.
- **Revisit when:** a playtest or scenario shows visible hesitation before moving or replanning; frequent replanning arrives (combat in S1, digging in S3) and plans exceed 200 ms p95; or the DECISIONS Rust-planner triggers fire.
- **Resolve by:** Gate A

### R3 — Human reference runs
- **Priority:** P2
- **Origin:** A1 criterion, verbatim: "Human reference runs recorded on >= 3 arenas (incl. a swim); our time within 15% of the human and camera yaw p95 within the human's range. (auto, needs founder recording)"
- **Why deferred:** a calibration anchor for tuning, not a gameplay capability; the founder playtest criterion already judges human-likeness directly. Needs founder recording time better spent on playtests now.
- **Dependencies:** founder time (`npm run record-human`).
- **Revisit when:** the founder says movement feels too fast, slow or twitchy; R7 needs a human swim; or C2 comparative benchmarks need a human baseline.
- **Resolve by:** Gate A

### R4 — Swim-pose 0.6-block hitbox
- **Priority:** P2
- **Origin:** A1 known limitation: "swim-pose 0.6 hitbox not modelled".
- **Why deferred:** the conservative 1.8 hitbox only rules out swimming through 1-high underwater gaps, which are uncommon in play.
- **Dependencies:** none.
- **Revisit when:** a scenario or playtest needs 1-high underwater passages (S3 underwater work, A6 underwater criterion).
- **Resolve by:** Gate A

### R5 — Bubble-column breathing in-world
- **Priority:** P2
- **Origin:** A1 known limitation: "bubble-column breathing untested in-world".
- **Why deferred:** unit-tested; bubble columns are rare outside built structures and ocean ruins.
- **Dependencies:** none.
- **Revisit when:** underwater work (A6) or a playtest involves magma or soul-sand columns.
- **Resolve by:** Gate A

### R6 — `natural` hillside route bimodality
- **Priority:** P2
- **Origin:** A1 known limitation: "`natural` hillside is bimodal (8-15 s by route)".
- **Why deferred:** both routes are valid and pass; the slower one is a planner cost-model refinement.
- **Dependencies:** R2 (same planner work).
- **Revisit when:** a playtest shows obviously roundabout routes, or R2 planner work happens anyway.
- **Resolve by:** Gate A

### R7 — Sprint-swim speed vs the wiki
- **Priority:** P2
- **Origin:** A1 known limitation: "level sprint-swim ~3.9 b/s vs wiki ~5.6 (unresolved)".
- **Why deferred:** keeps up with a diving player in `follow_swim` (gap p95 < 7); the true vanilla number is unsettled without a human recording.
- **Dependencies:** R3 (a recorded human swim).
- **Revisit when:** the founder sees it fall behind while swimming, or R3 records a swim.
- **Resolve by:** Gate A
### R8 — Follow gap in 1-wide lanes (A1 residue)
- **Priority:** P1
- **Origin:** A1 criteria, verbatim: "Every movement scenario passes 5/5 repetitions. (auto) [P0] (was met at e5ce15b; at f74d562 155/165; at 6530c31 163/165 (`bench/movement/2026-11-26T21-46-26-988Z-full5.json`): `natural` 4/5 (one rep lost 2 hp cutting a ledge corner on a drop staircase; separately a cave-pool dive still sometimes leads to `stuck`, ~1/8 in local runs), `follow_tunnel` 4/5 (gap p95 9.21 vs limit 9; others 6.9-8.5). Everything else 5/5 incl. `follow_swim` and `follow_ladder`. L3, three saved runs: 163/165 at 8dc6c04, 164/165 at 06b2c2e, 163/165 at ef64c99 (`bench/movement/2026-11-27T00-56-24-726Z-full5.json`); `natural` 5/5 0 hp in all three; remaining failures are single reps in different scenarios each run, all but one (a cactus, fixed in 06b2c2e) follow-gap p95 just over 9 in 1-wide lanes: `follow_ladder` 9.00, `follow_tunnel` 10.29, `follow_stairs` 9.13)" and "Underground and interior navigation arenas pass: 1x2 tunnels, staircases down, doors, ladders, cave floors. Scoped 2026-11-26: one `underground` arena with a 1x2 tunnel with turns, a 1-wide staircase down and back up, wooden doors, a ladder up and down, and an uneven cave floor with 1-3 block drops and low ceilings; come-here and follow through each, 5/5, 0 hp. (auto) [P0] Evidence 6530c31 (`bench/movement/2026-11-26T21-46-26-988Z-full5.json`): all 5 come-here lanes 5/5 and follow stairs/door/ladder/cave 5/5, 0 hp; `follow_tunnel` 4/5 (one rep's gap p95 9.21 vs 9), so not ticked. L3 at ef64c99 (`bench/movement/2026-11-27T00-56-24-726Z-full5.json`): every come-here lane 5/5, follow door/ladder/cave 5/5, `follow_tunnel` 4/5 (p95 10.29), `follow_stairs` 4/5 (p95 9.13); 0 hp throughout. Not ticked."
- **Why deferred:** founder-approved reclassification P0 -> P1 (TASTE 2026-11-26 "A1 residue reclassified, start S1"). What remains is a margin overshoot, not the agent being stuck, hurt or lost: in three L3 saved suites every scenario passed except single reps, mostly follow-gap p95 9.0-10.3 against a limit of 9 in 1-wide tunnels and stairs (about 1 rep in 25 per lane), 0 hp. Every come-here lane and `natural` 5/5. 4785c48 (sprint survives a grazing wall contact, vanilla major-collision rule) improved `follow_tunnel` p95 to 6.3-7.9 and `follow_stairs` to 5.9-7.0 in a targeted local run (`artifacts/movement/2026-11-27T01-54-00-147Z-l4major`, 5/5 each, not saved); no saved suite at 4785c48.
- **Dependencies:** none.
- **Revisit when:** the founder's playtest or S1/S3 mining and shelters show the agent trailing underground; or at A1 close-out, one saved 1-rep full suite (`npm run movement -- --impl ours --reps 1 --save-summary`, ~10 min) shows a lane failing.
- **Resolve by:** Gate A
### R9 — Creeper in a narrow hazard lane under Human reaction
- **Priority:** P2
- **Origin:** A3 known limitation (5cf0690): "with Human's 5-tick reaction a creeper met in the 3-wide lava lane now usually explodes (no lava contact, no death)".
- **Why deferred:** a creeper inside a 3-wide lava lane is uncommon; open-field, cliff-edge and night creeper fights all pass under Human (`bench/scenarios/2026-11-27T05-56-53-535Z-style-human-a3.json` 5/5, `...05-50-49-243Z-style-human-creeper.json` cliff 2/2 valid, `...05-46-06-704Z-style-human-regress.json` night 2/2). Measured: `hazard_lava_creeper` Human 0/2 valid runs (one 4.7 hp hit), Expert 2/3, Unrestrained 3/3 (`...05-52-51-237Z-lavacreeper-expert.json`, `...05-52-21-548Z-lavacreeper-unrestrained.json`). Cause (from the trace): engaged later, it meets the creeper already swelling and its careful walk-pace retreat in the lane covers ~3 blocks before the fuse ends. Hypothesis for a fix: back off from a swelling creeper before the first hit when the retreat line is cramped, or sprint the retreat when the lane is straight.
- **Dependencies:** none.
- **Revisit when:** a playtest or scenario shows creeper blasts near hazards or in caves (S3 mining), or before Gate A exit.
- **Resolve by:** Gate A

### R10 — Dragon Run stages 1-2 on unknown seeds (A8 residue)
- **Priority:** P1
- **Origin:** A8 criterion, verbatim: "Dragon Run stages 1-2 unattended on >= 5 unknown seeds: survives the first night and reaches iron tools and a shelter in >= 3/5. (auto) [P1] Progress (not met, A8 mission 5, 2026-11-28): `npm run mind:session -- --minutes 10 --seed random --save`, then `--continue` legs (at most 3, 30 minutes of play) on a disposable server; table and protocol `docs/benchmarks/dragon-run.md`. After the drowning fixes (c25ebe4), seeds 2-8 survived the first night 7/7, but met both stages on only 2/7: seed 2 (c25ebe4) and seed 6 (f77e73e) reached iron pickaxes, sheltered 91% and 67% of the night (`bench/mind/session-2026-11-27T23-09-55-519Z.json`, `bench/mind/session-2026-11-28T00-50-28-627Z.json`). Blockers: iron (3 seeds), no eating so no healing (2), idle nights walled in (3), a desert spawn (1), unexplained damage (3). Mission 6 (2026-11-28, 968a557-9129a6e): damage causes logged, food and night handling in the mind; re-runs of seeds 7 and 8 (known seeds, not counted): seed 7 hunted, cooked and healed 4 -> 20 hp (its loss was a lava pool), seed 8 mined all night and made an iron pickaxe but in open caves (sheltered 20%); neither met stage 2. Mission 7 (2026-11-28, five fresh seeds 9-13, one code state 8ebe33f-2e7bd85): stage 1 on 3/5, stages 1-2 on **0/5** (iron pickaxes on 2, sheltered 47% and 30% of the night; `docs/benchmarks/dragon-run.md` "Mission 7"); over all 12 counted seeds, stage 1 10/12, both stages 2/12. Causes: a fight reflex stuck 317 s on an unreachable witch (day-1 deaths), a ravine on day 1, two drownings after dawn (its own staircase into an aquifer; the breath reflex letting go at 3/20 air), night shelter under half on 4/5, iron spent on a sword first. Fixed after at 567e0a7 (fights given up after 10 s without progress, program `mine` seals water behind walls, the breath reflex keeps half a bar, iron pickaxe first), not yet run on seeds: mission 8." Mission 8 (2026-11-28): seeds 14-16 at 7ccd411 stage 1 2/3, stages 1-2 0/3 (14 and 16 mined all night up an open staircase, enclosed 0%; 15 died in surface lava three times on day 1); fixed after: a lava reflex (b3fcd89, `lava_escape` 3/3) and the iron search plugging its tunnel behind it at night (6472679, `tunnel_night`; `bench/scenarios/2026-11-28T06-33-59-921Z.json`, `...06-45-57-634Z.json`); seeds 17-18 at 6472679 stages 1-2 1/2 (17 met it: iron pickaxe at 28 min, enclosed 97%; 18 had mobs inside its dark shelter, sat on 4 iron ingots and died at dawn). Over 17 seeds: stage 1 14/17, both 3/17 (`docs/benchmarks/dragon-run.md` "Mission 8").
- **Why deferred:** four missions (5-8) on it inside Gate A without reaching 3/5; each miss had a concrete cause and the fixes are general (drowning, stuck fights, aquifers, lava, open tunnels), but what is left is breadth that S5-S6 build properly (acquisition with world memory, combat and survival), not one more patch. Founder approved deferring it to S7 (D1) if mission 8 missed (TASTE 2026-11-28, "defer it if needed, you're the expert").
- **Dependencies:** B9 (acquisition planner, world memory), B12 (combat and progression); open causes: a night shelter that is closed and lit or too small to spawn in (the enclosed rule ignores light), a suffocation reflex, iron turned into a pickaxe in time.
- **Revisit when:** S7 (D1) starts, or earlier when S5/S6 changes iron acquisition, shelter or the survival reflexes: rerun 5 fresh seeds at one commit with the `docs/benchmarks/dragon-run.md` command.
- **Resolve by:** Gate D (with D1, S7)

### R11 — Race rules (A7 residue)
- **Priority:** P2
- **Origin:** A7 criterion, verbatim: "Race rules: identical constraints, no privileged knowledge; logs prove it. (auto) [P2]"
- **Why deferred:** A7's budget is spent (2026-11-28) and no race exists yet to log; "no privileged knowledge" is already a rule every agent follows (perception is what it legitimately sees, A9/A11), and a race is rare in ordinary play next to the open A6 P0s.
- **Dependencies:** a race scenario (VISION "a fair race": a goal both pursue, e.g. first to an iron pickaxe) with per-agent logs of what each perceived and used.
- **Revisit when:** a race or competitive role is built (the `rival` role is refused today), or before Gate A exit.
- **Resolve by:** Gate A

<!-- roadmap:backlog-end -->

## Parking lot (not scheduled; needs a gate to justify it)
Voice / proximity chat; server-side hosting; learned motor policies;
Fabric/Baritone client adapter; Rust planner (DECISIONS has triggers); live view / debug UI;
CI on GitHub Actions; Windows build (decision due in B2). (Live view moved into D7 as the swarm visualization; a minimal debug view may be added earlier when a slice needs it.)

## Criteria changes
- 2026-11-28: A7 "first team task" ticked (mission 4, median of 5: 480.2 s one agent vs 256.6 s two, 1.87x; kill runs 3/3); A7 budget spent and reassessed (rule 9): race rules (P2, agent's call) moved verbatim to backlog R11, resolve by Gate A; the founder criterion stays open on founder play. A6 made Active (S4 continued) with a 4-mission budget for its three open P0s and the shelter executor. Nothing lowered.
- 2026-11-28: A9 Verified (all four objective criteria met, "Remembers what it saw" ticked in mission 3; the subjective quality bar waits on founder play). A7 made Active (S4 continued: the first two-agent team task is in S4's plan) with a 4-mission budget, its criteria tagged: "let's mine", "protect me", the team task and the founder criterion P1; race rules P2 (no privileged knowledge is already a rule every agent follows; a race is rare in ordinary play). Nothing lowered.
- 2026-11-28: A11's budget spent and reassessed (rule 9); A9 made Active (S4: A11, then A8, A9) with a 3-mission budget, its criteria tagged P1 (restart recall, memory probe, inspectable local store, remembered sightings). A11 stays In progress: the founder criterion waits on playtest E, "Uncommon mechanics" stays open until the founder decides on deferring its two failing cases (STATUS `[decision]`). Nothing lowered.
- 2026-11-28: A8 "Dragon Run stages 1-2 unattended on >= 5 unknown seeds ... >= 3/5" moved verbatim to backlog R10 (P1, resolve by Gate D with D1/S7), founder approved (TASTE 2026-11-28, "defer it if needed, you're the expert"). Evidence: missions 5-8 without reaching 3/5 (17 seeds, both stages 3/17; `docs/benchmarks/dragon-run.md` "Mission 8"). The bar is unchanged; it moves past Gate A with that approval. A8 becomes Verified (only its founder criterion open).
- 2026-11-27: A11 mind-loop reaction bar and Cost budget (founder-delegated decision, TASTE 2026-11-27: "do whatevers best i trust u to make the deciciosn"). Changed: the wake -> first action bar is p50 <= 2.5 s on the default Opus 5.5 (it stays <= 1.5 s on Haiku 5.5; measured Opus 2.3 s), a relaxation for the stronger model, approved by that delegation. Set: the Cost criterion's founder budget, $5 per play-hour on Opus 5.5. Nothing else changed.
- 2026-11-28: A8 Dragon Run stages 1-2: the shelter half of stage 2 is now measured as **enclosed** (the open cells joined to it number <= 400, so nothing can walk in) instead of the walls test (walls within 4 in each direction and overhead). Reason: in mission 7 the walls test called a sealed straight tunnel unsheltered and an open staircase sheltered, so it measured the wrong thing (`docs/benchmarks/dragon-run.md`). Stricter for open staircases and tunnels into caves, fairer for sealed tunnels. The walls share is still logged, and the 12 earlier seeds keep their walls-test numbers. The >= 3/5 bar is unchanged. This is the agent's call; the founder delegated the Dragon Run to the agent ("you're the expert", TASTE 2026-11-28).
- 2026-11-27: Mastery straight after Gate A (founder direction, TASTE). Reordered only, nothing lowered or removed: after Gate A the slices go B9 (S5), B12 (S6), D1-D2 (S7), B11/D3/D4 (S8), B10 (S9), B13 (S10), then D6, D5, D7; Gate B product milestones B1-B8 and Gate C wait for the founder, except B5 for D7; slices may start while Gate A waits only on the founder. Slice names S6-S8 renumbered (house, crew and Nether were S6, S7, S8). Every gate's criteria and exit criteria unchanged; Gate B and C still have to pass before a public release or a superiority claim.
- 2026-11-27: Universal player control and comprehensive perception (founder direction, TASTE 2026-11-27). Raised only: A11's objective covers input combinations, a player's whole view and adapting; A11 gains six P1 criteria (input combinations, perception parity with `docs/benchmarks/perception-coverage.md`, `inspect` on demand with a compact default observation, adapts mid-plan, an uncommon-mechanics blind set, better model better player); A9 gains "remembers what it saw"; A8's budget grows from 3 to 5 missions, with missions 2-3 spent on the A11 parity criteria before the unattended run. Nothing lowered; the ticked "Complete action set" stands (its audit found the same-tick gap, recorded in `action-coverage.md`).
- 2026-11-27: A8 made Active (S4 continues, A11 reassessed after no-skill set 9). Its criteria tagged: own goals and interrupts P0; the 30-minute run, unprompted chat, Dragon Run stages 1-2 and the founder criterion P1. The 30-minute run is verified as three back-to-back 10-minute sessions (the ~10-minute test cap); the bar is unchanged. A11 stays In progress with its open P0 carried by A8. Nothing lowered.
- 2026-11-27: A11 no-skill criterion: measurement protocol refined after set 5 (`docs/benchmarks/noskill.md` "Reassessment"). The bar (>= 80% of held-out requests no skill covers, first run, blind) is unchanged; scoring sets grow from 12 to 20 and are written to one fixed everyday-play brief instead of being told to avoid all earlier ground (those gap-finding sets continue and are reported). Criterion text unchanged; nothing lowered; the founder can veto.
- 2026-11-27: Full control, its own will and continuous learning (founder direction, TASTE 2026-11-27). Raised: new A11 "Full control and learning" in Gate A (action coverage, mind loop, programs and no-skill requests P0; skill learning, experience, sight, cost and the founder criterion P1); A8 gains an own-goals criterion and its objective now says its own goals; A10 depends on A11; slice S4 redefined as "Its own player", starting after S3 mission 2. Changed with founder approval ("ANYTHING IT WANTS"): the two A6 protected-block P0s now forbid breaking player-built blocks as a side effect, not as its own deliberate, logged choice; server-protected regions stay off limits. Nothing else lowered.
- 2026-11-27: S3 starts; A6 becomes Active with a 4-mission budget, its criteria tagged (iron run, mining without x-ray, give/chests, travel digging, protected blocks P0; shelter and the founder criterion P1; underwater work P2). A6 "mines a requested amount without cheating" ticked. The chat intent sets' four gathering lines ("get me 10 oak logs", "mine some diamonds", "mine some iron for me", "craft me a pickaxe") were "none" when no gathering tool existed and now expect `get`; the held-out score is unchanged (105/110). Nothing lowered.
- 2026-11-27: A4 play-style criterion ticked (5cf0690-481c4c0). A3 encounter evidence re-run under the new Human default (20/20); the lava-lane creeper case now explodes under Human (no death, no lava) and is backlog R9 (P2). Nothing lowered.
- 2026-11-26: A1 residue deferred (founder approved, TASTE "A1 residue reclassified, start S1"): "Every movement scenario passes 5/5" and the underground-arena criterion move verbatim to backlog R8 as P1 (rare follow-gap overshoots in 1-wide lanes; never stuck or hurt). A1 becomes Verified (only founder criteria open). A4 becomes Active for slice S1. Still required by Gate A.
- 2026-11-26: Multi-agent swarms made a flagship (founder direction, TASTE). Raised only: A4 gains a multi-agent-ready criterion [P1]; A6 shelter blueprint is sectioned with progress read from the world; A7 gains a first team task (two agents, >= 1.5x faster than one, survives losing one); A9 memory records observer and time; new B13 team projects (2-5 agents, scaling, recovery, logistics, persistence, instructions, model cost); D5 gains a 10-agent city build; D6 widened to 10-20 agent logistics and collective progression; new D7 civilization scale (100 agents) and live visualization; slice S7 "Build it together" inserted (Nether becomes S8). Nothing lowered or removed. Targets (speedups, token ratios) are initial hypotheses to be re-set with evidence by S7's benchmark.
- 2026-11-26: A1 "Every movement scenario passes 5/5" unticked (evidence no longer holds at f74d562: `natural` regression, new underground follow scenarios); dive criterion ticked; swim-pose criterion now has a saved run. Nothing lowered.
- 2026-11-26: Expanded vision (founder mandate, TASTE): added B9 resource acquisition, B10 architect pipeline, B11 gameplay modes, B12 combat/traversal/progression to Gate B; new Gate D Mastery (D1 Dragon Run, D2 post-game and bosses, D3 elite combat, D4 expert parkour, D5 master architect, D6 technical Minecraft and multi-agent); A4 gains goal-based tasks [P0] and the play-style profile [P1]; A6 shelter uses the blueprint executor and the iron-pickaxe criterion is marked Dragon Run stage 2; A8 gains Dragon Run stages 1-2 unattended; slices S5-S8; "multiple agents" moved from the Parking lot into D6. Only raised; nothing lowered or removed.
- 2026-11-26: Founder approved the A1 deferrals R1-R3 (TASTE, "Approve deferrals").
- 2026-11-26: Prioritization (founder standing instruction, TASTE): P0/P1/P2 tags, mission budgets, a deferral backlog and vertical-slice sequencing added (rules 8-10, "Sequencing", "Deferred refinements backlog"). A1 deferred to the backlog, all P2 and still required by Gate A: R1 head-vs-travel on `natural` (5.1 vs 5 deg), R2 planning p95 (time-sliced; to be measured in L1), R3 human reference runs (calibration; founder playtest judges human-likeness). A1 known limitations R4-R7 moved to the backlog. A1 underground criterion scoped to one concrete arena (not lowered: every listed feature kept). Raised: A6 travel digging and placing; Gate A exit requires the Gate A backlog closed or re-decided with the founder. Nothing deleted.
- 2026-11-26: A0 raised: agent-independence and fresh-clone criteria added (founder instruction: the repo must outlive any one coding agent, provider or machine). Nothing lowered.
- 2026-11-26: roadmap created. Baseline criteria set; nothing lowered.
- 2026-11-26: A1 raised: visible swimming pose and safe cliff dives into water, from the founder's swimming playtest (TASTE).
- 2026-11-26: A1 "head-vs-travel <= 5 deg" unticked: ticked earlier on 2-rep evidence, fails at 5 reps (natural 5.1). Swim keep-up measured outside breath trips (the tester has water breathing, the agent must surface); overall gap is still reported. Nothing lowered.
- 2026-11-26: A1 raised again: breath reflex + air-source criterion; A6 gains an underwater-work criterion (founder asked for breath handling that scales to underwater missions).
- 2026-11-26: A1 raised: swimming criteria added (auto + founder) after founder playtest feedback (TASTE 2026-11-26).
