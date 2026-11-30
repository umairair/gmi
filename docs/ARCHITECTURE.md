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

## Initial spike and milestone (bootstrap, done 2026-11-26: TypeScript adapter owns the loop; Rust deferred with triggers in DECISIONS)
1. Pin one compatible Java game/server, Node LTS, Mineflayer and Rust stable versions after inspection. Establish a real disposable server and basic join/chat/follow baseline.
2. Implement one meaningful narrow Rust policy, e.g. follow spacing/steering or goal arbitration, with deterministic inputs and tests. Compare a simple native binding or IPC spike to a TypeScript baseline. Prefer the simplest working boundary; record tradeoffs and explicit fallback. If blocked, document why, keep the working baseline and progress independently.
3. Measure comparable runs: bridge/tick latency distribution, CPU/RSS, event-loop lag, failures/cancellation, lost targets, collisions and observed motion. Follow EVALUATION. No invented targets or benchmark results.
4. Keep project small (one Rust crate and one Node package is enough if selected). Add workspace crates, UI, cloud services or additional adapters when concrete requirements justify them. Keep Cargo.lock and npm lockfile for reproducible app builds.

## Intelligence architecture (target shape, 2026-11-26)
Conceptual responsibilities, not mandated services or modules; each becomes code only when a slice needs it. One process today (Node + Mineflayer); Rust where a measured need appears.

| Layer | Responsibility | Real-time? | Exists |
|---|---|---|---|
| Execution | locomotion, camera, combat motor, block placement/breaking, item use; physics-simulated, one owner per tick | yes (20 Hz) | locomotion, camera, breath |
| Reflexes | breath, hazards, eating, threat response; preempt tasks within a tick | yes | breath, eating |
| Skills | bounded, parameterized, validated actions with completion checks (goto, mine block, craft, smelt, place blueprint section, fight, give item) | per skill | follow, come, goto, eat (`adapter/src/tasks/skills.ts`) |
| Tasks and goals | goal = desired world/inventory state + completion predicate; hierarchical decomposition into subgoals and skills; leases, interruption, resume, retry and recovery; persisted so long projects survive restarts | event-driven | partial: per-agent arbiter, goals as data, channel grants, interrupt/resume, snapshot/restore (`adapter/src/tasks/`, DECISIONS 2026-11-26); no subgoal execution or disk store yet |
| Knowledge | version-aware items, blocks, recipes, tools, loot, mob drops, enchantments, progression dependencies (minecraft-data); a planner that derives how to obtain anything from it | no | no |
| World model and memory | perceived blocks, resources, structures, places, players, relationships; per world, only what was legitimately seen | no | no (A9, needed by S3) |
| Reasoning | provider-agnostic model gateway: understands requests, decomposes goals, chooses strategies, designs, judges; outputs typed plans that are validated before execution; never inside the tick loop | async, seconds | no (A5) |
| Design | blueprint IR (voxel grid + palette + block states + metadata: rooms, functions); generated by model + procedural tools + components; evaluated by checks and rendered views | async | no (B10) |
| Play-style profile | Human / Expert / Unrestrained as parameters of the same execution and decision code (reaction delay, camera and aim limits, precision noise, deliberation, risk) | read by execution | yes (`adapter/src/playstyle.ts`, A4): camera gains, reaction, swing timing and aim, planner budget, retreat thresholds; chat `set_mode` |
| Team coordination | shared project ledger (task graph, claims with leases, reservations, logistics), deterministic allocation and reassignment across agents; one project planner per objective (see "Multi-agent coordination") | event-driven | no (A7 first step, B13) |
| Telemetry and evaluation | traces, scenario harness, benchmarks (EVALUATION) | offline | movement harness |

**Foundations to get right early (expensive to retrofit):**
1. Goal-based tasks with completion predicates and persistable state (A4, slice S1). Everything later (resource requests, builds, the Dragon Run) is a goal tree; action scripts that "ran" are not completion.
2. Play-style profile as parameters, introduced when A4 lands, while the only consumers are locomotion and the first combat code. Modes must never fork the AI.
3. Knowledge-driven acquisition planner over minecraft-data rather than per-item scripts (S3).
4. World memory of legitimately perceived information (S3): needed for "get me 12 diamonds", surveys and no-X-ray guarantees.
5. Blueprint IR as the one contract between design and construction, used even for A6's simple shelter so there is one construction executor.
6. Model output is data: typed plans and blueprints validated against skills and rules (A5).
7. Never assume one agent (founder direction, 2026-11-26): identities, tasks, memory, acquisition and construction are built so a second agent can share them (rules in "Multi-agent coordination"). Costs little now, a rewrite later.
None of these requires reworking current code (the locomotion controller is per bot, with simulation state keyed by `Bot`; the movement harness already runs two Mineflayer bots in one process, though only one uses our controller; the physics patches are process-global and idempotent. Two controllers in one process is untested); locomotion becomes the execution layer under the task system.

**Reconsidered now (2026-11-26):** no rewrite. Mineflayer stays the client. Trigger to revisit: Unrestrained-mode combat or parkour needs tick-exact timing that the JS event loop or prismarine-physics fidelity can't deliver (measure crit/sprint-reset success and desync rate when PvP work starts); candidates then are a Rust execution core over a mirrored world, or Azalea. Rust triggers for planning stay as in DECISIONS.

## Multi-agent coordination (target shape, 2026-11-26)
Evidence and sources: `docs/research/multi-agent.md`. Decision: DECISIONS 2026-11-26 "Multi-agent coordination". Built in steps (A7 two agents, B13 small teams, D6-D7 swarms). Code so far (A7 mission 3): `adapter/src/team/coordinator.ts` (in-process: claims of at most 16 of one item with 15 s leases, the last units split between whoever is working, block reservations a teammate's gather skill avoids) and `team/worker.ts` (one agent's loop: claim, `have`, store in the chest, report what left its inventory). Not yet: a persisted ledger, a project planner, more than one process.

**Shape: shared plan, local autonomy, deterministic coordination.** Neither "one brain moves every bot" nor "independent agents negotiate in chat".
- **Agents** are complete individuals: their own connection, locomotion, reflexes, skills, inventory, identity and personality, one action owner per agent per tick. An agent executes the task it holds and can refuse or drop it (danger, hunger, a direct request from a player).
- **Project planner** (model, async): turns an objective into a goal tree / task graph with completion predicates, quantities, locations and dependencies; re-plans on events (shortfall, failure, changed objective), not continuously. One planner per project, not one per agent, so tokens scale with the plan's size, not the team's size.
- **Coordinator** (deterministic): assigns ready tasks by estimated cost (distance, tools, inventory, current load, role preference), market-style; tasks are claimed with leases renewed by heartbeat; an expired lease (death, disconnect, stall) returns the task to the pool, with partial progress kept because completion is read from world state. Reservations prevent interference: work zones, block-placement regions, chests, furnaces, crafting tables, travel corridors at choke points.
- **Project ledger** (shared state, a blackboard): the task graph and claims, team inventory and storage contents, logistics (deliveries: who brings what where), the build ledger (planned vs placed blocks), and shared world knowledge. Persisted (SQLite, the same store as A9) so projects resume across sessions.
- **Communication** between agents is typed events through the ledger (claimed, progress, blocked, delivered, need X at Y). Minecraft chat between agents is social and rate-limited, never the coordination channel. Agents use a model only for things that need judgment (an unexpected obstacle with no deterministic fix, conversation with a human).
- **Instructions:** a chat line is addressed to one agent, a named group or the team; team-level objectives go to the project planner, individual instructions override that agent's assignment and the coordinator reassigns around it.
- **Scaling path:** one process with several Mineflayer bots and an in-process coordinator first; split into a process per agent, or hierarchical sub-coordinators (e.g. one per district of a city), only when measured: event-loop lag or RSS per bot, crash blast radius, coordinator latency, planner context size. A Rust coordinator is a candidate only past that point.

**Rules for the single-agent foundations being built now (A4, A6, A9, B9, B10):**
1. Every task, lease, memory record, event and telemetry line carries an `agentId`; no process-wide singleton holds agent state.
2. A goal states *what* (desired world/inventory state, possibly a shared chest or a build region) separately from *who* (assignee, nullable). Completion predicates read world state, not "my inventory" unless the goal is personal.
3. Goal trees are made of assignable, independently completable units with explicit dependencies; quantities can be split ("64 logs" = 2 x 32).
4. Long-running work holds leases with expiry; resuming after a crash and handing work to a teammate are the same mechanism.
5. World memory records observer and time; teammates may read each other's legitimately perceived knowledge (like players telling each other), never unperceived server data.
6. The acquisition planner plans against team stock and known storage and delivers to a place or person, not only to its own inventory.
7. The blueprint IR splits into sections with support and ordering dependencies; build progress is the diff between blueprint and observed blocks, so anyone can continue it.
8. Reservations (zones, containers, workstations) exist even for one agent (it stops two of its own tasks fighting over a furnace), so a second agent needs no new concept.
Not to build early: a distributed framework, networked coordinator, per-agent model loops, or agent-to-agent language protocols. The first multi-agent code is the smallest coordinator that makes two agents measurably faster than one (A7).

## Full control (target shape, 2026-11-27; ROADMAP A11)
The model has a player's whole control surface and its own will (founder direction, TASTE 2026-11-27), without sitting in the tick loop:
- **Primitives:** one typed action per vanilla input or interaction (move/look/jump/sneak/sprint, attack/use tap or hold, hotbar, offhand, drop, inventory clicks, containers and workstations, entity interactions, sleep, fish, chat). Each is validated and executed through the existing owners (locomotion owns keys and camera). Skills (`goto`, `get`, combat, ...) are shortcuts composed from them, not the only way to act.
- **Programs:** the model sends small typed programs (sequence, repeat-until a predicate, if, wait-for an event, tick and time limits) that a deterministic interpreter runs at 20 Hz as one arbiter task. This is how it does tick-timed play (bridging, timing a jump, holding a key until a condition) at model latency. Programs are data: no JavaScript or other code is generated or run.
- **Mind loop:** replaces "plan only when a chat line arrives". Woken by events (chat, damage, new entity in sight, goal done or failed, time of day, inventory change, idle) or its own timer; sees a compact summary of perceived state, its goals, recent events and relevant skills and lessons; decides act, talk or nothing. Requests from players are events, not the only trigger. Reflexes stay below it and preempt. Implemented 2026-11-27 (`adapter/src/mind/`, DECISIONS): chat keeps its own path and feeds the mind as context; the mind's tasks run in the arbiter slot `own`, below player directives.
- **Learning:** programs that met their completion check go to a per-agent skill library (with the check, stats and the situations they worked in) and are retrieved into later contexts; failures are summarized as lessons; every decision is logged as experience for later evaluation and, if the founder decides, fine-tuning. Model-agnostic by construction. Skill library implemented 2026-11-27 (`adapter/src/learn/library.ts`): a model's `run` program that ends with its own `check` met is saved per agent under its label with the request it answered (`.local/agents/<id>/skills.json` for a live bot); requests and mind decisions that share words with one see it as `known_skills` and call it as a `skill` step (name, optional new anchor `at`: every position moves with it; entity targets re-resolved to the nearest of the learned type), which is validated again like any program; two failures in a row demote it (no longer offered); a new working program under the name becomes the next version. Retrieval is word overlap, not embeddings (enough at tens of skills; revisit at hundreds). Experience and lessons implemented 2026-11-27 (`adapter/src/learn/experience.ts`): every mind and chat decision is appended to `experience.jsonl` (observation, decision, immediate outcome; the task it started joined by an outcome line when it ends); a failed task becomes a lesson (request or own goal, what was tried, reason, failing step and position), shown as `lessons` with its age to a later line or decision that shares words with it.
- **Perception:** structured state (only what was seen) for every decision; a rendered first-person view on request for judgements. Nothing beyond line of sight. Target for player parity (founder 2026-11-27; coverage and gaps in `docs/benchmarks/perception-coverage.md`): three tiers so calls stay small and a stronger model can use more by asking: (1) compact fields in every observation (held item, armour, low durability, air, effects, XP level, weather, biome, dimension, time to dusk); (2) what it notices, a `noticed` list of the last minute, with the few that matter waking the mind (sounds with a direction, as vanilla subtitles; blocks changing in sight with who did it; others hit, dying, mining, picking up); (3) one `inspect` tool for the rest (a block's states, an entity's details, everything of a kind in sight, remembered places and resources), each answer labelled seen now, remembered with its age, or inferred. Remembered things come from its own perception only (A9) and are never shown as current. Built 2026-11-27 (A8 mission 2): `act/senses.ts` (tiers 1-2), `act/inspect.ts` and `act/memory.ts` (tier 3; per world, per agent, `<stateDir>/worlds/<server>/seen.json`); sound names come from the raw packets and biome and enchantment names from the server's synced registries, where mineflayer's lookups are wrong for 1.21.11. The interface, not skills, sets the ceiling: skills stay shortcuts, and an `input` step of tick frames lets a program combine keys, look, attack and use on one tick.

## God mode: the world mod (2026-11-30; ROADMAP A12, DECISIONS 2026-11-30)
On the founder's worlds the agent's knowledge is not limited to what it perceived (VISION "God mode"). `mod/` is a server-side Fabric mod with a loopback HTTP API (`/v1/info|find|players|entities|events|block|volume|locate`); `adapter/src/act/god.ts` is its client, attached per agent at spawn when the mod answers. Loaded chunks are read on the server thread in 4 ms slices between ticks (palette checks skip sections), saved chunks through the server's async region IO and decoded off-thread; nothing generates terrain. Acting still goes through the agent's own player. Users so far: gathering (`GatherSkill.goToKnown`: the nearest source, walking to open faces near its own level first, digging to buried ones). Next: a tool for the mind and chat, and events in its observation. Without the mod, everything above (perception tiers, memory) is the whole picture.

## Reuse, build, research
| Capability | Reuse (verify licence and version first) | Original engineering | Research when its slice starts (time-boxed) |
|---|---|---|---|
| Protocol, state, inventory, crafting calls | Mineflayer, minecraft-data, prismarine-* | | |
| Movement, parkour | prismarine-physics (patched), pathfinder move generator | simulate-then-commit controller (done), trajectory planning for hard jumps | parkour technique set for 1.21 |
| Resource acquisition | minecraft-data recipes, loot, tools; mineflayer-collectblock / -tool as references | goal planner over the knowledge graph, mining strategies, delivery verification | ore distribution and mining strategy for 1.21 |
| Combat | mineflayer-pvp as a baseline opponent | combat controller with mode profiles, projectile prediction | 1.21 PvP mechanics (sprint reset, crits, shields, axes) |
| Building | prismarine-schematic (.schem), Litematica formats, existing schematics as references | blueprint IR, construction executor (reach, scaffolding, order), refinement edits | procedural architecture (GDMC/GDPC), voxel generative design, multimodal aesthetic evaluation |
| Rendering for evaluation | prismarine-viewer (headless renders) | rubric and comparison | |
| Reasoning | provider SDKs behind our gateway | plan schema, validation, prompts, memory retrieval | hierarchical planning and skill libraries (Voyager, Mindcraft) |
| Game completion | | strategy layer over goals | 1.21 speedrun routes (RSG any%), legitimate techniques |
| Team coordination | SQLite ledger; task allocation ideas from multi-robot task allocation (auctions, contract net) | coordinator, claims/leases, reservations, logistics, team planner prompts | re-check Mindcraft/MineCollab, TeamCraft, VillagerAgent, Project Sid when S7 starts (`docs/research/multi-agent.md`) |
| Memory | SQLite | world and social memory model | |

## Breath (implemented 2026-11-26, `adapter/src/locomotion/breath.ts`)
Survival-critical, so it is a reflex inside locomotion, not a model decision. Every tick, before any task, the controller asks `Breath.decide()`; when it says `going_for_air` or `refilling` it owns the controls, then hands back to the task.
- Perception: ticks of air left (oxygen x 15, x (Respiration + 1); unlimited under Water Breathing / Conduit Power, which also covers a turtle helmet's effect) and air sources found by a bounded flood fill through swimmable water: open surface, sealed pockets, the inside of a door, bubble columns, plus a straight-up probe for deep open water. Sources are ranked by estimated swim time along the fill's route (rising and sinking budgeted separately), so a pocket 9 blocks up beats a surface 30 blocks round a roof.
- Rule: go when air left <= route time x 1.25 + reserve; refill to a target; re-pick if a clearly cheaper source appears.
- Contract for higher layers (task planner / model, later): `breath.status()` (oxygen, ticks left, protection, ranked sources with routes, mode) for reasoning about underwater work, and `breath.setPolicy({ reserveTicks, refillTo, allowed, searchRadius })` for a mission, clamped by `sanitizePolicy` (reserve >= 1.5 s, refill >= 8). A planner can choose to bring doors or potions, pick a route that passes pockets, or refill partly between dives; it cannot switch the reflex off.
- Extension points, not built yet (need item and placement skills, roadmap A6): place a door against a wall to make a pocket, drink water breathing, equip a turtle helmet, use a conduit.

## Migration triggers
Revisit the adapter if game-version lag, unacceptable physics limitations, resource consumption, distribution complexity or measured overhead demonstrably blocks product quality. Revisit Rust/IPC decisions if the integration impairs reliability or iteration. Do not migrate just because another language is fashionable.
