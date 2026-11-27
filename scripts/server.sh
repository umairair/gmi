#!/usr/bin/env bash
# Disposable, loopback-only vanilla Minecraft test server.
# Usage: scripts/server.sh {setup|start|stop|status|reset|logs [n]}
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MC_VERSION="1.21.11"
JAR_URL="https://piston-data.mojang.com/v1/objects/64bb6d763bed0a9f1d632ec347938594144943ed/server.jar"
JAR_SHA1="64bb6d763bed0a9f1d632ec347938594144943ed"
# MC_SERVER_DIR (with MC_PORT, MC_RCON_PORT) runs a second disposable server beside the playtest one.
SERVER_DIR="${MC_SERVER_DIR:-.local/server}"; [[ "$SERVER_DIR" = /* ]] || SERVER_DIR="$ROOT/$SERVER_DIR"
CACHE_DIR="$ROOT/.local/cache"
JAR="$CACHE_DIR/server-$MC_VERSION.jar"
PID_FILE="$SERVER_DIR/server.pid"
RCON_PW_FILE="$ROOT/.local/rcon-password"
EULA_MARKER="$ROOT/.eula-local"
PORT="${MC_PORT:-25565}"
RCON_PORT="${MC_RCON_PORT:-25575}"
SEED="${MC_SEED:-ai-player-dev}"
HEAP="${MC_HEAP:-2G}"

sha1() { if command -v shasum >/dev/null; then shasum -a 1 "$1"; else sha1sum "$1"; fi | cut -d' ' -f1; }
log() { printf '[server] %s\n' "$*"; }

is_running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }

fetch_jar() {
  mkdir -p "$CACHE_DIR"
  if [[ -f "$JAR" ]] && [[ "$(sha1 "$JAR")" == "$JAR_SHA1" ]]; then return; fi
  log "downloading Minecraft $MC_VERSION server.jar from Mojang"
  curl -fL --retry 3 -o "$JAR.part" "$JAR_URL"
  [[ "$(sha1 "$JAR.part")" == "$JAR_SHA1" ]] || { rm -f "$JAR.part"; log "SHA-1 mismatch"; exit 1; }
  mv "$JAR.part" "$JAR"
}

setup() {
  if [[ ! -f "$EULA_MARKER" ]]; then
    log "Minecraft EULA not accepted on this machine (https://aka.ms/MinecraftEULA)."
    log "The person running the server must accept it: create $EULA_MARKER, e.g."
    log "  echo \"accepted \$(date -u +%FT%TZ) by <name>\" > .eula-local"
    exit 1
  fi
  fetch_jar
  mkdir -p "$SERVER_DIR"
  [[ -f "$RCON_PW_FILE" ]] || { openssl rand -hex 16 > "$RCON_PW_FILE"; chmod 600 "$RCON_PW_FILE"; }
  echo "eula=true" > "$SERVER_DIR/eula.txt"
  # Loopback only, offline mode (no real accounts), RCON on loopback for the test harness.
  cat > "$SERVER_DIR/server.properties" <<EOF
server-ip=127.0.0.1
server-port=$PORT
online-mode=false
enforce-secure-profile=false
motd=ai-player disposable test world ($MC_VERSION)
level-seed=$SEED
gamemode=survival
difficulty=easy
spawn-protection=0
max-players=8
view-distance=8
simulation-distance=6
enable-command-block=false
allow-flight=false
enable-rcon=true
rcon.port=$RCON_PORT
rcon.password=$(cat "$RCON_PW_FILE")
broadcast-rcon-to-ops=false
enable-query=false
white-list=false
sync-chunk-writes=false
EOF
  log "ready: $SERVER_DIR (Minecraft $MC_VERSION, 127.0.0.1:$PORT)"
}

start() {
  if is_running; then log "already running (pid $(cat "$PID_FILE"))"; return; fi
  [[ -f "$SERVER_DIR/server.properties" ]] || setup
  cd "$SERVER_DIR"
  nohup java -Xms1G -Xmx"$HEAP" -jar "$JAR" --nogui > "$SERVER_DIR/console.log" 2>&1 &
  echo $! > "$PID_FILE"
  log "starting (pid $!); waiting for world load..."
  for _ in $(seq 1 180); do
    if grep -q 'Done (' "$SERVER_DIR/console.log" 2>/dev/null; then log "up on 127.0.0.1:$PORT"; return; fi
    is_running || { log "server exited; see $SERVER_DIR/console.log"; tail -20 "$SERVER_DIR/console.log"; exit 1; }
    sleep 1
  done
  log "timed out waiting for server"; exit 1
}

stop() {
  if ! is_running; then log "not running"; rm -f "$PID_FILE"; return; fi
  local pid; pid="$(cat "$PID_FILE")"
  kill -TERM "$pid"  # vanilla server saves and exits cleanly on SIGTERM
  for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || { rm -f "$PID_FILE"; log "stopped"; return; }; sleep 1; done
  log "did not stop in 60s; killing"; kill -KILL "$pid"; rm -f "$PID_FILE"
}

case "${1:-}" in
  setup) setup ;;
  start) start ;;
  stop) stop ;;
  status) if is_running; then log "running (pid $(cat "$PID_FILE"))"; else log "stopped"; fi ;;
  reset) stop; rm -rf "$SERVER_DIR/world" "$SERVER_DIR/logs"; log "world deleted (jar and config kept)" ;;
  logs) tail -n "${2:-50}" "$SERVER_DIR/console.log" ;;
  *) echo "usage: $0 {setup|start|stop|status|reset|logs [n]}"; exit 2 ;;
esac
