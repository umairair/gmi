# GMI (General Minecraft Intelligence)

A model-agnostic embodied AI platform that transforms frontier models into autonomous Minecraft players through closed-loop perception and control, LLM-driven reasoning, hierarchical planning, persistent memory, continual adaptation, and multi-agent orchestration.

It is pre-alpha and runs on a disposable local server. [`docs/STATUS.md`](docs/STATUS.md) tracks what works, what doesn't, and what has only been measured once.

The main design decision is to keep the language model out of the 20 Hz control loop. A frontier model (Claude Opus 5.5 by default) chooses goals and talks to players, and a TypeScript controller built on Mineflayer carries out each decision tick by tick. Reflexes like holding its breath or eating don't wait for the model to answer.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/movement-vs-stock-dark.svg"><img src="docs/images/movement-vs-stock-light.svg" width="100%" alt="Median time to finish each of 20 movement scenarios: GMI passed 100 of 100 trials and was faster wherever both finished, while the stock Mineflayer pathfinder passed 28 of 40 and failed six scenarios outright"></picture>

## Results so far

Each result comes from the project's own harnesses on a local Minecraft 1.21.11 server. The linked reports record the commit, run ID and method.

| What | Result | Report |
| --- | --- | --- |
| Movement, full suite | 163/165 trials over 33 scenarios, including forests, hills, water, ladders, tunnels, caves and following a moving player (commit `ef64c99`, 2026-11-27) | [movement.md](docs/benchmarks/movement.md) |
| Movement vs stock Mineflayer Pathfinder | 100/100 vs 28/40 trials on 20 shared scenarios (2026-11-26). GMI was faster on every scenario both finished, e.g. flat ground in 12.9 s vs 16.1 s | [movement.md](docs/benchmarks/movement.md) |
| Chat requests to actions | 105/110 (95.5%) on a held-out set of realistic chat lines, with Claude Haiku 5.5 | [ROADMAP A5](docs/ROADMAP.md) |
| Gathering and crafting | Iron pickaxe from an empty inventory in 3/3 runs, in the prepared `grove` arena | [ROADMAP A6](docs/ROADMAP.md) |
| Autonomous play | About 2.3 s per decision (p50) and $3.07 per hour of play on Claude Opus 5.5, in a measured session | [mind-loop.md](docs/benchmarks/mind-loop.md) |
| Fresh random worlds ("Dragon Run") | Reached stages 1–2 (survive the first night; an iron pickaxe and an enclosed shelter) 3 times in 17 runs across revisions. The target is 3 of 5, so this is still open | [dragon-run.md](docs/benchmarks/dragon-run.md) |

The stock comparison ran two repetitions per scenario against GMI's five, in separate runs. The players GMI follows are scripted, and there is no recorded human baseline yet. These numbers cover specific skills and say nothing about general Minecraft ability.

## How it works

```text
Game state -> perception / memory -> model reasoning
    ^                                      |
    |                                      v
Minecraft <- 20 Hz controller + reflexes <- task arbitration
```

The movement controller in [`adapter/src`](adapter/src) replaces Mineflayer's pathfinder with its own route planner. It sprint-jumps, smooths the camera, matches pace when following someone, swims, manages its air, and handles ladders and doors. Every run records per-tick traces of speed, collisions, stops and camera motion.

Only one task controls the bot at a time. A player's request can interrupt the bot's own goal, and the goal resumes afterwards.

The model gets structured perception (inventory, nearby entities and blocks, sounds and chat) and can ask for a rendered first-person image. It picks its own goals, plans with crafting and mining primitives, and keeps learned skills, lessons and remembered places across restarts.

There are separate harnesses for movement, behaviour scenarios, chat intent, blind request sets and timed play sessions, with summaries committed in [`bench/`](bench). [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) covers the layers in more depth. The Rust crate in [`core`](core) is a placeholder until something measurably needs it.

## Run locally

You need Node 24, Java 21, Rust 1.100.0 and the vanilla Minecraft 1.21.11 server. It has been tested on macOS with Apple Silicon; Linux hasn't been tried. The server scripts won't start until whoever runs them has accepted the Minecraft EULA. Without an Anthropic API key in `.env.local`, chat falls back to keyword matching and the autonomous mode is off. [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) has the full setup.

```sh
git clone https://github.com/umairair/gmi.git && cd gmi
npm run setup
npm run check
```

```sh
npm run server:start
npm run bot
```

Then join `localhost` from a Minecraft 1.21.11 client and say `come here`, `follow me` or `stop`. [`docs/PLAYTESTS.md`](docs/PLAYTESTS.md) has scripted playtests.

| Command | Purpose |
| --- | --- |
| `npm run check` | Roadmap check, type check, TypeScript tests, Rust lint and tests |
| `npm run movement` | Movement harness (GMI vs stock pathfinder) |
| `npm run scenarios` | Behaviour scenarios (tasks, eating, stopping) |
| `npm run chat:eval` | Chat intent evaluation |
| `npm run mind:session` | Timed autonomous play session with a cost report |
| `npm run doctor` | Toolchain diagnostics |

Credentials, game saves and machine-specific files stay out of version control.
