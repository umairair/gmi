# AI Player — development workspace

Working title only. A Minecraft-first product for independent AI players that feel like real multiplayer participants. An independent agent with its own locomotion controller (sprint-jumping, smoothed camera, pace-matched following) runs on a disposable local test server, with a reproducible movement benchmark against stock Mineflayer Pathfinder; see `docs/DEVELOPMENT.md` (Quick start), `docs/STATUS.md` and `docs/benchmarks/movement.md`.

## Start here
1. Open this directory in Claude Code. Read `CLAUDE.md` and run `/mission` to begin the first milestone.
2. The founder reviews gameplay and product experience; Claude owns research, implementation, testing and routine engineering decisions.
3. Keep the durable project state in `docs/STATUS.md` and `docs/DECISIONS.md`; record experiential feedback in `docs/TASTE.md`.
4. Keep private credentials, account tokens, game saves and machine-specific artifacts outside version control.

The founder prefers a Rust-first hybrid (Rust core + TypeScript/Mineflayer adapter), subject to evidence and a small integration spike. See `docs/ARCHITECTURE.md` and `docs/DEVELOPMENT.md` for details and Mac setup. The starting documents are hypotheses and product direction, not a fixed technical specification. The first mission should resolve the architecture and create a runnable vertical slice. Do not claim implementation or test results that do not exist.
