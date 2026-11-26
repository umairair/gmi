@AGENTS.md

## Claude Code
`AGENTS.md` (imported above) is the canonical project instruction file; put project rules there, not here.
- The SessionStart hook runs `scripts/agent/resume.sh` (the same output as `npm run resume`), so step 1 of "Continue the current mission" is already done when a session starts.
- The Stop hook (`.claude/hooks/stop-guard.sh`) runs `scripts/agent/handoff-check.sh` and blocks ending a turn while work is uncommitted or unpushed.
- Skills: `/next-mission`, `/playtest-feedback`, `/independent-review`, `/architecture-review`, `/mission`. `.claude/skills/*` are symlinks; edit the files in `.agents/skills/`.
- Keep durable knowledge in the repo docs, not in Claude's auto-memory, which is local to one machine and invisible to other agents.
