# Architecture hypothesis — Rust-first, Minecraft-first

## Decision principles
The desired product is an independent AI multiplayer player, not a language showcase. Rust is preferred for original durable engine code; TypeScript/Node is preferred where Mineflayer and Prismarine libraries already solve Minecraft compatibility. Use actual evidence to choose the architecture. No final architecture or benchmark exists at bootstrap.

## Candidate responsibilities
| System | Starting hypothesis |
|---|---|
| Network protocol, auth, chunk/entity state, inventory, crafting, action execution | Mineflayer + TypeScript; reuse existing primitives |
| Existing physics and pathfinding | Prismarine physics/pathfinder initially; retain authoritative adapter state; replace only with evidence |
| Locomotion policy, camera attention, combat decisions, spatial queries | Rust candidates; start with one narrow, testable policy, not all at once |
| Goals, interruption/cancellation, task state, memory | Rust candidates; simple state machine and SQLite later if needed |
| Reasoning providers | Typed async model gateway, independent from game loop; Rust preferred if already the core |
| Desktop | Tauri + React candidate after gameplay is compelling; validate packaging and runtime lifecycle |
| ML | Optional Python worker only when learned policies have a demonstrated need |

## Integration candidates
- NAPI-RS: in-process Rust module loaded by Node; low potential overhead, convenient ownership, but native build/ABI and crash isolation concerns. Avoid blocking JS event loop. Verify Apple Silicon build, packaging and async lifecycle.
- Local IPC/sidecar: long-lived Rust process with a small framed protocol over Unix sockets or another supported local mechanism. Good restart/isolation story, additional serialization and lifecycle overhead. Windows support must be planned before release. No publicly exposed socket by default.
- All-TypeScript: simplest baseline and useful fallback if the hybrid does not earn its complexity yet.
- Azalea: Rust-native client candidate; verify feature maturity, versions, auth and existing skills. Fabric/Baritone: alternative where native client rendering and mechanics matter. Do not prematurely implement multiple production adapters.

## Boundary contract (illustrative, not fixed API)
A compact observation carries session identity, monotonically increasing tick/sequence, time, dimension, player pose/velocity, health/hunger, nearby relevant entities, relevant terrain/hazards and inventory summary. Use deltas or explicit spatial queries where necessary; avoid copying full chunks per tick. A bounded action intent carries the originating observation sequence, goal generation, validity window, movement controls, look intent and optional validated skill request. The adapter validates, serializes execution, observes results and returns errors/acknowledgments. Preserve normal gameplay rules and legitimate perception. Keep path execution and physics authority coherent; never let pathfinder and a custom motor controller fight over inputs.

One action arbiter owns execution at a time. Define exclusive control leases for long skills, cancellation on new goals, timeout/stale-input rejection and neutral controls on disconnect/failure. Runtime reasoning is asynchronous; reflexes do not depend on API latency. Do not expose process execution or arbitrary model-generated code to players or the runtime LLM.

## Initial spike and milestone
1. Pin one compatible Java game/server, Node LTS, Mineflayer and Rust stable versions after inspection. Establish a real disposable server and basic join/chat/follow baseline.
2. Implement one meaningful narrow Rust policy, e.g. follow spacing/steering or goal arbitration, with deterministic inputs and tests. Compare a simple native binding or IPC spike to a TypeScript baseline. Prefer the simplest working boundary; record tradeoffs and explicit fallback. If blocked, document why, keep the working baseline and progress independently.
3. Measure comparable runs: bridge/tick latency distribution, CPU/RSS, event-loop lag, failures/cancellation, lost targets, collisions and observed motion. Follow EVALUATION. No invented targets or benchmark results.
4. Keep project small (one Rust crate and one Node package is enough if selected). Add workspace crates, UI, cloud services or additional adapters when concrete requirements justify them. Keep Cargo.lock and npm lockfile for reproducible app builds.

## Breath (implemented 2026-11-26, `adapter/src/locomotion/breath.ts`)
Survival-critical, so it is a reflex inside locomotion, not a model decision. Every tick, before any task, the controller asks `Breath.decide()`; when it says `going_for_air` or `refilling` it owns the controls, then hands back to the task.
- Perception: ticks of air left (oxygen x 15, x (Respiration + 1); unlimited under Water Breathing / Conduit Power, which also covers a turtle helmet's effect) and air sources found by a bounded flood fill through swimmable water: open surface, sealed pockets, the inside of a door, bubble columns, plus a straight-up probe for deep open water. Sources are ranked by estimated swim time along the fill's route (rising and sinking budgeted separately), so a pocket 9 blocks up beats a surface 30 blocks round a roof.
- Rule: go when air left <= route time x 1.25 + reserve; refill to a target; re-pick if a clearly cheaper source appears.
- Contract for higher layers (task planner / model, later): `breath.status()` (oxygen, ticks left, protection, ranked sources with routes, mode) for reasoning about underwater work, and `breath.setPolicy({ reserveTicks, refillTo, allowed, searchRadius })` for a mission, clamped by `sanitizePolicy` (reserve >= 1.5 s, refill >= 8). A planner can choose to bring doors or potions, pick a route that passes pockets, or refill partly between dives; it cannot switch the reflex off.
- Extension points, not built yet (need item and placement skills, roadmap A6): place a door against a wall to make a pocket, drink water breathing, equip a turtle helmet, use a conduit.

## Migration triggers
Revisit the adapter if game-version lag, unacceptable physics limitations, resource consumption, distribution complexity or measured overhead demonstrably blocks product quality. Revisit Rust/IPC decisions if the integration impairs reliability or iteration. Do not migrate just because another language is fashionable.
