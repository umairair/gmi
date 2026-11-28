# GMI (General Minecraft Intelligence) — development workspace

The goal: the world's best Minecraft AI player, a persistent, autonomous player that can feel like a friend and, underneath, rivals the best human players (survival, resource gathering, building, combat, parkour, beating the game), with Human / Expert / Unrestrained modes within legitimate mechanics. Full ambition: `docs/VISION.md`; roadmap: `docs/ROADMAP.md`. Today: an independent agent with its own locomotion controller (sprint-jumping, smoothed camera, pace-matched following, swimming and breath management) runs on a disposable local test server, with a reproducible movement benchmark against stock Mineflayer Pathfinder; see `docs/STATUS.md` and `docs/benchmarks/movement.md`.

## Start here
- **Coding agents (any provider):** read `AGENTS.md`. To pick up the work, open the repo and say "Continue the current mission".
- **New machine:** `docs/DEVELOPMENT.md` → "New machine" (`npm run setup`, then `npm run check`).
- **Where things stand:** `npm run resume` (or read `docs/STATUS.md` and `docs/ROADMAP.md`).

The founder reviews gameplay and product experience; the coding agent owns research, implementation, testing and routine engineering decisions. Durable project state lives in the repo (`docs/STATUS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/TASTE.md`), never only in a chat. Private credentials, account tokens, game saves and machine-specific artifacts stay outside version control.
