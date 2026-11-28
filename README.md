# GMI (General Minecraft Intelligence)

An experimental AI player for Minecraft Java Edition. The goal is an independent player that can keep you company, take requests in plain language and, underneath, play as well as the best human players: survival, gathering, building, combat, parkour and eventually beating the game, all within the normal game mechanics. [Vision](docs/VISION.md) · [Roadmap](docs/ROADMAP.md) · [Current status](docs/STATUS.md)

**Status: pre-alpha, in active development.** It runs on a disposable local server. What works, what doesn't and what has only been measured once are tracked in [`docs/STATUS.md`](docs/STATUS.md).

The central design choice is to keep the language model out of the 20 Hz control loop. A Claude model decides what to do and talks to players; a TypeScript controller on top of Mineflayer carries each decision out tick by tick, with reflexes (breath, hazards, eating) that never wait on an API call.

## Measured so far

All results are from the project's own harnesses on a local Minecraft 1.21.11 server, with the commit, run ID and method recorded in the linked reports.

| What | Result | Report |
| --- | --- | --- |
| Movement, full suite | 163/165 trials over 33 scenarios (flat, forest, hills, water, ladders, tunnels, caves, following a moving player), commit `ef64c99`, 2026-11-27 | [movement.md](docs/benchmarks/movement.md) |
| Movement, against stock Mineflayer Pathfinder | 100/100 vs 28/40 trials on 20 shared scenarios, 2026-11-26; GMI was faster on every scenario both completed, e.g. flat 12.9 s vs 16.1 s | [movement.md](docs/benchmarks/movement.md) |
| Chat requests to actions | 105/110 (95.5%) on a held-out set of realistic chat lines, Claude Haiku 5.5 | [ROADMAP A5](docs/ROADMAP.md) |
| Gathering and crafting | Iron pickaxe from an empty inventory, 3/3 runs in the prepared `grove` arena | [ROADMAP A6](docs/ROADMAP.md) |
| Autonomous play, cost and latency | Mind loop on Claude Opus 5.5: about 2.3 s per decision (p50), $3.07 per play-hour in a measured session | [mind-loop.md](docs/benchmarks/mind-loop.md) |
| Unknown natural worlds ("Dragon Run") | Stages 1–2 (survive the first night; an iron pickaxe and an enclosed shelter) reached 3/17 across revisions, short of the 3/5 target; moved to the backlog | [dragon-run.md](docs/benchmarks/dragon-run.md) |

Some caveats matter. The stock comparison used two repetitions per scenario against five for GMI, and the two were separate runs. The players GMI follows are scripted testers, and there is no recorded human baseline yet. These numbers cover specific skills, not general Minecraft ability. Failures are recorded alongside successes.

## How it works

```text
Game state -> perception / memory -> model reasoning (Claude)
    ^                                      |
    |                                      v
Minecraft <- 20 Hz controller + reflexes <- task arbitration
```

- **Locomotion** ([`adapter/src`](adapter/src)): its own route planner and controller instead of Mineflayer Pathfinder, with sprint-jumping, smoothed camera motion, pace-matched following, swimming, breath management, ladders and doors. Per-tick traces measure speed, collisions, stops and camera behaviour.
- **Arbitration:** one owner of the controls at a time, with cancellation, interruption and resume, so a player's request can preempt the agent's own goal and the goal comes back afterwards.
- **Mind loop:** the model sees structured perception (inventory, nearby entities, blocks, sounds, chat) and can request a rendered first-person picture. It picks its own goals, plans with crafting and mining primitives, and keeps skills, lessons and remembered places across restarts.
- **Evaluation:** separate harnesses for movement, behaviour scenarios, chat intent, blind request sets and timed play sessions, with committed summaries in [`bench/`](bench).

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) covers the layers and the boundary contract. A Rust crate ([`core`](core)) is a deliberate placeholder until a measured need justifies moving code into it.

## How it is built

I set direction, review gameplay and make the product calls. Coding agents do the research, implementation, testing and routine engineering decisions: mostly Claude Code, with Codex reviewing Claude's work and taking some missions, and each cross-reviewing the other's commits. Durable project state lives in the repository ([`docs/STATUS.md`](docs/STATUS.md), [`docs/ROADMAP.md`](docs/ROADMAP.md), [`docs/DECISIONS.md`](docs/DECISIONS.md), [`docs/TASTE.md`](docs/TASTE.md)) rather than in any chat, so a new session on either provider can pick the work up.

An unattended runner works through missions back to back. A dashboard can pause it, stop it and steer it live. A supervisor restarts it when it crashes or hangs. For a repeated fault it can attempt a bounded repair, which is reverted if it touches a protected file or breaks `npm run check`. Anything beyond that is held for me. How it works is in [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md). [`docs/STATUS.md`](docs/STATUS.md) says which recovery paths have been verified end to end and which are only unit-tested.

## Run locally

Pinned toolchain: Node 24, Java 21, Rust 1.100.0 and the vanilla Minecraft 1.21.11 server. It is verified on macOS (Apple Silicon); Linux is untested. The server scripts refuse to run until the person running them has accepted the Minecraft EULA. The model features need an Anthropic API key in `.env.local`; without one, chat falls back to keyword matching. See [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for prerequisites, the EULA step and configuration.

```sh
git clone https://github.com/umairair/gmi.git && cd gmi
npm run setup
npm run check
```

```sh
npm run server:start
npm run bot
```

Then join `localhost` from a Minecraft 1.21.11 client and say `come here`, `follow me` or `stop`. Scripted playtests are in [`docs/PLAYTESTS.md`](docs/PLAYTESTS.md).

| Command | Purpose |
| --- | --- |
| `npm run check` | Roadmap check, type check, TypeScript tests, Rust lint and tests |
| `npm run movement` | Movement harness (GMI vs stock pathfinder) |
| `npm run scenarios` | Behaviour scenarios (tasks, eating, stopping) |
| `npm run chat:eval` | Chat intent evaluation |
| `npm run mind:session` | Timed autonomous play session with cost report |
| `npm run doctor` | Toolchain diagnostics |

## Start here (coding agents and contributors)

- **Coding agents (any provider):** read [`AGENTS.md`](AGENTS.md). To pick up the work, open the repo and say "Continue the current mission".
- **New machine:** [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) → "New machine" (`npm run setup`, then `npm run check`).
- **Where things stand:** `npm run resume` (or read [`docs/STATUS.md`](docs/STATUS.md) and [`docs/ROADMAP.md`](docs/ROADMAP.md)).

Private credentials, account tokens, game saves and machine-specific artifacts stay outside version control.
