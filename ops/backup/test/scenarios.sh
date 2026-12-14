#!/usr/bin/env bash
# Backup script scenarios, run inside the test container by run-tests.sh.
set -uo pipefail
SCRIPT=/backup/kairos-backup.sh
export KAIROS_DB_URL=postgresql://postgres:postgres@host.docker.internal:55322/postgres
export KAIROS_SUPABASE_CLI=supabase
export KAIROS_BACKUP_DIR=/tmp/backups
export KAIROS_RCLONE_REMOTE=/tmp/mirror
age-keygen -o /tmp/key.txt 2>/dev/null
export KAIROS_AGE_RECIPIENT
KAIROS_AGE_RECIPIENT=$(age-keygen -y /tmp/key.txt)

failures=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; failures=$((failures + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
sql() { psql "$KAIROS_DB_URL" -tA -c "$1"; }
runs() { sql "select count(*) from public.job_runs where job_name = 'nightly-backup'"; }
latest() { sql "select status || '|' || coalesce(detail, '') from public.job_runs where job_name = 'nightly-backup' order by finished_at desc, id desc limit 1"; }

echo "== shellcheck"
check "shellcheck passes" "shellcheck $SCRIPT /backup/test/scenarios.sh"

echo "== failure: bad encryption key"
before=$(runs)
KAIROS_AGE_RECIPIENT=age1notakey bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: encryption" "[ '$(latest)' = 'failed|encryption' ]"
check "leaves no backup folder" "[ ! -d $KAIROS_BACKUP_DIR ] || [ -z \"\$(ls -A $KAIROS_BACKUP_DIR)\" ]"

echo "== failure: no offsite copy configured"
before=$(runs)
KAIROS_RCLONE_REMOTE='' bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records failed: offsite copy not configured" "[ '$(latest)' = 'failed|offsite copy not configured' ]"
check "records one run" "[ $(runs) -eq $((before + 1)) ]"

echo "== failure: unreachable database"
before=$(runs)
KAIROS_DB_URL=postgresql://postgres:postgres@host.docker.internal:1/postgres bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "cannot record (overdue rule covers it)" "[ $(runs) -eq $before ]"

echo "== success"
before=$(runs)
bash "$SCRIPT"; code=$?
day=$(TZ=Europe/Warsaw date +%Y-%m-%d)
check "exits 0" "[ $code -eq 0 ]"
check "records one ok run" "[ $(runs) -eq $((before + 1)) ] && [ '$(latest)' = 'ok|' ]"
check "writes exactly four .age files" "[ \$(find $KAIROS_BACKUP_DIR/$day -type f | wc -l) -eq 4 ] && ls $KAIROS_BACKUP_DIR/$day/{roles,platform,schema,data}.sql.age >/dev/null"
check "keeps no plain-text dump" "[ -z \"\$(find $KAIROS_BACKUP_DIR -name '*.sql')\" ]"
check "mirrors the folder offsite" "cmp -s $KAIROS_BACKUP_DIR/$day/data.sql.age $KAIROS_RCLONE_REMOTE/$day/data.sql.age"
check "decrypts to SQL with owner data" "age -d -i /tmp/key.txt $KAIROS_BACKUP_DIR/$day/data.sql.age | grep -q 'owner@kairos.local'"
echo "-- first lines of the decrypted schema dump:"
age -d -i /tmp/key.txt "$KAIROS_BACKUP_DIR/$day/schema.sql.age" | grep -m3 -E 'CREATE (TABLE|POLICY)'

echo "== retention"
r=/tmp/retention
mkdir -p $r
for m in 05 06 07 08 09 10 11 12; do for d in 01 05 10 15 20; do mkdir -p "$r/2026-$m-$d"; done; done
mkdir -p "$r/not-a-backup"
bash "$SCRIPT" prune $r 2>/dev/null
kept=$(find $r -mindepth 1 -maxdepth 1 -name '2026-*' -exec basename {} \; | sort | tr '\n' ' ')
expected="2026-07-01 2026-08-01 2026-09-01 2026-10-01 2026-10-05 2026-10-10 2026-10-15 2026-10-20 2026-11-01 2026-11-05 2026-11-10 2026-11-15 2026-11-20 2026-12-01 2026-12-05 2026-12-10 2026-12-15 2026-12-20 "
check "keeps 14 newest + first of 6 newest months (18 folders)" "[ '$kept' = '$expected' ]"
check "leaves other folders alone" "[ -d $r/not-a-backup ]"

echo
if [ "$failures" -eq 0 ]; then echo "ALL PASSED"; else echo "$failures FAILED"; exit 1; fi
