# Job Heartbeat and Nightly Backup — Plan Brief

> Full plan: `context/changes/job-heartbeat-and-backup/plan.md`

## What & Why

Roadmap foundation F-03. Before real tasks are imported (S-03) and before the morning plan (S-05) and reminders (S-10) start running on schedules, Kairos needs two guarantees: no scheduled job can fail silently, and there is a backup that has been proven to restore. These are the two failures the infrastructure pre-mortem traced the whole "trust lost, back to the old app" story to.

## Starting Point

No jobs, heartbeat or backups exist. The database has one owner-only table (`owner_settings`) with an RLS guard test; the app has Today and Account screens and a pattern of small, unit-tested rule modules. The hosted Supabase project is on the Free plan, which has no downloadable backups.

## Desired End State

Every scheduled job writes a run record (ok or failed). Kairos shows a banner on Today when a job failed or hasn't succeeded in time, and Account lists each job's last successful run. Every night at 03:00 the Pi dumps the database, proves the dump restores, encrypts it, keeps 14 nightly + 6 monthly copies, mirrors them to Google Drive, and records the result. A full restore has been rehearsed once.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Backup host | Raspberry Pi, systemd timer | Data stays on the owner's hardware, free, on time — as infrastructure.md planned. |
| Warning rule | Failed (latest run) or overdue (> interval + grace, incl. never ran) | A broken job shows the next morning, not a day later. |
| Restore proof | Automatic restore into a throwaway Supabase Postgres every run | "Backup OK" means it actually restored. |
| Retention | 14 nightly + 6 monthly | Two weeks to spot a bad change, plus a longer safety net. |
| Second copy | `age`-encrypted mirror to the owner's Google Drive | A dead SD card or stolen Pi doesn't take the backups with it. |
| Supabase plan | Stay on Free | Owner's choice; pause and quota risks recorded, and the overdue warning surfaces a pause. |
| Warning UI | Today banner + Account job list | Seen the morning it matters; details one tap away. |
| Where health is decided | Pure TS rule + job registry in the app; DB stores facts only | Boundaries are unit-tested, matching `lock-policy.ts`. |
| Who writes runs | Only the job's direct DB connection; app read-only | Keeps the owner-only RLS convention and no app write path. |

## Scope

**In scope:** `job_runs` table + RLS + pgTAP tests; job registry and health rule with tests; Today banner and Account list; backup script (dump, restore check, encrypt, retention, Drive mirror, run record); systemd units; Pi setup and restore docs; AGENTS.md rule for future jobs.

**Out of scope:** Supabase Pro and pg_cron jobs; push/email alerts; Storage (attachments) backup; point-in-time recovery; app or AI-tool writes to the run log; monitoring platforms.

## Architecture / Approach

Jobs (Pi now, Supabase cron later) insert a `job_runs` row when they finish. The app reads recent runs, applies the registry's interval + grace through `jobHealth()`, and shows the result. The backup is one env-configured shell script that runs identically on the Mac (local stack, for tests) and the Pi (hosted project): dump → restore check → encrypt → retention → Drive mirror → record run, with a trap recording any failure.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Run log and lateness rules | `job_runs` + RLS + tests; registry + `jobHealth` + tests | Boundary of "overdue" off by one |
| 2. In-app warning | Today banner, Account job list | Offline read misreported as a failure |
| 3. Backup job | Script tested on the Mac: success, failure, retention | Restore check needs Supabase's own Postgres image |
| 4. Pi install and live check | Timer on the Pi, Drive mirror, restore drill, AGENTS.md rule | arm64 image availability; IPv4 pooler connection from home |

**Prerequisites:** F-02 done (it is); Docker locally; the Pi with Docker, Node, `age`, `rclone`; Google Drive access; database password in the password manager.
**Estimated effort:** ~2–3 sessions across 4 phases; Phase 4 needs the human at the Pi and iPhone.

## Open Risks & Assumptions

- Production shows the backup as overdue from Phase 2's merge until the Pi's first run — intended.
- On Free, the project may still pause after a week if database-only activity doesn't count; the overdue banner would reveal it.
- If the Pi is down at 03:00 the timer catches up on boot; a Pi offline for over 26 h shows as overdue.
- Losing the `age` private key makes every backup unreadable; it must live in the password manager.

## Success Criteria (Summary)

- A failed or missed nightly backup is visible on Today the next morning.
- Every "ok" backup has been restored successfully before being recorded, and exists both on the Pi and in Google Drive, encrypted.
- The owner has restored a real backup once by following the written procedure.
