# Current project state

## Milestone 1 — human-like locomotion (IN PROGRESS, playable)
Our own locomotion controller (`adapter/src/locomotion/`) replaces mineflayer-pathfinder's executor; Pathfinder's A* and move generator are kept as a library. The agent (`npm run bot`) uses it for come / follow / go-to / stop. A reproducible movement harness compares it against stock Pathfinder.

Next action: founder playtest (instructions below), then in priority order:
1. Planning latency on long natural routes (A* up to 290 ms for 120 blocks): rewrite the move generator's data path in JS over `getBlockStateId` + walkability tables (no Rust yet; see DECISIONS), and/or start walking toward the goal while a long plan computes.
2. Hunger/energy scenario in the harness (food <= 6 walk rule and conservation are implemented, not yet tested in world).
3. Record one founder human run per arena (`npm run record-human`) and compare against the bot in `docs/benchmarks/movement.md`.
4. Idle/attention behaviour beyond facing the speaker; water exits (still ~9 collision ticks).

## Verified results
2026-11-26 (commits edce73b..cd0b85e on `main`; numbers in `docs/benchmarks/movement.md`):
- `npm run check`: tsc clean, 8/8 TS unit tests, cargo fmt/clippy/test clean.
- `npm run movement` (16 scenarios x 2 reps x 2 impls at edce73b, `bench/movement/*full2.json`): ours 30/32 (follow_forest gap p95 > 9, fixed in cd0b85e); baseline 28/32 (follow_field gap too large, unreachable never gives up). Ours is faster in every travel scenario: flat 13.0 s vs 16.1 s (sprint-jumping 84% of ticks vs 0%), forest 13.6 vs 17.1, hills 16.9 vs 20.7, natural hillside 8.4 vs 13.3, no health lost in any run, head direction within 0-3 deg of travel (baseline natural 27 deg).
- Follow v2 (cd0b85e): follow_field 3/3, gap p50 ~3.0 / p95 4.9-5.6 blocks; follow_forest 3/3, p95 5.6-7.8 (baseline field p50 6.3 / p95 10.3).
- `npm run smoke`: 5/6 passes; come-here 10.0-10.9 s (was 12.7-14.3 s). The other run hit the harness's teleport-separation check (pre-existing spreadplayers flake).
- Root cause of the old ~2 b/s: route shape plus Pathfinder's node-centre stop-and-go executor, no sprint-jumping, water-exit stall, and 3D distance/time reported as speed (`docs/research/locomotion.md`).

## How it works (one paragraph)
Single owner of keys + camera per bot. Plans are time-sliced A* (6 ms/tick moving, 18 ms idle) with a per-search block cache. Each decision simulates aiming 0-18 nodes ahead with sprint-jump / sprint / walk in prismarine-physics and commits to the fastest safe option (no collision, inside a corridor around the path, no fall over 3 blocks, no lava). A fall guard re-simulates the live inputs every tick. Camera = critically damped spring with rate/acceleration limits (mouse-like turns); looks at chest height a few blocks down the path; faces the player on arrival. Follow pursues directly when a simulated straight run is safe, otherwise replans in the background without stopping; pace = target speed + gap error (walk/sprint/sprint-jump). Hazard/ledge nodes forbid sprint-jumping, 1-wide bridges force walking, food <= 6 forbids sprinting.

## Known limitations
- Planning a long natural route can take up to ~0.3 s CPU (spread over ticks); the bot turns toward the goal meanwhile but does not walk.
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
