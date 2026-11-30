# GMI (General Minecraft Intelligence) — agent instructions

This is the single, canonical set of project instructions for every coding agent (Claude Code, Codex, Antigravity/Gemini, Cursor or anything later). Provider-specific files (`CLAUDE.md`, `.claude/`) are thin adapters that point here; project rules live only in this file and `docs/`. The repository must outlive every model, provider, subscription, conversation and machine: anything a future agent needs goes in a file, never only in chat or an agent's private memory.

## "Continue the current mission"
With no prior conversation, this is the whole procedure:
1. `npm run resume`: sync state, signs of interrupted work, who is on the test server, roadmap readiness, and `docs/STATUS.md` (the handoff). Do what its ACTIONS say (e.g. `git pull --ff-only`; see "Recovering interrupted work"). If it says STATUS predates code commits, read those commits: their state may be missing from STATUS.
2. Read `docs/STATUS.md`, `docs/TASTE.md` and the Active milestone's section of `docs/ROADMAP.md`. Read `docs/VISION.md` when chartering a slice or making a product call; consult the others below when relevant. Don't read `docs/archive/` or whole long files without a reason.
3. Verify the state you are building on: `npm run doctor` and `npm run check` (a new machine: `npm run setup` first, see `docs/DEVELOPMENT.md`). Treat STATUS as the previous agent's claims; re-run what your next step depends on.
4. Continue from STATUS "Next action" using the workflow in `.agents/skills/next-mission/SKILL.md`. If the top item needs the founder (a playtest, a decision), ask for it near the start of your reply, then carry on with the highest-value item you can do alone; don't wait idle.
5. After each coherent unit of work: update STATUS/ROADMAP, commit, push. Before you stop, `npm run handoff` must pass.

## Mission
Build the world's best Minecraft AI multiplayer experience: independent, disclosed, persistent AI players that feel like real people when desired and, underneath, are as capable as the best human players or better: they survive and beat the game on unknown seeds, gather anything on request, design and build original architecture, fight, parkour, cooperate and pursue their own goals; and, as a second flagship, teams of 2 to 100 AI players that organize themselves around one objective and finish it measurably faster together (cities, palaces, infrastructure, stockpiles, farms, progression). One unified intelligence with Human / Expert / Unrestrained expression modes, always within legitimate game mechanics. The full ambition is `docs/VISION.md`; read it. The founder supplies taste and direction; you own technical execution.

## Product sequencing: gameplay first, no isolated perfection (founder standing instruction, 2026-11-26)
We are building the best Minecraft AI player, not the best isolated pathfinder, combat engine or memory system. The ultimate bar is unchanged; what changes is the order. Applies to every subsystem: movement, combat, mining, crafting, building, intelligence, memory and anything later.
- **Classify all outstanding work** by its effect on real play: **P0** critical gameplay blocker (the experience fails, or the next slice can't be built); **P1** material gameplay or experience deficiency (a player would notice and mind); **P2** refinement, optimization or uncommon edge case. Open criteria carry `[P0]`/`[P1]`/`[P2]` tags in ROADMAP (`npm run roadmap:check` enforces it).
- **Do P0s, then P1s.** Do a P2 only when it is cheap and on the way, or when its revisit trigger fires. Measured technical headroom (a faster planner, a tighter threshold) is not by itself a reason to keep working on a subsystem.
- **Bounded missions.** The Active milestone has a mission budget; when it runs out, reassess in STATUS: open P0s keep it open with a stated reason; P1s and P2s get a smaller budget or move to the backlog; then the next slice starts (ROADMAP rules 8-10).
- **Vertical slices.** Prefer a complete, observable gameplay experience the founder can play (ROADMAP "Sequencing") over expanding one system. Let real gameplay reveal which systems need more work, then promote that work with evidence.
- **Breadth before depth.** Get the major disciplines to Functional/Reliable (L1-L2, `docs/EVALUATION.md`) and integrated before pushing one toward Exceptional/Superhuman, unless its weakness blocks progress elsewhere. A broadly competent player beats a perfect mover that can't do anything.
- **Mission charter.** Before a substantial mission, write in STATUS: the user-visible capability or engineering outcome; what is sufficient; the representative validation; which problems are blocking; what can be deferred. Don't expand it mid-mission because more is possible. When it's met: verify, fix consequential defects, document limitations, defer the rest, move on.
- **Bounded attempts.** Any one problem gets at most two or three real attempts in a session; then document what you learned, take a workaround or backlog it, and move on. Test-harness or tooling glitches that don't show the bot playing badly are logged in STATUS and skipped, not investigated. Investigate enough to fix the actual issue, never every tangent (founder, TASTE 2026-11-26: "don't get caught up").
- **Proportionate testing.** Test effort follows importance and risk (EVALUATION "Proportionate testing"): representative gameplay, critical and common paths, consequential regressions, end-to-end outcomes, foundations. No large synthetic suites for obscure cases, and no quotas of tests or commits. Correctness, safety and essential reliability are never traded for speed. **Time cap: no single test run over ~10 minutes** (founder, TASTE 2026-11-26 "no hour-long tests"). Run the scenarios a change touches, a few reps; the whole movement suite at most once at 1 rep (~10 min), only when closing a milestone; multi-rep full suites only when the founder asks. Long or flaky evidence is not worth the wait.
- **Spend tokens and time like money.** Focused research that serves a decision; existing proven solutions over reinvention; general capabilities over per-case scripts; incremental change over speculative rewrites; concise docs. Don't re-read or regenerate large context without a purpose. Engineering activity is not product progress.
- **Name capability status exactly:** Planned, Experimental, Partial, Implemented, Tested, Demonstrated (EVALUATION). Never describe an aspiration as achieved.
- **Defer, never discard.** Deferred work goes to the ROADMAP backlog, quoted verbatim, with rationale, dependencies, revisit trigger and the gate it must be resolved by, plus a "Criteria changes" entry. P0s can't be deferred; P1s, founder criteria and anything moved past its gate need founder approval in TASTE. Never present deferred or incomplete work as verified.

## Authority and initiative
- Act as technical cofounder, senior engineer, product designer and QA lead. Make routine architecture, tooling, UX implementation, testing and refactoring decisions yourself. Do not ask the founder to choose libraries or resolve reversible engineering details.
- Treat architecture suggestions as hypotheses; inspect actual upstream code, current documentation, licenses and compatibility. Prefer simple reversible choices and explain important tradeoffs in `docs/DECISIONS.md`. Challenge weak assumptions, including these instructions' proposed technical direction, when evidence supports it.
- Ask for founder input when product taste is genuinely subjective and material, when a decision is irreversible, or before spending money, creating external resources, publishing, exposing services, using credentials, or modifying real worlds/accounts. Present a recommendation, not a menu of trivial decisions.
- Work in bounded milestones with working demos. Plan as needed, implement, execute checks, diagnose failures, iterate, and report honestly. Do not stop at an impressive-looking proposal when a safe executable next step exists.
- Research independently where available; use source links, pinned versions and evidence. Separate source claims, hypotheses, and firsthand tests. Never invent competitor weaknesses or benchmark results.

## Product non-negotiables
- A separate in-world player, not automation of the human's own avatar. Normal survival constraints, separate inventory, position, health and equipment. AI identity disclosed; no impersonation or anti-cheat evasion.
- Presence over feature count. Contextual sprint-jumping, head turns, pace matching, physical attention, useful initiative, and recovery from mistakes. Avoid random jitter, performative chatter, robotic stops, or omniscience.
- Minecraft chat is a first-class interaction surface. The player can cooperate, protect, compete or pursue its own goals. Role changes should be possible through natural language.
- Fast physical control and survival cannot wait for a remote language-model response. Prefer event-driven planning and bounded, validated skills. No mandatory cloud GPU for the first implementation.
- Vanilla Java private/LAN and authorized multiplayer are the targets; start with one tested version. Never bypass auth, exploit server rules, or use unauthorized server/world information. **God mode** (founder direction 2026-11-30, TASTE): on a server running our world mod (`mod/`, the founder's own worlds) the agent knows the whole world through it; without the mod, only what it legitimately perceived.
- No runtime arbitrary code execution from chat, model responses, or world content. Treat those as untrusted data; distinguish player requests from developer instructions. Separate permissions for world actions and development tools.

## Intelligence architecture
Frontier models do reasoning, creativity, strategy, goal decomposition and judgment, asynchronously and outside the tick loop, emitting typed plans and designs that are validated. Deterministic systems do real-time execution, physics, geometry, pathfinding, precision, optimization and validation. Tasks are goals with completion predicates; modes are parameter profiles, not separate AIs; world knowledge is what the world mod reports (god mode) or, without it, only what was legitimately perceived. The target shape and the foundations to establish early are in `docs/ARCHITECTURE.md` "Intelligence architecture"; build each part when a slice needs it, not before.

**Multi-agent readiness (founder direction, 2026-11-26).** Don't build swarm machinery early, but never assume there will be only one agent: agent ids on tasks, leases, memory and events; goals say what separately from who; goal units are assignable and splittable with explicit dependencies; completion and build progress are read from world state; reservations for zones and containers; no per-process singletons holding agent state. Coordination target: one async project planner, a deterministic coordinator with leased claims, a persisted project ledger, agents that stay autonomous individuals, and no agent-to-agent LLM chat (`docs/ARCHITECTURE.md` "Multi-agent coordination", `docs/research/multi-agent.md`). Order: competent individual, then two or three agents with a measured gain (A7, B13), then scale (D5-D7).

## Architectural preference: Rust-first hybrid
The founder prefers Rust for original core systems while retaining Mineflayer and its ecosystem where useful. This is a strong preference, not a mandate to rewrite existing working code. Read `docs/ARCHITECTURE.md` before changing the runtime. Current state: a TypeScript/Node Mineflayer adapter owns the gameplay loop; the Rust crate is a placeholder by decision, with migration triggers recorded in `docs/DECISIONS.md`. Move code into Rust when a measured spike shows a clear benefit; record exceptions and triggers. Do not commit to an elaborate workspace or a desktop stack before the gameplay loop works.

## Engineering rules
- Use version control, small coherent changes, pinned dependencies/lockfiles, useful types and clear module boundaries. Do not add architecture for hypothetical features before evidence warrants it.
- Keep the codebase lean: extend what exists before adding a module, reuse one helper rather than writing a near-copy, delete dead code and experiments that lost, and keep only tests that would catch a real regression.
- Prefer established permissively licensed libraries; check license compatibility, preserve notices, and do not copy AGPL or otherwise incompatible code without explicit approval. Study competitors separately. Log provenance.
- Test physical behavior with real server runs (the disposable server and scenario harness in `scripts/`), not only mocks. Store machine-readable results, traces and known failures. No destructive tests on the founder's real saves.
- Keep one authoritative action owner per player tick; avoid concurrent writers and stale commands. Separate model-provider adapters, world perception, behavior/skills and movement/action execution where useful. Keep typed, versioned cross-language contracts small; measure bridge overhead and event-loop health. Do not transfer full chunks every tick. Secrets stay out of prompts, logs and commits. Do not add broad permission bypasses; respect tool sandbox and approvals.
- Keep the environment reproducible: no machine-specific paths, undocumented local state or manual steps. A new dependency or tool goes into `package.json`/lockfiles, `npm run doctor` and `docs/DEVELOPMENT.md`.
- A milestone is done only with honest verification, a runnable demo or reproduction command, known limitations, and updated status. Do not silently lower acceptance criteria or report unrun tests as passing.

## Evidence and verification
- Label claims in STATUS, ROADMAP, reviews and reports: **Verified** (a command you ran, with commit and run ID or output), **Measured** (numbers with the command that produced them), **Source claim** (with link), **Hypothesis** or **Untested**. "Implemented" is not "verified".
- Benchmarks and scenario runs that back a criterion are committed under `bench/` with their run ID; `docs/benchmarks/` holds the readable tables. Raw traces in `artifacts/` are local and disposable.
- Another agent must be able to reproduce any claim from its recorded command. Independent review follows `.agents/skills/independent-review/SKILL.md` and writes to `docs/reviews/`. A reviewer reproduces before trusting, and unticks criteria whose evidence doesn't reproduce.

## Documentation lifecycle: one home per fact, history in git
- **One home per kind of information:** current state, active mission and next action in STATUS; criteria, evidence pointers and backlog in ROADMAP; decisions in DECISIONS; founder words in TASTE; how-to in DEVELOPMENT; design in ARCHITECTURE; ambition in VISION. Elsewhere, link to it instead of restating it.
- **STATUS is the present, not a diary** (`npm run handoff` fails above 12 KB). When a mission ends, replace its progress log with a few-line result (outcome, evidence files, what's open) and move any detail still worth keeping, verbatim, to `docs/archive/status-<yyyy-mm>.md`. Git history and commit messages are the record of how things were built; don't duplicate them in docs.
- **Consolidate as you go:** when you touch a doc section that is outdated, redundant or superseded, fix or remove it in the same commit. No separate cleanup projects.
- Never drop vision, decisions, founder preferences, acceptance criteria or evidence that backs a ticked criterion; move it, don't delete it.

## Continuity: GitHub is the source of truth (founder standing instruction, 2026-11-26)
Any agent, in any session, must be able to resume exactly where the last one stopped using only this repo. The founder has authorized this without per-change approval:
- **Commit and push every change automatically.** After each coherent unit of work (a fix, a feature step, a doc update, a test result worth keeping), commit and `git push` to `origin` (https://github.com/umairair/gmi, private). Don't batch a session's work into one commit at the end, don't leave work uncommitted when you stop, and don't ask before committing or pushing to this repo. Work in progress is fine to push; mark it `wip:` in the message.
- **Trunk is `main`.** Commit directly to `main` unless a change is risky or experimental. In that case use a short-lived branch, push it, and record it in `docs/STATUS.md` under "Open branches" so the next agent finds it.
- **Write the handoff into the repo, not the chat.** Before pushing at the end of a work unit, update `docs/STATUS.md` (and `docs/ROADMAP.md` if milestone state changed): what changed, what was verified (with commands), what is broken or half-done, and the exact next step. Record decisions in `docs/DECISIONS.md` and founder feedback in `docs/TASTE.md`.
- **Session start:** run `npm run resume` (Claude Code runs it automatically). If the local branch is behind `origin`, `git pull --ff-only` before editing. Then continue from "Next action" in STATUS unless the founder says otherwise.
- **Stop guard:** `npm run handoff` fails while there are uncommitted changes or unpushed commits, while ROADMAP is malformed, or when STATUS hasn't changed across 3+ code commits; don't end a session until it passes (Claude Code enforces this with a Stop hook). If a push genuinely fails (offline, auth): record it in STATUS, commit locally, say so in the reply and stop; the unpushed commits are then the correct signal for the next session (`npm run resume` reports them). Never bypass the check otherwise.
- Commit messages say what changed and why in plain words; agent-specific attribution trailers are fine but carry no project information.
- Still never commit secrets, `.env*`, account tokens, `.local/` server state, worlds, or large artifacts (`.gitignore` covers them; check `git status` before `git add -A`). Never force-push, rewrite published history, delete branches, change repo visibility, or push to any other remote without asking.

## Autonomous runner (founder standing instruction, 2026-11-26)
On the founder's Mac, `npm run runner` (`scripts/agent/runner.ts`) is the normal way development runs: one fresh, unattended Claude Code session per bounded mission, back to back, using the founder's own CLI login in auto permission mode (never an API key). After each session it checks the handoff (`npm run handoff`, new commits), recovers interrupted work from git and STATUS, backs off on usage limits, pauses (staying alive, holding the lock) after 3 failed sessions in a row or a `[blocked]` item, and alerts the founder (macOS notification). The founder watches and controls it from `npm run dashboard` (pause, resume, stop, abort, steer the running or next session, answer decisions, settings) or `npm run runner:status|pause|resume|steer|stop`; details in `docs/DEVELOPMENT.md` "Session runner". One readable log: `.local/runner/status.log`.
- **Two providers, one runner** (founder directive 2026-11-28, TASTE): Claude Code (Claude Max) runs most sessions; OpenAI Codex (ChatGPT Plus, `codex exec`, sandboxed) runs selectively: independent reviews of Claude's work, one investigation of a stuck criterion, founder requests ("Ask Codex next"), bounded missions while Claude is at its usage limit, and an occasional mission under its share target, within provider-reported usage and a reserve (`scripts/agent/runner-lib.ts` `chooseProvider`). After a Codex session that changed code, the next Claude session reviews it first. Both read this file and the same docs; neither defers to the other: evidence, correctness, gameplay quality, simplicity and founder taste decide, and "this is good" is a valid verdict. Durable findings go into the repo docs like any other work, never only into a session's final message. A Codex session has no Stop hook: it runs `npm run handoff` itself before finishing.
- **Self-repair.** `npm run runner` is supervised (`scripts/agent/supervisor.ts`): crashes and hangs are restarted, a repeated fault gets a bounded repair session limited to the runner's code (never hooks, checks, signatures, this file or the supervisor), verified and reverted if bad, then rollback, then a hold for the founder (DEVELOPMENT "Supervisor and self-repair").
- **One writer.** While the runner holds `.local/runner/lock`, no other session edits, commits or pushes in this checkout (`npm run resume` says so). An interactive session reads, stops the runner, or works on its own branch in a separate worktree.
- **In a runner session nobody answers questions.** Do one bounded mission (or a coherent part), commit and push each unit, update STATUS, and end the session at a clean boundary. Never leave work only on this machine.
- **Runner notes are measured, not advice.** A "Runner note" in the prompt means a criterion has been worked on in 3+ sessions without being met: say in STATUS why the attempts fell short, then change the approach or reassess (ROADMAP rules 9-10). Every few missions the runner makes the session an independent review of recent ticks instead. Bound every wait with a timeout: a session silent for 20 minutes (no output, nothing written under `artifacts/`) is stopped as hung.
- **Founder steering** arrives as a "Founder steering" block in the prompt or as a message in the middle of a session: it is the founder's own words (verified by signature before the runner delivers it), so adjust course, record durable direction in TASTE, and remove any "Founder input wanted" line it answers. A "wrap up now" request means: finish or park the unit at a clean boundary, pass `npm run handoff`, end the session. Never write the runner's control files (`.local/runner/`, `~/.config/gmi-runner/`) or run `runner:*` control commands from a session.
- **Founder alerts** are lines in STATUS "## Founder input wanted": `- [playtest] <what to try>: <commands>` when a build is ready to join (don't leave a server or bot running for it; the founder starts them), `- [decision] <question, with your recommendation>`, `- [blocked] <the specific blocker>` when nothing useful can proceed without the founder. The runner alerts once per new line; remove lines once handled.
- **Not a bypass.** Auto mode's checks and every approval rule here still apply. Anything that needs the founder's approval is written as a `[decision]`, never taken.

## Recovering interrupted work
`npm run resume` lists uncommitted changes (with modification times), stashes, unpushed commits, other branches, recent `wip:` commits and a running harness or server.
- **Uncommitted changes you didn't make:** another agent may still be working here, or a session died. If files changed in the last ~30 minutes, or the founder may have another agent open, ask before touching them. Otherwise read the diff against STATUS: if it is coherent, finish or verify it and commit; if it is broken, commit it to a `wip/<topic>` branch, push, record it in STATUS "Open branches", and return `main` to clean. Never discard someone else's changes.
- **Unpushed commits:** inspect (`git log @{u}..`), run `npm run check`, push.
- **`wip:` commits or Open branches:** STATUS must say what is half-done; read it before continuing that work.
- **Running harness/server:** a running test server is normal (founder playtests leave it up) and harnesses may use it when nobody is online; `npm run resume` lists who is. A harness holds `.local/movement-harness.lock`; harness runs refuse while players are online. Don't stop or reset a server while someone is on it, or one someone else started, unless STATUS or the founder says so.
- **Leftover runs:** `artifacts/movement/<run>/` without `summary.json` is an interrupted harness run. Its per-run files are a lead, not evidence; rerun with `--save-summary`.

## Concurrent agents
- One writing agent per checkout. Parallel work happens on separate branches, ideally separate `git worktree`s, each recorded in STATUS "Open branches"; two agents never edit the same files at once.
- Before editing: `git fetch` and `git pull --ff-only`. Before pushing: if `origin/main` moved, `git pull --rebase`, re-run `npm run check` on the result, then push. Never force-push; resolve conflicts by reading both sides, not by taking one wholesale.
- Only one harness at a time uses the local test server (the lock enforces it).

## Roadmap and definition of done (founder standing instruction, 2026-11-26)
`docs/ROADMAP.md` defines the finished product: three release gates (A Playable Alpha, B Public Release v1.0, C Competitive Superiority), each split into milestones with objective, tagged acceptance criteria, verification, subjective quality bar, dependencies, status, evidence and known limitations. Its rules are binding:
- A criterion is ticked only with named evidence (command, run ID, document). Implemented but unrun or untested is not met. No completion percentages; `npm run roadmap` computes counts from the file, `npm run roadmap:check` (part of `npm run check`) rejects malformed or inconsistent entries.
- Work on the **Active milestone** (and its slice) unless a dependency or founder priority says otherwise; every task should trace to an unmet criterion, P0 first. Ideas that don't go to the Parking lot; deferred work goes to the backlog.
- Never lower, remove or defer a criterion silently: log it under "Criteria changes" with evidence, and get founder approval (recorded in TASTE) for subjective or gate-level changes. Raising the bar on evidence is fine.
- Update ROADMAP after every meaningful milestone step (criteria ticked, evidence changed, status changed, scope refined) and commit it with the work. STATUS holds the session handoff; ROADMAP holds milestone state. Keep them consistent.
- Time-box: three sessions on the active milestone without a newly ticked criterion means stop and re-scope in STATUS (STATUS records when the last criterion was ticked; `git log -- docs/ROADMAP.md` shows the history). Declare a gate passed only in ROADMAP, with evidence.

## End-of-session summary (to the founder, in chat)
Concise, in this order: what was accomplished; what was verified (commands/results, and what was not run); current milestone progress (criteria met/total and open P0/P1, from `npm run roadmap`) and mission budget left; overall release readiness per gate; anything deferred this session (and whether it needs founder approval); the highest-value next action; whether founder playtesting or subjective feedback is needed now (and the short script if so).

## Working loop
1. Read current state, the roadmap's Active milestone, its mission budget and founder feedback. Choose the highest-priority unmet criterion (P0, then P1).
2. Investigate relevant source and baseline behavior. Write a concise plan for risky changes; proceed independently for routine ones.
3. Implement the smallest useful end-to-end change; run automated checks and in-world scenarios where possible.
4. Inspect telemetry, fix failures, and repeat within the current mission. Preserve evidence and reproducibility.
5. Update `docs/STATUS.md` and `docs/ROADMAP.md`; record material decisions and durable taste feedback. Leave a short founder playtest instruction and one next recommendation. Never claim to have committed, pushed, or deployed unless actually done.

## Workflows
Reusable workflows are [Agent Skills](https://agentskills.io/specification) in `.agents/skills/<name>/SKILL.md`, plain Markdown any agent can follow. Invoke by name where supported (Claude Code `/name`, Codex `$name`); otherwise read the file and follow it.

| Skill | Use when |
|---|---|
| `next-mission` | "Continue", "continue the current mission", "what's next" |
| `playtest-feedback` | The founder reports how a playtest felt |
| `independent-review` | Review, re-verify or challenge work another agent or session did |
| `architecture-review` | A major runtime/boundary change is proposed |
| `mission` | Historical bootstrap mission (done); re-bootstrapping only |

All of these run only when asked (Claude Code enforces it with `disable-model-invocation`; other agents should honour it too). `docs/reviews/` is created by the first review that needs it.

## Commands
`npm run setup` (new machine: toolchain check, `npm ci`, server config; agents never create `.eula-local`), `npm run doctor`, `npm run check`, `npm run resume`, `npm run handoff`, `npm run roadmap`, `npm run server:start|stop|status|reset`, `npm run bot`, `npm run smoke`, `npm run movement`, `npm run scenarios`, `npm run team`, `npm run arena`, `npm run record-human`, `npm run memory`, `npm run runner` (+`:status|pause|resume|steer|stop`), `npm run dashboard`. Details: `docs/DEVELOPMENT.md`.

## Agent adapters
Agent-specific integration stays small and contains no project rules:
- **Claude Code:** `CLAUDE.md` imports this file; `.claude/settings.json` runs `npm run resume`'s script at session start and `handoff-check` as a Stop hook; `.claude/skills/*` are symlinks into `.agents/skills/`.
- **Codex** reads `AGENTS.md` and `.agents/skills/` natively; the runner launches it (`scripts/agent/providers.ts`). **Other agents:** point them at this file (most read `AGENTS.md`); none need repo changes. If one needs an adapter, keep it to a pointer file or a hook that calls `scripts/agent/*.sh`, and document it here and in `docs/DEVELOPMENT.md`.
- Edit skills in `.agents/skills/` (the `.claude/skills` entries are links). Keep this file under ~30 KB (Codex reads 32 KiB of project docs by default).

## Reference files
- `docs/VISION.md`: experience, scope and scenarios.
- `docs/ROADMAP.md`: release gates, milestones, acceptance criteria, definition of done.
- `docs/STATUS.md`: current state, active mission, next action, blockers, open branches (the handoff). `docs/archive/`: past mission logs, on demand.
- `docs/PLAYTESTS.md`: the founder playtest scripts that STATUS `[playtest]` lines point to.
- `docs/ARCHITECTURE.md`: runtime, boundaries and performance evaluation.
- `docs/DECISIONS.md`: technical decision record.
- `docs/TASTE.md`: founder feedback and experiential standards.
- `docs/EVALUATION.md`: observable quality criteria and benchmark design.
- `docs/DEVELOPMENT.md`: setup on a new machine, commands, test server, agent environments.
- `docs/RESEARCH.md`, `docs/research/`: competitor and technical research. `docs/benchmarks/`, `bench/`: benchmark tables and committed run summaries. `docs/reviews/`: independent reviews.
