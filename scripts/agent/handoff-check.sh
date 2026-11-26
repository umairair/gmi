#!/usr/bin/env bash
# Is it safe to stop? Fails while work exists only on this machine (uncommitted changes, unpushed
# commits, a branch with no upstream). Any agent runs `npm run handoff` before ending a work unit;
# Claude Code runs it automatically through its Stop hook (.claude/hooks/stop-guard.sh).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

problems=()
[[ -n "$(git status --porcelain)" ]] && problems+=("uncommitted changes")
if git rev-parse '@{u}' >/dev/null 2>&1; then
  ahead="$(git rev-list --count '@{u}..HEAD')"
  [[ "$ahead" != 0 ]] && problems+=("$ahead unpushed commit(s)")
else
  problems+=("branch '$(git branch --show-current)' has no upstream (push with -u)")
fi
if ((${#problems[@]} == 0)); then echo "handoff OK: everything is committed and pushed ($(git rev-parse --short HEAD))."; exit 0; fi

{
  (IFS=";"; echo "Continuity rule (AGENTS.md): ${problems[*]}.")
  echo "Update docs/STATUS.md if the handoff changed, then commit and push to origin before stopping."
  echo "If the push fails, say so in your reply and record it in docs/STATUS.md."
} >&2
exit 1
