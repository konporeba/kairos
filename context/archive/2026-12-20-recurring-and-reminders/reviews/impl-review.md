<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Recurring tasks and reminders (S-10)

- **Plan**: context/changes/recurring-and-reminders/plan.md
- **Scope**: All phases (1–5 of 5)
- **Date**: 2026-12-20
- **Verdict**: NEEDS ATTENTION (all findings fixed or accepted; see Decisions)
- **Findings**: 0 critical, 7 warnings, 3 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

Automated checks before the fixes: `npm test` 416 passed, typecheck 0 errors, lint clean, `test:db` 354 PASS, `test:functions` 54 passed, `build:web` OK. After the fixes: 419, 0, clean, 363 PASS, 56 passed, OK.

## Findings

### F1 — Removing a device is undone on the next open

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Plan Adherence
- **Location**: src/lib/push.web.ts, src/components/reminder-devices.tsx
- **Detail**: `refreshPushSubscription` saved the subscription on every app open, and Remove deleted only the server row, so the browser stayed subscribed and the device came back.
- **Fix**: Remove on this device also unsubscribes the browser (`turnOffPush`); refresh saves only when the endpoint differs from the last one saved.
- **Decision**: FIXED

### F2 — Cron run history grows without limit

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261225110000_reminder_job.sql
- **Detail**: A per-minute job adds about 1,440 `cron.job_run_details` rows a day against the 500 MB Free database.
- **Fix**: The job's daily heartbeat deletes run history older than 7 days (20261227090000_review_fixes.sql).
- **Decision**: FIXED

### F3 — Repeat copy drops subtasks done more than 7 days ago

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/sync-engine.ts (`nextCopy`)
- **Detail**: The device prunes rows completed more than 7 days ago, so it cannot copy them; the `subtaskIds` doc also said "open subtasks".
- **Fix**: The server copies the original's live subtasks that have no copy yet (`sync.copy_missing_subtasks`); the device sends subtask copies before the parent copy; doc corrected.
- **Decision**: FIXED

### F4 — "From completion" unreachable for weekly and monthly

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/repeat-field.tsx
- **Detail**: The presets always set BYDAY/BYMONTHDAY, and the editor hid "Repeat from" for them.
- **Fix**: Show "Repeat from" for every kind but weekdays; completion mode drops the day, due-date mode restores it.
- **Decision**: FIXED

### F5 — Server skipped any AI change for a missing row

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261226090000_repeating_tasks.sql (`sync.apply_task_change`)
- **Detail**: Meant for the skipped duplicate copy, but it silently confirmed any AI change to a missing row.
- **Fix**: Skip only when the change carries sorting fields alone (list, tags, keywords, important, urgent, duration).
- **Decision**: FIXED

### F6 — Sweep crash writes no job_runs row

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: supabase/functions/send-reminders/send.ts
- **Detail**: ai-sort logs a failed run when it throws; the sweep did not, so a broken sender looked like silence.
- **Fix**: On a read error the sweep logs a failed run for each owner with pending claims, then rethrows.
- **Decision**: FIXED

### F7 — Partial device failure logged as ok

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/send-reminders/send.ts
- **Detail**: A reminder that reached one device but failed on another was recorded as ok.
- **Fix**: Log a failed run naming the devices that failed.
- **Decision**: FIXED

### F8 — Small UI drifts

- **Severity**: 🔵 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/components/repeat-field.tsx, task-row.tsx, calendar-view.tsx, src/lib/push.web.ts
- **Detail**: "Ends on" did not show a saved end date; the `↻` repeat mark matched the postpone badge; the public key was fetched on every open.
- **Fix**: Prefill the end date; use 🔁; fetch the key at most daily.
- **Decision**: FIXED

### F9 — "Due now" used the device's midnight

- **Severity**: 🔵 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/reminders.ts (`dueNow`)
- **Detail**: Reminders fire by the owner's time zone, but the strip started the day at the device's midnight.
- **Fix**: Start the day at midnight in the owner's zone; test added.
- **Decision**: FIXED

### F10 — Owner decision and records not fully met

- **Severity**: 🔵 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/reminder-field.tsx, scripts/vapid-keys.mjs, plan.md
- **Detail**: No reminder at a chosen time (the decision says "at a chosen time (default 09:00)"); the key script said a key change needs every device turned on again (refresh re-subscribes by itself); the library choice was not in the plan's Review addenda. Also seen: failing devices are never pruned, copy-time AI values are not logged in `ai_changes`, a failed send stays `claimed`.
- **Fix**: Own-time reminder input ("7:30", "2 days before at 18:00"); comment corrected; addenda added. The three other points are accepted and recorded in change.md.
- **Decision**: FIXED (reminder time, comment, addenda); ACCEPTED (device pruning, copy-time logging, claimed retries)
