#!/usr/bin/env bash
# Kairos nightly backup: dump → restore check → encrypt → retention → offsite mirror → record run.
#
# Usage:
#   kairos-backup.sh            run a backup (configured by environment, see backup.env.example)
#   kairos-backup.sh prune DIR  apply retention to DIR only (used by tests)
#
# Every run inserts exactly one row into public.job_runs (status ok or failed, with the failing
# step as detail), unless the database itself is unreachable — the app's overdue rule covers that.
set -Eeuo pipefail

JOB_NAME="nightly-backup"
KEEP_DAILY=14
KEEP_MONTHLY=6
# Schemas whose structure is migrated by Supabase services, not by our migrations; data.sql holds
# their rows, so the restore check needs their exact structure too.
# Data not backed up: the database-webhook call log (service bookkeeping, not owner data).
EXCLUDE_DATA="supabase_functions.hooks,supabase_functions.hooks_id_seq"
PLATFORM_SCHEMAS="auth,storage"

log() { printf '%s kairos-backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

# Retention: keep the KEEP_DAILY newest YYYY-MM-DD folders, plus the earliest folder of each of
# the KEEP_MONTHLY newest months that have backups. Everything else is deleted.
prune() {
  local dir=$1 keep all months month
  all=$(find "$dir" -mindepth 1 -maxdepth 1 -type d -name '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
    -exec basename {} \; | sort)
  [ -n "$all" ] || return 0
  keep=$(printf '%s\n' "$all" | tail -n "$KEEP_DAILY")
  months=$(printf '%s\n' "$all" | cut -c1-7 | sort -u | tail -n "$KEEP_MONTHLY")
  for month in $months; do
    keep+=$'\n'$(printf '%s\n' "$all" | grep "^$month-" | head -n 1)
  done
  printf '%s\n' "$all" | while read -r name; do
    if ! printf '%s\n' "$keep" | grep -qx "$name"; then
      rm -rf "${dir:?}/$name"
      log "retention: removed $name"
    fi
  done
}

if [ "${1:-}" = "prune" ]; then
  prune "${2:?usage: kairos-backup.sh prune DIR}"
  exit 0
fi

STEP="configuration"
STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
RECORDED=0
WORK=""
SCRATCH=""

record_run() {
  local status=$1 detail=${2:-}
  [ "$RECORDED" = 1 ] && return 0
  RECORDED=1
  if [ -z "${KAIROS_DB_URL:-}" ] || [ -z "${KAIROS_OWNER_ID:-}" ]; then
    log "cannot record run: KAIROS_DB_URL or KAIROS_OWNER_ID missing"
    return 1
  fi
  psql "$KAIROS_DB_URL" --quiet --no-psqlrc -v ON_ERROR_STOP=1 \
    -v owner="$KAIROS_OWNER_ID" -v job="$JOB_NAME" -v status="$status" -v detail="$detail" \
    -v started="$STARTED_AT" >/dev/null <<'SQL' || { log "could not record the run in job_runs"; return 1; }
insert into public.job_runs (owner_id, job_name, status, detail, started_at)
values (:'owner', :'job', :'status', nullif(:'detail', ''), :'started');
SQL
}

cleanup() {
  if [ -n "$SCRATCH" ]; then docker rm -f "$SCRATCH" >/dev/null 2>&1 || true; fi
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
}

on_error() {
  local code=$?
  trap - ERR
  log "failed during: $STEP"
  record_run failed "$STEP" || true
  cleanup
  exit "$code"
}
trap on_error ERR
trap cleanup EXIT

require() { [ -n "${!1:-}" ] || { log "missing setting $1"; false; }; }

# --- configuration -----------------------------------------------------------------------------
require KAIROS_DB_URL
require KAIROS_OWNER_ID
require KAIROS_BACKUP_DIR
require KAIROS_AGE_RECIPIENT
KAIROS_PG_IMAGE=${KAIROS_PG_IMAGE:-public.ecr.aws/supabase/postgres:17.12.0.006}
SUPABASE_CLI=${KAIROS_SUPABASE_CLI:-npx --yes supabase@3.6.0}
if [ -z "${KAIROS_RCLONE_REMOTE:-}" ] && [ "${KAIROS_BACKUP_ALLOW_NO_MIRROR:-}" != 1 ]; then
  STEP="offsite copy not configured"
  log "KAIROS_RCLONE_REMOTE is empty"
  false
fi
for tool in docker psql age; do
  command -v "$tool" >/dev/null || { log "missing tool: $tool"; false; }
done
[ -z "${KAIROS_RCLONE_REMOTE:-}" ] || command -v rclone >/dev/null || { log "missing tool: rclone"; false; }

mkdir -p "$KAIROS_BACKUP_DIR"
umask 077
WORK=$(mktemp -d "${TMPDIR:-/tmp}/kairos-backup.XXXXXX")
TODAY=$(TZ=Europe/Warsaw date +%Y-%m-%d)

# --- dump --------------------------------------------------------------------------------------
STEP="dump"
log "dumping roles, schema and data"
# shellcheck disable=SC2086 # SUPABASE_CLI is a command with arguments
$SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" --role-only -f "$WORK/roles.sql" >/dev/null
# shellcheck disable=SC2086
$SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" -f "$WORK/schema.sql" >/dev/null
# shellcheck disable=SC2086 # structure of the schemas Supabase's auth and storage services migrate
$SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" --schema "$PLATFORM_SCHEMAS" -f "$WORK/platform.sql" >/dev/null
# shellcheck disable=SC2086
$SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" --data-only --use-copy -x "$EXCLUDE_DATA" -f "$WORK/data.sql" >/dev/null
for part in roles platform schema data; do
  [ -s "$WORK/$part.sql" ] || { log "$part.sql is empty"; false; }
done

# --- restore check -----------------------------------------------------------------------------
# Restore into a throwaway Supabase Postgres (plain Postgres lacks Supabase's roles and schemas),
# following Supabase's restore order, then require rows in the owner's key tables. The image's
# auth and storage schemas predate those services' own migrations, so they are replaced by the
# dumped ones first.
STEP="restore check"
log "restoring into a throwaway $KAIROS_PG_IMAGE"
SCRATCH="kairos-restore-check-$$"
docker run -d --rm --name "$SCRATCH" -e POSTGRES_PASSWORD=restore-check "$KAIROS_PG_IMAGE" >/dev/null
ready=0
for _ in $(seq 1 60); do
  if docker exec "$SCRATCH" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 \
    && docker exec "$SCRATCH" psql -U postgres -h 127.0.0.1 -tAc 'select 1' >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
[ "$ready" = 1 ] || { log "throwaway database did not start"; false; }
{
  cat "$WORK/roles.sql"
  echo 'DROP SCHEMA IF EXISTS auth, storage CASCADE;'
  cat "$WORK/platform.sql" "$WORK/schema.sql"
  echo 'SET session_replication_role = replica;'
  cat "$WORK/data.sql"
} | docker exec -i -e PGPASSWORD=restore-check "$SCRATCH" \
  psql -U supabase_admin -h 127.0.0.1 -d postgres --quiet --no-psqlrc --single-transaction -v ON_ERROR_STOP=1 >/dev/null
counts=$(docker exec -e PGPASSWORD=restore-check "$SCRATCH" psql -U postgres -h 127.0.0.1 -d postgres -tA \
  -c 'select (select count(*) from auth.users) || $$ $$ || (select count(*) from public.owner_settings)')
read -r users settings <<<"$counts"
log "restored auth.users=$users owner_settings=$settings"
if [ "$users" -lt 1 ] || [ "$settings" -lt 1 ]; then
  log "restored database is missing owner data"
  false
fi
docker rm -f "$SCRATCH" >/dev/null
SCRATCH=""

# --- encryption --------------------------------------------------------------------------------
STEP="encryption"
mkdir -p "$WORK/$TODAY"
for part in roles platform schema data; do
  age -r "$KAIROS_AGE_RECIPIENT" -o "$WORK/$TODAY/$part.sql.age" "$WORK/$part.sql"
  rm -f "$WORK/$part.sql"
done
rm -rf "${KAIROS_BACKUP_DIR:?}/$TODAY"
mv "$WORK/$TODAY" "$KAIROS_BACKUP_DIR/$TODAY"

# --- retention ---------------------------------------------------------------------------------
STEP="retention"
prune "$KAIROS_BACKUP_DIR"

# --- offsite copy ------------------------------------------------------------------------------
STEP="offsite copy"
if [ -n "${KAIROS_RCLONE_REMOTE:-}" ]; then
  log "mirroring to $KAIROS_RCLONE_REMOTE"
  rclone sync "$KAIROS_BACKUP_DIR" "$KAIROS_RCLONE_REMOTE" --include '/[0-9]*-[0-9]*-[0-9]*/*.age' --quiet
else
  log "offsite copy skipped (KAIROS_BACKUP_ALLOW_NO_MIRROR=1)"
fi

# --- record ------------------------------------------------------------------------------------
STEP="record run"
record_run ok
log "backup $TODAY ok"
