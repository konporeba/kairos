# Job Heartbeat and Nightly Backup Implementation Plan

## Overview

Roadmap foundation F-03. Every scheduled job records each run (success or failure) in an owner-only `job_runs` table, and Kairos warns on Today and lists job status in Account when a job's last run failed or no successful run happened in time. The first job is a nightly backup on the owner's Raspberry Pi: dump the hosted database, prove the dump restores, encrypt it, keep 14 nightly + 6 monthly copies, mirror them to the owner's Google Drive, and record the run.

This closes the two pre-mortem failures in `context/foundation/infrastructure.md` ("scheduled jobs silently stop", "no tested backup") before real tasks are imported (S-03) and before the morning plan (S-05) and reminders (S-10) add more jobs.

## Current State Analysis

- No scheduled jobs, heartbeat or backups exist. The Pi has no Kairos code; `infrastructure.md` names it as the host for long agent work and for "nightly `pg_dump` … plus a monthly restore test".
- Database: one table, `public.owner_settings` (`supabase/migrations/20261213120000_owner_settings.sql`), with the owner-only convention (RLS on, policies `to authenticated using (owner_id = (select auth.uid()))`). `supabase/tests/rls_guard.test.sql` fails if any `public` table lacks RLS or any view is not `security_invoker`.
- Local stack on ports 553xx (DB `55322`), Postgres 17 (`supabase/config.jsonc`). Hosted project `kairos` in Frankfurt; plan tier is Free and stays Free (owner decision), which means no downloadable Supabase backups and a pause after about a week of inactivity.
- App: Today (`src/app/index.tsx`) has a placeholder card; Account (`src/app/account.tsx`) holds sign-out and lock actions. Pure, unit-tested rules live in `src/lib/` (pattern: `src/lib/lock-policy.ts` + `src/lib/__tests__/lock-policy.test.ts`). Banner pattern: `src/components/update-banner.tsx`. Supabase client: `src/lib/supabase.ts` / `supabase.web.ts`; session via `useOwnerSession()` in `src/lib/session.ts`.
- CI runs lint, typecheck, jest and the web build; `test:db` runs locally only.

## Desired End State

- `public.job_runs` holds one row per finished run of any scheduled job, readable only by the owner; only the job runner (direct database connection) writes it.
- The app knows which jobs should exist (a registry in code: `nightly-backup`, every 24 h, 2 h grace). A tested rule decides each job's health: **failed** (latest run failed), **overdue** (no successful run for more than interval + grace, including "never ran"), or **ok**.
- Today shows a banner naming any failed or overdue job; Account lists every registered job with its last successful run and current state.
- On the Pi, a systemd timer runs the backup at 03:00 Europe/Warsaw (catching up after downtime). A run counts as successful only when the dump restored into a throwaway Supabase Postgres and key tables have rows, the files were encrypted and retention applied, and the encrypted set was mirrored to Google Drive. Any failure records a failed run with a short reason.
- A documented full restore drill has been run once against a scratch target.

Verify: `npm run test:db`, `npm test`, `npx expo lint`, `npm run typecheck` green; the backup script passes against the local stack on the Mac (success and forced-failure runs); after the Pi's first real run, Account on the iPhone shows the backup as ok; stopping the timer for over 26 h (or simulating it) shows the Today banner.

### Key Discoveries:

- Owner-only RLS convention and guard: `supabase/migrations/20261213120000_owner_settings.sql:1-28`, `supabase/tests/rls_guard.test.sql`.
- pgTAP fixture/role-switching pattern to copy: `supabase/tests/owner_access.test.sql`.
- Pure policy + jest test pattern: `src/lib/lock-policy.ts`, `src/lib/__tests__/lock-policy.test.ts`.
- Banner styling and placement: `src/components/update-banner.tsx` (bottom overlay); the job banner sits inline on Today instead, so the two never overlap.
- Secrets rule (AGENTS.md): nothing secret uses `EXPO_PUBLIC_`; Pi credentials live in a `.env` on the Pi outside the repo (`infrastructure.md` Operational Story).

## What We're NOT Doing

- No Supabase Pro upgrade (owner chose Free); no Supabase-side scheduled jobs (pg_cron) yet — S-05/S-10 add the first ones and must use this run log.
- No push, email or other notifications for late jobs (no notification channel exists before S-10); the warning is in-app only.
- No backup of Storage objects (attachments arrive with S-15; that slice extends the backup).
- No point-in-time recovery, no automated restore into the hosted project, no monitoring platform or dashboards.
- No app-side writes to `job_runs`, and no access for the owner's AI tools (S-18).
- No running-state tracking: a run is recorded when it finishes; a crash that records nothing is caught by the overdue rule.

## Implementation Approach

One small contract — "every scheduled job inserts a row in `job_runs` when it finishes, and is listed in the app's job registry" — then the first job that honours it. The health rule is pure TypeScript so its boundaries are unit-tested; the database only stores facts. The backup script is a single shell entry point under `ops/backup/` that runs the same way on the Mac (against the local stack, for testing) and on the Pi (against the hosted project), configured only through environment variables.

## Critical Implementation Details

- **Dump and restore check.** Use Supabase's documented logical backup (`supabase db dump` three times: `--role-only`, schema, and `--data-only --use-copy`). Restore into a throwaway container of the `supabase/postgres` image matching the hosted major version (17), not plain Postgres: the dump references Supabase roles (`authenticated`, `anon`, `service_role`) and schemas (`auth`, `storage`) that only that image provides. Load data with `session_replication_role = replica`, as the Supabase restore guide does. Confirm the image has an arm64 build for the Pi before Phase 4; verify current CLI flags against the Supabase docs rather than memory.
- **Order of a run.** Dump → restore check → encrypt → retention → Drive mirror → record run. Record a failed run (with the failing step as the reason) from a shell `trap`, so any step's failure is logged; never record success before the Drive mirror finishes. Plain-text dumps are deleted once encrypted; only `.age` files are kept, locally and on Drive.
- **Connection from the Pi.** Use the hosted project's session pooler connection string (IPv4), since a home network may not route IPv6 to the direct host. The same connection inserts the `job_runs` row; the owner's user id comes from a Pi env var (`KAIROS_OWNER_ID`).
- **"Never ran" is overdue by design.** After Phase 2 merges, production shows the backup as overdue until the Pi's first run. That is the intended honesty, not a bug.

## Phase 1: Run log and lateness rules

### Overview

The `job_runs` table with owner-only read access, DB tests, the job registry, and the pure health rule with unit tests.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<timestamp>_job_runs.sql`

**Intent**: Store one row per finished job run, readable only by its owner; writes come only from the job runner's direct connection (which bypasses RLS), never from the app.

**Contract**: `public.job_runs(id bigint identity pk, owner_id uuid not null references auth.users on delete cascade, job_name text not null, status text not null check (status in ('ok','failed')), detail text, started_at timestamptz not null, finished_at timestamptz not null default now())`; index on `(owner_id, job_name, finished_at desc)`; RLS on; one `select` policy `to authenticated using (owner_id = (select auth.uid()))`; no insert/update/delete policies.

#### 2. DB tests

**File**: `supabase/tests/job_runs.test.sql`

**Intent**: Prove owner-only access in the style of `owner_access.test.sql`.

**Contract**: owner sees exactly their runs; another user and anon see none; owner, another user and anon cannot insert, update or delete (`42501` or zero rows affected). `rls_guard.test.sql` keeps passing unchanged.

#### 3. Job registry and health rule

**File**: `src/lib/job-health.ts` (+ `src/lib/__tests__/job-health.test.ts`)

**Intent**: Declare the jobs that should exist and decide each one's health from its recent runs.

**Contract**: `JOBS: { name: string; label: string; intervalMs: number; graceMs: number }[]` with `nightly-backup` = "Nightly backup", 24 h, 2 h. `jobHealth(job, runs, now): { state: 'ok' | 'failed' | 'overdue'; lastOkAt: Date | null; detail?: string }`. Rules: latest run (by `finished_at`) failed → `failed` (with its detail); else no `ok` run, or `now - lastOkAt` strictly greater than `intervalMs + graceMs` → `overdue`; else `ok`. Failed wins over overdue.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- DB tests pass, including the RLS guard: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- In local Studio, `job_runs` shows RLS enabled with one select policy

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human before proceeding to the next phase.

---

## Phase 2: In-app warning

### Overview

Read recent runs, show a Today banner for failed or overdue jobs, and list all jobs in Account.

### Changes Required:

#### 1. Data hook

**File**: `src/hooks/use-job-health.ts`

**Intent**: Fetch recent runs per registered job for the signed-in owner and return each job's health, refreshing when the app returns to the foreground.

**Contract**: `useJobHealth(): { status: 'loading' | 'error' | 'ready'; jobs: { job; health }[] }`. Query `job_runs` filtered to registered job names, newest first, bounded (e.g. last 20 per job is plenty). A fetch error (offline) yields `error`, never `failed`/`overdue`.

#### 2. Today banner

**File**: `src/components/job-warning.tsx`, used in `src/app/index.tsx`

**Intent**: Under the Today header, name each failed or overdue job in one line ("Nightly backup failed: restore check" / "Nightly backup hasn't run since 12 Dec") with a link to Account. Render nothing when all jobs are ok, while loading, or on fetch error.

**Contract**: inline element (not an overlay), `accessibilityRole="alert"`, themed like the existing cards.

#### 3. Account job list

**File**: `src/app/account.tsx`

**Intent**: A "Scheduled jobs" section listing every registered job with its state and last successful run (or "never"); on fetch error, "Couldn't check jobs — pull to retry / reopen" style message.

**Contract**: one row per entry in `JOBS`; dates in the owner's locale.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Local web (`npm run web`): with no runs, Today shows the overdue banner and Account shows "never"
- Insert an `ok` run via Studio → banner disappears, Account shows the time; insert a newer `failed` run → banner shows the failure reason
- Offline (devtools) → no banner, Account shows the couldn't-check message
- Layout checked on a phone-width viewport

**Implementation Note**: Pause for manual confirmation before Phase 3.

---

## Phase 3: Backup job

### Overview

One script that performs and records a verified, encrypted, retained, mirrored backup, tested on the Mac against the local stack.

### Changes Required:

#### 1. Backup script

**File**: `ops/backup/kairos-backup.sh`

**Intent**: Run the full sequence from "Critical Implementation Details" and record exactly one `job_runs` row per run.

**Contract**: configured only by env vars — `KAIROS_DB_URL` (dump + run log), `KAIROS_OWNER_ID`, `KAIROS_BACKUP_DIR`, `KAIROS_AGE_RECIPIENT` (public key), `KAIROS_RCLONE_REMOTE` (e.g. `gdrive:kairos-backups`; empty disables the mirror for local tests only, which records the run as failed with "no offsite copy" unless `KAIROS_BACKUP_ALLOW_NO_MIRROR=1`), `KAIROS_PG_IMAGE`. Output: `<dir>/<YYYY-MM-DD>/{roles,schema,data}.sql.age`. Restore check: restore into a fresh container, then assert `auth.users` and `public.owner_settings` each have ≥ 1 row. Retention: keep the 14 newest daily folders plus the earliest folder of each of the 6 newest months; delete the rest. Mirror: `rclone sync` of the encrypted directory. Exit non-zero on failure after recording it. No secret is echoed to logs.

#### 2. Env template and docs

**File**: `ops/backup/backup.env.example`, `ops/backup/README.md`

**Intent**: Document every variable, where each secret lives (Pi `.env` only, never git), and how to run the script locally against the stack on port 55322.

**Contract**: example values only; local example uses the seeded owner's id lookup command rather than a hard-coded id.

#### 3. Restore procedure

**File**: `ops/backup/RESTORE.md`

**Intent**: Step-by-step: fetch a dated folder (Pi or Drive), decrypt with the private key from the password manager, restore into a new Supabase project or local stack using the documented roles → schema → data order, then check row counts and sign in.

**Contract**: one procedure, tested in Phase 4.

### Success Criteria:

#### Automated Verification:

- Shell lint passes: `shellcheck ops/backup/kairos-backup.sh`
- Successful local run (stack up, `KAIROS_BACKUP_ALLOW_NO_MIRROR=1` or a local rclone remote): exits 0, writes three `.age` files, inserts one `ok` row
- Forced failure (wrong DB URL, or empty database after `db:reset` with the seed's owner removed): exits non-zero and inserts one `failed` row naming the step (for an unreachable DB the row cannot be written — the overdue rule covers it; document this)
- Retention check: with 40 fake dated folders spanning 8 months, a run leaves exactly the 14 newest + 6 monthly folders
- Existing checks still pass: `npm test`, `npm run test:db`, `npx expo lint`, `npm run typecheck`

#### Manual Verification:

- An `.age` file decrypts with the private key and the content is readable SQL
- After a local `ok` run, local web Today shows no banner and Account shows the run

**Implementation Note**: Pause for manual confirmation before Phase 4.

---

## Phase 4: Pi install and live check

### Overview

Install the job on the Pi against the hosted project, prove it end to end, run the restore drill once, and record the contract for future jobs.

### Changes Required:

#### 1. systemd units

**File**: `ops/backup/systemd/kairos-backup.service`, `ops/backup/systemd/kairos-backup.timer`

**Intent**: Run the script nightly at 03:00 Europe/Warsaw as an unprivileged user, catching up after downtime.

**Contract**: oneshot service reading `EnvironmentFile=` the Pi `.env`; timer `OnCalendar=*-*-* 03:00 Europe/Warsaw`, `Persistent=true`. Logs via `journalctl -u kairos-backup`.

#### 2. Pi setup guide

**File**: `ops/backup/README.md` (Pi section) and `context/changes/job-heartbeat-and-backup/setup.md`

**Intent**: Operator steps the human runs once: install Docker, Node, `age`, `rclone`; generate the age key pair (private key into the password manager, public key into `.env`); `rclone config` for Google Drive; write the Pi `.env` (session pooler URL with the database password, owner id); install and enable the timer; trigger one run with `systemctl start`.

**Contract**: no secrets in the repo or in this file.

#### 3. Contract for future jobs

**File**: `AGENTS.md`

**Intent**: One rule: every scheduled job inserts a `job_runs` row when it finishes (ok or failed) and is added to `JOBS` in `src/lib/job-health.ts`.

**Contract**: one line under Hard rules or Commands; stay within the file's brevity.

### Success Criteria:

#### Automated Verification:

- `shellcheck` passes on the script; `systemd-analyze verify` passes on the units (on the Pi)
- All repo checks pass: `npm test`, `npm run test:db`, `npx expo lint`, `npm run typecheck`, `npm run build:web`

#### Manual Verification:

- First manual run on the Pi exits 0; the dated folder exists on the Pi and in Google Drive with only `.age` files
- On the iPhone (production), Account shows "Nightly backup" ok with tonight's time; the Today banner is gone
- The next night's timed run appears in `journalctl` and in Account without intervention
- Restore drill: following `RESTORE.md`, restore the latest backup into the local stack on the Mac and sign in as the owner with the hosted owner's data visible
- Failure path: temporarily break the rclone remote name, run once → Today shows "Nightly backup failed: offsite copy"; restore the setting and re-run → banner clears

**Implementation Note**: This phase needs the human at the Pi and the iPhone; pause for confirmation of each manual item.

---

## Testing Strategy

### Unit Tests:

- `jobHealth`: no runs → overdue; latest ok within interval + grace → ok; exactly interval + grace → ok, 1 ms more → overdue; latest failed after an earlier ok → failed with detail; failed then newer ok → ok; failed and overdue together → failed; runs out of order in input → newest by `finished_at` decides.

### Integration Tests:

- pgTAP `job_runs.test.sql`: owner reads own rows only; other user and anon read nothing; nobody writes through the API roles.
- Backup script against the local stack: success, forced failure, retention pruning.

### Manual Testing Steps:

1. Local web: drive the banner through overdue → ok → failed with rows inserted in Studio.
2. Pi: first run, Drive copy, iPhone Account shows ok.
3. Break the mirror, confirm the failure banner; fix, confirm it clears.
4. Full restore drill from `RESTORE.md` into the local stack.

## Performance Considerations

The run log grows by one row a night per job; the hook reads a bounded number of rows. The backup runs at night on the Pi; the restore check adds a few minutes and needs about 1 GB free for the image.

## Migration Notes

Additive migration only; push with `npx supabase db push` after merge (hosted). Before the Pi's first run, production shows the backup as overdue (intended). Free-plan risks stay open by the owner's choice: the project may still pause after a week of no API activity (database-only activity may not count — the overdue warning would then show the next morning the owner opens the app, and the dashboard restores it), and the 500 MB database / 1 GB storage quotas apply.

## References

- Roadmap item: `context/foundation/roadmap.md` (F-03)
- Risks this closes: `context/foundation/infrastructure.md` (Pre-mortem, Risk Register rows "No tested backup", "Scheduled jobs … silently stop")
- RLS pattern: `supabase/migrations/20261213120000_owner_settings.sql`, `supabase/tests/owner_access.test.sql`
- Pure-rule pattern: `src/lib/lock-policy.ts`
- Supabase backup/restore guide (verify current flags): https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore

## Addendum (2026-12-15)

What was built differs from the phases above in these ways. This section is the source of truth where they disagree.

- **Four dump files, not three.** The script also dumps `platform.sql`, the structure of the `auth` and `storage` schemas that Supabase's own services migrate. The restore check needs their exact structure to load `data.sql`. Each backup folder therefore holds `{roles,platform,schema,data}.sql.age`; read "three" in Phase 3 and Progress 3.2 as four. `supabase_functions.hooks` (the webhook call log) is left out of the data dump.
- **Changes from the implementation review** (`reviews/impl-review.md`):
  - The mirror caps deletions (`--max-delete`).
  - The database password is moved out of command lines into `PGPASSWORD`.
  - The restore check also requires every `public.tasks` row present before the dump.
  - Each step has a time limit, and a stopped run still records `<step> (stopped)`.
  - Exactly one row is recorded per run, even when a command substitution fails.
  - A same-day re-run swaps folders atomically.
  - The systemd unit is hardened, with a private `/tmp`.
  - On Today, a server error on the job check shows "Couldn't check scheduled jobs".
  - The hook queries per job and refreshes every 15 min.
  - pgTAP covers update/delete for all three roles.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Run log and lateness rules

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — ad0c706
- [x] 1.2 DB tests pass, including the RLS guard: `npm run test:db` — ad0c706
- [x] 1.3 Unit tests pass: `npm test` — ad0c706
- [x] 1.4 Type checking passes: `npm run typecheck` — ad0c706
- [x] 1.5 Linting passes: `npx expo lint` — ad0c706

#### Manual

- [x] 1.6 In local Studio, `job_runs` shows RLS enabled with one select policy — ad0c706

### Phase 2: In-app warning

#### Automated

- [x] 2.1 Unit tests pass: `npm test` — 9003ba8
- [x] 2.2 Type checking passes: `npm run typecheck` — 9003ba8
- [x] 2.3 Linting passes: `npx expo lint` — 9003ba8
- [x] 2.4 Web build succeeds: `npm run build:web` — 9003ba8

#### Manual

- [x] 2.5 With no runs, Today shows the overdue banner and Account shows "never" — 9003ba8
- [x] 2.6 ok run clears the banner; newer failed run shows the failure reason — 9003ba8
- [x] 2.7 Offline: no banner, Account shows the couldn't-check message — 9003ba8
- [x] 2.8 Layout checked on a phone-width viewport — 9003ba8

### Phase 3: Backup job

#### Automated

- [x] 3.1 Shell lint passes: `shellcheck ops/backup/kairos-backup.sh` — 795dba2
- [x] 3.2 Successful local run writes three `.age` files and one `ok` row — 795dba2
- [x] 3.3 Forced failure exits non-zero and records a `failed` row naming the step — 795dba2
- [x] 3.4 Retention leaves exactly 14 daily + 6 monthly folders — 795dba2
- [x] 3.5 Existing checks still pass — 795dba2

#### Manual

- [x] 3.6 An `.age` file decrypts to readable SQL — 795dba2
- [x] 3.7 After a local `ok` run, Today shows no banner and Account shows the run — 795dba2

### Phase 4: Pi install and live check

#### Automated

- [x] 4.1 `shellcheck` and `systemd-analyze verify` pass — 3ccc6cd
- [x] 4.2 All repo checks pass — 3ccc6cd

#### Manual

- [x] 4.3 First Pi run succeeds; dated `.age` folder on the Pi and in Google Drive
- [x] 4.4 iPhone Account shows the backup ok; Today banner gone
- [x] 4.5 Next night's timed run appears without intervention
- [x] 4.6 Restore drill into the local stack succeeds and the owner can sign in
- [x] 4.7 Broken mirror shows the failure banner; fixing it clears the banner
