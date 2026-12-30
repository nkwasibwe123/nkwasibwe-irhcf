#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WATCHDOG="$ROOT/scripts/nkwasibwe-irhcf-watchdog.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/app"
: > "$TMP/app/.env.self-hosted"
: > "$TMP/app/docker-compose.self-hosted.yml"
export IRHCF_ROOT_DIR="$TMP/app"
export DOCKER_STATE="running"
export DOCKER_HEALTH="healthy"
export DOCKER_COMPOSE_IDS="container-1"
export DOCKER_CALL_LOG="$TMP/docker.log"
export PATH="$TMP/bin:$PATH"

cat > "$TMP/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$DOCKER_CALL_LOG"
if [[ "$1" == "compose" && "$*" == *" ps -q backend"* ]]; then
  printf '%s\n' "$DOCKER_COMPOSE_IDS"
elif [[ "$1" == "inspect" && "$*" == *".State.Status"* ]]; then
  printf '%s\n' "$DOCKER_STATE"
elif [[ "$1" == "inspect" && "$*" == *".State.Health"* ]]; then
  printf '%s\n' "$DOCKER_HEALTH"
fi
MOCK
chmod +x "$TMP/bin/docker"

bash "$WATCHDOG" >/dev/null
! grep -q 'restart backend' "$DOCKER_CALL_LOG"

: > "$DOCKER_CALL_LOG"
export DOCKER_HEALTH="unhealthy"
bash "$WATCHDOG" >/dev/null
grep -q 'restart backend' "$DOCKER_CALL_LOG"

: > "$DOCKER_CALL_LOG"
export DOCKER_HEALTH="starting"
bash "$WATCHDOG" >/dev/null
! grep -q 'restart backend' "$DOCKER_CALL_LOG"

: > "$DOCKER_CALL_LOG"
export DOCKER_STATE="exited"
bash "$WATCHDOG" >/dev/null
grep -q 'up -d backend' "$DOCKER_CALL_LOG"

: > "$DOCKER_CALL_LOG"
export DOCKER_STATE="running"
export DOCKER_COMPOSE_IDS=""
bash "$WATCHDOG" >/dev/null
grep -q 'up -d backend' "$DOCKER_CALL_LOG"

echo "Watchdog tests passed."
