# Evaluation and gameplay evidence

## Core standard
We want enjoyable human-like multiplayer, not simply an optimal path or a high skill-count. Treat automated metrics as proxies, not the final judge of human-likeness. Founder observation and consenting playtests matter. Do not optimize to evade bot detection.

## Capability levels (breadth before depth)
| Level | Meaning |
|---|---|
| L1 Functional | Does it independently, in a prepared scenario. |
| L2 Reliable | Succeeds consistently in representative situations, including unfamiliar seeds. |
| L3 Skilled | Performs like an experienced player. |
| L4 Exceptional | Approaches or beats expert humans. |
| L5 Superhuman | Pushes the legitimate mechanical or strategic limits (Unrestrained Mode). |
Get the major disciplines to L1-L2 and integrated before pushing any one to L4-L5, unless a weakness blocks progress elsewhere. Target levels per gate: Gate A, core survival breadth at L1-L2 (movement L2-L3); Gate B, flagship capabilities (resource acquisition, building, combat, progression, modes) at L2-L3; Gate D, per-discipline L4-L5.

## Capability status vocabulary
Use exactly these words in STATUS, ROADMAP evidence and reports: **Planned** (in the roadmap, no code), **Experimental** (research or spike), **Partial** (some code, not end to end), **Implemented** (code complete, not yet run in its scenario), **Tested** (passes automated checks or harness scenarios, with run ID), **Demonstrated** (shown in real play or a founder playtest, with notes). Never describe a Planned or Partial capability as working.

## Benchmark set (keep it small; add a benchmark only for a real failure or a consequential risk)
| Benchmark | Measures | Status |
|---|---|---|
| Movement suite (`npm run movement`) | travel, follow, swim, breath, dives; time, gaps, camera, safety | Tested |
| Survive the night (S1) | food, mobs, hazards, death recovery, reflex latency, task resume | Planned |
| Objective completion set (S2+) | natural-language requests -> delivered outcomes, request-to-action latency, cost per request | Planned |
| Resource requests (B9) | "get me N X" on unknown seeds: success, delivered count, time, deaths, efficiency vs a human reference | Planned |
| Builds (B10) | briefs -> built structures: blueprint match %, functional checks, founder aesthetic rating, multimodal rubric on renders | Planned |
| Combat (B12, D3) | PvE encounter survival; PvP vs a mineflayer-pvp baseline, then consenting humans: win rate, damage ratio | Planned |
| Parkour courses (B12, D4) | completion and time on a fixed course set | Planned |
| The Dragon Run | autonomous game completion on unknown seeds (below) | Planned |
| Team scaling (A7, B13, D5-D7) | the same objective and seed at N = 1, 2, 4 (later 10, 20, 100) agents: speedup T1/TN, efficiency speedup/N, duplicated work, conflicting placements/breaks, idle fraction, recovery time after injected death/disconnect, model tokens per completed objective (below) | Planned |
| Soak and cost (A10, B3, B5) | crash-free hours, memory, event-loop lag, inference cost per play-hour | Planned |

## The Dragon Run (permanent end-to-end benchmark)
Fresh random seed the agent has never seen, normal survival, no privileged information, no human help (any intervention is counted). Stages, each recorded with its time: 1 first night survived; 2 iron tools and shelter; 3 diamonds or equivalent gear; 4 Nether entered; 5 blaze rods; 6 ender pearls/eyes; 7 stronghold found; 8 End entered; 9 dragon killed. Post-game extensions: elytra, Wither. Metrics per run: furthest stage, stage and completion times, success rate across seeds, deaths, interventions, resource efficiency, recoveries from setbacks, inference cost and model calls, planning and execution time. Report over N >= 5 seeds; record seeds. Milestone targets live in ROADMAP (A6/A8: stages 1-2; B12: stage 5; D1: completion, then competitive times). Advance it in finite steps; it is not a perpetual tuning target.

## Team scaling (multi-agent benchmark)
Productivity gain is the point of a team, so it is measured, never asserted: identical objective, seed, start positions and starting kit at each N; wall time to verified completion (the completion predicate, not the agents' reports); the single-agent run uses the same code with N=1. Where N=1 is too slow to run (city scale), extrapolate from a measured fraction and say so. Record per run: speedup and efficiency, duplicated work (blocks mined or items gathered beyond need), conflicts (placements or breaks against the plan or a teammate's work), idle time per agent with reasons, reassignments and recovery time after injected failures, model calls and tokens split into planning vs per-agent. Report medians over >= 5 runs. Targets live in ROADMAP (A7, B13, D5-D7) and are re-set with evidence once S7's first measurements exist.

## Proportionate testing
Test effort follows importance and risk: representative real gameplay, critical and common paths, consequential regressions, end-to-end objective completion, and the reliability of foundational systems (task lifecycle, reflexes, safety). Reuse the harness rather than writing bespoke tests. Skip synthetic tests for obscure, low-impact cases; note them as untested instead. Never trade away correctness, safety, data integrity or essential reliability for speed.

**Time cap: no single test run over ~10 minutes** (founder, TASTE 2026-11-26 "no hour-long tests"). Run the scenarios a change touches, a few reps; the whole movement suite at most once at 1 rep (~10 min), only when closing a milestone; multi-rep full suites only when the founder asks. Long or flaky evidence is not worth the wait. A criterion that says "N/N reps" is met from saved runs already made plus targeted reruns of what changed, not by re-running the whole suite each session.

## Aesthetic and subjective evaluation
Architecture and "feels like a player" are judged by the founder (and later consenting testers), supported by objective checks (blueprint match, structure and function checks) and a multimodal rubric scored on rendered views. Evaluate autonomy on unfamiliar seeds, not only curated demos.

## First scenarios (proposed; choose a feasible subset per milestone)
| Scenario | Observe |
|---|---|
| Join a disposable survival server | Distinct player visible, no operator privileges, clean disconnect |
| Chat: come here | Correct authorized target, eventual arrival, meaningful status on failure |
| Follow a moving human | Distance distribution, lost-target events, collisions, unnecessary stops, catch-up behavior |
| Traverse clear ground | Sprint/jump rhythm, speed and hunger awareness, natural heading changes |
| Traverse hazards and uneven ground | Falls, stuck time, appropriate safe movement, recovery |
| Idle near human | Context-appropriate gaze and activity without meaningless jitter |
| Threat during task | Time to reaction, self-preservation, interruption, safe resume |
| Shared resource gathering | Task completion, no obstruction or unauthorized actions, useful initiative |
| Model outage | Local survival and clean degradation, no crash or uncontrolled actions |
| Stop or disconnect | Immediate cancellation, released controls, no uncontrolled actions |

## Harness requirements
Use a version-pinned local disposable server, documented setup, reproducible seed/fixtures, controlled initial inventories and consistent time limits. Separate fixtures from real saves. Prefer server-observed evidence or recorded clips with appropriate permissions. Record run ID, scenario, commit, versions, parameters, seed, timing, outcome, errors and artifacts. Keep raw bulky recordings out of git; retain summaries and reproducible commands. Measure control-loop rates and end-to-end response separately. Compare baselines under identical conditions and report failures, sample sizes and limitations. No fabricated telemetry or cherry-picking.

## Founder review
Give a short demo script, what to observe, and the one or two most important questions. Ask for feedback about felt experience rather than requesting implementation decisions. Translate feedback into testable changes, document in `docs/TASTE.md`, then retest. A visually smoother path can still be a worse experience if it makes the player unsafe or slow.

## Definition of done
Actual code and relevant tests, a repeatable run command, verified outcome or explicitly blocked tests, no known uncontrolled actions, meaningful logs, and updated status. A mock demonstration is labeled as such.

## Architecture spike and runtime diagnostics
Compare an existing Mineflayer-only behavior with the same observation/action workload across the proposed Rust boundary. Pin versions, hardware, scenario and sample size. Record median/p95/p99 tick processing and bridge latency, event-loop lag, CPU/RSS, queue depth, dropped/stale observations, deadline misses and action-to-visible response if measurable. Distinguish server tick rate from client control loop and render rate. Test cancellation, rapid goal changes, missing observations, bridge shutdown and fail-safe release of controls. Avoid full-chunk copying. A 20 Hz loop nominally has a 50 ms period; do not treat this as a guaranteed budget or claim native code is faster without evidence. Use an explicit baseline and document acceptable tradeoffs. Human-likeness remains a qualitative playtest criterion supported by objective proxies.
