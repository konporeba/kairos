#!/usr/bin/env bash
# Kairos nightly backup: dump → restore check → encrypt → retention → attachment files mirror →
# offsite copies → record run.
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
# Attachment files deleted from the bucket are kept this many days in the mirror (S-15).
KEEP_DELETED_DAYS=30
# Schemas whose structure is migrated by Supabase services, not by our migrations; data.sql holds
# their rows, so the restore check needs their exact structure too.
# Data not backed up: the database-webhook call log (service bookkeeping, not owner data).
EXCLUDE_DATA="supabase_functions.hooks,supabase_functions.hooks_id_seq"
# Tests only: leave more tables out of data.sql to prove the restore check catches missing data.
EXCLUDE_DATA+=${KAIROS_BACKUP_TEST_EXCLUDE_DATA:+,$KAIROS_BACKUP_TEST_EXCLUDE_DATA}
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

# Attachment files deleted upstream sit in DIR/YYYY-MM-DD (the night they went); folders older
# than KEEP_DELETED_DAYS are deleted.
prune_deleted() {
  local dir=$1 cutoff name
  [ -d "$dir" ] || return 0
  cutoff=$(TZ=Europe/Warsaw date -d "-$KEEP_DELETED_DAYS days" +%Y-%m-%d)
  find "$dir" -mindepth 1 -maxdepth 1 -type d -name '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' -exec basename {} \; | sort |
    while read -r name; do
      if [[ $name < $cutoff ]]; then
        rm -rf "${dir:?}/$name"
        log "attachments: removed deleted files of $name"
      fi
    done
}

if [ "${1:-}" = "prune" ]; then
  prune "${2:?usage: kairos-backup.sh prune DIR}"
  exit 0
fi

# Keep the database password off every command line (readable by any local user via ps or
# /proc): it moves to PGPASSWORD, which psql and the Supabase CLI both read and only this user
# and root can see, and the URL is rewritten without it. Percent-encoded characters are decoded.
if [[ ${KAIROS_DB_URL:-} =~ ^([a-z]+://[^:/@]+):([^@]*)@(.+)$ ]]; then
  encoded=${BASH_REMATCH[2]//\\/\\\\}
  PGPASSWORD=$(printf '%b' "${encoded//%/\\x}")
  export PGPASSWORD
  KAIROS_DB_URL="${BASH_REMATCH[1]}@${BASH_REMATCH[3]}"
  unset encoded
fi

STEP="configuration"
STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
RECORDED=0
WORK=""
SCRATCH=""
STAGED=""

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
  if [ -n "$STAGED" ]; then rm -rf "$STAGED"; fi
}

on_error() {
  local code=$? detail=$STEP
  # set -E also runs this trap inside $(...) and pipeline subshells. Only the main shell records
  # the run; a subshell just passes its status on, and the main shell's trap fires next.
  [ "$BASH_SUBSHELL" -eq 0 ] || exit "$code"
  trap - ERR
  [ "$code" = 124 ] && detail="$STEP (timed out)" # from limited()
  log "failed during: $detail"
  record_run failed "$detail" || true
  cleanup
  exit "$code"
}
# Stopped from outside (systemd's TimeoutStartSec, a shutdown, Ctrl-C): still record which step.
on_stop() {
  trap - ERR TERM INT
  log "stopped during: $STEP"
  record_run failed "$STEP (stopped)" || true
  cleanup
  exit 143
}
trap on_error ERR
trap on_stop TERM INT
trap cleanup EXIT

# Every network or container step gets its own time limit, so a hang fails that step (recorded
# as "<step> (timed out)") long before systemd's 1 h limit.
STEP_TIMEOUT=${KAIROS_STEP_TIMEOUT:-20m}
limited() { timeout "$STEP_TIMEOUT" "$@"; }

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

# Attachment files (S-15): read from the private bucket over Supabase Storage's S3 endpoint. The
# keys reach rclone as environment variables (never on a command line). Tests set
# KAIROS_ATTACHMENTS_SOURCE to a local folder that stands in for the bucket.
STEP="attachments not configured"
command -v rclone >/dev/null || { log "missing tool: rclone"; false; }
if [ -z "${KAIROS_ATTACHMENTS_SOURCE:-}" ]; then
  require KAIROS_S3_ENDPOINT
  require KAIROS_S3_ACCESS_KEY_ID
  require KAIROS_S3_SECRET_ACCESS_KEY
  export RCLONE_CONFIG_KAIROSBUCKET_TYPE=s3 RCLONE_CONFIG_KAIROSBUCKET_PROVIDER=Other \
    RCLONE_CONFIG_KAIROSBUCKET_ENDPOINT="$KAIROS_S3_ENDPOINT" \
    RCLONE_CONFIG_KAIROSBUCKET_REGION="${KAIROS_S3_REGION:-eu-central-1}" \
    RCLONE_CONFIG_KAIROSBUCKET_ACCESS_KEY_ID="$KAIROS_S3_ACCESS_KEY_ID" \
    RCLONE_CONFIG_KAIROSBUCKET_SECRET_ACCESS_KEY="$KAIROS_S3_SECRET_ACCESS_KEY" \
    RCLONE_CONFIG_KAIROSBUCKET_FORCE_PATH_STYLE=true
  KAIROS_ATTACHMENTS_SOURCE="kairosbucket:attachments"
fi
if [ -z "${KAIROS_ATTACHMENTS_REMOTE:-}" ] && [ "${KAIROS_BACKUP_ALLOW_NO_MIRROR:-}" != 1 ]; then
  log "KAIROS_ATTACHMENTS_REMOTE is empty"
  false
fi
STEP="configuration"

mkdir -p "$KAIROS_BACKUP_DIR"
umask 077
WORK=$(mktemp -d "${TMPDIR:-/tmp}/kairos-backup.XXXXXX")
TODAY=$(TZ=Europe/Warsaw date +%Y-%m-%d)

# --- dump --------------------------------------------------------------------------------------
STEP="dump"
log "dumping roles, schema and data"
# shellcheck disable=SC2086 # SUPABASE_CLI is a command with arguments
limited $SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" --role-only -f "$WORK/roles.sql" >/dev/null
# shellcheck disable=SC2086
limited $SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" -f "$WORK/schema.sql" >/dev/null
# shellcheck disable=SC2086 # structure of the schemas Supabase's auth and storage services migrate
limited $SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" --schema "$PLATFORM_SCHEMAS" -f "$WORK/platform.sql" >/dev/null
# Task rows are only soft-deleted, so the restored copy must hold at least as many as the source
# had just before the data dump (a capture during the dump only adds one).
source_tasks=$(limited psql "$KAIROS_DB_URL" --no-psqlrc -tA -c 'select count(*) from public.tasks')
# shellcheck disable=SC2086
limited $SUPABASE_CLI db dump --remote="$KAIROS_DB_URL" --data-only --use-copy -x "$EXCLUDE_DATA" -f "$WORK/data.sql" >/dev/null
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
limited docker run -d --rm --name "$SCRATCH" -e POSTGRES_PASSWORD=restore-check "$KAIROS_PG_IMAGE" >/dev/null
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
# Policies on auth and storage tables may call our own functions (the "no tool tokens" policy on
# storage.objects calls sync.is_tool_token, S-18), which exist only once schema.sql has run: they
# are created after it. A policy statement ends at the first line ending in ";".
awk '/^CREATE POLICY /{p=1} p{print > policies; if (/;[[:space:]]*$/) p=0; next} {print}' \
  policies="$WORK/platform-policies.sql" "$WORK/platform.sql" >"$WORK/platform-tables.sql"
touch "$WORK/platform-policies.sql"
{
  cat "$WORK/roles.sql"
  echo 'DROP SCHEMA IF EXISTS auth, storage CASCADE;'
  cat "$WORK/platform-tables.sql" "$WORK/schema.sql" "$WORK/platform-policies.sql"
  echo 'SET session_replication_role = replica;'
  cat "$WORK/data.sql"
} | limited docker exec -i -e PGPASSWORD=restore-check "$SCRATCH" \
  psql -U supabase_admin -h 127.0.0.1 -d postgres --quiet --no-psqlrc --single-transaction -v ON_ERROR_STOP=1 >/dev/null
counts=$(docker exec -e PGPASSWORD=restore-check "$SCRATCH" psql -U postgres -h 127.0.0.1 -d postgres -tA \
  -c 'select (select count(*) from auth.users) || $$ $$ || (select count(*) from public.owner_settings) || $$ $$ || (select count(*) from public.tasks)')
read -r users settings tasks <<<"$counts"
log "restored auth.users=$users owner_settings=$settings tasks=$tasks (source tasks=$source_tasks)"
# The attachment files the dump knows: the mirror must hold every one of them (S-15).
docker exec -e PGPASSWORD=restore-check "$SCRATCH" psql -U postgres -h 127.0.0.1 -d postgres -tA \
  -c "select name from storage.objects where bucket_id = 'attachments' order by name" >"$WORK/attachment-files.txt"
if [ "$users" -lt 1 ] || [ "$settings" -lt 1 ] || [ "$tasks" -lt "$source_tasks" ]; then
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
# Copy into a hidden folder on the backup disk first (mv from /tmp is a copy across disks and
# can fail halfway, e.g. disk full), then swap it in with same-disk renames, so an earlier
# backup from today is replaced only once the new one is complete. Hidden folders are ignored
# by retention and the mirror; leftovers from an interrupted run are cleared here.
final="$KAIROS_BACKUP_DIR/$TODAY"
previous="$KAIROS_BACKUP_DIR/.$TODAY.old"
if [ -d "$previous" ] && [ ! -d "$final" ]; then mv "$previous" "$final"; fi
rm -rf "${previous:?}"
STAGED="$KAIROS_BACKUP_DIR/.$TODAY.tmp"
rm -rf "${STAGED:?}"
cp -R "$WORK/$TODAY" "$STAGED"
if [ -d "$final" ]; then mv "$final" "$previous"; fi
mv "$STAGED" "$final"
STAGED=""
rm -rf "${previous:?}"

# --- retention ---------------------------------------------------------------------------------
STEP="retention"
prune "$KAIROS_BACKUP_DIR"

# --- attachment files --------------------------------------------------------------------------
# An incremental copy of the bucket on the Pi (S-15): files deleted upstream move to
# deleted/<today> and are kept KEEP_DELETED_DAYS days. The files themselves are not encrypted on
# the Pi (like the app's own copies); the offsite copy below is (rclone crypt).
STEP="attachments mirror"
ATTACHMENTS_DIR="$KAIROS_BACKUP_DIR/attachments"
mkdir -p "$ATTACHMENTS_DIR/files" "$ATTACHMENTS_DIR/deleted"
log "mirroring attachment files from $KAIROS_ATTACHMENTS_SOURCE"
limited rclone sync "$KAIROS_ATTACHMENTS_SOURCE" "$ATTACHMENTS_DIR/files" \
  --backup-dir "$ATTACHMENTS_DIR/deleted/$TODAY" --quiet
prune_deleted "$ATTACHMENTS_DIR/deleted"

STEP="attachments check"
# Every file the dump lists must be in the mirror, unless the bucket no longer has it either: a
# file deleted after the dump (the nightly purge, a catch-up run) is not a mirror fault.
expected=$(grep -c . "$WORK/attachment-files.txt" || true)
missing=0
gone=0
listed=""
while read -r name; do
  [ -n "$name" ] || continue
  [ -f "$ATTACHMENTS_DIR/files/$name" ] && continue
  if [ -z "$listed" ]; then
    listed="$WORK/bucket-files.txt"
    limited rclone lsf -R --files-only "$KAIROS_ATTACHMENTS_SOURCE" >"$listed"
  fi
  if grep -qxF -- "$name" "$listed"; then
    missing=$((missing + 1))
    log "attachments: missing $name"
  else
    gone=$((gone + 1))
  fi
done <"$WORK/attachment-files.txt"
[ "$gone" -eq 0 ] || log "attachments: $gone files deleted from the bucket since the dump"
mirrored=$(find "$ATTACHMENTS_DIR/files" -type f | wc -l)
log "attachments: $mirrored files mirrored, $expected in the database"
if [ "$missing" -gt 0 ]; then
  log "attachments: $missing of $expected files missing from the mirror"
  false
fi

# --- offsite copy ------------------------------------------------------------------------------
STEP="offsite copy"
if [ -n "${KAIROS_RCLONE_REMOTE:-}" ]; then
  log "mirroring to $KAIROS_RCLONE_REMOTE"
  # Deletions on the mirror are capped: a normal night prunes one folder (4 files). If the
  # local folder is ever empty or replaced (new SD card, wrong path), sync would otherwise
  # delete the whole offsite history; past the cap rclone stops and the run fails here.
  limited rclone sync "$KAIROS_BACKUP_DIR" "$KAIROS_RCLONE_REMOTE" --include '/[0-9]*-[0-9]*-[0-9]*/*.age' \
    --max-delete "${KAIROS_RCLONE_MAX_DELETE:-8}" --quiet
else
  log "offsite copy skipped (KAIROS_BACKUP_ALLOW_NO_MIRROR=1)"
fi

STEP="attachments offsite copy"
if [ -n "${KAIROS_ATTACHMENTS_REMOTE:-}" ]; then
  log "copying attachment files to $KAIROS_ATTACHMENTS_REMOTE"
  # The check above passed, so the mirror is complete; the cap still stops a runaway deletion.
  limited rclone sync "$ATTACHMENTS_DIR" "$KAIROS_ATTACHMENTS_REMOTE" \
    --max-delete "${KAIROS_ATTACHMENTS_MAX_DELETE:-1000}" --quiet
else
  log "attachments offsite copy skipped (KAIROS_BACKUP_ALLOW_NO_MIRROR=1)"
fi

# --- record ------------------------------------------------------------------------------------
STEP="record run"
record_run ok
log "backup $TODAY ok"
