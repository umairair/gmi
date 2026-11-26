#!/usr/bin/env bash
# Claude Code Stop hook adapter for scripts/agent/handoff-check.sh (the shared check every agent runs).
# Exit 2 sends the message back to Claude so it commits and pushes before ending the turn.
input="$(cat)"
# Second pass in the same stop sequence: let it end, so a failing push can't loop forever.
if command -v jq >/dev/null; then active="$(jq -r '.stop_hook_active // false' <<<"$input" 2>/dev/null)"
else active="$(grep -o '"stop_hook_active"[[:space:]]*:[[:space:]]*true' <<<"$input" >/dev/null && echo true)"; fi
[[ "$active" == "true" ]] && exit 0
"${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}"/scripts/agent/handoff-check.sh >/dev/null || exit 2
exit 0
