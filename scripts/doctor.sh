#!/usr/bin/env bash
# Report the toolchain this repo expects. Exits non-zero if something required is missing.
set -uo pipefail
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
ok=1
check() { local name="$1" want="$2" got; got="$($3 2>&1 | head -1)" || { echo "MISSING  $name (want $want)"; ok=0; return; }; echo "ok       $name: $got (want $want)"; }
check node   "24.x"       "node --version"
check npm    "any"        "npm --version"
check java   "21"         "java -version"
check rustc  "1.100.0"    "rustc --version"
check cargo  "1.100.0"    "cargo --version"
[[ -d node_modules ]] || { echo "MISSING  node_modules (run npm ci)"; ok=0; }
[[ -f .eula-local ]] && echo "ok       Minecraft EULA accepted locally" || echo "note     Minecraft EULA not accepted yet (.eula-local missing)"
[[ $ok == 1 ]] && echo "environment OK" || { echo "environment incomplete"; exit 1; }
