#!/usr/bin/env bash
# Run cargo wherever rustup put it (PATH, ~/.cargo/bin, Homebrew's keg-only rustup), so npm scripts
# work on any machine without editing shell profiles. rust-toolchain.toml pins the version; rustup
# installs it on first use.
set -euo pipefail
for d in "$HOME/.cargo/bin" /opt/homebrew/opt/rustup/bin /usr/local/opt/rustup/bin; do
  [[ -d "$d" ]] && PATH="$PATH:$d"
done
export PATH
command -v cargo >/dev/null || { echo "cargo not found: install Rust via https://rustup.rs (see docs/DEVELOPMENT.md)" >&2; exit 127; }
exec cargo "$@"
