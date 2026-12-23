#!/usr/bin/env bash
# Backup script scenarios, run inside the test container by run-tests.sh.
set -uo pipefail
SCRIPT=/backup/kairos-backup.sh
export KAIROS_DB_URL=postgresql://postgres:postgres@host.docker.internal:55322/postgres
export KAIROS_SUPABASE_CLI=supabase
export KAIROS_BACKUP_DIR=/tmp/backups
export KAIROS_RCLONE_REMOTE=/tmp/mirror
# S-15: a local folder stands in for the attachments bucket (fake S3), and another for the
# encrypted offsite remote.
export KAIROS_ATTACHMENTS_SOURCE=/tmp/fake-s3/attachments
export KAIROS_ATTACHMENTS_REMOTE=/tmp/attachments-offsite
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

# The fake bucket holds a file for every attachment object the database knows, plus one test file
# with its object row (removed again at the end).
TEST_FILE="$KAIROS_OWNER_ID/backup-test-file"
sql "insert into storage.objects (bucket_id, name, owner_id) values ('attachments', '$TEST_FILE', '$KAIROS_OWNER_ID') on conflict do nothing" >/dev/null
mkdir -p "$KAIROS_ATTACHMENTS_SOURCE"
sql "select name from storage.objects where bucket_id = 'attachments'" | while read -r name; do
  [ -n "$name" ] || continue
  mkdir -p "$(dirname "$KAIROS_ATTACHMENTS_SOURCE/$name")"
  echo "file $name" > "$KAIROS_ATTACHMENTS_SOURCE/$name"
done
cleanup_storage() {
  psql "$KAIROS_DB_URL" -tA >/dev/null <<SQL
set storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'attachments' and name like '$KAIROS_OWNER_ID/backup-test-%';
SQL
}
trap cleanup_storage EXIT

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

echo "== failure: a step hangs past its time limit"
printf '#!/bin/sh\nsleep 30\n' > /tmp/hanging-cli && chmod +x /tmp/hanging-cli
before=$(runs)
KAIROS_SUPABASE_CLI=/tmp/hanging-cli KAIROS_STEP_TIMEOUT=2s bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records exactly one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: dump (timed out)" "[ '$(latest)' = 'failed|dump (timed out)' ]"

echo "== failure: stopped from outside (systemd timeout or shutdown)"
before=$(runs)
bash "$SCRIPT" & pid=$!
sleep 4
kill -TERM "$pid"
wait "$pid"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records exactly one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: <step> (stopped)" "latest | grep -qE '^failed\|.+ \(stopped\)$'"
check "leaves no throwaway database running" "[ -z \"\$(docker ps -q --filter name=kairos-restore-check)\" ]"

echo "== failure: inside a command substitution (exactly one row)"
mkdir -p /tmp/fakebin
cat > /tmp/fakebin/psql <<'FAKE'
#!/bin/sh
# Fails only the source task count, which runs inside $(...); every other psql call is real.
case "$*" in *"count(*) from public.tasks"*) echo "fake psql: count failed" >&2; exit 2 ;; esac
exec /usr/bin/psql "$@"
FAKE
chmod +x /tmp/fakebin/psql
before=$(runs)
PATH=/tmp/fakebin:$PATH bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records exactly one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: dump" "[ '$(latest)' = 'failed|dump' ]"

echo "== failure: restored copy is missing task rows"
sql "insert into public.tasks (id, owner_id, title, raw_input, captured_at) values (gen_random_uuid(), '$KAIROS_OWNER_ID', 'backup check', 'backup check', now())" >/dev/null
before=$(runs)
KAIROS_BACKUP_TEST_EXCLUDE_DATA=public.tasks bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records exactly one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: restore check" "[ '$(latest)' = 'failed|restore check' ]"

echo "== failure: attachment files cannot be read (bucket unreachable)"
before=$(runs)
KAIROS_ATTACHMENTS_SOURCE=/tmp/no-such-bucket bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records exactly one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: attachments mirror" "[ '$(latest)' = 'failed|attachments mirror' ]"

echo "== failure: the mirror lacks a file the bucket still has"
mkdir -p /tmp/fakebin-rclone
cat > /tmp/fakebin-rclone/rclone <<'FAKE'
#!/bin/sh
# Real rclone, but the attachment mirror loses one file after its sync.
/usr/bin/rclone "$@" || exit $?
case "$*" in *"attachments/files"*) find /tmp/backups/attachments/files -name backup-test-file -delete ;; esac
FAKE
chmod +x /tmp/fakebin-rclone/rclone
before=$(runs)
PATH=/tmp/fakebin-rclone:$PATH bash "$SCRIPT"; code=$?
check "exits non-zero" "[ $code -ne 0 ]"
check "records failed: attachments check" "[ '$(latest)' = 'failed|attachments check' ]"
check "does not copy attachments offsite" "[ ! -e $KAIROS_ATTACHMENTS_REMOTE/files/$TEST_FILE ]"

echo "== a file deleted from the bucket after the dump is not a mirror fault"
sql "insert into storage.objects (bucket_id, name, owner_id) values ('attachments', '$KAIROS_OWNER_ID/backup-test-purged', '$KAIROS_OWNER_ID')" >/dev/null
before=$(runs)
bash "$SCRIPT" 2>/tmp/purged.log; code=$?
check "exits 0" "[ $code -eq 0 ] && [ '$(latest)' = 'ok|' ]"
check "logs it as deleted since the dump" "grep -q '1 files deleted from the bucket since the dump' /tmp/purged.log"
psql "$KAIROS_DB_URL" -tA >/dev/null <<SQL
set storage.allow_delete_query = 'true';
delete from storage.objects where name = '$KAIROS_OWNER_ID/backup-test-purged';
SQL

echo "== success"
# A file deleted upstream since the last mirror, and an old night of deleted files.
mkdir -p "/tmp/backups/attachments/files/$KAIROS_OWNER_ID" /tmp/backups/attachments/deleted/2026-01-01
echo gone > "/tmp/backups/attachments/files/$KAIROS_OWNER_ID/backup-test-gone"
echo old > /tmp/backups/attachments/deleted/2026-01-01/old-file
before=$(runs)
bash "$SCRIPT" & pid=$!
leaks=0
# The password is "postgres": no running command line may carry ":postgres@". The pattern is
# read from a file so this check's own grep doesn't match itself.
printf ':%s@\n' postgres > /tmp/leak-pattern
while kill -0 "$pid" 2>/dev/null; do
  if cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\0' ' ' | grep -qF -f /tmp/leak-pattern; then leaks=$((leaks + 1)); fi
  sleep 0.2
done
wait "$pid"; code=$?
check "no command line carries the database password" "[ $leaks -eq 0 ]"
day=$(TZ=Europe/Warsaw date +%Y-%m-%d)
check "exits 0" "[ $code -eq 0 ]"
check "records one ok run" "[ $(runs) -eq $((before + 1)) ] && [ '$(latest)' = 'ok|' ]"
check "writes exactly four .age files" "[ \$(find $KAIROS_BACKUP_DIR/$day -type f | wc -l) -eq 4 ] && ls $KAIROS_BACKUP_DIR/$day/{roles,platform,schema,data}.sql.age >/dev/null"
check "keeps no plain-text dump" "[ -z \"\$(find $KAIROS_BACKUP_DIR -name '*.sql')\" ]"
check "mirrors the folder offsite" "cmp -s $KAIROS_BACKUP_DIR/$day/data.sql.age $KAIROS_RCLONE_REMOTE/$day/data.sql.age"
check "decrypts to SQL with owner data" "age -d -i /tmp/key.txt $KAIROS_BACKUP_DIR/$day/data.sql.age | grep -q 'owner@kairos.local'"
check "backup holds the task rows" "age -d -i /tmp/key.txt $KAIROS_BACKUP_DIR/$day/data.sql.age | grep -q 'backup check'"
check "mirrors the attachment files" "cmp -s $KAIROS_ATTACHMENTS_SOURCE/$TEST_FILE $KAIROS_BACKUP_DIR/attachments/files/$TEST_FILE"
check "copies the attachment files offsite" "cmp -s $KAIROS_ATTACHMENTS_SOURCE/$TEST_FILE $KAIROS_ATTACHMENTS_REMOTE/files/$TEST_FILE"
check "keeps a file deleted upstream under deleted/<today>" "[ -f $KAIROS_BACKUP_DIR/attachments/deleted/$day/$KAIROS_OWNER_ID/backup-test-gone ] && [ ! -e $KAIROS_BACKUP_DIR/attachments/files/$KAIROS_OWNER_ID/backup-test-gone ]"
check "drops deleted files after 30 days" "[ ! -d $KAIROS_BACKUP_DIR/attachments/deleted/2026-01-01 ]"
check "the database mirror leaves attachments out" "[ ! -e $KAIROS_RCLONE_REMOTE/attachments ]"
echo "-- first lines of the decrypted schema dump:"
age -d -i /tmp/key.txt "$KAIROS_BACKUP_DIR/$day/schema.sql.age" | grep -m3 -E 'CREATE (TABLE|POLICY)'

echo "== same-day re-run replaces today's backup safely"
mkdir -p "$KAIROS_BACKUP_DIR/.$day.tmp" && echo partial > "$KAIROS_BACKUP_DIR/.$day.tmp/data.sql.age"
old_data=$(sha256sum "$KAIROS_BACKUP_DIR/$day/data.sql.age" | cut -d' ' -f1)
bash "$SCRIPT"; code=$?
check "exits 0" "[ $code -eq 0 ] && [ '$(latest)' = 'ok|' ]"
check "today still holds exactly four .age files" "[ \$(find $KAIROS_BACKUP_DIR/$day -type f | wc -l) -eq 4 ]"
check "today's files were replaced by the new run" "[ \"\$(sha256sum $KAIROS_BACKUP_DIR/$day/data.sql.age | cut -d' ' -f1)\" != '$old_data' ]"
check "leaves no staging folders" "[ -z \"\$(find $KAIROS_BACKUP_DIR -maxdepth 1 -name '.*' ! -name '.' )\" ]"

echo "== failure: mirror would lose its history"
for d in 2026-01-01 2026-01-02 2026-01-03 2026-01-04 2026-01-05; do
  mkdir -p "$KAIROS_RCLONE_REMOTE/$d"
  for part in roles platform schema data; do echo old > "$KAIROS_RCLONE_REMOTE/$d/$part.sql.age"; done
done
before=$(runs)
bash "$SCRIPT"; code=$?
remaining=$(find "$KAIROS_RCLONE_REMOTE"/2026-01-0? -type f 2>/dev/null | wc -l)
echo "-- old mirror files left after the capped sync: $remaining of 20"
check "exits non-zero" "[ $code -ne 0 ]"
check "records one run" "[ $(runs) -eq $((before + 1)) ]"
check "records failed: offsite copy" "[ '$(latest)' = 'failed|offsite copy' ]"
check "keeps most of the old mirror (at most 8 files deleted)" "[ $remaining -ge 12 ]"
rm -rf "$KAIROS_RCLONE_REMOTE"/2026-01-0?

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
