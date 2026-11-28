#!/usr/bin/env bash
# Report the toolchain this repo expects. Exits non-zero if something required is missing or wrong.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ok=1
want_rust="$(sed -n 's/^channel *= *"\(.*\)"/\1/p' rust-toolchain.toml)"
want_node="$(cat .node-version)"
line() { printf '%-8s %s\n' "$1" "$2"; }

if command -v node >/dev/null; then
  v="$(node --version)"; major="${v#v}"; major="${major%%.*}"
  if [[ "$major" == "$want_node" ]]; then line ok "node $v (want $want_node.x)"; else line BAD "node $v (want $want_node.x, see .node-version)"; ok=0; fi
else line MISSING "node (want $want_node.x)"; ok=0; fi
command -v npm >/dev/null && line ok "npm $(npm --version)" || { line MISSING npm; ok=0; }
if command -v java >/dev/null && jv="$(java -version 2>&1 | head -1)"; then
  jmajor="$(sed -E 's/.*version "([0-9]+).*/\1/' <<<"$jv")"
  if [[ "$jmajor" =~ ^[0-9]+$ ]] && ((jmajor >= 21)); then line ok "java: $jv (want 21+ for Minecraft 1.21.11)"; else line BAD "java: $jv (want 21+)"; ok=0; fi
else line MISSING "java 21 (Temurin)"; ok=0; fi
if cv="$(bash scripts/cargo.sh --version 2>/dev/null)"; then
  [[ "$cv" == *"$want_rust"* ]] && line ok "$cv (want $want_rust)" || { line BAD "$cv (want $want_rust from rust-toolchain.toml)"; ok=0; }
else line MISSING "rust/cargo $want_rust (https://rustup.rs)"; ok=0; fi
command -v git >/dev/null && line ok "$(git --version)" || { line MISSING git; ok=0; }
for t in curl openssl; do command -v "$t" >/dev/null || { line MISSING "$t (server setup)"; ok=0; }; done
command -v shasum >/dev/null || command -v sha1sum >/dev/null || { line MISSING "shasum or sha1sum (server setup)"; ok=0; }
if command -v codex >/dev/null; then
  if codex login status 2>&1 | grep -qi 'logged in using chatgpt'; then line ok "$(codex --version) on the ChatGPT login (runner's second provider)"
  else line note "$(codex --version) not on the ChatGPT login: run \`codex login\` (the runner uses Claude only until then)"; fi
else line note "codex not installed (optional; the runner's second provider: brew install --cask codex)"; fi
command -v gh >/dev/null && line ok "gh $(gh --version | head -1 | awk '{print $3}') (optional)" || line note "gh not installed (optional; git push over https works without it)"
[[ -d node_modules ]] || { line MISSING "node_modules (run npm ci)"; ok=0; }
[[ -f .eula-local ]] && line ok "Minecraft EULA accepted locally" || line note "Minecraft EULA not accepted on this machine (.eula-local missing; the founder accepts it, see docs/DEVELOPMENT.md)"
[[ -f .local/server/server.properties ]] && line ok "test server configured (.local/server)" || line note "test server not configured yet (npm run server:setup)"
if [[ -n "${AI_PLAYER_ANTHROPIC_API_KEY:-}" ]] || grep -q '^AI_PLAYER_ANTHROPIC_API_KEY=.' .env.local 2>/dev/null; then line ok "chat model key present (AI_PLAYER_ANTHROPIC_API_KEY; value not shown)"
else line note "no chat model key (optional): chat uses the keyword fallback; see docs/DEVELOPMENT.md \"Chat model\""; fi
[[ $ok == 1 ]] && echo "environment OK" || { echo "environment incomplete"; exit 1; }
