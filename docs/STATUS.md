# Current project state

Roadmap: `docs/ROADMAP.md` (run `npm run roadmap` for gate readiness). Active milestone: **A1 Human-like locomotion** (Gate A, Playable Alpha), 10/17 criteria met. This file is the session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`); milestone criteria and evidence live in the roadmap.

## Milestone A1 — human-like locomotion (IN PROGRESS, playable)
Our controller (`adapter/src/locomotion/`) owns keys and camera; mineflayer-pathfinder's A* and move generator are a library. The agent (`npm run bot`) uses it for come / follow / go-to / stop, swims after players underwater (other players now see the swim pose), dives off cliffs into deep enough water, and manages its breath as a reflex.

**A1 close-out plan (mission budget: 2 further missions, then reassess; ROADMAP A1 "Mission budget").** Open: P0 underground/interior arena, P0 founder movement playtest, P1 cliff dives (5/5 saved run), P1 founder swim check. Deferred as P2 to the ROADMAP backlog (still required by Gate A): R1 head-vs-travel, R2 planning p95, R3 human reference runs, R4-R7 known limitations. Missions used: 2 of 2; re-budgeted 1 further mission (L3) on 2026-11-26 because P0s stay open (see L2 result).
- **L1 charter.** Outcome: the agent gets through tunnels, stairs, doors, ladders and caves like a player (needed for mining and shelters), and the dive/swim-pose claims have saved evidence. Sufficient: the A1 underground criterion as scoped (come-here and follow through each feature, 5/5, 0 hp) plus the saved 5-rep suite. Validation: the movement harness on the server; no new synthetic tests beyond a unit test per bug fixed. Blocking: anything that leaves it stuck, hurt or visibly lost in those features. Deferrable (backlog): speed, camera polish and rare geometry (trapdoors, scaffolding, vines, 1x1 shafts).
- **L1 work:** saved full-suite run at 5 reps (item 1 below), then the `underground` arena and scenarios; fix what fails.
- **L1 progress (2026-11-26, in progress):** `underground` arena + 10 scenarios (`under_*` come-here, `follow_*` follow for tunnel, stairs, door, ladder, cave). First run 6/10: doors impassable (stock pathfinder only opens fence gates; planner now treats wooden doors and gates as passages and the controller opens them without moving the camera), ladders stuck (new ladder mode: push into the wall with jump to climb, WASD-centred slide down, decided from the column we're in; planner can now step down onto ladders), follow lagged at ladders (tight goal range when the target is above/below). After fixes every underground scenario passed in 1-3 rep runs (`artifacts/movement/...-under2`, `...-ladder9`). Harness: a follow scenario now fails as `tester_stuck` if the tester's route timed out (a door run had passed with the tester standing still). Saved 5-rep full suite (all 33 scenarios) started at commit after `Ladders: climb and descend` -> result pending. Known: one `Tester did not settle` harness flake in an `under_ladder` rep; untested: trapdoors, iron doors, vines, scaffolding, 1x1 vertical shafts without ladders (backlog candidates).
- **L1 result (mission 1 of 2 used):** saved run `bench/movement/2026-11-26T20-02-06-390Z-full5.json` at f74d562: 155/165. Ticked: cliff dives. Underground come-here 5/5 on every feature (doors and ladders fixed this mission); follow: stairs/door/cave 5/5, ladder 4/5, tunnel 2/5. Regression found: `natural` hillside 2/5 (stuck, replan loops); bisect: also 3/5 at 072989b, so it came in with 2af44c8 or 97fd768 (most likely 97fd768: planner fall/dive changes; `natural_long` planning p95 also rose to 423 ms). `follow_swim` 3 harness setup errors ("agent cannot see tester"), logged and skipped.
- **L2 charter:** outcome: A1 closes with every scenario 5/5. Sufficient: `natural` 5/5 (bisect 2af44c8 vs 97fd768 first), `follow_tunnel` and `follow_ladder` 5/5, then one saved 5-rep suite; founder playtest when available. Validation: the harness only. Deferrable: planning speed beyond what fixes `natural` (R2), anything else in the backlog. Max 2-3 attempts per problem.
- **L2:** fix what L1 and the founder playtest exposed; close A1 (Done, or Verified if only founder criteria wait); make A4 Active and start slice S1 "Survive the night with me" with its own budget. At the end of L2, reassess regardless.

Last newly ticked A1 criterion: 2026-11-26 (swim pose seen by other players, commit 072989b).

Since the last verified suite (e5ce15b), recorded here late (the handoff skipped them; found by the cold-start review `docs/reviews/2026-11-26-cold-start-resume.md`):
- 2af44c8 sprint packet fix: the server and other clients see sprinting and swim pose 3 (another client saw it on 223/419 submerged ticks in one follow_swim run). No `bench/` summary was saved for it, so the ticked "other players see it sprint and swim" criterion lacks committed evidence: the next saved `follow_swim` run fixes that (its `seen` field records it).
- 97fd768 cliff dives: planner allows drops > 3 blocks only into water deep and wide enough for the fall; fall guard judges where a long fall ends; follow plans to an airborne target's landing; new `cliff` arena with `cliff_dive`, `cliff_shallow`, `follow_dive` scenarios (23 scenarios now). Commit-time result: 3/3, 3/3, 4/4. An interrupted 5-rep run (`artifacts/movement/2026-11-26T17-27-49-660Z-dive5`, local only, no summary) shows all three 5/5 with 0 hp: a lead, not evidence.
- a0362ba / 903cfd5 / c9a0ecb: harness uses its own bot names and refuses while players are online; clearer arena and duplicate-login messages.

- **L2 progress (2026-11-26, mission 2 of 2, in progress):**
  - `natural` regression: bisected (Verified, local runs): 5/5 at 2af44c8 (`artifacts/movement/...-bis2af`), so 97fd768 (cliff dives). Cause from traces: the planner dove 19 blocks into a cave pool on the hillside and the controller stalled on a cramped diagonal spiral out; every stuck replan chose the same step. Fix cb99362: dives cost +12 in A* (taken only when they save a real detour) and at stuck level 2 the next node is excluded for the rest of the goal. Result (local, not saved): `natural` 5/5 (8-15 s), `cliff_dive`/`cliff_shallow`/`follow_dive` 5/5, 0 hp (`...-natfix2`). One rep still dove and recovered via the exclusion; a DIVE_COST of 20 is untested.
  - `follow_tunnel` trailing: cause from the L1 traces: at each tunnel corner the bot held W while the camera swung up to 180 degrees and walked a loop in the corner cell for 2-4.5 s. Fix d67def4: beyond 75 degrees of heading error travel presses the WASD sector towards the aim. Unit test reproduces it (fails on the old code). In-world (local, `artifacts/movement/2026-11-26T21-38-27-741Z-turn1`, at 6530c31): `follow_tunnel` 4/4 bot runs pass, gap p95 7.0-8.5 (was 8-16); rep 2 left no result (harness error, skipped); `under_tunnel`, `corridor`, `obstacles` 5/5 unchanged.
  - `follow_ladder` 4/5 (fail was p95 9.08 vs limit 9): L1 samples show ~1.5 s at the ladder top pushing forward without jump (ladder mode let go). Hypothesis: an off-path replan left one node in the ladder column at our level with the exit above. 5ee60ab keeps ladder mode climbing in that case. In-world (same run): `follow_ladder` 5/5, p95 6.4-7.6 (was 6.6-9.1); `under_ladder` 5/5.

- **L2 result (mission 2 of 2 used):** saved suite `bench/movement/2026-11-26T21-46-26-988Z-full5.json` at 6530c31: **163/165** (L1 155/165); table in `docs/benchmarks/movement.md`. Now 5/5: `follow_ladder`, `follow_swim`, every come-here lane, follow stairs/door/cave. Still open: `natural` 4/5 and `follow_tunnel` 4/5. Not ticked: "every scenario 5/5" and the underground criterion (both need `follow_tunnel` 5/5; the first also `natural`).
  - `natural` failure modes (3 attempts used this session, stopped per the bounded-attempts rule): (a) the 2 hp rep: the path is a staircase of 3-block drops and 1-block rises; a decision aimed 4 nodes ahead (j=15 from cursor 11, sprint), the sim predicted it stays on the ledge, reality cut the ledge corner by centimetres and fell 5 blocks; the fall guard fired only once airborne (traced repro: `artifacts/movement/2026-11-26T22-32-52-648Z-dive25`, rep 7). (b) the cave-pool dive is still sometimes chosen with DIVE_COST 12 and can end `stuck` (~1/8 locally, `...-nathp` rep 4); DIVE_COST 25 stops the cliff dive (`cliff_dive` 0/8), so the cost alone can't separate them.
  - `follow_tunnel`: no corner stalls left (collision-stall ticks 1-5 per rep); the gap p95 is 6.9-9.2 against a limit of 9, a margin issue rather than a visible defect.
- **Mission budget reassessment (ROADMAP rules 9-10):** budget used up. Open P0s keep A1 open: re-budget **1 further mission (L3)** for (a) and (b) and the tunnel margin, then close A1 and start S1. P1/P2: nothing new deferred. Founder playtest still pending (the founder was online 2026-11-26 ~21:15-21:38; no feedback in the repo yet).
- **L3 charter:** outcome: `natural` and `follow_tunnel` 5/5 in a saved suite. Sufficient: (a) lookahead must not skip a node that is a drop landing or a 1-block-wide ledge (land on it first), or the fall guard checks the planned landing column; (b) a dive needs the pool to be enterable from walking terrain without a cramped climb, e.g. only allow dives whose water connects to a surface cell next to standable ground at water level within ~4 blocks (check `cliff_dive` still dives); tunnel: look at where the gap peaks before tuning. Validation: `natural` x10 traced, `cliff_*`/`follow_dive` x5, then the saved suite. Max 2 attempts each.

Next action (in priority order; mission L3, charter above):
1. (L3, P0) `natural` (a) ledge-corner fall and (b) cave-pool dive; repro commands: `LOCO_TRACE=1 npm run movement -- --impl ours --scenario natural --reps 10`, check `cliff_dive,cliff_shallow,follow_dive --reps 5`.
2. (L3, P0) `follow_tunnel` gap margin (p95 up to 9.2 vs 9).
3. (L3) Saved 5-rep full suite; tick "every scenario 5/5" and the underground criterion if they hold; close A1 (Done, or Verified if only founder criteria wait); start slice S1 (A4 Active; `[decision]` for model provider and budget).
4. Founder playtest feedback: record with the `playtest-feedback` workflow when it arrives.
Done in L1 (don't repeat): the 5-rep full suite (`bench/movement/2026-11-26T20-02-06-390Z-full5.json`), the underground arena, doors and ladders.
Deferred, not scheduled (ROADMAP backlog, with triggers): planning speed and the move-generator data-path rewrite (R2), head-vs-travel on `natural` (R1), human recordings (R3, also settles R7 sprint-swim speed).

## Product direction (2026-11-26)
The founder expanded the vision (VISION: ambition, Human/Expert/Unrestrained modes, Dragon Run, resource acquisition, architect pipeline, PvP, parkour, mastery). Integrated into ROADMAP (Gate B flagship milestones B9-B12, Gate D mastery, slices S5-S8, A4 goal-based tasks and play-style profile), ARCHITECTURE (intelligence layers, early foundations, reuse/build/research) and EVALUATION (levels L1-L5, status vocabulary, Dragon Run). No code changes needed; the sequence stays A1 close-out -> S1. The most consequential early design is S1's task model (goals with completion predicates, persistable): every flagship capability is a goal tree on it.

## Agent independence (2026-11-26, commits d8685e8+)
Any coding agent can resume from the repo alone: `AGENTS.md` is the canonical instruction file (CLAUDE.md imports it), workflows are Agent Skills in `.agents/skills/` (symlinked for Claude Code), `npm run resume` / `npm run handoff` replace the Claude-only hook logic (the hooks call them), `npm run setup` bootstraps a fresh clone. Verified: fresh clone from origin with a bare PATH passes `npm run setup && npm run check`; resume/handoff/stop-guard exercised (clean, dirty, `stop_hook_active`, no-jq paths). Cold-start dry run (a fresh agent given only the repo, told to ignore CLAUDE.md/.claude) found the active milestone and a sound first action; its 20 findings were fixed or recorded (`docs/reviews/2026-11-26-cold-start-resume.md`). `npm run resume` now lists players online and flags a STATUS older than code commits; `npm run handoff` fails on a malformed roadmap or a STATUS stale across 3+ code commits (backtest: it would have caught the stale handoff at c9a0ecb). Not verified: Linux, a second machine, non-Claude agents firsthand (none installed), and the Claude Code hooks/skills in a new live session (check at the next session start: output starts with `## Project state` and `/next-mission`, `/independent-review` are listed; then tick A0 "Agent independence"). Decision and sources: DECISIONS 2026-11-26 "Agent independence".

## Verified results (2026-11-26 evening, commit e5ce15b; predates 2af44c8 and 97fd768, see above)
- `npm run check`: roadmap check, tsc, 18/18 TS unit tests, cargo fmt/clippy/test clean.
- `npm run movement -- --impl ours --reps 5`: 100/100 (the 20 scenarios that existed then). Stock pathfinder `--reps 2`: 28/40. Table: `docs/benchmarks/movement.md`.
- Forest following fixed: gap p95 4.2-4.6 (was 7.6-12), collision ticks ~0-20, lag-stop 0 in all reps. Cause: direct pursuit only simulated to the target's current spot (~2 blocks), so trunks were seen too late; now it simulates 0.8 s chasing the target's predicted motion and weaves (drop the hop under low leaves, then 15-60 deg heading offsets). Plus: a plan keeps its start block when we drifted while planning; the path fallback uses our own block at cursor -1.
- Swimming: `follow_swim` 5/5 (dives with the tester 85-88% of the time, sprint-swims ~11 s, keeps p95 5.2-5.7 blocks outside breath trips, min oxygen 5, 0 hp lost). Stock pathfinder trails 14-15 blocks on the surface.
- Breath: `breath_pocket` 5/5 (idle on the pool floor under a roof, breathes in the sealed pocket above with ~3 s spare instead of swimming to open water); stock drowns (19.8 hp lost).
- Unit tests cover the swim physics (speed, dive, rise, sneak-sink) and the breath module (surface round a roof, pocket preference, door, budget with respiration/effects, policy clamping, reflex timing, search cost ~2-3 ms in open ocean).

## How it works (short)
Movement: time-sliced A*; each decision simulates candidate inputs with prismarine-physics and commits to the fastest safe one; fall guard every tick; camera is a rate-limited spring. Follow pursues directly (with weaving) when a 0.8 s simulation is clear, otherwise path mode. Swimming: `patchSwimming` adds vanilla 1.13+ swimming to the physics; in water with a submerged target the controller swims in 3D (sneak to dive, sprint-swim, yaw/pitch fan round walls, eases off near the follow distance). Breath (`breath.ts`, see ARCHITECTURE "Breath"): every tick before any task; air left vs. route time to the cheapest air source (flood fill: surface, pockets, doors, bubble columns; straight-up probe); goes with a reserve, tops up only if staying under, refills, hands back. Higher layers get `breath.status()` and a clamped `breath.setPolicy()`.

## Known limitations
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); bubble-column breathing untested in-world; sprint-swim speed vs wiki unresolved.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- `natural` hillside is bimodal (8-15 s) depending on route; old controller was the same.
- Follow tests use scripted testers; no human reference runs yet.
- Chat is a keyword parser (`adapter/src/commands.ts`). Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`) because the area's cold biome froze open water; benchmark rows for `water` before this were on ice and are void.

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

## Runner
- Handoff check 1 (2026-11-26 16:01): next action found = (L1) re-verify the movement suite after 2af44c8 + 97fd768 with `npm run movement -- --impl ours --reps 5 --save-summary --label full5` when nobody is online, then update benchmarks and ROADMAP A1 evidence; npm run check passed.

## Open branches
None. `main` is the trunk.

## Resume notes
- Session start: `npm run resume` prints git state, signs of interrupted work, the roadmap snapshot and this file (Claude Code runs it as a SessionStart hook). Before stopping, `npm run handoff` must pass (Claude Code's Stop hook enforces it). Procedure: AGENTS.md "Continue the current mission".
- Harness: `npm run movement -- --impl ours,baseline --scenario <names> --reps N [--save-summary] [--label x]`; `LOCO_TRACE=1` adds per-decision traces and `steer` / `swim_steer` / `breath` events. One harness at a time (lock in `.local/`); `npm run arena` also needs the server free of a harness run. Arenas at x=3000, y=140, z=3000+80k.
- Rust: npm scripts find cargo through `scripts/cargo.sh` (PATH, `~/.cargo/bin`, Homebrew rustup); no PATH edits needed.
