# Current project state

Roadmap: `docs/ROADMAP.md` (run `npm run roadmap` for gate readiness). Active milestone: **A1 Human-like locomotion** (Gate A, Playable Alpha), 10/17 criteria met. This file is the session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`); milestone criteria and evidence live in the roadmap.

## Milestone A1 — human-like locomotion (IN PROGRESS, playable)
Our controller (`adapter/src/locomotion/`) owns keys and camera; mineflayer-pathfinder's A* and move generator are a library. The agent (`npm run bot`) uses it for come / follow / go-to / stop, swims after players underwater, and manages its breath as a reflex.

Next action (in priority order):
1. Founder playtest of swimming + breath (script below); record feedback with the `playtest-feedback` workflow.
2. Planning cost (A1 open criterion): the harness now records every plan (commit d4c9e4f). Measure with `npm run movement -- --impl ours --scenario natural_long,natural --reps 5 --save-summary --label plan5` then `npx tsx scripts/movement/report.ts bench/movement/<run>.json` (pooled planning table at the end); not yet run because the founder was online (the harness correctly refused). Then the JS data-path rewrite of the move generator (per-state tables over `getBlockStateId`, like `stateWorld` in `sim.ts`) before considering Rust (DECISIONS has triggers).
3. Underground/interior arenas (1x2 tunnels, stairs down, doors, ladders, caves): A1 criterion and a prerequisite for mining (A6).
4. Head-vs-travel on the `natural` hillside (p50 5.1 > 5): camera on zig-zag descents.
5. Founder human recordings (`npm run record-human`, incl. a swim in `pool`) to settle the sprint-swim speed question (ours ~3.9 b/s vs wiki ~5.6).

## Agent independence (2026-11-26, commits d8685e8+)
Any coding agent can resume from the repo alone: `AGENTS.md` is the canonical instruction file (CLAUDE.md imports it), workflows are Agent Skills in `.agents/skills/` (symlinked for Claude Code), `npm run resume` / `npm run handoff` replace the Claude-only hook logic (the hooks call them), `npm run setup` bootstraps a fresh clone. Verified: fresh clone from origin with a bare PATH passes `npm run setup && npm run check`; resume/handoff/stop-guard exercised (clean, dirty, `stop_hook_active`, no-jq paths). Not verified: Linux, a second machine, non-Claude agents firsthand (none installed). Decision and sources: DECISIONS 2026-11-26 "Agent independence".

## Verified results (2026-11-26 evening, commit e5ce15b)
- `npm run check`: roadmap check, tsc, 18/18 TS unit tests, cargo fmt/clippy/test clean.
- `npm run movement -- --impl ours --reps 5`: 100/100 (20 scenarios). Stock pathfinder `--reps 2`: 28/40. Table: `docs/benchmarks/movement.md`.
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
Questions: does its swimming look like a player using the swim mechanic? Do its breath trips look sensible (timing, where it goes)?

## Founder decisions needed
None. Taste feedback from the swimming playtest is the next input.

## Open branches
None. `main` is the trunk.

## Resume notes
- Session start: `npm run resume` prints git state, signs of interrupted work, the roadmap snapshot and this file (Claude Code runs it as a SessionStart hook). Before stopping, `npm run handoff` must pass (Claude Code's Stop hook enforces it). Procedure: AGENTS.md "Continue the current mission".
- Harness: `npm run movement -- --impl ours,baseline --scenario <names> --reps N [--save-summary] [--label x]`; `LOCO_TRACE=1` adds per-decision traces and `steer` / `swim_steer` / `breath` events. One harness at a time (lock in `.local/`); `npm run arena` also needs the server free of a harness run. Arenas at x=3000, y=140, z=3000+80k.
- Rust: npm scripts find cargo through `scripts/cargo.sh` (PATH, `~/.cargo/bin`, Homebrew rustup); no PATH edits needed.
