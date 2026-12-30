#!/bin/sh
# Usage: ./scripts/restore.sh goods-2026-01-01.db
set -e
[ -f "$1" ] || { echo "Usage: $0 <backup.db>"; exit 1; }
FILE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/.."
docker compose stop app
trap 'docker compose up -d app' EXIT
docker compose run --rm --no-deps -T -v "$FILE:/restore.db:ro" app node scripts/restore.js /restore.db
