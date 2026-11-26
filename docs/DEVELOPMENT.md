# Development setup and operating workflow

## Mac setup (founder runs these if missing)
- Apple command line tools: `xcode-select --install` (skip if already installed).
- Homebrew (if missing, use https://brew.sh/), then `brew install gh`.
- Rust stable: follow https://rustup.rs/ and source `$HOME/.cargo/env` if needed.
- Node LTS: use an existing version manager or https://nodejs.org/en/download; choose and pin a version compatible with the selected Mineflayer release. Do not force a particular Node version until dependencies are checked.
- Claude Code: official setup at https://code.claude.com/docs/en/setup; sign in with Claude Max, select the strongest available Opus model via `/model`. Check `/status` for authentication/model; an explicitly configured API key can alter billing. The gameplay runtime is separate and must use supported provider authentication and an approved budget.
- Java: choose after pinning the Minecraft server version; install only what the selected server requires. Minecraft Java client installed for founder playtests.

Verify with `git --version`, `gh --version`, `rustc --version`, `cargo --version`, `node --version`, `npm --version`, `claude --version`. Claude should detect missing tools and document or request approval for machine-wide installs rather than blindly replacing installed tools.

## Repo setup
From the extracted root: `git init -b main`, `git add .`, `git commit -m "Bootstrap Rust-first AI player project"`. After `gh auth login`, the founder may run `gh repo create ai-player --private --source=. --remote=origin --push` if a new repository is desired. Do not recreate or overwrite an existing repository. Then launch `claude` from the project root and run `/mission`.

## Autonomy and safety
Use normal permission prompts, acceptEdits, or auto mode if available (`claude --permission-mode auto`). Auto mode is not unlimited authorization. Keep machine-wide changes, paid APIs, public networking, account login, destructive actions, legal terms, external pushes and publication subject to explicit approval. Never use bypass-permissions on the founder's personal machine. Project instructions are guidance, not a sandbox; inspect Claude's permissions before enabling more access. No account tokens, secrets, or real worlds in git or telemetry.

## Development loop
Claude selects a bounded milestone, researches, implements, runs checks and real-server scenarios, records evidence, fixes failures and delivers an actual founder playtest. Maintain small commits and concise durable docs. Local test servers use disposable fixtures, loopback-only networking and user acceptance of applicable EULA; no live-world destructive experiments. Provide one start/stop/test command set once implementation exists. For hybrid changes, run relevant `cargo fmt --check`, Clippy and Cargo tests plus TypeScript type checks/tests and bridge integration tests (exact commands depend on chosen project). These are proposed checks, not installed scripts or passed tests.

Resume with `/next-mission`; send feedback using `/playtest-feedback` followed by observations. Optional `/architecture-review` when evidence suggests a major boundary change. Use git worktrees only for bounded independent tasks, not concurrent uncontrolled edits to the same files. Founder judges feel, movement, immersion, product polish and whether this is better to play with than the alternatives.
