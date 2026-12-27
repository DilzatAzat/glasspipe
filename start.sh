#!/usr/bin/env bash
# Development only. Production installations use `glasspipe [dir]`.
set -euo pipefail
usage() { echo 'Usage: [PORT=3100] [WEB_PORT=5173] ./start.sh [project-directory]'; }
case "${1:-}" in -h|--help) usage; exit 0;; esac
if (( $# > 1 )); then usage >&2; exit 2; fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TARGET="${1:-${PIPELINE_PROJECT_DIR:-}}"
if [[ -n "$TARGET" ]]; then
  [[ -d "$TARGET" ]] || { echo 'Project directory unavailable.' >&2; exit 5; }
  PIPELINE_PROJECT_DIR="$(cd -- "$TARGET" && pwd -P)"
  export PIPELINE_PROJECT_DIR
fi
export PIPELINE_STATE_DIR="${PIPELINE_STATE_DIR:-$HOME/.glasspipe}"
if [[ "$PIPELINE_STATE_DIR" != /* ]]; then PIPELINE_STATE_DIR="$PWD/$PIPELINE_STATE_DIR"; fi
cd "$ROOT"
export PORT="${PORT:-3100}" WEB_PORT="${WEB_PORT:-5173}"
for port in "$PORT" "$WEB_PORT"; do
  [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && ((port <= 65535)) || { usage >&2; exit 2; }
done
export GLASSPIPE_MODE=daemon
export GLASSPIPE_DEV_ORIGINS="http://localhost:${WEB_PORT},http://127.0.0.1:${WEB_PORT}"
for dir in server web; do
  [[ -d "$dir/node_modules" ]] || npm ci --prefix "$dir" --no-fund --no-audit
done

server_pid='' web_pid=''
cleanup() {
  trap - EXIT INT TERM
  for pid in "$web_pid" "$server_pid"; do
    if [[ -n "$pid" ]]; then kill -TERM "$pid" 2>/dev/null || true; fi
  done
  wait || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Inspect, never ensure/upgrade/stop. Run the TS control client using dev dependencies.
probe() {
  (cd server && node --import tsx --input-type=module - "$1" <<'JS'
import { inspect, resolveProject } from '../cli/src/control.ts';
const port = Number(process.env.PORT);
const info = await inspect(port);
if (info.status === 'stopped' || info.status === 'stale') process.exit(3);
if (info.status !== 'running' || info.live.state !== 'ready' || info.live.port !== port || info.live.protocol !== 1) process.exit(4);
if (process.argv[2] === 'url' && process.env.PIPELINE_PROJECT_DIR) {
  const {project_id} = await resolveProject(info.live, process.env.PIPELINE_PROJECT_DIR);
  if (typeof project_id !== 'string' || !project_id) process.exit(5);
  process.stdout.write('?project='+encodeURIComponent(project_id));
}
JS
  )
}
if probe check; then
  if ! code=$(curl --noproxy '*' -sS --max-time 3 -o /dev/null -w '%{http_code}' \
      -X OPTIONS -H "Origin: http://localhost:${WEB_PORT}" "http://127.0.0.1:${PORT}/api/boards") ||
      [[ "$code" != 2?? ]]; then
    echo "Cannot verify development Origin http://localhost:${WEB_PORT}. Existing daemon left running." >&2
    echo "Open http://127.0.0.1:${PORT} directly or use a separate PIPELINE_STATE_DIR and PORT for development." >&2
    exit 4
  fi
  echo 'Reusing existing daemon; it will not be stopped. For backend development select another PIPELINE_STATE_DIR and PORT.'
else
  code=$?
  if ((code != 3)); then echo 'Daemon/port conflict. Check glasspipe status or use a separate PIPELINE_STATE_DIR and PORT.' >&2; exit "$code"; fi
  (cd server && exec node --import tsx src/index.ts) & server_pid=$!
  for ((i=0;i<60;i++)); do
    kill -0 "$server_pid" 2>/dev/null || exit 1
    if curl --noproxy '*' -fsS --max-time 1 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then break; fi
    sleep 0.25
  done
fi
query="$(probe url)"
(cd web && exec ./node_modules/.bin/vite --port "$WEB_PORT" --strictPort) & web_pid=$!
echo "Frontend: http://localhost:${WEB_PORT}/${query}"
echo "MCP: http://127.0.0.1:${PORT}/mcp"
while kill -0 "$web_pid" 2>/dev/null && { [[ -z "$server_pid" ]] || kill -0 "$server_pid" 2>/dev/null; }; do sleep 1; done
exit 1
