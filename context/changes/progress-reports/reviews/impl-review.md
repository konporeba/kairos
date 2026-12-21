<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Progress Reports

- **Plan**: context/changes/progress-reports/plan.md
- **Scope**: All 4 phases
- **Date**: 2026-12-21
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | WARNING (benign, disclosed extras) |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING (minor) |
| Success Criteria | PASS |

Automated checks rerun at review time:
- db:reset: OK
- test:db: 44 files, 662 checks
- npm test: 661 tests
- typecheck: OK
- lint: OK
- test:functions: 140 tests
- build:web: OK

All manual rows were confirmed by the owner.

Disclosed extras:
- plpgsql report_summary
- sync.caller_time_zone
- the partial index
- the Refresh link and the refreshControl prop
- plannedVsDone skips days before the first closed day
- deleted-but-not-done promises excluded
- topRows.rest
- useTasks.sync
- takeaway lines tied to the chosen period

## Findings

### F1 — Cached summary goes stale across days and period boundaries

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/report-api.ts:16-19, src/app/reports.tsx (useSummary effect)
- **Detail**: The summary is cached until the app reloads, and the effect depends only on `range`. A Home Screen web app can stay open for days.
  - Reopening Reports later shows old "so far" numbers.
  - Once today moves into a new week or month, the new current period has no server row, so it draws 0. The default "last full period" then shows the old partial figures as if they were final, and takeaway staleness compares against those old figures.
- **Fix**: Treat the cache as a miss when `summary.today` is not the device's today, and add `today` to the fetch effect's dependencies.
  - Strength: A two-line change that keeps the "one call per range" budget, refetching at most once a day.
  - Tradeoff: One extra few-KB call per range per day.
  - Confidence: HIGH — the cause is visible in the code.
  - Blind spot: None significant.
- **Decision**: FIXED — cache counts only for the day it was made (`summary.today`); the page refetches when the day changes.

### F2 — report_summary scans every task; the new index is unused

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270106090000_report_summary.sql:28, 71-77
- **Detail**: The `info` CTE (all of the owner's tasks, each joined to its parent) is referenced three times, so Postgres materialises it before the `completed_at >= v_since` filter applies. `tasks_owner_completed_idx` is never used, and the cost grows with all history, not with the 8-week or 6-month window. This is fine at today's size.
- **Fix A ⭐ Recommended**: Give `done` its own scan of `public.tasks` on `completed_at >= v_since` (with the parent left join), so the index applies. Limit `post` and `prom` to the tasks they reference. Confirm with EXPLAIN.
  - Strength: The cost follows the window, and the index earns its write cost. The 27 pgTAP checks pin the results.
  - Tradeoff: A moderate SQL rewrite, done as a new migration with `create or replace`.
  - Confidence: MED — the materialisation is certain, the planner's choice after the rewrite is not verified.
  - Blind spot: EXPLAIN not yet run on seeded data.
- **Fix B**: Drop the index in a new migration and accept the full scan.
  - Strength: Smallest change, and honest about what's used.
  - Tradeoff: The scan keeps growing with history.
  - Confidence: HIGH.
  - Blind spot: How many tasks build up over years.
- **Decision**: FIXED via Fix A — new migration 20270108090000_report_summary_scan.sql: completions read through tasks_owner_completed_idx (EXPLAIN on 20k seeded tasks: Bitmap Index Scan), postponements/promises read only their own tasks; the live-parent anti-join may still hash all live tasks when the window holds many rows. report_summary.test.sql passes unchanged.

### F3 — Refresh race can leave a range stuck on "loading"

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/reports.tsx (useSummary `refresh`)
- **Detail**: A refresh started on Weeks writes `setState({ range: 'week' })` even after you switch to Months. If the Months fetch had failed, the Months state is overwritten and the page falls back to "loading" for good. The single `refreshing` flag also shows "Refreshing…" on the other range.
- **Fix**: Ignore a resolved fetch whose range is no longer shown (ref check), and key `refreshing` by range.
- **Decision**: FIXED — a refresh reply is applied only while its range and day are still shown (ref check); "Refreshing…" is keyed by range and day.

### F4 — Device and server can disagree on "done" for a subtask whose parent the device no longer holds

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/reports.ts (`isReportDone`)
- **Detail**: `liveParent` returns null when the parent is missing from the device. A timed subtask is kept for a year, but an untimed parent only for 7 days, so the device counts the subtask in Estimates while the server excludes it. The server also guards self-parents (`par.id <> t.id`); the device doesn't.
- **Fix**: In `isReportDone`, count a task as top-level only when `parentId` is null, equals its own id, or points at a known deleted parent.
- **Decision**: FIXED — isReportDone: top-level only with no parent, itself, or a known deleted parent; a parent missing from the device counts as live. Tests added.

### F5 — Device zone and owner zone can disagree

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/reports.tsx (periods from `localDay(now)`)
- **Detail**: The server buckets in `owner_time_zone`, the device in its own zone. If they differ (travel, or near midnight on Sunday), period starts may not match and the server columns draw 0. This follows the app-wide `localDay` convention, so it isn't a regression.
- **Fix**: Build the periods from `summary.today` when a summary is present.
- **Decision**: FIXED — periods are built from the summary's `today` when one is loaded (device day otherwise); planned vs done and estimates keep the device's days. When the zones differ the day-scoped cache (F1) misses, so the page refetches on open.

### F6 — Unused export SERVER_SECTIONS

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/lib/report-takeaways.ts:21
- **Detail**: It is exported but used nowhere, and it lists `estimates` as server-only although its accuracy part is computed on the device.
- **Fix**: Remove it.
- **Decision**: FIXED — removed the unused constant.

### F7 — Task names reach Claude; no rate limit on takeaways

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/report-takeaways/write.ts
- **Detail**: The owner's own titles and names go to Claude as JSON marked as data. The output is schema-bound, at most 200 characters and shown only to the owner, with no tools. The only abuse is spending the owner's own budget, one tap per call.
- **Fix**: None needed; accept as is.
- **Decision**: ACCEPTED — single owner, model output is zod-checked plain text, the function writes only takeaway rows; the page requests only stale sections.
