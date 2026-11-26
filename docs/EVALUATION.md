# Evaluation and gameplay evidence

## Core standard
We want enjoyable human-like multiplayer, not simply an optimal path or a high skill-count. Treat automated metrics as proxies, not the final judge of human-likeness. Founder observation and consenting playtests matter. Do not optimize to evade bot detection.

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
