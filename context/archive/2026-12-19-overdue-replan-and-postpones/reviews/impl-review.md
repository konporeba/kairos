<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Overdue roll-over and postpone counts (S-06)

- **Plan**: context/changes/overdue-replan-and-postpones/plan.md
- **Scope**: All 4 phases
- **Date**: 2026-12-20
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | FAIL |

## Findings

### F1 — A roll-over database test counts real roll-overs too

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/postponements.test.sql:144
- **Detail**: Test 18 ("and moves nothing again") counts every `kind = 'auto'` postponement in the database and expects 4. The local cron rolled over 2 real tasks at 00:05 on 20 Dec, so the test now sees 6 and `npm run test:db` fails (259/260).
- **Fix**: Count only the test's own tasks (`task_id::text like 'd6000000-%'`).
- **Decision**: FIXED

### F2 — The owner-move trigger has no time-zone fallback

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261220090000_postponements.sql:99-100
- **Detail**: `record_owner_postponement` uses `owner_settings.time_zone` directly. `sync.owner_today` falls back to Europe/Warsaw when the zone is invalid; this expression doesn't. With an invalid zone, every owner move of a due date to later would fail to sync. The app has no time-zone setting yet, so this can't happen today.
- **Fix**: New migration: one helper `sync.owner_time_zone(uuid)` with the Warsaw fallback, used by the trigger and `sync.owner_today`.
- **Decision**: FIXED (migration 20261222090000_rollover_review_fixes.sql, test rollover_review_fixes.test.sql; production deploy pending)

### F3 — Roll-over log rows are kept and downloaded forever

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/ai-changes.ts:80-84 (rows written at postponements.sql:155-156)
- **Detail**: Roll-over rows go into `ai_changes` as `status = 'active'`. The device keeps, and every full fetch downloads, all active rows with no time limit. A task left undone adds one row a day, so this grows steadily against the Free plan's 5 GB egress.
- **Fix A ⭐ Recommended**: On the device, keep roll-over rows only for 30 days (keep and fetch filter exclude `model = 'rollover'` from "active means keep").
  - Strength: One small device change, no migration; the history screen uses `postponements`, not these rows.
  - Tradeoff: Older roll-over log rows stay on the server only.
  - Confidence: HIGH — `isRollover` already exists, and roll-overs can't be undone.
  - Blind spot: None significant.
- **Fix B**: New migration that writes roll-over rows with a non-active status.
  - Strength: Fixes it at the source for every client.
  - Tradeoff: Migration plus a production deploy; existing rows need an update.
  - Confidence: MEDIUM — other code may read `status` for applied changes.
  - Blind spot: Haven't checked every reader of `status`.
- **Decision**: FIXED via Fix A (src/lib/ai-changes.ts keep + fetch filter; test in ai-changes-rollover.test.ts)

### F4 — A task completed offline before midnight can still count as postponed

- **Severity**: 💡 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261220090000_postponements.sql:142-163
- **Detail**: If the owner ticks a task off offline before midnight and the phone syncs after the 00:05 roll-over, the completion lands, but the task has already been moved and counted as one postponement. This inflates the counts a little.
- **Fix**: Accept and note it in the plan (rare for one owner), or later have the completion cancel a same-night roll-over.
- **Decision**: ACCEPTED — rare for one owner (the phone usually syncs within seconds); noted in change.md

### F5 — Server and device can disagree on "today" when travelling

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/rollover-note.tsx:16, postpone-history.tsx:21, move-to.tsx:25
- **Detail**: The roll-over uses the settings time zone (Warsaw); the reason line and Move to… use the phone's time zone. Matches the rest of the app, which always uses the device's day.
- **Fix**: None now; revisit if a time-zone setting is added.
- **Decision**: ACCEPTED — matches the rest of the app (device day); revisit with a time-zone setting

### F6 — Postponement selectors redo work on every render

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/postponements.ts:82-121, 178-185; rollover-note.tsx:16
- **Detail**: Each lookup filters and sorts the whole list; `RolloverNote` does it per Today row per render. Fine at current size.
- **Fix**: One cached map of task → sorted rows per list, used by all selectors.
- **Decision**: FIXED (one cached per-task grouping in src/lib/postponements.ts; test in postponements.test.ts)

### F7 — Roll-over job_runs rows finish before they start

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261220090000_postponements.sql:192-202
- **Detail**: `started_at` is `clock_timestamp()` but `finished_at` defaults to `now()` (transaction start), so it is earlier. Nothing breaks; the rows mislead.
- **Fix**: Pass `finished_at => clock_timestamp()` in the next migration that touches the job.
- **Decision**: FIXED (review-fixes migration; test in rollover_review_fixes.test.sql)

### F8 — `sync.owner_today` revokes less than its siblings

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: supabase/migrations/20261220090000_postponements.sql:71
- **Detail**: Revokes execute only from `public`; sibling `sync.*` functions also revoke from `anon, service_role`. No real exposure (it returns a date).
- **Fix**: Match the sibling revoke list in the next migration.
- **Decision**: FIXED (review-fixes migration)

### F9 — No test that the device can't delete a postponement

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/postponements.test.sql:64-72
- **Detail**: Insert and update by the device are tested; delete is covered only by `revoke all`.
- **Fix**: Add one `throws_ok` for a device delete.
- **Decision**: FIXED (rollover_review_fixes.test.sql)
