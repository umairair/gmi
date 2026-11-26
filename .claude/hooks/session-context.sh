#!/usr/bin/env bash
# SessionStart hook: give a fresh Claude session the project's current state.
# Output on stdout is added to the session's context.
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

if command -v timeout >/dev/null; then timeout 10 git fetch --quiet origin 2>/dev/null; else git fetch --quiet origin 2>/dev/null; fi
branch="$(git branch --show-current)"
upstream="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"
echo "## Project state at session start"
echo "Branch: ${branch:-detached} (upstream: ${upstream:-none})"
if [[ -n "$upstream" ]]; then
  read -r behind ahead < <(git rev-list --left-right --count "$upstream...HEAD" 2>/dev/null)
  echo "Behind origin: ${behind:-?}, ahead (unpushed): ${ahead:-?}"
  [[ "${behind:-0}" != 0 ]] && echo "ACTION: run 'git pull --ff-only' before editing."
fi
dirty="$(git status --short)"
[[ -n "$dirty" ]] && { echo "Uncommitted changes:"; echo "$dirty" | head -20; }
echo
echo "Recent commits:"
git log --oneline -10
echo
node scripts/roadmap.mjs 2>&1 || echo "(roadmap snapshot failed: run npm run roadmap:check)"
echo
echo "## docs/STATUS.md"
cat docs/STATUS.md 2>/dev/null
