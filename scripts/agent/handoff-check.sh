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
# The handoff itself: a malformed roadmap, or STATUS untouched across several code commits.
node scripts/roadmap.mjs --check >/dev/null 2>&1 || problems+=("docs/ROADMAP.md fails 'npm run roadmap:check'")
last_status="$(git log -1 --format=%H -- docs/STATUS.md 2>/dev/null)"
# HANDOFF_SKIP_STATUS=1: the runner's provider check, whose sessions are told not to edit STATUS on a side branch.
if [[ -n "$last_status" && -z "${HANDOFF_SKIP_STATUS:-}" ]]; then
  stale="$(git rev-list --count "$last_status..HEAD" -- . ':(exclude)docs' ':(exclude)bench' ':(exclude)*.md' 2>/dev/null)"
  ((${stale:-0} >= 3)) && problems+=("docs/STATUS.md has not changed across $stale code commits (the handoff is likely stale)")
  ((${stale:-0} > 0 && ${stale:-0} < 3)) && echo "note: $stale code commit(s) since docs/STATUS.md last changed; update it if they change the handoff."
fi
status_kb=$(( $(wc -c < docs/STATUS.md 2>/dev/null || echo 0) / 1024 ))
((status_kb > 12)) && problems+=("docs/STATUS.md is ${status_kb} KB (limit 12): condense finished missions, move detail to docs/archive/ (AGENTS.md \"Documentation lifecycle\")")
if ((${#problems[@]} == 0)); then echo "handoff OK: everything is committed and pushed ($(git rev-parse --short HEAD))."; exit 0; fi

{
  (IFS=";"; echo "Continuity rule (AGENTS.md): ${problems[*]}.")
  echo "Update docs/STATUS.md if the handoff changed, then commit and push to origin before stopping."
  echo "If the push fails, say so in your reply and record it in docs/STATUS.md."
} >&2
exit 1
