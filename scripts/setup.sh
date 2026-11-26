#!/usr/bin/env bash
# One-command, idempotent setup for a fresh clone on a compatible machine (macOS or Linux).
# Installs project-local dependencies only; it never installs system tools, accepts the Minecraft
# EULA or handles credentials. Usage: npm run setup [-- --no-install]
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
install=1; [[ "${1:-}" == --no-install ]] && install=0
say() { printf '[setup] %s\n' "$*"; }

missing=0
command -v node >/dev/null || { say "Node $(cat .node-version).x is required: https://nodejs.org (or nvm/fnm/volta reading .node-version)"; missing=1; }
command -v java >/dev/null || { say "Java 21 is required for the test server: https://adoptium.net (Temurin 21)"; missing=1; }
bash scripts/cargo.sh --version >/dev/null 2>&1 || { say "Rust is required: https://rustup.rs (rust-toolchain.toml selects the version)"; missing=1; }
((missing)) && { say "install the tools above (system-wide installs are the founder's call), then re-run npm run setup"; exit 1; }

if ((install)); then say "installing pinned Node dependencies (npm ci)"; npm ci --no-audit --no-fund || exit 1; fi
say "fetching the pinned Rust toolchain if needed"; bash scripts/cargo.sh --version || exit 1

if [[ -f .eula-local ]]; then
  say "configuring the disposable test server"; bash scripts/server.sh setup || exit 1
else
  say "Minecraft EULA not accepted on this machine: the test server is not configured."
  say "The person who will run the server reads https://aka.ms/MinecraftEULA and, if they accept, runs:"
  say "  echo \"accepted \$(date -u +%FT%TZ) by <name>\" > .eula-local && npm run server:setup"
  say "(Agents must not create .eula-local on anyone's behalf.)"
fi
git rev-parse '@{u}' >/dev/null 2>&1 || say "note: this branch has no upstream; agents push to origin (see AGENTS.md)"
bash scripts/doctor.sh
