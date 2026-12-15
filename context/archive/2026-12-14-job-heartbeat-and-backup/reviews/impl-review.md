<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Job heartbeat and nightly backup

- **Plan**: context/changes/job-heartbeat-and-backup/plan.md
- **Scope**: All 4 phases
- **Date**: 2026-12-15
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 7 warnings, 3 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

## Success criteria evidence (2026-12-15)

- Unit tests: `npm test` 101 passed.
- `npm run typecheck`, `npx expo lint` and `npm run build:web` pass.
- `npm run db:reset` and `npm run test:db` pass: 47 tests.
- Backup suite (`sh ops/backup/test/run-tests.sh`): ALL PASSED. Covers shellcheck, bad key, no remote, unreachable database, success and retention.
- Manual checks:
  - 4.3, 4.4, 4.6 and 4.7 are backed by commit adc76e9 and production `job_runs`. The 20:14 "offsite copy" failure is the 4.7 drill.
  - 4.5 is confirmed by an `ok` run finishing at 03:01:04 Europe/Warsaw on 2026-12-15.

## Findings

### F1 — `rclone sync` can delete the whole offsite history

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: ops/backup/kairos-backup.sh:181
- **Detail**:
  - `sync` makes Drive match the local folder.
  - If the Pi's SD card is replaced or `KAIROS_BACKUP_DIR` points to an empty path, the next successful run uploads one folder and deletes every older backup on Drive.
  - The deleted copies sit in Drive's trash for only about 30 days, and nothing reports the deletion.
- **Fix A ⭐ Recommended**: keep `sync` and add `--max-delete 8` (one pruned night is 4 files, so this allows two nights of pruning); exceeding it fails the run as "offsite copy".
  - Strength: one flag, same retention on both sides, and a mass delete becomes a visible failed run.
  - Tradeoff: after a planned big cleanup the owner must run once by hand without the cap.
  - Confidence: HIGH — standard rclone flag.
  - Blind spot: rclone's exit code with `--max-delete` is not yet verified in the test container.
- **Fix B**: switch to `rclone copy` and prune Drive separately with the same 14 + 6 rule.
  - Strength: an empty local folder can never delete remote data.
  - Tradeoff: two retention code paths; the remote prune must list Drive folders.
  - Confidence: MEDIUM.
  - Blind spot: rclone listing/purge behaviour on Drive in the test harness.
- **Decision**: FIXED via Fix A.
  - `rclone sync … --max-delete "${KAIROS_RCLONE_MAX_DELETE:-8}"`, with the setting documented in `backup.env.example`.
  - New scenario "mirror would lose its history": 20 old files on the mirror. rclone deleted 8, stopped, and the run recorded `failed|offsite copy`, leaving 12 of 20.
  - The Pi copy of the script must be updated for this to take effect.

### F2 — Database password visible in the Pi's process list

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: ops/backup/kairos-backup.sh:62,114-120
- **Detail**:
  - `--remote="$KAIROS_DB_URL"` (four dumps) and `psql "$KAIROS_DB_URL"` put the full connection string, password included, on the command line.
  - Any local user can read it via `ps` or `/proc/*/cmdline` during the run. That undoes the 640 env file.
  - Risk is limited on a single-owner Pi.
- **Fix**: pass the password in `PGPASSWORD` (environment, not arguments) and strip it from the URL. If `supabase db dump --remote` won't take that, call `pg_dump` directly with the same flags.
  - Strength: removes the leak; the environment is only readable by the same user and root.
  - Tradeoff: `supabase db dump` may need replacing with `pg_dump` plus its Supabase-specific flags.
  - Confidence: MEDIUM — whether the CLI honours `PGPASSWORD` is unverified.
  - Blind spot: Supabase CLI 3.6 connection handling.
- **Decision**: FIXED.
  - At start-up the script removes the password from `KAIROS_DB_URL` and exports it as `PGPASSWORD`, decoding percent-escapes and handling backslashes.
  - Verified that Supabase CLI 3.6 `db dump --remote` and psql both use `PGPASSWORD`; the CLI fails without it.
  - New scenario check: while a full run is in progress, no process command line contains the password.
  - The Pi env file needs no change.

### F3 — Restore check ignores the task table

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: ops/backup/kairos-backup.sh:152-159
- **Detail**:
  - The check only needs at least one row in `auth.users` and `public.owner_settings`.
  - A dump with empty or truncated `public.tasks` (the main data since instant-quick-capture) still counts as ok.
  - The four dumps are also separate snapshots, so a write between them can drift. That is acceptable for one user, but undocumented.
- **Fix**: count `public.tasks` on the source at dump time, require the same count after restore, log both, and add a scenario test for "restored data is missing" (none exists today).
- **Decision**: FIXED.
  - `public.tasks` is counted on the source just before the data dump, and the restore check requires restored tasks ≥ that count. Soft deletes mean rows never decrease, so a capture during the dump can't cause a false failure. Counts are logged.
  - New scenario "restored copy is missing task rows" leaves tasks out via the tests-only `KAIROS_BACKUP_TEST_EXCLUDE_DATA` and gets exactly one `failed|restore check` row. The success scenario now checks that the task row is in the backup.
  - The README documents the separate-dump caveat.
  - Backup suite: 27 checks pass.

### F4 — A hung or killed run records nothing

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: ops/backup/kairos-backup.sh:75-84; ops/backup/systemd/kairos-backup.service:15
- **Detail**:
  - Only ERR is trapped, and no step has its own timeout.
  - A hung pg_dump, rclone or image pull runs until systemd's 1 h timeout sends SIGTERM. No failed row is written.
  - The owner learns of it only from the overdue banner up to 26 h later, with no reason given.
- **Fix**: wrap long steps in `timeout` (e.g. 20 min), which goes through the ERR path with the step name, and trap TERM/INT to record `failed "<step> (stopped)"` before exiting.
- **Decision**: FIXED.
  - Every network or container step (the 4 dumps, the source count, starting the throwaway database, the restore load and the rclone mirror) runs under `limited` = `timeout ${KAIROS_STEP_TIMEOUT:-20m}`. A timeout records `failed|<step> (timed out)`.
  - A TERM/INT trap records `failed|<step> (stopped)`, cleans up and exits 143.
  - New scenarios: a hanging CLI gives `failed|dump (timed out)`; SIGTERM during a run gives one `failed|restore check (stopped)` row and no throwaway container left behind.
  - The setting is documented in `backup.env.example`. Backup suite: 34 checks pass.

### F5 — Today shows nothing when the job check itself fails

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/components/job-warning.tsx:18; src/hooks/use-job-health.ts:44-46
- **Detail**:
  - Any read error (missing migration, grant/RLS regression, expired session) gives `status: 'error'`, and Today renders nothing. Only Account says "Couldn't check".
  - A permanent server-side failure therefore looks exactly like "all OK", the silent failure this feature exists to prevent.
- **Fix**: on Today, show a quiet "Couldn't check scheduled jobs" line for server errors (HTTP status ≥ 400 or a PostgREST error code). Keep hiding offline/timeout errors, since being offline isn't a job problem.
  - Strength: a broken check can no longer pass for a healthy one.
  - Tradeoff: one more banner state to design; risk of noise if the server flaps.
  - Confidence: HIGH — postgrest-js reports network errors as status 0, already used in task-sync-api.
  - Blind spot: None significant.
- **Decision**: FIXED.
  - New pure `jobCheckProblem(httpStatus)` in `job-health.ts`, unit-tested: status 0 or none is `offline`, any server answer is `server`. The hook's error state carries `problem`.
  - Today's `JobWarning` shows "Couldn't check scheduled jobs" (with the link to Account) for `server`, and stays silent for `offline`.
  - Verified in the browser:
    - 404 on `job_runs`: the line shows.
    - Fetch rejected (postgrest-js retried 4 times): nothing shown.
    - Back to normal: the line is gone.

### F6 — Backup service has no hardening; a killed run leaves plain-text dumps in /tmp

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: ops/backup/systemd/kairos-backup.service:9-16
- **Detail**:
  - The work directory is `mktemp -d` under `/tmp` and is removed only by the EXIT trap.
  - SIGKILL or a power loss leaves the plain-text `*.sql` dumps (all task and auth data) on the Pi.
- **Fix**:
  - Add `PrivateTmp=true` (cleaned when the unit stops), `NoNewPrivileges=true`, `ProtectSystem=strict`, `ReadWritePaths=/var/backups/kairos` and `ProtectHome=read-only` (plus the user's home if rclone needs its config).
  - Note in the README that the `docker` group is root-equivalent anyway.
  - Verify with `systemd-analyze verify` and one manual run on the Pi.
- **Decision**: FIXED (unit not yet verified on the Pi).
  - Added `PrivateTmp`, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths=/var/backups/kairos /home/kairos-backup /run/docker.sock`, `ProtectKernelTunables` and `ProtectControlGroups`.
  - The home stays writable for the npx cache, rclone's token refresh and the Docker client config. The README has a Hardening section, including the docker-group caveat.
  - On the Pi:
    - `sudo git -C /opt/kairos pull`
    - `sudo cp /opt/kairos/ops/backup/systemd/kairos-backup.{service,timer} /etc/systemd/system/`
    - `sudo systemd-analyze verify /etc/systemd/system/kairos-backup.service`
    - `sudo systemctl daemon-reload`
    - `sudo systemctl start kairos-backup.service`, then expect an ok run in Account.

### F7 — Some failures record two failed rows

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: ops/backup/kairos-backup.sh:10 (`set -E`), 27, 35-40, 152
- **Detail**:
  - With `set -E`, bash also runs the ERR trap inside command substitutions and pipeline subshells, so `on_error` records once in the subshell and again in the parent. Reproduced in bookworm bash.
  - Affected: a failing `counts=$(docker exec … psql …)` in the restore check, and the `prune` pipelines.
  - This breaks the "exactly one row per run" contract. Health stays correct.
- **Fix**: start `on_error` with `[ "$BASH_SUBSHELL" -eq 0 ] || exit 1`, and add a scenario test asserting exactly one row on a restore-check failure (shared with F3's test).
- **Decision**: FIXED.
  - `on_error` exits with the same code when `BASH_SUBSHELL` > 0, so only the main shell records.
  - New scenario: a fake `psql` fails the source count inside `$(…)`. It failed with two rows before the fix and passes after with exactly one `failed|dump` row.
  - Backup suite: 37 checks pass.

### F8 — A same-day re-run deletes today's good backup before replacing it

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: ops/backup/kairos-backup.sh:170-171
- **Detail**:
  - The script runs `rm -rf "$KAIROS_BACKUP_DIR/$TODAY"`, then `mv` across filesystems (`/tmp` → `/var/backups`), which is really a copy.
  - If that copy fails (disk full), today's good folder is gone and a partial one is left.
- **Fix**: move into `$KAIROS_BACKUP_DIR/.$TODAY.tmp` first, then swap with a same-filesystem rename.
- **Decision**: FIXED.
  - The new folder is copied to `.<date>.tmp` on the backup disk. Then the old one is renamed to `.<date>.old`, the new one renamed into place, and `.old` removed.
  - An interrupted swap is repaired on the next run. Staging is removed on failure (cleanup), and hidden folders are ignored by retention and the mirror.
  - New scenario: a same-day re-run with a stale `.tmp` left behind. Today's folder is replaced with four new files and no staging folders remain.
  - Backup suite: 41 checks pass.

### F9 — Job-health hook: shared row limit, no refresh while open, missing unmount guard

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/hooks/use-job-health.ts:24-73 (limit at :37)
- **Detail**:
  - The plan said "last 20 per job", but the limit is 20 × jobs in total. A future frequent job (S-05/S-10) could crowd out the backup's rows and show a false "never ran".
  - The data reloads only when the app comes to the foreground, so an app left open past 26 h never turns overdue.
  - `setState` runs after unmount on the success and error paths; `session.ts` guards every path.
- **Fix**:
  - Query each registered job separately (newest 20 each).
  - Re-run the health rule every 15 min while mounted.
  - Guard every `setState` with `active`.
- **Decision**: FIXED.
  - `useJobHealth` runs one query per registered job (newest 20 each), shares one 10 s timeout, and reports `server` if any read got a server error.
  - It reloads on foreground and every 15 min while mounted, and sets state only while mounted.
  - Verified in the browser: the request is `job_name=eq.nightly-backup&…&limit=20`, Today reads correctly, and the server/offline cases are unchanged.

### F10 — Plan, docs and DB tests lag behind what was built

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**:
  - plan.md:171,194 and Progress 3.2
  - ops/backup/backup.env.example:1
  - ops/backup/setup.md:25
  - supabase/tests/job_runs.test.sql
- **Detail**:
  - The plan says three `.age` files, but four are written (`platform.sql`, documented in README/setup).
  - The env example says mode 600 owned by the backup user; setup.md uses 640 `root:kairos-backup`.
  - setup.md offers nvm, whose `npx` isn't on systemd's PATH.
  - pgTAP never tries update/delete as the other user or anon, though the plan asked for all three roles.
- **Fix**:
  - Add a plan addendum for the four-file dump.
  - Align the env example with setup.md (640 root:kairos-backup).
  - Drop or caveat the nvm option.
  - Add the four missing pgTAP update/delete checks.
- **Decision**: FIXED.
  - plan.md has an addendum: four dump files, plus the changes from this review.
  - `backup.env.example` now says root:kairos-backup 640, as in setup.md.
  - setup.md recommends system-wide NodeSource and explains why not nvm.
  - `job_runs.test.sql` adds update and delete checks for the other user and anon: plan(15); `test:db` 51 tests pass.

## Triage summary (2026-12-15)

- Fixed: F1 (Fix A), F2, F3, F4, F5, F6, F7, F8, F9, F10 (10)
- Skipped: none
- Final checks:
  - `npm test` 103 tests, `npm run test:db` 51 tests and the backup suite 41 checks all pass.
  - `npm run typecheck`, `npx expo lint` and `npm run build:web` pass.
- Still to do on the Pi:
  - Pull the repo, copy the updated systemd units, and run `systemd-analyze verify` and `daemon-reload`.
  - Do one manual run and confirm Account shows it ok. This covers F1, F2, F3, F4, F6, F7 and F8.

