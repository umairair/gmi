#!/usr/bin/env bash
# Disposable, loopback-only Minecraft test server: Fabric with the GMI world mod (god mode, `mod/`),
# or plain vanilla with GMI_VANILLA=1 (the legitimate-perception path).
# Usage: scripts/server.sh {setup|start|stop|status|reset|logs [n]}
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MC_VERSION="1.21.11"
JAR_URL="https://piston-data.mojang.com/v1/objects/64bb6d763bed0a9f1d632ec347938594144943ed/server.jar"
JAR_SHA1="64bb6d763bed0a9f1d632ec347938594144943ed"
# Fabric server launcher (loader 0.20.1, installer 1.1.2) and Fabric API; keep in step with mod/gradle.properties
FABRIC_URL="https://meta.fabricmc.net/v2/versions/loader/$MC_VERSION/0.20.1/1.1.2/server/jar"
FABRIC_SHA1="c500848381dd1d514050951a9bb3ed13e01b48d4"
FABRIC_API_URL="https://maven.fabricmc.net/net/fabricmc/fabric-api/fabric-api/0.141.6+1.21.11/fabric-api-0.141.6+1.21.11.jar"
FABRIC_API_SHA1="c98467cbbaf4d197377266795ae015f4130d65b6"
# MC_SERVER_DIR (with MC_PORT, MC_RCON_PORT) runs a second disposable server beside the playtest one.
SERVER_DIR="${MC_SERVER_DIR:-.local/server}"; [[ "$SERVER_DIR" = /* ]] || SERVER_DIR="$ROOT/$SERVER_DIR"
CACHE_DIR="$ROOT/.local/cache"
JAR="$CACHE_DIR/server-$MC_VERSION.jar"
PID_FILE="$SERVER_DIR/server.pid"
RCON_PW_FILE="$ROOT/.local/rcon-password"
EULA_MARKER="$ROOT/.eula-local"
PORT="${MC_PORT:-25565}"
RCON_PORT="${MC_RCON_PORT:-25575}"
WORLD_PORT="${MC_WORLD_PORT:-$((PORT + 25))}"  # the world mod's loopback API
SEED="${MC_SEED:-ai-player-dev}"
HEAP="${MC_HEAP:-2G}"

sha1() { if command -v shasum >/dev/null; then shasum -a 1 "$1"; else sha1sum "$1"; fi | cut -d' ' -f1; }
log() { printf '[server] %s\n' "$*"; }

is_running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }

# fetch <url> <sha1> <dest>: download once, verified
fetch() {
  mkdir -p "$(dirname "$3")"
  if [[ -f "$3" ]] && [[ "$(sha1 "$3")" == "$2" ]]; then return; fi
  log "downloading $(basename "$3")"
  curl -fL --retry 3 -o "$3.part" "$1"
  [[ "$(sha1 "$3.part")" == "$2" ]] || { rm -f "$3.part"; log "SHA-1 mismatch for $1"; exit 1; }
  mv "$3.part" "$3"
}
fetch_jar() { fetch "$JAR_URL" "$JAR_SHA1" "$JAR"; }

FABRIC_JAR="$CACHE_DIR/fabric-server-$MC_VERSION-0.20.1.jar"
FABRIC_API_JAR="$CACHE_DIR/fabric-api-0.141.6+1.21.11.jar"
MOD_JAR="$ROOT/mod/build/libs/gmi-world-0.1.0.jar"

# Fabric + Fabric API + our mod (built when its sources are newer than the jar) in mods/
prepare_fabric() {
  fetch "$FABRIC_URL" "$FABRIC_SHA1" "$FABRIC_JAR"
  fetch "$FABRIC_API_URL" "$FABRIC_API_SHA1" "$FABRIC_API_JAR"
  if [[ ! -f "$MOD_JAR" ]] || [[ -n "$(find "$ROOT/mod/src" "$ROOT/mod/build.gradle" "$ROOT/mod/gradle.properties" -newer "$MOD_JAR" -type f 2>/dev/null | head -1)" ]]; then
    log "building the GMI world mod"
    (cd "$ROOT/mod" && ./gradlew --no-daemon -q build) || { log "mod build failed"; exit 1; }
  fi
  rm -rf "$SERVER_DIR/mods"; mkdir -p "$SERVER_DIR/mods"
  cp "$FABRIC_API_JAR" "$MOD_JAR" "$SERVER_DIR/mods/"
  echo "serverJar=$JAR" > "$SERVER_DIR/fabric-server-launcher.properties"
  # the API's port and token (the adapter reads this file); the token is made once
  if [[ ! -f "$SERVER_DIR/gmi-world.json" ]]; then
    printf '{"port":%s,"token":"%s"}\n' "$WORLD_PORT" "$(openssl rand -hex 16)" > "$SERVER_DIR/gmi-world.json"
    chmod 600 "$SERVER_DIR/gmi-world.json"
  fi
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
motd=GMI disposable test world ($MC_VERSION)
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
  local run="$JAR"
  if [[ -z "${GMI_VANILLA:-}" ]]; then fetch_jar; prepare_fabric; run="$FABRIC_JAR"; else rm -rf "$SERVER_DIR/mods"; fi
  cd "$SERVER_DIR"
  nohup java -Xms1G -Xmx"$HEAP" -jar "$run" --nogui > "$SERVER_DIR/console.log" 2>&1 &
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
  status) if is_running; then log "running (pid $(cat "$PID_FILE"))$([[ -d "$SERVER_DIR/mods" ]] && echo ', Fabric + GMI world mod')"; else log "stopped"; fi ;;
  reset) stop; rm -rf "$SERVER_DIR/world" "$SERVER_DIR/logs"; log "world deleted (jar and config kept)" ;;
  logs) tail -n "${2:-50}" "$SERVER_DIR/console.log" ;;
  *) echo "usage: $0 {setup|start|stop|status|reset|logs [n]}"; exit 2 ;;
esac
