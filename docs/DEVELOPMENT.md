# Development setup and operating workflow

## New machine (macOS or Linux)
Pinned toolchain: Node 24 (`.node-version`), Java 21 (Temurin), Rust 1.100.0 (`rust-toolchain.toml`), Minecraft Java **1.21.11** (vanilla server; Mineflayer 4.39.0 lists it as tested and it runs on Java 21; 26.x needs Java 25). Verified on Apple M4 Pro (macOS); the scripts avoid macOS-only tools, but Linux is untested.

System tools (install once, by whoever owns the machine):
- Git, curl, openssl (preinstalled on macOS; package manager on Linux).
- Node 24: any version manager that reads `.node-version` (fnm, nvm, volta) or https://nodejs.org.
- Java 21: https://adoptium.net (Temurin 21).
- Rust: https://rustup.rs. `scripts/cargo.sh` also finds Homebrew's keg-only rustup (`/opt/homebrew/opt/rustup/bin`), so no shell-profile edits are needed; rustup installs 1.100.0 from `rust-toolchain.toml` on first use.
- Optional: `gh` (GitHub CLI); a Minecraft Java client for playtests.

Then:
```
git clone https://github.com/umairair/ai-player.git && cd ai-player
npm run setup           # npm ci, Rust toolchain, test-server config (if EULA accepted), then doctor
npm run check           # roadmap check + tsc + TS tests + cargo fmt/clippy/test
```
`npm run setup` is idempotent and installs nothing system-wide. Pushing needs the machine owner's git credentials (an HTTPS credential helper or `gh auth login`); agents never handle tokens.

The Minecraft EULA: `.eula-local` records that the person running the server accepted https://aka.ms/MinecraftEULA; scripts refuse to write `eula.txt` without it, and agents must not create it on anyone's behalf. The founder runs `echo "accepted $(date -u +%FT%TZ) by <name>" > .eula-local` once per machine.

Not in git, recreated by setup or by running things: `node_modules/`, `.local/` (server jar cache, world, generated RCON password, harness lock), `artifacts/` (raw traces; a run directory without `summary.json` was interrupted), `.eula-local`, `.research/` (optional shallow clones of upstream and competitor repos for source study; re-clone from the links and revisions in `docs/research/` and `docs/RESEARCH.md`). Nothing else on the machine is needed. Agent-private memory (e.g. Claude's `~/.claude/projects/...`) is not project state.

## Commands
```
npm run resume          # session start: sync state, interrupted work, roadmap, STATUS handoff
npm run handoff         # before stopping: fails while work is uncommitted or unpushed
npm run doctor          # verify toolchain
npm run server:setup    # download + SHA-1 check server.jar, write loopback-only config (needs .eula-local)
npm run server:start    # 127.0.0.1:25565, offline mode, RCON on 127.0.0.1:25575
npm run smoke           # in-world scenario: join, greet, come here, follow, stop -> artifacts/smoke-*.json
                        # (-- --live adds five requests on the real chat model, timing line -> first move)
npm run bot             # run the agent (Sol_AI) for a manual playtest (LOCO=baseline: stock pathfinder)
npm run movement        # movement scenario harness (ours vs baseline) -> artifacts/movement/<run>/
npm run arena -- --player <Name> --arena forest   # teleport yourself + bot into a test arena
npm run scenarios       # behaviour scenarios (tasks, eating, stop) -> artifacts/scenarios/<run>/
npm run record-human -- --player <Name> --arena flat --save   # record your own run for comparison
npm run check           # roadmap check + tsc + TS tests + cargo fmt/clippy/test
npm run roadmap         # release-gate readiness computed from docs/ROADMAP.md
npm run server:stop     # clean save + shutdown; server:reset deletes the world
```
Server state lives in `.local/` (gitignored); the RCON password is generated into `.local/rcon-password`. Ports, seed and heap can be overridden with `MC_PORT`, `MC_RCON_PORT`, `MC_SEED`, `MC_HEAP`. While someone is on the main server (a founder playtest), harnesses can use a second disposable server instead: `export MC_SERVER_DIR=.local/server-alt MC_PORT=25566 MC_RCON_PORT=25576`, then `npm run server:start` and `npm run smoke` (or another harness) in that shell; stop it with `npm run server:stop` in the same environment.

Founder playtest: start the server, `npm run bot`, then in the Minecraft launcher pick release 1.21.11 → Multiplayer → Direct Connect `localhost`. Chat `come here`, `follow me`, `stop`, `go to x y z` / `go to x z`. Scripted playtests: `docs/PLAYTESTS.md`. The no-skill set: `npm run noskill -- --set requests|holdout2|...|holdout9|sight|night [--case ids] [--save] [--dry]` (`--dry` builds each scene and judges it without saying the line: run it before a new set's scored first run) (`--repeat`: the skill-learning benchmark, each case twice with the learned-skill library emptied before the first; `--demote <id>`: that case three more times, the 3rd and 4th sabotaged so its skill is demoted; `--set lessons --repeat`: a failure a lesson should prevent the second time; `docs/benchmarks/skill-learning.md`). `npm run bot` keeps what it learns in `.local/agents/<name>/` (`skills.json`, `lessons.json`, `experience.jsonl`); delete that directory to make it forget (live model, about $0.004 a run, about 5 minutes; second server while anyone is on the main one; `docs/benchmarks/noskill.md`).

Movement harness: `npm run movement -- --impl ours,baseline --scenario flat,forest --reps 3 [--save-summary]`. Arenas are built by RCON in the disposable world (x=3000, y=140); traces include per-tick pose, controls, server-visible camera and tick cost. `LOCO_TRACE=1` adds every simulated candidate per decision. `npx tsx scripts/movement/report.ts bench/movement/<run>.json` prints the comparison table. One harness run at a time (lock file); harnesses refuse while other players are online. Rough wall time (M4 Pro): scenarios run 3-35 s each plus a few seconds of arena setup, so one scenario at 5 reps is about 1-3 min and the full suite (23 scenarios) at 5 reps about 40 min; run single scenarios to reproduce a claim cheaply.

Behaviour harness: `npm run scenarios -- --scenario eat_follow,eat_goto,stop_now,disconnect --reps 3 [--save-summary]` (same server, arenas, lock and player check as the movement harness; controlled inventory and hunger; pass/fail from task events and tick samples; summaries in `bench/scenarios/`). Rough wall time: `eat_follow` ~50 s, `eat_goto` ~25 s, `stop_now` ~15 s, `disconnect` ~10 s per rep.

## Chat model (optional)
Without a key the agent understands chat through the deterministic keyword fallback. With one, chat goes to Claude Opus 5.5 (founder, 2026-11-27) through `adapter/src/chat/anthropic.ts` (official `@anthropic-ai/sdk`, pinned), then through the same validator. The founder creates the key and sets the monthly cap in the Anthropic Console; put it in the gitignored `.env.local` at the repo root as `AI_PLAYER_ANTHROPIC_API_KEY=...` (not `ANTHROPIC_API_KEY`, which would switch Claude Code to API billing). Agents never create, print, log or commit it. Knobs: `AI_PLAYER_CHAT_MODEL` (default `claude-opus-5-5`; also `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-fable-5-2`; Opus is about 40x Haiku's spend, so the scripted runs below cost that much more), `AI_PLAYER_CHAT_EFFORT` (`low` default, `medium`, `high`), `AI_PLAYER_CHAT_BUDGET_USD` (per bot session, default 5, founder 2026-11-27), `AI_PLAYER_CHAT_PROVIDER=none` (force offline). With a model, `npm run bot` also runs the mind loop (it acts on its own between requests): `AI_PLAYER_MIND=off` for a commands-only bot, `AI_PLAYER_MIND_THINK=on` to give its decisions a thinking pass (slower). `npm run mind:probe [-- --save]` measures it in-world on the live model (about 2 minutes, well under a cent; use the second server while anyone is on the main one). `npm run mind:session -- --minutes 10 [--save]` lets the full agent play for up to 10 minutes (normal day cycle, mobs, a player who chats and asks for one thing) and reports model spend by purpose and per play-hour (`docs/benchmarks/mind-loop.md`). `--continue <state dir>` carries on from an earlier session (same agent state, world, inventory and position; for back-to-back sessions). `--seed random|<seed>` is the Dragon Run: a fresh natural world from that seed, no arena, setup or player, and the world's own clock. It resets the world, so it refuses unless `MC_SERVER_DIR` points at a disposable server other than the playtest one (e.g. `.local/server-dragon`, ports 25567/25577). Stages go to `<state dir>/dragon.json` across `--continue` legs (`docs/benchmarks/dragon-run.md`). `npm run mind:goals [-- --save]` (about 80 s) checks its own goals: it picks one with a reason, says what and why when asked, does a player's request first and goes back to its goal, and keeps the goal across a restart (`goals.json`/`goals.jsonl` in its state dir). `npm run mind:perception [-- --save]` (about 40 s, a fraction of a cent on Haiku 5.5, the default for this probe) sets up each perception row in the field arena (held, worn and worn-out items, effects, weather, biome, a player's bow and crouch, a sound through a wall, a player building, a mob hurt and dying, an ore it walked away from) and checks that each reached the model in a request (`docs/benchmarks/perception-coverage.md`). The agent keeps what it saw where in `<stateDir>/worlds/<server>/seen.json` (ores, containers, workstations, beds, spawners, portals, its deaths, the players it met); delete it to make it forget a world. The model asks for details with `inspect` (a block, an entity, all of a kind, remembered places). Sight: the model can call `look` for a rendered first-person picture (`adapter/src/act/sight.ts`, `docs/benchmarks/sight.md`); `AI_PLAYER_SIGHT=off` keeps it to structured perception; `npm run noskill -- --set sight` checks it in-world. `npm run chat:eval -- --provider anthropic --save` scores the held-out intent set against the model and records plan latency (~120 calls, about a cent on Haiku); `--set holdout2` is the second held-out set (written after the prompt was tuned on the first, so it is the one that counts), `--set dev` the dev set.

## Session runner (unattended missions on the founder's Mac)
One-time: sign the Claude Code CLI in with the founder's Claude Max account (`~/.local/bin/claude auth login`; the desktop app's login is separate). Then:
```
npm run runner -- --verify-handoff   # two short sessions proving the handoff (each commits a line to STATUS "## Runner")
npm run runner                       # missions back to back; leave it running in a Terminal tab
npm run runner:status                # phase, writer lock, flags, pending steering, founder items, recent log
npm run runner:pause                 # hold at the next session boundary (runner:resume continues)
npm run runner:steer -- "text" [--now]  # steer the next session's prompt, or (--now) the running session
npm run runner:stop                  # stop after the current session, or at once while paused (Ctrl-C: the session is stopped first)
npm run dashboard                    # the runner dashboard in the browser (below)
```
It launches `claude -p --model claude-opus-5-5 --effort high --permission-mode auto --input-format stream-json --output-format stream-json --verbose --replay-user-messages` from the repo root with `ANTHROPIC_API_KEY` removed, one session at a time, and writes the mission prompt as the first stdin message; stdin stays open so steering can reach the running session (the CLI injects a message after the current tool call, in the same turn, and echoes it back as the delivery receipt). Opus 5.5 at high effort is the founder-pinned default (TASTE 2026-11-26); the dashboard's Settings can override model, effort and the numbers below from the next session on.
- **Each session:** full transcript in `.local/runner/sessions/<time>-s<n>.jsonl` (every line stamped `_at`; last 60 kept), one record in `.local/runner/sessions.jsonl` (outcome, duration, turns, commits, API-equivalent cost and tokens, criteria ticked, steering delivered), and a line in `status.log`. Caps: 4 h wall clock (`sessionTimeoutMin`) and a hung-session watchdog: 20 min (`idleTimeoutMin`) with no stream output and nothing written under `artifacts/` stops it, and the next session is told why.
- **Between sessions** the runner diffs ROADMAP (`.local/runner/criteria.json`): an `(auto)`/`(review)` criterion edited but left unmet in 3+ sessions (`stuckThreshold`) puts a "say why, then change the approach or reassess" note in the next prompt, and after every 5 mission sessions (`reviewEvery`, 0 = never) that ticked something, the next session is an independent review of those ticks (`.agents/skills/independent-review`).
- **Pausing itself:** after 3 failed sessions in a row (`maxFailures`) or a `[blocked]` line in STATUS it alerts and stays alive, paused, still holding the lock; resume (dashboard or `runner:resume`) runs the next session even if the `[blocked]` line is still there, or stop it.
- **Control files** (`scripts/agent/runner-control.ts` documents them): `state.json` (what it is doing, 5 s heartbeat), flag files (`stop`, `pause`, `abort`, `wrap-up`, `review-next`, `wake`, `forget-stuck`), `config.json`, `steer.jsonl` / `steer-done.jsonl`. Steering, receipts and config are HMAC-signed with a key outside the repo, `~/.config/ai-player-runner/control.key` (0600, created on first use; `RUNNER_KEY_FILE` overrides it; delete it to rotate): the runner ignores unsigned lines, so a session can't forge "founder steering" by appending to a file, and the dashboard flags any it finds. Inside a runner session (`AI_PLAYER_RUNNER_SESSION=1`) the `runner:pause/resume/steer/stop` commands refuse.
- Alerts are macOS notifications (System Settings > Notifications must allow the terminal app, or the dashboard's opt-in browser notifications). Rules for sessions: AGENTS.md "Autonomous runner". While the runner holds its lock, the Stop hook enforces the handoff check only on runner sessions, not on interactive ones.

### Runner dashboard
`npm run dashboard` serves a local page on `http://127.0.0.1:4777` (`RUNNER_DASHBOARD_PORT`; `--no-open` to not open the browser; `RUNNER_ROOT` to watch another checkout) and opens the address it prints, `/?t=<token>`, which sets a cookie; after that the plain address works, also across dashboard restarts (the token is derived from the control key). It shows the runner's state and the live session (what it is doing now, its transcript as it streams), steering (now or next session) and the founder inbox (answer a `[decision]` from the page), analytics over every past session, the roadmap and stuck criteria, the repo and test server, the log, and settings, with a command palette (Cmd+K). It controls the runner only through the files above: start (detached; output in `.local/runner/runner.out`), pause/resume, stop, wrap up now, abort the session, kill the runner, force a review, retry now during a usage-limit backoff, clear stuck counters. Local only: it binds 127.0.0.1, rejects other Host headers, and every API call needs the token. Code: `scripts/agent/dashboard/` (`server.ts`, `data.ts`, `transcript.ts`, the contract in `api.ts`, the page in `public/`).

## Agent environments
The repo is agent-independent: `AGENTS.md` is the only project instruction file, workflows are [Agent Skills](https://agentskills.io/specification) in `.agents/skills/`, and session start/stop are plain scripts (`scripts/agent/`). Any capable coding agent opened at the repo root can be told "Continue the current mission"; `AGENTS.md` says what that means.

| Agent | Instructions | Workflows | Session start / stop |
|---|---|---|---|
| Claude Code | `CLAUDE.md` imports `AGENTS.md` | `.claude/skills/*` symlink to `.agents/skills/*` (`/next-mission`) | automatic: SessionStart hook runs `resume.sh`; Stop hook runs `handoff-check.sh` |
| Codex | `AGENTS.md` (native) | `.agents/skills/` (native, `$next-mission`) | the agent runs `npm run resume` / `npm run handoff` as AGENTS.md instructs |
| Others (Antigravity, Gemini CLI, Cursor, ...) | `AGENTS.md` (most read it; otherwise say "read AGENTS.md") | read `.agents/skills/<name>/SKILL.md` | as above |

Claude Code specifics: open the folder in the desktop Code tab or run `claude` at the root; sign in with Claude Max and pick the strongest model via `/model` (`/status` shows auth; an explicitly configured API key changes billing). Git on Windows may check symlinks out as text files; there, Claude Code still gets the instructions through `CLAUDE.md`, but the skills need `git config core.symlinks true` (Developer Mode) or copying.

Adding a new agent: no project rules in its adapter. A pointer file that says "read AGENTS.md" or a hook that calls `scripts/agent/*.sh` is enough; record it in the table above and in AGENTS.md "Agent adapters". Don't install agents or build integrations for environments we aren't using.

Several agents: one writing agent per checkout; parallel work on branches/worktrees listed in STATUS "Open branches" (AGENTS.md "Concurrent agents"). One agent implements, another can review with the `independent-review` workflow, which reproduces claims from a clean checkout and writes `docs/reviews/`.

## Autonomy and safety
Use normal permission prompts, accept-edits, or an auto mode if the agent has one. Auto mode is not unlimited authorization. Keep machine-wide changes, paid APIs, public networking, account login, destructive actions, legal terms, external pushes and publication subject to explicit approval (pushing this repo to `origin` is pre-authorized, see AGENTS.md). Never use bypass-permissions modes on the founder's personal machine. Project instructions are guidance, not a sandbox; inspect an agent's permissions before enabling more access. No account tokens, secrets, or real worlds in git or telemetry. The gameplay runtime is separate from the development agent and must use supported provider authentication and an approved budget.

## Development loop
Work is prioritized P0/P1/P2 and bounded by mission budgets, sequenced as vertical gameplay slices (AGENTS.md "Product sequencing", ROADMAP rules 8-10). The agent selects a bounded milestone step, researches, implements, runs checks and real-server scenarios, records evidence, fixes failures and delivers an actual founder playtest. Maintain small commits and concise durable docs. Local test servers use disposable fixtures, loopback-only networking and user acceptance of the applicable EULA; no live-world destructive experiments. For hybrid changes run `npm run check` (cargo fmt/clippy/test, tsc, TS tests) plus the relevant in-world scenarios.

Resume with the `next-mission` workflow; send feedback through `playtest-feedback` followed by observations; `architecture-review` when evidence suggests a major boundary change. The founder judges feel, movement, immersion, product polish and whether this is better to play with than the alternatives.
