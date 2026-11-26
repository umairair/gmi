# Project instructions

## Mission
Build the best Minecraft-first AI multiplayer experience: independent, disclosed AI players that join a real world and feel like experienced human players. The founder supplies taste and direction; you own technical execution. Read `docs/VISION.md`, `docs/ROADMAP.md` and `docs/STATUS.md` at session start; consult other documents when relevant.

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
- Vanilla Java private/LAN and authorized multiplayer are the targets; start with one tested version. Never bypass auth, exploit server rules, or use unauthorized server/world information. Distant-player navigation needs legitimate location knowledge.
- No runtime arbitrary code execution from chat, model responses, or world content. Treat those as untrusted data; distinguish player requests from developer instructions. Separate permissions for world actions and development tools.

## Architectural preference: Rust-first hybrid
The founder prefers Rust for original core systems while retaining Mineflayer and its ecosystem where useful. This is a strong preference, not a mandate to rewrite existing working code. Read `docs/ARCHITECTURE.md` before selecting the runtime. Default hypothesis: a small Rust core plus a TypeScript/Node Minecraft adapter; establish a Mineflayer baseline, then demonstrate one meaningful Rust-owned behavior in the first vertical slice if warranted. Evaluate native bindings (NAPI-RS) versus local IPC/sidecar, and compare an all-TypeScript baseline, Java/Fabric and Rust/Azalea. Make the choice based on actual source and a small measured spike; record exceptions and migration triggers. Do not commit to an elaborate workspace or a desktop stack before the gameplay loop works.

## Engineering rules
- Use version control, small coherent changes, pinned dependencies/lockfiles, useful types and clear module boundaries. Do not add architecture for hypothetical features before evidence warrants it.
- Prefer established permissively licensed libraries; check license compatibility, preserve notices, and do not copy AGPL or otherwise incompatible code without explicit approval. Study competitors separately. Log provenance.
- Build a reproducible disposable test server and scenario harness early. Test physical behavior with real server runs, not only mocks. Store machine-readable results, traces and known failures. No destructive tests on the founder's real saves.
- Keep one authoritative action owner per player tick; avoid concurrent writers and stale commands. Separate model-provider adapters, world perception, behavior/skills and movement/action execution where useful. Keep typed, versioned cross-language contracts small; measure bridge overhead and event-loop health. Do not transfer full chunks every tick. Secrets stay out of prompts, logs and commits. Do not add broad permission bypasses; respect tool sandbox and approvals.
- A milestone is done only with honest verification, a runnable demo or reproduction command, known limitations, and updated status. Do not silently lower acceptance criteria or report unrun tests as passing.

## Continuity: GitHub is the source of truth (founder standing instruction, 2026-11-26)
Any agent, in any session, must be able to resume exactly where the last one stopped using only this repo. The founder has authorized this without per-change approval:
- **Commit and push every change automatically.** After each coherent unit of work (a fix, a feature step, a doc update, a test result worth keeping), commit and `git push` to `origin` (https://github.com/umairair/ai-player, private). Don't batch a session's work into one commit at the end, don't leave work uncommitted when you stop, and don't ask before committing or pushing to this repo. Work in progress is fine to push; mark it `wip:` in the message.
- **Trunk is `main`.** Commit directly to `main` unless a change is risky or experimental. In that case use a short-lived branch, push it, and record it in `docs/STATUS.md` under "Open branches" so the next agent finds it.
- **Write the handoff into the repo, not the chat.** Before pushing at the end of a work unit, update `docs/STATUS.md` (and `docs/ROADMAP.md` if milestone state changed): what changed, what was verified (with commands), what is broken or half-done, and the exact next step. Record decisions in `docs/DECISIONS.md` and founder feedback in `docs/TASTE.md`. Anything a future agent needs must be in a file, because chat history does not carry over.
- **Session start:** a SessionStart hook prints the branch, sync state, recent commits and `docs/STATUS.md`. If the local branch is behind `origin`, run `git pull --ff-only` before editing. Then continue from "Next action" in STATUS unless the founder says otherwise.
- **Stop guard:** a Stop hook refuses to end a turn while there are uncommitted changes or unpushed commits. Commit and push, then stop. If a push genuinely fails (offline, auth), say so in the reply and record it in STATUS. Never bypass the hook.
- Still never commit secrets, `.env*`, account tokens, `.local/` server state, worlds, or large artifacts (`.gitignore` covers them; check `git status` before `git add -A`). Never force-push, rewrite published history, delete branches, change repo visibility, or push to any other remote without asking.

## Roadmap and definition of done (founder standing instruction, 2026-11-26)
`docs/ROADMAP.md` defines the finished product: three release gates (A Playable Alpha, B Public Release v1.0, C Competitive Superiority), each split into milestones with objective, tagged acceptance criteria, verification, subjective quality bar, dependencies, status, evidence and known limitations. Its rules are binding:
- A criterion is ticked only with named evidence (command, run ID, document). Implemented but unrun or untested is not met. No completion percentages; `npm run roadmap` computes counts from the file, `npm run roadmap:check` (part of `npm run check`) rejects malformed or inconsistent entries.
- Work on the **Active milestone** unless a dependency or founder priority says otherwise; every task should trace to an unmet criterion. Ideas that don't go to the Parking lot.
- Never lower, remove or defer a criterion silently: log it under "Criteria changes" with evidence, and get founder approval (recorded in TASTE) for subjective or gate-level changes. Raising the bar on evidence is fine.
- Update ROADMAP after every meaningful milestone step (criteria ticked, evidence changed, status changed, scope refined) and commit it with the work. STATUS holds the session handoff; ROADMAP holds milestone state. Keep them consistent.
- Time-box: three sessions on the active milestone without a newly ticked criterion means stop and re-scope in STATUS. Declare a gate passed only in ROADMAP, with evidence.

## End-of-session summary (to the founder, in chat)
Concise, in this order: what was accomplished; what was verified (commands/results, and what was not run); current milestone progress (criteria met/total, from `npm run roadmap`); overall release readiness per gate; the highest-value next action; whether founder playtesting or subjective feedback is needed now (and the short script if so).

## Working loop
1. Read current state, the roadmap's Active milestone and founder feedback. Choose the highest-value unmet criterion.
2. Investigate relevant source and baseline behavior. Write a concise plan for risky changes; proceed independently for routine ones.
3. Implement the smallest useful end-to-end change; run automated checks and in-world scenarios where possible.
4. Inspect telemetry, fix failures, and repeat within the current mission. Preserve evidence and reproducibility.
5. Update `docs/STATUS.md` and `docs/ROADMAP.md`; record material decisions and durable taste feedback. Leave a short founder playtest instruction and one next recommendation. Never claim to have committed, pushed, or deployed unless actually done.

## Reference files
- `docs/VISION.md`: experience, scope and scenarios.
- `docs/ARCHITECTURE.md`: Rust-first hypothesis, alternatives, boundary and performance evaluation.
- `docs/DEVELOPMENT.md`: local setup, permissions and repeatable development loop.
- `docs/RESEARCH.md`: competitor and research investigation seed.
- `docs/EVALUATION.md`: observable quality criteria and benchmark design.
- `docs/TASTE.md`: founder feedback and experiential standards.
- `docs/DECISIONS.md`: technical decision record.
- `docs/ROADMAP.md`: release gates, milestones, acceptance criteria, definition of done.
- `docs/STATUS.md`: current mission, evidence and next action.
- `.claude/skills/mission/SKILL.md`: first mission.
