# Movement benchmarks

Proxies for "moves like an experienced player", measured in reproducible arenas on the local
1.21.11 server (`npm run movement`). Raw per-tick traces stay in `artifacts/movement/` (gitignored);
summaries are committed in `bench/movement/`. Report: `npx tsx scripts/movement/report.ts <summary>`.

Reference speeds (vanilla mechanics, flat ground): walk 4.3 b/s, sprint 5.6 b/s, continuous
sprint-jumping ~7.1 b/s. No recorded human run yet: `npm run record-human` exists for the founder.

## Metric definitions
- progress b/s: straight-line start-to-end distance / time (route-shape bound in corridor/natural).
- stops: >= 3 ticks under 0.5 b/s before arrival. collision ticks: ticks pressed against a block.
- sprint-jump %: ticks at >= 6.3 b/s. cam yaw p95: per-tick change of the yaw the *server* received.
- head-vs-travel: angle between the server-visible head yaw and the direction of travel (p50).
- tick ms: time spent in physicsTick listeners (all plugins + controller) per 50 ms tick.
- follow gap: horizontal distance to the moving tester; lag-stop: ticks idle while it moved away.

## 2026-11-26 evening — after forest weaving, swimming and breath (arenas pinned to plains: real water)
Ours: 20 scenarios x 5 reps, 100/100 passed. Stock mineflayer-pathfinder: x 2 reps, 28/40 (fails hungry, follow_field, follow_swim, breath_pocket (drowns), unreachable, natural_long). Ours is faster than stock on every scenario stock completes (water 12.1 vs 12.8 s, natural 10.2 vs 13.8 s; others as before). follow_swim gap p95 16 includes surfacing for air while the tester has water breathing; gap while not breathing is p95 5.2-5.7 (all 5 reps).

Run `2026-11-26T16-04-51-942Z-swim5` at commit `e5ce15b`, darwin-arm64, Node v24.13.0, Minecraft 1.21.11. Medians over repetitions.
| scenario | impl | pass | time s | progress b/s | stops | collision ticks | sprint-jump % | cam yaw p95 deg/t | head-vs-travel p50 deg | tick ms p95 | hp lost | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | ours | 5/5 | 12.9 | 6.7 | 0 | 0 | 84 | 0 | 0 | 1.8 | 0 |  |
| turnaround | ours | 5/5 | 13.7 | 6.4 | 0 | 0 | 77 | 1.5 | 0.3 | 1.8 | 0 |  |
| diagonal | ours | 5/5 | 11 | 6.6 | 0 | 0 | 79 | 0 | 0 | 2.4 | 0 |  |
| corridor | ours | 5/5 | 19.6 | 2.3 | 0 | 2 | 50 | 8 | 0.9 | 2.7 | 0 |  |
| forest | ours | 5/5 | 13.4 | 6.9 | 0 | 1 | 83 | 0.5 | 0.2 | 2.3 | 0 |  |
| hills | ours | 5/5 | 16.8 | 5.3 | 0 | 3 | 30 | 0 | 0 | 3.5 | 0 |  |
| obstacles | ours | 5/5 | 16.4 | 5.5 | 0 | 5 | 40 | 4.4 | 0.8 | 3.4 | 0 |  |
| water | ours | 5/5 | 12.1 | 4.1 | 1 | 10 | 23 | 0 | 0 | 4.1 | 0 |  |
| gaps | ours | 5/5 | 9.2 | 6.5 | 0 | 0 | 72 | 0 | 0 | 2.1 | 0 |  |
| hazards | ours | 5/5 | 12.4 | 5.6 | 0 | 0 | 25 | 0 | 0 | 2.1 | 0 |  |
| hungry | ours | 5/5 | 21 | 4.2 | 0 | 0 | 0 | 0 | 0 | 1.7 | 0 |  |
| approach | ours | 5/5 | 7.2 | 6.1 | 0 | 0 | 70 | 6.8 | 0.1 | 2.2 | 0 |  |
| follow_field | ours | 5/5 | 35.0 | 0.3 | 4 | 0 | 8 | 3.7 | 0.3 | 1.0 | 0 | gap p50 3 / p95 5.2, lag-stop 0 ticks |
| follow_forest | ours | 5/5 | 24.6 | 3.7 | 2 | 0 | 5 | 4.1 | 1.4 | 1.4 | 0 | gap p50 3.3 / p95 4.4, lag-stop 0 ticks |
| follow_swim | ours | 5/5 | 29.3 | 1.1 | 4 | 6 | 0 | 4.7 | 3.6 | 5.8 | 0 | gap p50 5.0 / p95 16.2, lag-stop 43 ticks |
| breath_pocket | ours | 5/5 | 14.3 | 0 | 1 | 0 | 0 | 18.5 | 0 | 4.9 | 0 |  |
| blocked | ours | 5/5 | 14 | 6.3 | 0 | 0 | 68 | 3.5 | 0.8 | 3.7 | 0 |  |
| unreachable | ours | 5/5 | 8.1 | 5.4 | 1 | 21 | 61 | 0 | 0 | 6.4 | 0 |  |
| natural_long | ours | 5/5 | 25.5 | 4.6 | 0 | 4 | 24 | 8.9 | 4.0 | 4.3 | 0 |  |
| natural | ours | 5/5 | 10.2 | 1.3 | 0 | 16 | 2 | 18.0 | 5.1 | 3.1 | 0 |  |

Run `2026-11-26T16-35-13-747Z-base2` at commit `ab5e7ca` (dirty), darwin-arm64, Node v24.13.0, Minecraft 1.21.11. Medians over repetitions.
| scenario | impl | pass | time s | progress b/s | stops | collision ticks | sprint-jump % | cam yaw p95 deg/t | head-vs-travel p50 deg | tick ms p95 | hp lost | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | baseline | 2/2 | 16.1 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.5 | 0 |  |
| turnaround | baseline | 2/2 | 16.1 | 5.4 | 0 | 0 | 0 | 8.6 | 0 | 0.5 | 0 |  |
| diagonal | baseline | 2/2 | 13.7 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.7 | 0 |  |
| corridor | baseline | 2/2 | 22.6 | 2.0 | 0 | 15 | 0 | 8.6 | 0 | 0.6 | 0 |  |
| forest | baseline | 2/2 | 17.1 | 5.4 | 0 | 3 | 0 | 8.6 | 0 | 0.5 | 0 |  |
| hills | baseline | 2/2 | 20.7 | 4.3 | 0 | 22 | 6 | 8.6 | 0 | 0.8 | 0 |  |
| obstacles | baseline | 2/2 | 20.1 | 4.5 | 0 | 15 | 1 | 8.6 | 0.9 | 0.8 | 0 |  |
| water | baseline | 2/2 | 12.8 | 3.8 | 1 | 5 | 0 | 0 | 0 | 0.6 | 0 |  |
| gaps | baseline | 2/2 | 10.9 | 5.4 | 0 | 0 | 3 | 0 | 0 | 0.5 | 0 |  |
| hazards | baseline | 2/2 | 12.9 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.5 | 0 |  |
| hungry | baseline | 0/2 | 16.1 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.5 | 0 | fail: arrived |
| approach | baseline | 2/2 | 8.5 | 5.2 | 0 | 0 | 0 | 8.6 | 0 | 0.8 | 0 |  |
| follow_field | baseline | 0/2 | 35 | 0.3 | 17 | 0 | 2 | 8.6 | 0 | 1.7 | 0 | gap p50 6.2 / p95 9.8, lag-stop 83 ticks; fail: route_complete |
| follow_forest | baseline | 2/2 | 24.5 | 3.5 | 6 | 15 | 1 | 8.6 | 3.4 | 2.4 | 0 | gap p50 6.4 / p95 8.3, lag-stop 27 ticks |
| follow_swim | baseline | 0/2 | 29.3 | 1.0 | 1 | 21 | 0 | 8.6 | 0.2 | 40.4 | 0 | gap p50 14.3 / p95 26.8, lag-stop 9 ticks; fail: route_complete |
| breath_pocket | baseline | 0/2 | 35.0 | 136 | 1 | 0 | 2 | 0 | 142 | 0.0 | 19.5 | fail: no_refill |
| blocked | baseline | 2/2 | 16.9 | 5.1 | 0 | 0 | 0 | 8.6 | 0.0 | 0.7 | 0 |  |
| unreachable | baseline | 0/2 | 30 | 1.5 | 1 | 0 | 0 | 0 | 0 | 0.4 | 0 | fail: timeout |
| natural_long | baseline | 0/2 | 32.9 | 3.5 | 0 | 50 | 3 | 8.6 | 1.9 | 0.8 | 1 | fail: arrived |
| natural | baseline | 2/2 | 13.3 | 0.8 | 1 | 50 | 2 | 8.6 | 21.5 | 1.0 | 0 |  |

## Correction (2026-11-26 16:00)
The `water` arena (and the area around it) sat in a cold biome and its pond had frozen: the `water` rows below were measured on ice, so they are void. Arenas are now pinned to plains; see the newer run for real water.

## 2026-11-26 (final for this milestone) — new controller vs stock mineflayer-pathfinder
17 scenarios x 2 repetitions. Ours 35/36 passed, stock 28/36. The run was flagged dirty because docs were edited while it ran; the code under test was commit 8c81387.

Run `2026-11-26T10-43-05-116Z-full4` at commit `8c81387` (dirty), darwin-arm64, Node v24.13.0, Minecraft 1.21.11. Medians over repetitions.

| scenario | impl | pass | time s | progress b/s | stops | collision ticks | sprint-jump % | cam yaw p95 deg/t | head-vs-travel p50 deg | tick ms p95 | hp lost | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | ours | 2/2 | 12.9 | 6.7 | 0 | 0 | 84 | 0 | 0 | 1.9 | 0 |  |
| flat | baseline | 2/2 | 16.1 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.6 | 0 |  |
| turnaround | ours | 2/2 | 13.7 | 6.4 | 0 | 0 | 77 | 1.5 | 0.3 | 2.0 | 0 |  |
| turnaround | baseline | 2/2 | 16.1 | 5.4 | 0 | 0 | 0 | 8.6 | 0 | 0.4 | 0 |  |
| diagonal | ours | 2/2 | 11 | 6.6 | 0 | 0 | 79 | 0 | 0 | 3.0 | 0 |  |
| diagonal | baseline | 2/2 | 13.7 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.7 | 0 |  |
| corridor | ours | 2/2 | 19.6 | 2.3 | 0 | 2 | 50 | 8 | 0.9 | 3.3 | 0 |  |
| corridor | baseline | 2/2 | 22.6 | 2.0 | 0 | 15 | 0 | 8.6 | 0 | 0.7 | 0 |  |
| forest | ours | 2/2 | 13.4 | 6.9 | 0 | 1 | 83 | 0.5 | 0.2 | 2.3 | 0 |  |
| forest | baseline | 2/2 | 17.1 | 5.4 | 0 | 3 | 0 | 8.6 | 0 | 0.5 | 0 |  |
| hills | ours | 2/2 | 16.8 | 5.3 | 0 | 3 | 30 | 0 | 0 | 4.1 | 0 |  |
| hills | baseline | 2/2 | 20.7 | 4.3 | 0 | 22 | 6 | 8.6 | 0 | 0.8 | 0 |  |
| obstacles | ours | 2/2 | 16.4 | 5.5 | 0 | 5 | 40 | 4.4 | 0.8 | 4.4 | 0 |  |
| obstacles | baseline | 2/2 | 20.1 | 4.5 | 0 | 15 | 1 | 8.6 | 0.9 | 0.7 | 0 |  |
| water | ours | 2/2 | 9 | 5.4 | 1 | 8 | 54 | 1.6 | 0.5 | 3.6 | 0 |  |
| water | baseline | 2/2 | 11.5 | 4.3 | 0 | 0 | 6 | 8.6 | 0.9 | 1.1 | 0 |  |
| gaps | ours | 2/2 | 9.2 | 6.5 | 0 | 0 | 72 | 0 | 0 | 2.3 | 0 |  |
| gaps | baseline | 2/2 | 10.9 | 5.4 | 0 | 0 | 3 | 0 | 0 | 0.5 | 0 |  |
| hazards | ours | 2/2 | 12.4 | 5.6 | 0 | 0 | 25 | 0 | 0 | 2.2 | 0 |  |
| hazards | baseline | 2/2 | 12.9 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.5 | 0 |  |
| hungry | ours | 2/2 | 21 | 4.2 | 0 | 0 | 0 | 0 | 0 | 2.0 | 0 |  |
| hungry | baseline | 0/2 | 16.1 | 5.4 | 0 | 0 | 0 | 0 | 0 | 0.5 | 0 | fail: arrived |
| approach | ours | 2/2 | 7.2 | 6.1 | 0 | 0 | 70 | 6.8 | 0.1 | 2.5 | 0 |  |
| approach | baseline | 2/2 | 8.5 | 5.2 | 0 | 0 | 0 | 8.6 | 0 | 0.8 | 0 |  |
| follow_field | ours | 2/2 | 35.0 | 0.3 | 3 | 0 | 5 | 3.6 | 0.3 | 1.0 | 0 | gap p50 3.0 / p95 4.8, lag-stop 0 ticks |
| follow_field | baseline | 0/2 | 35.0 | 0.4 | 17 | 0 | 2 | 8.6 | 0 | 3.0 | 0 | gap p50 6.2 / p95 10.1, lag-stop 85 ticks; fail: route_complete |
| follow_forest | ours | 1/2 | 24.6 | 3.6 | 2 | 20 | 10 | 8.2 | 2.2 | 1.4 | 0 | gap p50 3.9 / p95 7.9, lag-stop 0 ticks; fail: route_complete |
| follow_forest | baseline | 2/2 | 24.6 | 3.5 | 6 | 12 | 1 | 8.6 | 3.7 | 3.3 | 0 | gap p50 6.6 / p95 8.3, lag-stop 27 ticks |
| blocked | ours | 2/2 | 14.1 | 6.2 | 0 | 0 | 62 | 3.5 | 0.3 | 3.5 | 0 |  |
| blocked | baseline | 2/2 | 17.2 | 5.1 | 0 | 8 | 0 | 8.6 | 0.0 | 0.6 | 0 |  |
| unreachable | ours | 2/2 | 8.1 | 5.4 | 1 | 21 | 61 | 0 | 0 | 6.4 | 0 |  |
| unreachable | baseline | 0/2 | 30 | 1.5 | 1 | 0 | 0 | 0 | 0 | 0.4 | 0 | fail: timeout |
| natural_long | ours | 2/2 | 24.4 | 4.3 | 0 | 4 | 23 | 6.2 | 3.6 | 4.1 | 0 |  |
| natural_long | baseline | 0/2 | 33.2 | 3.5 | 0 | 30 | 2 | 8.6 | 2.8 | 0.9 | 1 | fail: arrived |
| natural | ours | 2/2 | 9 | 1.2 | 0 | 6 | 2 | 16.6 | 4.5 | 3.6 | 0 |  |
| natural | baseline | 2/2 | 13.8 | 0.7 | 2 | 44 | 3 | 8.6 | 25.7 | 4.6 | 0 |  |

Earlier run at edce73b (before follow v2, hazard and planner fixes): `bench/movement/*full2.json`.

Follow after follow v2 (commit cd0b85e, 3 reps each, our controller): follow_field 3/3, gap p50
2.9-3.0 / p95 4.9-5.6, tick p95 ~1.5 ms; follow_forest 3/3, gap p50 3.5-3.6 / p95 5.6-7.8.
Baseline follow_field gap p50 6.3 / p95 10.3 with 85 lag-stop ticks.

Smoke (`npm run smoke`, original route): come-here 10.0-10.9 s with the new controller (was 12.7-14.3 s);
5/6 passes, 1 harness-setup error (spreadplayers separation check, pre-existing flake).

## Cost of the computational pieces (`scripts/movement/bench-core.ts`, M4 Pro, warm JIT)
| piece | cost |
|---|---|
| `bot.blockAt` (Block object) | 0.35 us |
| `world.getBlockStateId` (number) | 0.06 us |
| one prismarine physics tick (cached world) | 1.55 us |
| A* (pathfinder move generator), natural terrain, 30-120 block goals | 18.8 us/visited node at edce73b; 24 us/node at 8c81387 after adding hazard-adjacency costs (median 100 ms, max 354 ms) |
| A* in sky arenas before/after bounding the landing scan | blocked replan 207 -> 48 ms, corridor plan 71 -> 19 ms |
| one physics tick after memoising minecraft-data | 1.30 us (mineflayer's own per-tick PlayerState also stops re-parsing versions) |
| controller decision (simulating ~10-30 candidates) | p95 2-6 ms per decision, not every tick |

## Root cause of the original "~2 blocks/s"
See `docs/research/locomotion.md`. Summary: route shape (efficiency 0.46 over a hill and a
19-block water drop), node-centre stop-and-go, no sprint-jumping, a water-exit stall, and
3D distance over time reported as speed.

## Known limitations of these measurements
- Two to three repetitions per scenario; the server and bots share one machine.
- The follow "human" is a scripted tester (direct steering in the field, stock pathfinder in the forest).
- Speed and smoothness are proxies: founder playtest is the judge of feel.

## 2026-11-26 L1 full suite (33 scenarios x 5)

Run `2026-11-26T20-02-06-390Z-full5` at commit `f74d562`, darwin-arm64, Node v24.13.0, Minecraft 1.21.11. Medians over repetitions.

| scenario | impl | pass | time s | progress b/s | stops | collision ticks | sprint-jump % | cam yaw p95 deg/t | head-vs-travel p50 deg | tick ms p95 | hp lost | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | ours | 5/5 | 12.9 | 6.7 | 0 | 0 | 84 | 0 | 0 | 1.6 | 0 |  |
| follow_dive | ours | 5/5 | 8.4 | 1.1 | 1 | 0 | 1 | 0 | 0 | 4.1 | 0 | gap p50 2.0 / p95 3.8, lag-stop 0 ticks |
| cliff_dive | ours | 5/5 | 3.5 | 2.5 | 0 | 0 | 0 | 21.4 | 0 | 4.8 | 0 |  |
| cliff_shallow | ours | 5/5 | 8.8 | 1.1 | 0 | 0 | 19 | 7.5 | 5.0 | 3.0 | 0 |  |
| turnaround | ours | 5/5 | 13.7 | 6.4 | 0 | 0 | 77 | 1.5 | 0.3 | 1.9 | 0 |  |
| diagonal | ours | 5/5 | 11 | 6.6 | 0 | 0 | 79 | 0 | 0 | 2.6 | 0 |  |
| corridor | ours | 5/5 | 19.6 | 2.3 | 0 | 2 | 50 | 8 | 0.9 | 3.0 | 0 |  |
| forest | ours | 5/5 | 13.4 | 6.9 | 0 | 1 | 83 | 0.5 | 0.2 | 2.0 | 0 |  |
| hills | ours | 5/5 | 16.8 | 5.3 | 0 | 3 | 30 | 0 | 0 | 3.6 | 0 |  |
| obstacles | ours | 5/5 | 16.4 | 5.5 | 0 | 5 | 40 | 4.4 | 0.8 | 3.4 | 0 |  |
| water | ours | 5/5 | 12.2 | 4.1 | 1 | 10 | 23 | 0 | 0 | 3.8 | 0 |  |
| gaps | ours | 5/5 | 9.2 | 6.5 | 0 | 0 | 72 | 0 | 0 | 2.7 | 0 |  |
| hazards | ours | 5/5 | 12.4 | 5.6 | 0 | 0 | 25 | 0 | 0 | 1.9 | 0 |  |
| hungry | ours | 5/5 | 21 | 4.2 | 0 | 0 | 0 | 0 | 0 | 1.6 | 0 |  |
| approach | ours | 5/5 | 7.2 | 6.1 | 0 | 0 | 70 | 6.8 | 0.1 | 2.6 | 0 |  |
| follow_field | ours | 5/5 | 35.0 | 0.3 | 3 | 0 | 7.0 | 3.5 | 0.5 | 1.2 | 0 | gap p50 3.1 / p95 5.6, lag-stop 0 ticks |
| follow_forest | ours | 5/5 | 24.6 | 3.6 | 3 | 5 | 6 | 5.4 | 1.9 | 1.4 | 0 | gap p50 3.4 / p95 4.9, lag-stop 0 ticks |
| follow_swim | ours | 2/5 | 29.3 | 1.1 | 4 | 3 | 0 | 4.9 | 3.1 | 7.3 | 0 | gap p50 5.1 / p95 15.1, lag-stop 40 ticks; fail: error: agent cannot see tester |
| breath_pocket | ours | 5/5 | 14 | 0 | 1 | 0 | 0 | 18.5 | 0 | 8.0 | 0 |  |
| blocked | ours | 5/5 | 13.8 | 6.3 | 0 | 1 | 72 | 3.0 | 0.2 | 6.7 | 0 |  |
| unreachable | ours | 5/5 | 8.2 | 5.4 | 1 | 21 | 61 | 0 | 0 | 8.1 | 0 |  |
| natural_long | ours | 5/5 | 24.6 | 4.7 | 0 | 4 | 31 | 6.1 | 4.6 | 4.5 | 0 |  |
| natural | ours | 2/5 | 19.1 | 0.4 | 2 | 157 | 1 | 20.0 | 13.4 | 2.7 | 0 | fail: timeout, failed:stuck |
| under_tunnel | ours | 5/5 | 11.5 | 4.5 | 0 | 61 | 43 | 28.3 | 0.2 | 2.3 | 0 |  |
| follow_tunnel | ours | 2/5 | 13.9 | 3.6 | 1 | 59 | 17 | 17.1 | 0.5 | 1.9 | 0 | gap p50 4.1 / p95 12.3, lag-stop 3 ticks; fail: route_complete |
| under_stairs | ours | 5/5 | 9.2 | 3.1 | 5 | 68 | 12 | 21.1 | 0.2 | 2.4 | 0 |  |
| follow_stairs | ours | 5/5 | 13 | 2.0 | 6 | 41 | 2 | 12.3 | 0.6 | 1.7 | 0 | gap p50 2.9 / p95 7.8, lag-stop 6 ticks |
| under_door | ours | 5/5 | 3.4 | 7.3 | 0 | 0 | 73 | 0 | 0 | 2.8 | 0 |  |
| follow_door | ours | 5/5 | 8.8 | 2.8 | 1 | 0 | 1 | 0 | 0 | 0.8 | 0 | gap p50 2.9 / p95 3.5, lag-stop 0 ticks |
| under_ladder | ours | 5/5 | 9 | 2.9 | 2 | 51 | 22 | 0 | 0 | 1.3 | 0 |  |
| follow_ladder | ours | 4/5 | 14.8 | 1.7 | 7 | 47 | 6 | 17.1 | 0.2 | 1.0 | 0 | gap p50 2.7 / p95 7.4, lag-stop 20 ticks; fail: route_complete |
| under_cave | ours | 5/5 | 14.8 | 3.5 | 0 | 32 | 12 | 21.9 | 1.6 | 5.7 | 0 |  |
| follow_cave | ours | 5/5 | 19.9 | 2.5 | 7 | 34 | 4 | 10.8 | 0.8 | 3.5 | 0 | gap p50 3.2 / p95 5.1, lag-stop 1 ticks |

Route planning compute ms, pooled over all plans and repetitions:

| scenario | impl | plans | p50 | p95 | max |
|---|---|---|---|---|---|
| flat | ours | 5 | 11.2 | 16.8 | 16.8 |
| follow_dive | ours | 19 | 0.9 | 19 | 19 |
| cliff_dive | ours | 5 | 7 | 7.3 | 7.3 |
| cliff_shallow | ours | 5 | 34.2 | 40.9 | 40.9 |
| turnaround | ours | 5 | 14.8 | 16.7 | 16.7 |
| diagonal | ours | 5 | 11 | 13.8 | 13.8 |
| corridor | ours | 5 | 30.8 | 32.7 | 32.7 |
| forest | ours | 10 | 7.7 | 25.6 | 25.6 |
| hills | ours | 5 | 40.7 | 44.7 | 44.7 |
| obstacles | ours | 5 | 40.5 | 47.4 | 47.4 |
| water | ours | 5 | 41.4 | 166 | 166 |
| gaps | ours | 5 | 7.3 | 12.4 | 12.4 |
| hazards | ours | 5 | 9.2 | 11.8 | 11.8 |
| hungry | ours | 5 | 10.9 | 15.1 | 15.1 |
| approach | ours | 5 | 13.7 | 16.8 | 16.8 |
| follow_field | ours | 16 | 2.1 | 4.6 | 4.6 |
| follow_forest | ours | 12 | 0.7 | 4 | 4 |
| follow_swim | ours | 17 | 5.8 | 13.5 | 13.5 |
| blocked | ours | 10 | 35.1 | 75.2 | 75.2 |
| unreachable | ours | 5 | 218 | 338 | 338 |
| natural_long | ours | 7 | 270 | 423 | 423 |
| natural | ours | 989 | 0.7 | 1.6 | 22.9 |
| under_tunnel | ours | 5 | 4.5 | 13.3 | 13.3 |
| follow_tunnel | ours | 66 | 0.9 | 2.1 | 2.8 |
| under_stairs | ours | 5 | 6.5 | 9.5 | 9.5 |
| follow_stairs | ours | 61 | 1 | 4.2 | 7.7 |
| under_door | ours | 5 | 3.8 | 4.8 | 4.8 |
| follow_door | ours | 8 | 0.3 | 0.5 | 0.5 |
| under_ladder | ours | 5 | 4.4 | 8.6 | 8.6 |
| follow_ladder | ours | 70 | 0.6 | 1.8 | 2.5 |
| under_cave | ours | 5 | 37.8 | 44.1 | 44.1 |
| follow_cave | ours | 74 | 1.7 | 7.3 | 21.9 |


## 2026-11-26 L2 full suite (33 scenarios x 5)

163/165 (L1: 155/165). Fixes since L1: dive cost + stuck-step avoidance (cb99362), sharp-turn keys (d67def4), ladder-top climbing (5ee60ab). Failures: `natural` rep 3 arrived but lost 2 hp (cut a ledge corner on a staircase of 3-block drops and fell 5), `follow_tunnel` rep 4 gap p95 9.21 (limit 9).

Run `2026-11-26T21-46-26-988Z-full5` at commit `6530c31`, darwin-arm64, Node v24.13.0, Minecraft 1.21.11. Medians over repetitions.

| scenario | impl | pass | time s | progress b/s | stops | collision ticks | sprint-jump % | cam yaw p95 deg/t | head-vs-travel p50 deg | tick ms p95 | hp lost | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | ours | 5/5 | 12.9 | 6.7 | 0 | 0 | 84 | 0 | 0 | 1.9 | 0 |  |
| follow_dive | ours | 5/5 | 8.4 | 1 | 2 | 0 | 1 | 16.5 | 0 | 5.7 | 0 | gap p50 2.6 / p95 3.9, lag-stop 0 ticks |
| cliff_dive | ours | 5/5 | 3.6 | 2.4 | 2 | 0 | 0 | 20 | 0 | 5.9 | 0 |  |
| cliff_shallow | ours | 5/5 | 8.9 | 1.1 | 0 | 0 | 15 | 8.4 | 2.2 | 2.9 | 0 |  |
| turnaround | ours | 5/5 | 13.2 | 6.6 | 0 | 0 | 80 | 2.0 | 0.3 | 2.2 | 0 |  |
| diagonal | ours | 5/5 | 11 | 6.6 | 0 | 0 | 79 | 0 | 0 | 3 | 0 |  |
| corridor | ours | 5/5 | 19.7 | 2.3 | 0 | 1 | 50 | 10.0 | 0.9 | 3.0 | 0 |  |
| forest | ours | 5/5 | 13.3 | 6.9 | 0 | 0 | 84 | 0.4 | 0.2 | 2.3 | 0 |  |
| hills | ours | 5/5 | 17.1 | 5.3 | 0 | 3 | 30 | 0 | 0 | 4.7 | 0 |  |
| obstacles | ours | 5/5 | 16.5 | 5.5 | 0 | 5 | 40 | 4.4 | 0.8 | 5.3 | 0 |  |
| water | ours | 5/5 | 12.2 | 4.1 | 1 | 10 | 23 | 0 | 0 | 5.9 | 0 |  |
| gaps | ours | 5/5 | 9.3 | 6.4 | 0 | 0 | 71 | 0 | 0 | 4.0 | 0 |  |
| hazards | ours | 5/5 | 12.4 | 5.6 | 0 | 0 | 25 | 0 | 0 | 2.1 | 0 |  |
| hungry | ours | 5/5 | 21 | 4.2 | 0 | 0 | 0 | 0 | 0 | 2.0 | 0 |  |
| approach | ours | 5/5 | 7.0 | 6.2 | 0 | 0 | 71 | 6.3 | 0.1 | 3.1 | 0 |  |
| follow_field | ours | 5/5 | 35.0 | 0.3 | 3 | 0 | 10 | 3.6 | 0.4 | 1.2 | 0 | gap p50 2.9 / p95 4.9, lag-stop 0 ticks |
| follow_forest | ours | 5/5 | 24.6 | 3.7 | 2 | 10 | 7.0 | 4.8 | 1.8 | 1.3 | 0 | gap p50 3.3 / p95 5.0, lag-stop 2 ticks |
| follow_swim | ours | 5/5 | 29.3 | 1.1 | 4 | 11 | 0 | 4.7 | 3.0 | 7.6 | 0 | gap p50 5.1 / p95 16.0, lag-stop 41 ticks |
| breath_pocket | ours | 5/5 | 14.2 | 0 | 1 | 0 | 0 | 18.5 | 0 | 3.7 | 0 |  |
| blocked | ours | 5/5 | 14 | 6.3 | 0 | 1 | 68 | 3.9 | 0.5 | 4.2 | 0 |  |
| unreachable | ours | 5/5 | 8.1 | 5.4 | 1 | 21 | 61 | 0 | 0 | 6.8 | 0 |  |
| natural_long | ours | 5/5 | 25.6 | 4.5 | 1 | 14 | 34 | 7.5 | 4.2 | 5.7 | 0 |  |
| natural | ours | 4/5 | 8.4 | 1.5 | 0 | 7 | 2 | 14.3 | 7.0 | 3.6 | 0 | fail: arrived |
| under_tunnel | ours | 5/5 | 9.3 | 5.5 | 0 | 25 | 47 | 19.1 | 0.6 | 3.3 | 0 |  |
| follow_tunnel | ours | 4/5 | 13.9 | 3.6 | 1 | 36 | 18 | 12.6 | 0.3 | 2.7 | 0 | gap p50 4.0 / p95 8.0, lag-stop 0 ticks; fail: route_complete |
| under_stairs | ours | 5/5 | 8.4 | 3.3 | 5 | 39 | 15 | 23.1 | 0.2 | 3.0 | 0 |  |
| follow_stairs | ours | 5/5 | 13.1 | 2.0 | 4 | 35 | 0 | 14.8 | 0.8 | 2.2 | 0 | gap p50 2.8 / p95 7.2, lag-stop 3 ticks |
| under_door | ours | 5/5 | 3.4 | 7.3 | 0 | 0 | 73 | 0 | 0 | 3.5 | 0 |  |
| follow_door | ours | 5/5 | 8.8 | 2.8 | 1 | 0 | 0 | 0 | 0 | 0.9 | 0 | gap p50 3.3 / p95 3.6, lag-stop 0 ticks |
| under_ladder | ours | 5/5 | 9 | 2.9 | 2 | 51 | 22 | 0 | 0 | 1.9 | 0 |  |
| follow_ladder | ours | 5/5 | 14.8 | 1.7 | 9 | 46 | 6 | 14.2 | 0.3 | 1.6 | 0 | gap p50 2.6 / p95 7.4, lag-stop 20 ticks |
| under_cave | ours | 5/5 | 13.8 | 3.7 | 0 | 16 | 9 | 22.9 | 2.9 | 6.2 | 0 |  |
| follow_cave | ours | 5/5 | 19.9 | 2.5 | 6 | 32 | 4 | 9.8 | 0.9 | 3.0 | 0 | gap p50 3.1 / p95 5.9, lag-stop 2 ticks |

Route planning compute ms, pooled over all plans and repetitions:

| scenario | impl | plans | p50 | p95 | max |
|---|---|---|---|---|---|
| flat | ours | 6 | 15.1 | 72.3 | 72.3 |
| follow_dive | ours | 15 | 3.2 | 21.9 | 21.9 |
| cliff_dive | ours | 5 | 26.6 | 46.3 | 46.3 |
| cliff_shallow | ours | 5 | 29.2 | 33.4 | 33.4 |
| turnaround | ours | 6 | 11 | 62.2 | 62.2 |
| diagonal | ours | 5 | 11.6 | 17.1 | 17.1 |
| corridor | ours | 5 | 38.5 | 43.9 | 43.9 |
| forest | ours | 5 | 29.8 | 31.9 | 31.9 |
| hills | ours | 5 | 46.8 | 49 | 49 |
| obstacles | ours | 5 | 58.7 | 69 | 69 |
| water | ours | 5 | 48.4 | 56 | 56 |
| gaps | ours | 5 | 7.6 | 8.7 | 8.7 |
| hazards | ours | 5 | 17.5 | 22.5 | 22.5 |
| hungry | ours | 5 | 16 | 23.6 | 23.6 |
| approach | ours | 5 | 16.9 | 24.8 | 24.8 |
| follow_field | ours | 11 | 3 | 7.4 | 7.4 |
| follow_forest | ours | 17 | 1.5 | 3.5 | 3.5 |
| follow_swim | ours | 36 | 5.1 | 23.8 | 26.2 |
| blocked | ours | 10 | 22.4 | 76.7 | 76.7 |
| unreachable | ours | 8 | 102 | 178 | 178 |
| natural_long | ours | 5 | 143 | 237 | 237 |
| natural | ours | 8 | 27.4 | 66.1 | 66.1 |
| under_tunnel | ours | 5 | 12.1 | 19.3 | 19.3 |
| follow_tunnel | ours | 62 | 1.3 | 3.2 | 12 |
| under_stairs | ours | 5 | 5.7 | 10.4 | 10.4 |
| follow_stairs | ours | 62 | 1.1 | 5.6 | 8.6 |
| under_door | ours | 5 | 5 | 6.5 | 6.5 |
| follow_door | ours | 11 | 0.5 | 0.8 | 0.8 |
| under_ladder | ours | 5 | 12 | 13.3 | 13.3 |
| follow_ladder | ours | 80 | 1 | 2.1 | 2.3 |
| under_cave | ours | 5 | 25 | 29.9 | 29.9 |
| follow_cave | ours | 93 | 1.9 | 7.3 | 23.7 |

## 2026-11-26 L3 full suite (33 scenarios x 5)

163/165 at ef64c99 (L2: 163/165). Earlier L3 saved runs: 163/165 at 8dc6c04 (`natural_long` 1 hp x2 at a cactus corner), 164/165 at 06b2c2e (`follow_ladder` p95 9.00). Fixes this mission: ledge landings in drop staircases and the in-water exit cursor (16d5c66), walking plans may slide round tunnel corners (8dc6c04), sprint hazard margin (06b2c2e), ladder-foot replans (ef64c99). Now 5/5 in all three L3 runs: `natural` (0 hp), `cliff_*`, `follow_dive`. Failures here: `follow_tunnel` rep 3 gap p95 10.29 and `follow_stairs` rep 0 p95 9.13 (limit 9): both trail on path-mode stretches in 1-wide spaces (2-4 b/s against the tester's sprint).

Run `2026-11-27T00-56-24-726Z-full5` at commit `ef64c99`, darwin-arm64, Node v24.13.0, Minecraft 1.21.11. Medians over repetitions.

| scenario | impl | pass | time s | progress b/s | stops | collision ticks | sprint-jump % | cam yaw p95 deg/t | head-vs-travel p50 deg | tick ms p95 | hp lost | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | ours | 5/5 | 12.9 | 6.7 | 0 | 0 | 84 | 0 | 0 | 2.5 | 0 |  |
| follow_dive | ours | 5/5 | 8.4 | 1 | 2 | 0 | 1 | 16.5 | 0 | 7.3 | 0 | gap p50 2.6 / p95 3.9, lag-stop 0 ticks |
| cliff_dive | ours | 5/5 | 3.6 | 2.4 | 2 | 0 | 0 | 20 | 0 | 7.8 | 0 |  |
| cliff_shallow | ours | 5/5 | 8.9 | 1.1 | 0 | 0 | 15 | 7.9 | 2.5 | 3.8 | 0 |  |
| turnaround | ours | 5/5 | 13.2 | 6.6 | 0 | 0 | 80 | 1.8 | 0.3 | 2.7 | 0 |  |
| diagonal | ours | 5/5 | 11 | 6.6 | 0 | 0 | 79 | 0 | 0 | 3.2 | 0 |  |
| corridor | ours | 5/5 | 20.1 | 2.2 | 0 | 23 | 48 | 9.4 | 1.3 | 4.1 | 0 |  |
| forest | ours | 5/5 | 13.3 | 6.9 | 0 | 0 | 84 | 0.4 | 0.2 | 2.7 | 0 |  |
| hills | ours | 5/5 | 17.9 | 5.0 | 1 | 6 | 24 | 0 | 0 | 5.7 | 0 |  |
| obstacles | ours | 5/5 | 16.5 | 5.5 | 0 | 5 | 40 | 4.4 | 0.8 | 5.7 | 0 |  |
| water | ours | 5/5 | 12.2 | 4.1 | 1 | 10 | 23 | 0 | 0 | 7.5 | 0 |  |
| gaps | ours | 5/5 | 9.3 | 6.4 | 0 | 0 | 71 | 0 | 0 | 4.4 | 0 |  |
| hazards | ours | 5/5 | 12.4 | 5.6 | 0 | 0 | 25 | 0 | 0 | 2.5 | 0 |  |
| hungry | ours | 5/5 | 21.1 | 4.2 | 0 | 0 | 0 | 0 | 0 | 2.1 | 0 |  |
| approach | ours | 5/5 | 7.0 | 6.2 | 0 | 0 | 71 | 6.3 | 0.1 | 3.4 | 0 |  |
| follow_field | ours | 5/5 | 35.1 | 0.3 | 4 | 0 | 9 | 3.6 | 0.3 | 1.0 | 0 | gap p50 3.1 / p95 5.3, lag-stop 0 ticks |
| follow_forest | ours | 5/5 | 24.6 | 3.7 | 3 | 7 | 7.0 | 4.6 | 1.8 | 1.2 | 0 | gap p50 3.3 / p95 4.7, lag-stop 0 ticks |
| follow_swim | ours | 5/5 | 29.3 | 1.1 | 4 | 6 | 0 | 5.0 | 3.9 | 7.4 | 0 | gap p50 5.0 / p95 16.1, lag-stop 42 ticks |
| breath_pocket | ours | 5/5 | 14.3 | 0 | 1 | 0 | 0 | 18.5 | 0 | 9.0 | 0 |  |
| blocked | ours | 5/5 | 14.1 | 6.2 | 0 | 1 | 67 | 3.9 | 0.4 | 6.6 | 0 |  |
| unreachable | ours | 5/5 | 8.1 | 5.4 | 1 | 21 | 61 | 0 | 0 | 6.8 | 0 |  |
| natural_long | ours | 5/5 | 25.9 | 4.5 | 0 | 8 | 28.0 | 7.4 | 4.7 | 6.6 | 0 |  |
| natural | ours | 5/5 | 11.5 | 1.1 | 2 | 35 | 1 | 19 | 7.9 | 3.0 | 0 |  |
| under_tunnel | ours | 5/5 | 9.4 | 5.4 | 0 | 50 | 44 | 11.7 | 0.3 | 3.9 | 0 |  |
| follow_tunnel | ours | 4/5 | 14 | 3.5 | 1 | 56 | 17 | 14.0 | 0.7 | 2.6 | 0 | gap p50 3.9 / p95 8.1, lag-stop 0 ticks; fail: route_complete |
| under_stairs | ours | 5/5 | 8.4 | 3.3 | 5 | 39 | 15 | 23.1 | 0.2 | 2.8 | 0 |  |
| follow_stairs | ours | 4/5 | 13 | 2.0 | 6 | 36 | 2 | 14.5 | 0.3 | 1.8 | 0 | gap p50 2.9 / p95 7.4, lag-stop 4 ticks; fail: route_complete |
| under_door | ours | 5/5 | 3.4 | 7.3 | 0 | 0 | 73 | 0 | 0 | 4.5 | 0 |  |
| follow_door | ours | 5/5 | 8.8 | 2.8 | 1 | 0 | 0 | 0 | 0 | 0.9 | 0 | gap p50 3.1 / p95 3.8, lag-stop 0 ticks |
| under_ladder | ours | 5/5 | 9 | 2.9 | 2 | 51 | 22 | 0 | 0 | 2.6 | 0 |  |
| follow_ladder | ours | 5/5 | 14.8 | 1.7 | 8 | 39 | 7.0 | 14.3 | 0.2 | 1.8 | 0 | gap p50 2.7 / p95 7.5, lag-stop 24 ticks |
| under_cave | ours | 5/5 | 13.8 | 3.8 | 1 | 17 | 9 | 22.9 | 2.3 | 5.2 | 0 |  |
| follow_cave | ours | 5/5 | 19.9 | 2.5 | 7 | 36 | 5 | 10.7 | 1.3 | 2.5 | 0 | gap p50 3.3 / p95 5.8, lag-stop 2 ticks |

Route planning compute ms, pooled over all plans and repetitions:

| scenario | impl | plans | p50 | p95 | max |
|---|---|---|---|---|---|
| flat | ours | 6 | 16.6 | 63.9 | 63.9 |
| follow_dive | ours | 15 | 3.1 | 22.2 | 22.2 |
| cliff_dive | ours | 5 | 52.2 | 59.3 | 59.3 |
| cliff_shallow | ours | 5 | 59.8 | 71.2 | 71.2 |
| turnaround | ours | 6 | 20.2 | 54.4 | 54.4 |
| diagonal | ours | 5 | 11.8 | 18 | 18 |
| corridor | ours | 5 | 34.8 | 38.6 | 38.6 |
| forest | ours | 5 | 25.7 | 40.7 | 40.7 |
| hills | ours | 5 | 52.6 | 85.9 | 85.9 |
| obstacles | ours | 5 | 69.1 | 80.8 | 80.8 |
| water | ours | 5 | 52.8 | 60.8 | 60.8 |
| gaps | ours | 5 | 8.4 | 11.7 | 11.7 |
| hazards | ours | 5 | 12.6 | 15.4 | 15.4 |
| hungry | ours | 5 | 18.6 | 21.1 | 21.1 |
| approach | ours | 5 | 17.3 | 31.4 | 31.4 |
| follow_field | ours | 7 | 2.5 | 6.7 | 6.7 |
| follow_forest | ours | 12 | 2.1 | 4.3 | 4.3 |
| follow_swim | ours | 31 | 5.7 | 27.5 | 28.8 |
| blocked | ours | 10 | 56.7 | 89.9 | 89.9 |
| unreachable | ours | 5 | 155 | 202 | 202 |
| natural_long | ours | 6 | 211 | 366 | 366 |
| natural | ours | 39 | 0.9 | 63.1 | 63.2 |
| under_tunnel | ours | 5 | 10 | 12.9 | 12.9 |
| follow_tunnel | ours | 57 | 1.5 | 2.4 | 2.6 |
| under_stairs | ours | 5 | 4.9 | 7.7 | 7.7 |
| follow_stairs | ours | 64 | 1 | 3.9 | 5.3 |
| under_door | ours | 5 | 4.8 | 7.9 | 7.9 |
| follow_door | ours | 10 | 0.5 | 0.7 | 0.7 |
| under_ladder | ours | 5 | 8.3 | 12 | 12 |
| follow_ladder | ours | 73 | 1.3 | 2.3 | 3.4 |
| under_cave | ours | 5 | 26.1 | 33.3 | 33.3 |
| follow_cave | ours | 75 | 1.7 | 4.2 | 5.6 |
