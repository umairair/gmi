# Locomotion research (2026-11-26)

Scope: how existing Minecraft bots move, what limits our Mineflayer baseline, and what to reuse,
extend or replace. Source claims cite the inspected revision; firsthand measurements are in
`docs/benchmarks/movement.md`. Clones lived in `.research/` (gitignored); no code was copied.

## Sources inspected
| Project | Revision | License | How it moves | What we took |
|---|---|---|---|---|
| mineflayer-pathfinder | npm 2.4.5 | MIT | A* over block moves (walk, diagonal, step up, drop, parkour, swim, ladder, door, dig, place). Executor `monitorMovement` steers at the *next node's centre*, waits until within 0.35 blocks of it, then shifts. Each tick it simulates up to ~680 physics ticks deciding straight/sprint/jump. `bot.look(yaw, 0)` (pitch always 0). `GoalFollow` resets the path whenever the target moves more than the range. | Reuse A* + `Movements` as a library (no plugin). Replace the executor. |
| prismarine-physics | 1.11.1 | MIT | Faithful port of vanilla player physics; `PlayerState` allows off-line simulation. Stored velocity is post-friction (displacement per tick is ~1.83x `vel` on ground). | Reuse as the lookahead simulator. |
| mineflayer physics plugin | 4.39.0 | MIT | 20 Hz fixed step; sent yaw/pitch are rate-limited by `physics.yawSpeed` = 3 rad/s (8.6 degrees per tick). | We raise the cap and own camera smoothing. |
| Azalea | 4e2b970 (2026-11-24) | MIT | Rust client; A* in a background task; default executor per move type; optional **simulation executor** tries skipping 20/15/10/.../0 nodes with sprint/jump timing variants and picks the fastest that passes; queues new paths and swaps at node boundaries; patches obstructed paths. | The node-skipping simulation idea and swap-without-stopping. |
| Baritone | 2264210 (2026-11-18) | LGPL-3.0 | Mature path executor: `shouldSprintNextTick` with special cases (sprintable ascends, sprinting out of descents, overshooting traverses), plan-ahead of the next segment while executing, cost model in ticks. Look is instant by default; `smoothLook` averages server rotations; `randomLooking` adds noise. | Ideas: cost in ticks, plan next segment while executing, sprint through descents. Not linkable (Java client mod). |
| minecraft-pathfinding (nxg, "Baritone-like" Mineflayer port) | c9d0d38 (2025-12-22) | MIT | Movement providers/executors modelled on Baritone, jump simulators. Last commit almost a year old. | Reference only. |
| mineflayer-movement (firejoust) | b1c2ca6 | MIT | No path: picks yaw within a field of view by weighted heuristics (distance, danger, proximity, conformity). README: unreliable over long distances. | Idea for close-range steering; not adopted. |
| Sei | 368f849 (2026-11-20) | AGPL-3.0 | Uses mineflayer-pathfinder (patched for 26.x). Follow uses Movements with **sprinting disabled**, catch-up sprint only when >10 blocks behind; code comment says a sprint-jump "wedges the bot mid-air on block corners". Climb-out helper for shafts. | Read for understanding only (AGPL); no reuse. Confirms the competitor walks most of the time. |
| Mindcraft | e1c1fc3 | MIT | Stock mineflayer-pathfinder `goto` / `GoalFollow`. | Nothing new. |

Unknowns: Sei's closed/hosted components, if any; human motion datasets (MineRL/VPT) were not used yet.

## Why the baseline moved at ~2 blocks/s
Measured with per-tick telemetry on the original smoke route (start on a hilltop at y=96, target at y=70):
1. **Route, not top speed.** The A* path was 2.2x the straight distance (efficiency 0.46): a 26-block descent of 2-3 block drops, a 19-block drop into water, a swim and a climb. Smoke reported 3D straight distance over time, so ~2 blocks/s mixed terrain cost with speed.
2. **Stop-and-go executor.** Pathfinder steers at each node centre and only advances once within 0.35 blocks of it, so every drop is walk-off, fall, land, re-centre. 62% of active ticks were under 3 blocks/s; 44 degrees of heading change per block travelled.
3. **Water exit stall.** ~2 s pressed against the bank (forward+jump, horizontally collided).
4. **No sprint-jumping on flats.** Its order of checks prefers plain sprinting when a straight line works, capping open-ground speed at ~5.6 blocks/s versus ~7 for sprint-jumping.
5. **Camera.** Sent yaw moved at a constant 8.6 degrees per tick (mineflayer's 3 rad/s cap): body travelled 25 degrees (median) / 62 degrees (p95) away from where the head pointed. Pitch was always 0.
6. **Tick cost spikes.** Executor checks reached 15 ms (p99) and 30 ms (max) in a single tick when nothing fit (the ~680-tick simulation chain).

## Decision
Reuse pathfinder's A* and terrain move generator; replace the executor, camera and follow logic with our controller (`adapter/src/locomotion`). See `docs/DECISIONS.md` (2026-11-26 locomotion) for alternatives and the Rust evaluation.

## Upstream defects found while building the controller (candidates for PRs)
Each was found with the harness, fixed locally and is covered by a scenario or unit test.
| Component | Defect | Effect | Our fix |
|---|---|---|---|
| prismarine-physics 1.11.1 `AABB.computeOffset*` | exact comparisons, no epsilon | a player resting on a face (edge `2.3 - 0.3 = 1.9999999999999998`) slips 0.02 into the block; 1.21 servers reject every following move (endless rubber-band) | `physics-fix.ts` (1e-7 tolerance like vanilla) + test |
| prismarine-physics `PlayerState` | calls `minecraft-data(version)` per construction, which rescans all versions before its cache | ~0.7 ms per physics tick per bot, more per simulation | memoised in `physics-fix.ts` |
| mineflayer-pathfinder 2.4.5 `getLandingBlock` | scans to the world floor regardless of `maxDropDown` | 80-200 block lookups per node near ledges, ravines, sky platforms | bounded scan in `planner.ts` |
| mineflayer-pathfinder defaults | `infiniteLiquidDropdownDistance: true` | plans any-height drops into 1-wide water; a one-block miss is lethal (seen on the seeded hillside) | disabled |
| mineflayer-pathfinder `Movements` | cactus/magma are ordinary floors; avoid-list only fire, cobweb, lava | path used a cactus as a stepping stone; brushing cacti hurt | not floor, not passage; adjacency cost |
| mineflayer-pathfinder diagonal move | allowed with one side cell blocked | corner-clipping steps nobody can execute cleanly | path post-processing inserts the free side cell |
| prismarine-physics 1.11.1 | no 1.13+ swimming: no sprint-swim inertia/no-sink, no look-pitch vertical control, sneak slows instead of sinking | bots can only paddle at the surface; a player swimming below is followed from above | `patchSwimming` in `physics-fix.ts` + test |
| mineflayer 4.39.0 `setControlState('sprint')` | sends `entity_action` ids 3/4 unless `supportFeature('entityActionUsesStringMapper')`, which no minecraft-data version defines; in 1.21.11 ids 3/4 are start/stop riding-jump | the server never sees a mineflayer bot sprint: no sprint flag or swimming pose for other players, less food exhaustion than vanilla | `fixSprintPacket` in `physics-fix.ts` (answers the feature check from the protocol) |
| mineflayer physics plugin | sent yaw capped at 3 rad/s | head visibly lags the body by 25-60 degrees in turns | cap raised; our camera spring limits rate |

## Swimming (2026-11-26)
Founder playtest: the bot paddled on the surface while the founder swam underwater. Root cause: prismarine-physics has no 1.13+ swimming, and our controller held jump in water.
- Sources for the formulas: water sprint inertia 0.9 vs 0.8, no gravity/16 sink while sprinting, y x 0.8: vanilla `LivingEntity.travelInFluid`, as ported in azalea-physics 0.16.0+mc26.1 `travel.rs` (MIT, read 2026-11-26). Look-pitch vertical easing (0.06, or 0.085 when sin(pitch) < -0.2; rising only with jump or water above the head): vanilla `Player.travel` (azalea marks swimming TODO, so this one comes from the vanilla method as recalled, not a fetched source). Sneak in water: `goDownInWater` y -= 0.04. Bubble columns not draining air: vanilla `LivingEntity.baseTick` as recalled; not yet tested in-world.
- Open question: our level sprint-swim is ~3.9 b/s (0.02 x 0.98 accel / (1 - 0.9) per tick). A Minecraft Wiki mirror quotes ~5.6 b/s. Neither our harness nor the server can settle it (the server does not simulate client movement). Resolve by recording a human swim (`npm run record-human` in the pool arena) and comparing speeds.
- Harness find: the arena area's biome is cold; open water froze into ice within minutes. The `water` arena results before 2026-11-26 16:00 were measured on ice (ours sprint-jumped across at 7.0 s); arenas are now pinned to plains with `fillbiome`.
