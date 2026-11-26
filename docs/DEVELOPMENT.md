# Development setup and operating workflow

## Quick start (verified 2026-11-26 on Apple M4 Pro)
Pinned toolchain: Node 24 (`.node-version`), Java 21 (Temurin), Rust 1.100.0 (`rust-toolchain.toml`), Minecraft Java **1.21.11** (vanilla server; Mineflayer 4.39.0 lists it as tested and it runs on Java 21; 26.x needs Java 25).

Rust is installed via Homebrew's keg-only `rustup`, so add it to your shell once:
`echo 'export PATH=/opt/homebrew/opt/rustup/bin:$PATH' >> ~/.zshrc`

```
npm ci                  # install pinned Node deps
npm run doctor          # verify toolchain
npm run server:setup    # download + SHA-1 check server.jar, write loopback-only config (needs .eula-local)
npm run server:start    # 127.0.0.1:25565, offline mode, RCON on 127.0.0.1:25575
npm run smoke           # in-world scenario: join, greet, come here, follow, stop -> artifacts/smoke-*.json
npm run bot             # run the agent (Sol_AI) for a manual playtest (LOCO=baseline: stock pathfinder)
npm run movement        # movement scenario harness (ours vs baseline) -> artifacts/movement/<run>/
npm run arena -- --player <Name> --arena forest   # teleport yourself + bot into a test arena
npm run record-human -- --player <Name> --arena flat --save   # record your own run for comparison
npm run check           # roadmap check + tsc + TS tests + cargo fmt/clippy/test
npm run roadmap         # release-gate readiness computed from docs/ROADMAP.md
npm run server:stop     # clean save + shutdown; server:reset deletes the world
```
`.eula-local` records that the person running the server accepted the Minecraft EULA; scripts refuse to write `eula.txt` without it. Server state lives in `.local/` (gitignored); the RCON password is generated into `.local/rcon-password`.

Founder playtest: start the server, `npm run bot`, then in the Minecraft launcher pick release 1.21.11 → Multiplayer → Direct Connect `localhost`. Chat `come here`, `follow me`, `stop`, `go to x y z` / `go to x z`.

Movement harness: `npm run movement -- --impl ours,baseline --scenario flat,forest --reps 3 [--save-summary]`. Arenas are built by RCON in the disposable world (x=3000, y=140); traces include per-tick pose, controls, server-visible camera and tick cost. `LOCO_TRACE=1` adds every simulated candidate per decision. `npx tsx scripts/movement/report.ts bench/movement/<run>.json` prints the comparison table. One harness run at a time (lock file).

## Mac setup (founder runs these if missing)
- Apple command line tools: `xcode-select --install` (skip if already installed).
- Homebrew (if missing, use https://brew.sh/), then `brew install gh`.
- Rust stable: follow https://rustup.rs/ and source `$HOME/.cargo/env` if needed.
- Node LTS: use an existing version manager or https://nodejs.org/en/download; choose and pin a version compatible with the selected Mineflayer release. Do not force a particular Node version until dependencies are checked.
- Claude Code: official setup at https://code.claude.com/docs/en/setup; sign in with Claude Max, select the strongest available Opus model via `/model`. Check `/status` for authentication/model; an explicitly configured API key can alter billing. The gameplay runtime is separate and must use supported provider authentication and an approved budget.
- Java: choose after pinning the Minecraft server version; install only what the selected server requires. Minecraft Java client installed for founder playtests.

Verify with `git --version`, `gh --version`, `rustc --version`, `cargo --version`, `node --version`, `npm --version`, `claude --version`. Claude should detect missing tools and document or request approval for machine-wide installs rather than blindly replacing installed tools.

## Claude Code environment
Open the repository folder in Claude Code (desktop Code tab or `claude` in a terminal). That alone loads everything:
- `CLAUDE.md` loads automatically and holds the standing rules, including "commit and push every change".
- `.claude/settings.json` runs `.claude/hooks/session-context.sh` at session start, which injects the git state, the roadmap readiness snapshot and `docs/STATUS.md`, and `.claude/hooks/stop-guard.sh` at the end of each turn, which refuses to stop with uncommitted or unpushed work.
- `.claude/skills/` holds `/mission`, `/next-mission`, `/playtest-feedback` and `/architecture-review`.

When a chat's context fills up, start a new session in the same folder and say "continue". New machine: `gh repo clone umairair/ai-player`, then follow Quick start.

## Repo setup
From the extracted root: `git init -b main`, `git add .`, `git commit -m "Bootstrap Rust-first AI player project"`. After `gh auth login`, the founder may run `gh repo create ai-player --private --source=. --remote=origin --push` if a new repository is desired. Do not recreate or overwrite an existing repository. Then launch `claude` from the project root and run `/mission`.

## Autonomy and safety
Use normal permission prompts, acceptEdits, or auto mode if available (`claude --permission-mode auto`). Auto mode is not unlimited authorization. Keep machine-wide changes, paid APIs, public networking, account login, destructive actions, legal terms, external pushes and publication subject to explicit approval. Never use bypass-permissions on the founder's personal machine. Project instructions are guidance, not a sandbox; inspect Claude's permissions before enabling more access. No account tokens, secrets, or real worlds in git or telemetry.

## Development loop
Claude selects a bounded milestone, researches, implements, runs checks and real-server scenarios, records evidence, fixes failures and delivers an actual founder playtest. Maintain small commits and concise durable docs. Local test servers use disposable fixtures, loopback-only networking and user acceptance of applicable EULA; no live-world destructive experiments. Provide one start/stop/test command set once implementation exists. For hybrid changes, run relevant `cargo fmt --check`, Clippy and Cargo tests plus TypeScript type checks/tests and bridge integration tests (exact commands depend on chosen project). These are proposed checks, not installed scripts or passed tests.

Resume with `/next-mission`; send feedback using `/playtest-feedback` followed by observations. Optional `/architecture-review` when evidence suggests a major boundary change. Use git worktrees only for bounded independent tasks, not concurrent uncontrolled edits to the same files. Founder judges feel, movement, immersion, product polish and whether this is better to play with than the alternatives.
