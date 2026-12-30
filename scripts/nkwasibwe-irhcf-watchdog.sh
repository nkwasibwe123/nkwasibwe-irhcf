#!/usr/bin/env bash
set -Eeuo pipefail

# Periodic host-level watchdog for the single-host self-hosted Compose stack.
# It only repairs a missing/stopped backend or a container Docker marks unhealthy.
ROOT_DIR="${IRHCF_ROOT_DIR:-/opt/nkwasibwe-irhcf}"
ENV_FILE="${IRHCF_ENV_FILE:-.env.self-hosted}"
COMPOSE_FILE="${IRHCF_COMPOSE_FILE:-docker-compose.self-hosted.yml}"

cd "$ROOT_DIR"

compose() {
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

container_id="$(compose ps -q backend | head -n 1)"
if [[ -z "$container_id" ]]; then
  echo "[irhcf-watchdog] Backend container is missing; asking Compose to start it."
  compose up -d backend
  exit 0
fi

state="$(docker inspect --format '{{.State.Status}}' "$container_id")"
if [[ "$state" != "running" ]]; then
  echo "[irhcf-watchdog] Backend container state is '$state'; asking Compose to start it."
  compose up -d backend
  exit 0
fi

health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container_id")"
case "$health" in
  healthy)
    echo "[irhcf-watchdog] Backend is healthy."
    ;;
  unhealthy)
    echo "[irhcf-watchdog] Backend is unhealthy; restarting the backend container."
    compose restart backend
    ;;
  starting)
    echo "[irhcf-watchdog] Backend health check is still starting; no restart requested."
    ;;
  none)
    echo "[irhcf-watchdog] Backend has no Docker health check; refusing to infer health."
    exit 1
    ;;
  *)
    echo "[irhcf-watchdog] Unknown Docker health state '$health'; no restart requested." >&2
    exit 1
    ;;
esac
