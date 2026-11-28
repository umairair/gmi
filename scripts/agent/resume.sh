#!/usr/bin/env bash
# Print everything an agent with no conversation history needs to resume: sync state, signs of
# interrupted work, the roadmap snapshot and the STATUS handoff. Read-only apart from `git fetch`.
# Any agent: `npm run resume`. Claude Code runs it automatically at session start (.claude/settings.json).
# Flags: --no-fetch (offline), --brief (omit STATUS, for a quick re-check).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || { echo "not a git repository"; exit 0; }

fetch=1 brief=0
for a in "$@"; do case "$a" in --no-fetch) fetch=0 ;; --brief) brief=1 ;; esac; done
if ((fetch)); then
  if command -v timeout >/dev/null; then timeout 10 git fetch --quiet origin 2>/dev/null || echo "(git fetch failed: offline? sync state may be stale)"
  else git fetch --quiet origin 2>/dev/null || echo "(git fetch failed: offline? sync state may be stale)"; fi
fi

branch="$(git branch --show-current)"
upstream="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"
echo "## Project state"
echo "Branch: ${branch:-detached} (upstream: ${upstream:-none})"
actions=()
if [[ -n "$upstream" ]]; then
  read -r behind ahead < <(git rev-list --left-right --count "$upstream...HEAD" 2>/dev/null)
  echo "Behind origin: ${behind:-?}, ahead (unpushed): ${ahead:-?}$( ((fetch)) || echo ' (not fetched: as of the last fetch)')"
  [[ "${behind:-0}" != 0 ]] && actions+=("Behind origin: run 'git pull --ff-only' before editing.")
  [[ "${ahead:-0}" != 0 ]] && actions+=("Unpushed commits from an earlier session: check them ('git log @{u}..'), then push.")
else
  actions+=("Branch has no upstream: push with 'git push -u origin ${branch}' once it is coherent.")
fi
[[ "$branch" != main ]] && actions+=("Not on main: check docs/STATUS.md 'Open branches' for why this branch exists.")

# Signs of an interrupted session (AGENTS.md "Recovering interrupted work").
dirty="$(git status --porcelain)"
if [[ -n "$dirty" ]]; then
  echo
  echo "Uncommitted changes (last modified):"
  while IFS= read -r line; do
    f="${line:3}"; f="${f##* -> }"
    if [[ -e "$f" ]]; then
      if stat -f %Sm -t '%Y-%m-%d %H:%M' "$f" >/dev/null 2>&1; then m="$(stat -f %Sm -t '%Y-%m-%d %H:%M' "$f")"; else m="$(date -r "$f" '+%Y-%m-%d %H:%M' 2>/dev/null)"; fi
    else m="deleted"; fi
    printf '  %s  %s\n' "$m" "$line"
  done < <(echo "$dirty" | head -30)
  actions+=("Uncommitted changes exist: another agent may be active or a session was interrupted. Inspect before editing; never discard them.")
fi
stashes="$(git stash list 2>/dev/null)"
[[ -n "$stashes" ]] && { echo; echo "Stashes:"; echo "$stashes" | sed 's/^/  /'; actions+=("Stashes exist: check whether they hold unfinished work.");}
others="$(git for-each-ref --format='%(refname:short)' refs/heads refs/remotes/origin | grep -v -E '^(main|origin/main|origin/HEAD|origin)$' || true)"
[[ -n "$others" ]] && { echo; echo "Other branches (see STATUS 'Open branches'):"; echo "$others" | sed 's/^/  /'; }
wip="$(git log --oneline -10 | grep -i ' wip:' || true)"
[[ -n "$wip" ]] && { echo; echo "Recent wip commits (unfinished work units):"; echo "$wip" | sed 's/^/  /'; }
if [[ -f .local/runner/lock ]] && kill -0 "$(cat .local/runner/lock)" 2>/dev/null; then
  runner_state="$(node -e 'try { const s = require(process.argv[1]); console.log(`${s.phase}: ${s.detail ?? ""}`) } catch { }' "$PWD/.local/runner/state.json" 2>/dev/null)"
  echo; echo "Session runner (pid $(cat .local/runner/lock)): ${runner_state:-running}. Dashboard: npm run dashboard."
  if [[ -n "${GMI_RUNNER_SESSION:-}" ]]; then
    echo "This session was started by that runner (or its supervisor, for a repair): it is this checkout's writer; the lock is not a reason to stop."
  elif [[ "$runner_state" == paused* ]]; then
    actions+=("The session runner is PAUSED (${runner_state#paused: }) but still holds the lock as the sole writer for this checkout. Don't edit here: resume it ('npm run runner:resume' or the dashboard), stop it ('npm run runner:stop' exits it while paused), or work in a separate worktree.")
  else
    actions+=("The session runner (pid $(cat .local/runner/lock)) is the sole writer for this checkout: don't edit, commit or push here. Read only, or 'npm run runner:stop' (stops after its current session), or work in a separate worktree.")
  fi
fi
if [[ -f .local/movement-harness.lock ]]; then
  pid="$(cat .local/movement-harness.lock)"
  if kill -0 "$pid" 2>/dev/null; then actions+=("A movement harness is running (pid $pid): don't start another or use the server until it ends.")
  else echo; echo "Stale movement-harness lock (pid $pid not running): harmless, the next run replaces it."; fi
fi
if [[ -f .local/server/server.pid ]] && kill -0 "$(cat .local/server/server.pid)" 2>/dev/null; then
  echo
  echo "Local Minecraft test server: running (pid $(cat .local/server/server.pid)). Leaving it up is normal."
  players="$( (command -v timeout >/dev/null && timeout 8 npx --no-install tsx scripts/rcon.ts list || npx --no-install tsx scripts/rcon.ts list) 2>/dev/null | sed -n '2p')"
  echo "  ${players:-(could not query players over RCON)}"
  if [[ "$players" =~ There\ are\ [1-9] ]]; then actions+=("Someone is on the test server (likely a founder playtest): don't run harnesses, smoke or the bot under its name, and don't stop or reset the server.")
  fi
fi
# Handoff freshness: code commits since STATUS last changed mean the handoff may be stale.
last_status="$(git log -1 --format=%H -- docs/STATUS.md 2>/dev/null)"
if [[ -n "$last_status" ]]; then
  stale="$(git rev-list --count "$last_status..HEAD" -- . ':(exclude)docs' ':(exclude)bench' ':(exclude)*.md' 2>/dev/null)"
  [[ "${stale:-0}" != 0 ]] && actions+=("docs/STATUS.md predates $stale code commit(s) ('git log $(git rev-parse --short "$last_status")..HEAD'): read those commits; STATUS may be missing their state.")
fi

echo
if ((${#actions[@]})); then echo "ACTIONS:"; printf '  - %s\n' "${actions[@]}"; else echo "ACTIONS: none"; fi
echo
echo "Recent commits:"
git log --oneline -10
echo
node scripts/roadmap.mjs 2>&1 || echo "(roadmap snapshot failed: run npm run roadmap:check)"
if ((!brief)); then
  echo
  echo "## docs/STATUS.md"
  cat docs/STATUS.md 2>/dev/null
fi
