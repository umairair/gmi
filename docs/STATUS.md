# Current project state

Roadmap: `docs/ROADMAP.md` (run `npm run roadmap` for gate readiness). Active milestone: **A1 Human-like locomotion** (Gate A, Playable Alpha). This file is the session handoff; milestone criteria and evidence live in the roadmap.

## Milestone 1 — human-like locomotion (IN PROGRESS, playable)
Our own locomotion controller (`adapter/src/locomotion/`) replaces mineflayer-pathfinder's executor; Pathfinder's A* and move generator are kept as a library. The agent (`npm run bot`) uses it for come / follow / go-to / stop. A reproducible movement harness compares it against stock Pathfinder.

Next action: founder playtest (instructions below), then in priority order:
1. Forest following: path-mode collision stalls (~10 ticks against a trunk right after resuming) make follow_forest pass 1/2 in the final run (gap p95 7.9-10). Trace with `LOCO_TRACE=1 npm run movement -- --impl ours --scenario follow_forest --reps 3`.
2. Planning cost on long natural routes (24 us/node, median 100 ms, max 354 ms for 30-120 blocks): JS data-path rewrite of the move generator over `getBlockStateId` + walkability tables before considering Rust (DECISIONS has the triggers).
3. Record founder human runs per arena (`npm run record-human`) and add them to `docs/benchmarks/movement.md`.
4. Taste follow-ups from the playtest; camera on zig-zag hillside descents (p95 ~17 deg/tick) is a candidate.

## Verified results
2026-11-26, final run at commit 8c81387 (`bench/movement/*full4.json`, table in `docs/benchmarks/movement.md`):
- `npm run check`: tsc clean, 10/10 TS unit tests, cargo fmt/clippy/test clean.
- `npm run movement`, 17 scenarios x 2 reps: ours 35/36, stock Pathfinder 28/36. Ours is faster everywhere it travels: flat 12.9 s vs 16.1 (sprint-jumping 84% of ticks vs 0), forest 13.4 vs 17.1, hills 16.8 vs 20.7, obstacles 16.4 vs 20.1, blocked-route reroute 14.1 vs 17.2, natural hillside 9.0 vs 13.8, 120-block cross-country 24.4 vs 33.2. No health lost in any of our runs (stock lost health on the long route). Unreachable goals: ours gives up in ~8 s, stock never does. Hungry (food <= 6): ours walks, stock sprints (against the vanilla rule).
- Following: field gap p50 3.0 / p95 4.8 blocks, 0 lag-stop ticks (stock 6.2 / 10.1, 85 ticks); forest 1/2 (see next action 1).
- Head direction tracks travel (median 0-4.5 degrees off; stock 26 degrees on the hillside). Tick processing p95 1-6 ms of the 50 ms tick.
- `npm run smoke`: passes (come-here 7.6-13.3 s depending on spawn placement, was 12.7-14.3 s); one earlier run hit the harness's spreadplayers separation check (pre-existing flake).
- Root cause of the old ~2 b/s and the upstream defects found: `docs/research/locomotion.md`.

## How it works (one paragraph)
Single owner of keys + camera per bot. Plans are time-sliced A* (6 ms/tick moving, 18 ms idle) with a per-search block cache. Each decision simulates aiming 0-18 nodes ahead with sprint-jump / sprint / walk in prismarine-physics and commits to the fastest safe option (no collision, inside a corridor around the path, no fall over 3 blocks, no lava). A fall guard re-simulates the live inputs every tick. Camera = critically damped spring with rate/acceleration limits (mouse-like turns); looks at chest height a few blocks down the path; faces the player on arrival. Follow pursues directly when a simulated straight run is safe, otherwise replans in the background without stopping; pace = target speed + gap error (walk/sprint/sprint-jump). Hazard/ledge nodes forbid sprint-jumping, 1-wide bridges force walking, food <= 6 forbids sprinting.

## Known limitations
- Planning a long natural route can take up to ~0.35 s CPU (spread over ticks); after 200 ms the bot sets off along the best partial route.
- Forest following still has occasional collision stalls in path mode (see next action 1).
- prismarine-physics needed a runtime collision patch (`physics-fix.ts`); other fidelity gaps may exist (sneak edge logic is documented as non-vanilla upstream).
- No human reference run recorded yet; follow tests use a scripted tester.
- Chat understanding is a keyword parser (`adapter/src/commands.ts`).
- Rust crate is a placeholder by decision (DECISIONS 2026-11-26: no Rust in locomotion yet, with triggers).
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.

## Founder playtest (about 10 minutes)
```
npm run server:start
npm run bot                      # LOCO=baseline npm run bot  -> stock Pathfinder, for comparison
```
Minecraft launcher: release 1.21.11 -> Multiplayer -> Direct Connect `localhost`. Then:
1. In open terrain say `come here` from 20-40 blocks, then `follow me` and walk, sprint, stop, sprint-jump, weave through trees. `stop` ends it.
2. Arenas: `npm run arena -- --player <YourName> --arena forest` (also flat, hills, obstacles, corridor, field, water, gaps, hazards; `--list`). The command prints a `go to x y z` for the far end.
3. Optional reference: `npm run record-human -- --player <YourName> --arena flat --save` and run to the gold block.
Questions: does its running and turning read as a player who knows the game, or as a bot? While following, is the distance and pace comfortable, or does it crowd/lag you?

## Founder decisions needed
None. Taste feedback from the playtest is the next input.

## Open branches
None. `main` is the trunk.

## Resume notes
- Session start: a SessionStart hook prints git state and this file; a Stop hook blocks ending a turn with uncommitted/unpushed work.
- 2026-11-26: the local folder had lost `.git`; it was re-attached to `origin/main` (contents were identical). Another session briefly committed in-flight files as `1feb59f` (wip); superseded by later commits.
- Harness: `npm run movement -- --impl ours,baseline --scenario <names> --reps N [--save-summary]`; `LOCO_TRACE=1` adds per-decision candidate traces to the raw JSON. Only one harness may use the server at a time (lock in `.local/`). Arenas live at x=3000, y=140, z=3000+80k in the disposable world.
