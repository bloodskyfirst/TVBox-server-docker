#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOGIN_FILE="${DOCKER_LOGIN_FILE:-${ROOT_DIR}/.docker-login.local}"
DOCKER_BIN="${DOCKER:-$(command -v docker || true)}"

if [ -z "$DOCKER_BIN" ]; then
  echo "docker not found. Install docker or set DOCKER=/path/to/docker." >&2
  exit 127
fi

if [ ! -f "$LOGIN_FILE" ]; then
  echo "Docker login file not found: $LOGIN_FILE" >&2
  echo "Create .docker-login.local with DOCKER_REGISTRY, DOCKER_USERNAME and DOCKER_PASSWORD." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$LOGIN_FILE"
set +a

if [ -z "${DOCKER_REGISTRY:-}" ] || [ -z "${DOCKER_USERNAME:-}" ] || [ -z "${DOCKER_PASSWORD:-}" ]; then
  echo "DOCKER_REGISTRY, DOCKER_USERNAME and DOCKER_PASSWORD are required in $LOGIN_FILE." >&2
  exit 1
fi

printf '%s' "$DOCKER_PASSWORD" | "$DOCKER_BIN" login "$DOCKER_REGISTRY" \
  --username "$DOCKER_USERNAME" \
  --password-stdin
