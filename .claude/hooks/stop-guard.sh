#!/usr/bin/env bash
# Stop hook: don't let a turn end with uncommitted or unpushed work (see CLAUDE.md "Continuity").
# Exit 2 sends the message back to Claude so it commits and pushes first.
input="$(cat)"
# Second pass in the same stop sequence: let it end, so a failing push can't loop forever.
[[ "$(jq -r '.stop_hook_active // false' <<<"$input" 2>/dev/null)" == "true" ]] && exit 0
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

problems=()
[[ -n "$(git status --porcelain)" ]] && problems+=("uncommitted changes")
if git rev-parse '@{u}' >/dev/null 2>&1; then
  ahead="$(git rev-list --count '@{u}..HEAD')"
  [[ "$ahead" != 0 ]] && problems+=("$ahead unpushed commit(s)")
else
  problems+=("branch '$(git branch --show-current)' has no upstream (push with -u)")
fi
((${#problems[@]} == 0)) && exit 0

{
  (IFS=";"; echo "Continuity rule (CLAUDE.md): ${problems[*]}.")
  echo "Update docs/STATUS.md if the handoff changed, then commit and push to origin before stopping."
  echo "If the push fails, say so in your reply and record it in docs/STATUS.md."
} >&2
exit 2
