#!/usr/bin/env bash
# One-command dev launcher: installs missing deps, starts server/ and web/ together,
# prints the URLs, and stops both on Ctrl+C.
#
# Usage: ./start.sh [target_project_dir]
#   target_project_dir  Project to observe. Maps are stored non-destructively in
#                       ~/.glasspipe/projects/<project_id>/ (or <target>/.pipeline/boards.json
#                       if already present). Defaults to $PIPELINE_PROJECT_DIR, else this repo.
# Env: PORT (3100), WEB_PORT (5173), PIPELINE_DATA_FILE (overrides the data file path).
set -euo pipefail

usage() { sed -n '5,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

case "${1:-}" in
  -h | --help) usage; exit 0 ;;
esac
if [ "$#" -gt 1 ]; then
  usage >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Resolve user-supplied paths against the caller's directory before changing into ROOT.
TARGET_ARG="${1:-${PIPELINE_PROJECT_DIR:-}}"
if [ -n "$TARGET_ARG" ]; then
  if [ ! -d "$TARGET_ARG" ]; then
    printf '\033[1;33m[start]\033[0m Target project directory does not exist: %s\n' "$TARGET_ARG" >&2
    exit 1
  fi
  PIPELINE_PROJECT_DIR="$(cd "$TARGET_ARG" && pwd -P)"
  export PIPELINE_PROJECT_DIR
fi
if [ -n "${PIPELINE_DATA_FILE:-}" ]; then
  case "$PIPELINE_DATA_FILE" in
    /*) ;;
    *) PIPELINE_DATA_FILE="$PWD/$PIPELINE_DATA_FILE" ;;
  esac
  export PIPELINE_DATA_FILE
fi

TARGET_DIR="${PIPELINE_PROJECT_DIR:-$ROOT}"
STATE_ROOT="${PIPELINE_STATE_DIR:-$HOME/.glasspipe}"
if [ -n "${PIPELINE_DATA_FILE:-}" ]; then
  DATA_FILE="$PIPELINE_DATA_FILE"
elif [ -f "$TARGET_DIR/.pipeline/boards.json" ]; then
  DATA_FILE="$TARGET_DIR/.pipeline/boards.json"
else
  DATA_FILE="$STATE_ROOT/projects/$(basename "$TARGET_DIR" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+|-+$//g')/boards.json"
fi

cd "$ROOT"

PORT="${PORT:-3100}"
WEB_PORT="${WEB_PORT:-5173}"
export PORT
export VITE_API_URL="${VITE_API_URL:-http://localhost:${PORT}}"
export VITE_WS_URL="${VITE_WS_URL:-ws://localhost:${PORT}/ws}"

PIDS=()
CLEANED_UP=0

log() { printf '\033[1;36m[start]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[start]\033[0m %s\n' "$*" >&2; }

command -v node >/dev/null 2>&1 || { warn "Node.js is required (>= 18)."; exit 1; }
command -v npm >/dev/null 2>&1 || { warn "npm is required."; exit 1; }

ensure_deps() {
  local dir="$1"
  if [ ! -d "$dir/node_modules" ]; then
    log "Installing dependencies in $dir/ ..."
    npm install --prefix "$dir" --no-fund --no-audit
  fi
}

port_busy() {
  command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

# Kill a process and all of its descendants (npm -> sh -> node/tsx/vite).
kill_tree() {
  local pid="$1" sig="${2:-TERM}" child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$child" "$sig"
  done
  kill "-$sig" "$pid" 2>/dev/null || true
}

cleanup() {
  [ "$CLEANED_UP" -eq 1 ] && return
  CLEANED_UP=1
  trap - INT TERM EXIT
  echo
  log "Stopping..."
  local pid
  for pid in "${PIDS[@]:-}"; do [ -n "$pid" ] && kill_tree "$pid" TERM; done
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    local alive=0
    for pid in "${PIDS[@]:-}"; do [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && alive=1; done
    [ "$alive" -eq 0 ] && break
    sleep 0.3
  done
  for pid in "${PIDS[@]:-}"; do [ -n "$pid" ] && kill_tree "$pid" KILL; done
  log "Stopped."
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Run a command in a subdirectory with every output line prefixed by a tag.
run_prefixed() {
  local tag="$1" dir="$2"
  shift 2
  (cd "$dir" && exec "$@") > >(awk -v t="$tag" '{ print t " " $0; fflush() }') 2>&1 &
  PIDS+=("$!")
}

HAS_WEB=0
[ -f web/package.json ] && HAS_WEB=1

ensure_deps server
[ "$HAS_WEB" -eq 1 ] && ensure_deps web

if port_busy "$PORT"; then
  warn "Port $PORT is already in use. Stop that process or run with PORT=<other>."
  exit 1
fi

run_prefixed $'\033[35m[server]\033[0m' server npm run dev
if [ "$HAS_WEB" -eq 1 ]; then
  run_prefixed $'\033[32m[web]\033[0m' web npm run dev
else
  warn "web/ not found; starting the server only."
fi

# Wait for the backend to answer before printing URLs.
ready=0
for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:${PORT}/health" >/dev/null 2>&1; then ready=1; break; fi
  kill -0 "${PIDS[0]}" 2>/dev/null || break
  sleep 0.5
done
if [ "$ready" -ne 1 ]; then
  warn "Server did not become healthy on port ${PORT}; see the [server] output above."
  exit 1
fi

echo
log "Ready. Press Ctrl+C to stop."
log "Project  : ${TARGET_DIR}"
log "Data file: ${DATA_FILE}"
[ "$HAS_WEB" -eq 1 ] && log "Frontend : http://localhost:${WEB_PORT}"
log "MCP      : http://localhost:${PORT}/mcp"
log "WebSocket: ws://localhost:${PORT}/ws"
log "REST     : http://localhost:${PORT}/api/boards"
echo

# Exit (and clean up) as soon as either process stops.
while :; do
  for pid in "${PIDS[@]}"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      warn "A process exited; shutting down the rest."
      exit 1
    fi
  done
  sleep 1
done
