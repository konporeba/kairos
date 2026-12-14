#!/usr/bin/env bash
# Runs the backup script's tests on the Mac, inside a Pi-like Debian container, against the
# local Supabase stack (npm run db:start). Usage: sh ops/backup/test/run-tests.sh
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
db=$(docker ps --format '{{.Names}}' | grep -m1 '^supabase_db_kairos$') || { echo "local stack not running (npm run db:start)"; exit 1; }
owner=$(docker exec "$db" psql -U postgres -tAc "select id from auth.users where email = 'owner@kairos.local'")
[ -n "$owner" ] || { echo "seeded owner missing (npm run db:reset)"; exit 1; }
docker build -q -t kairos-backup-test "$repo/ops/backup/test" >/dev/null
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$repo/ops/backup:/backup:ro" \
  --add-host host.docker.internal:host-gateway \
  -e KAIROS_OWNER_ID="$owner" \
  kairos-backup-test bash /backup/test/scenarios.sh
