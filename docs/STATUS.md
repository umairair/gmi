# Current project state

## Milestone 0 — discovery and first vertical slice
Status: IN PROGRESS. Development environment and Mineflayer baseline are working (on `main`). Competitive research, the Rust boundary spike and human-like movement work have not started.

Next action: continue `/mission` from step 1 (research) and step 2 (boundary spike); the environment part of step 3 is done. Investigate the local environment and competitors; verify candidate foundations and the Rust/TypeScript integration boundary; establish a disposable test server and implement a first working independent player with chat and a movement/following loop. Prefer one small Rust-owned behavior if the spike supports the hybrid. No architecture benchmark has been run yet. Choose a narrower safe slice if necessary, document blockers and continue with unblocked work.

## Verified results
2026-11-26, commit 295fcda on `main`:
- Toolchain: Node 24.13.0, Java 21.0.9 Temurin, Rust 1.100.0, `npm run doctor` passes.
- Disposable vanilla 1.21.11 server, loopback-only, offline mode, pinned seed `ai-player-dev`, RCON for the harness.
- `npm run check`: tsc clean, 3/3 TS unit tests, cargo fmt/clippy clean, 1/1 Rust test (placeholder crate).
- `npm run smoke`, 5 consecutive passes: join, greet reply, "come here" from 23–28 blocks (12.7–14.3 s, sprint 85% of samples, 6–8 jumps), "follow me" catch-up from 14–20 blocks (2.1–3.9 s), "stop" clears the goal and halts in ≤0.5 s.

## Known limitations
- "come here" averages roughly 2 blocks/s over ~26 blocks even with sprint on most of the way; sprint speed is ~5.6 blocks/s, so path quality or recomputation is costing time. Not yet investigated.
- Chat understanding is a keyword parser (`adapter/src/commands.ts`), not a model.
- The Rust crate is a placeholder; no Rust-owned behavior exists yet.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's Microsoft/Mojang auth dependencies; not used in offline mode. Revisit before online-mode support.
- An early smoke run reported a false follow pass because a teleport into water silently failed; the harness now verifies separation, retries placement and re-anchors the tester each run.

## Founder decisions needed
None yet. Ask only when materially blocked or when approval is required (credentials, cost, external deployment, real account/world, irreversible decisions, or meaningful taste review).

## Open branches
None. `main` is the trunk.

## Resume notes
Update after every pushed work unit (CLAUDE.md "Continuity"): what changed, what was verified, what is half-done, and the exact next step. Keep this file current enough for a fresh Claude session to continue with no chat history.

- 2026-11-26: Claude Code project environment added: `.claude/settings.json` has a SessionStart hook (prints branch, sync state, recent commits and this file) and a Stop hook (blocks ending a turn with uncommitted or unpushed work). Every change is now committed and pushed to `origin/main` automatically.
- To resume in a new chat: open this folder in Claude Code. The hook loads this file; continue from "Next action".

- 2026-11-26 (wip): Uncommitted locomotion work found at session start and pushed as-is: `adapter/src/locomotion/{motion,planner}.ts` + `motion.test.ts` (prismarine-physics based), `scripts/rcon.ts` helper, deps `prismarine-physics`/`vec3`. NOT verified (`npm run check` not run on it). Next: run `npm run check`, then continue the "come here" speed investigation.
