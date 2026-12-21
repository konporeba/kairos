<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Learned Estimates

- **Plan**: context/changes/learned-estimates/plan.md
- **Scope**: All 4 phases
- **Date**: 2026-12-21
- **Verdict**: REJECTED
- **Findings**: 1 critical, 3 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | FAIL |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated checks all pass: typecheck, lint, 492 unit tests, 488 pgTAP tests and 125 function tests. The web build passed at 68ecc3d.

## Findings

### F1 — Estimates only learn from the last 7 days of completions

- **Severity**: ❌ CRITICAL
- **Impact**: 🔬 HIGH — architectural stakes; think carefully before deciding
- **Dimension**: Safety & Quality (correctness)
- **Location**: src/lib/estimates.ts:81 with src/lib/tasks.ts:295, 451, 454
- **Detail**:
  - The device keeps completed tasks for only 7 days (`COMPLETED_KEPT_MS`, in both `keep` and `fullFetchFilters`).
  - `buildEstimateIndex` takes its samples from the tasks the device holds, so it sees one week of completions. Time entries are kept for 365 days, but their tasks are gone.
  - A weekly series never reaches 3 samples, and keyword and list estimates fade after a quiet week. This undermines FR-026.
  - The unit tests pass because they build the index from in-memory tasks.
- **Fix A ⭐ Recommended**: keep completed tasks that have logged time on the device for 365 days.
  - How: add a server-maintained `has_time` flag on tasks, set by a trigger on time_entries. The task fetch then also brings `completed_at >= 365 days ago and has_time`, and `keep` matches it.
  - Strength: the estimate code and the "series → keyword → list" rules stay as they are. Samples carry the task's current keywords and list.
  - Tradeoff: more task rows on the device, at most the timed tasks of a year (a few thousand small rows). This fits the Free-plan egress with incremental sync. Views that list completed tasks need checking, so older ones don't show up where only the last week is expected.
  - Confidence: MED. The sync engine's filters are per entity and support this, but every view that reads completed tasks has to be audited.
  - Blind spot: which screens assume completed tasks are at most 7 days old.
- **Fix B**: a separate read-only "time samples" source: a server view returning (task_id, completed_at, keywords, list_id, series root, minutes) for 365 days, synced as its own entity.
  - Strength: compact, and leaves task retention alone.
  - Tradeoff: a new view, entity and sync path. The series root must be computed on the server. Some logic is duplicated between server and device.
  - Confidence: MED. A device-side entity backed by a view is a new pattern here.
  - Blind spot: whether incremental sync (`updated_at`) works over a view.
- **Decision**: FIXED (Fix A): migration 20261231090000 adds tasks.has_time, set by a trigger on time_entries and backfilled; the device keeps completed timed tasks for a year as `taskHistory`, estimates use it, and `tasks` stays at the last 7 days.

### F2 — A time entry on a refused task can block the whole outbox

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261230090000_time_entries.sql:107
- **Detail**:
  - "time can only be logged on your own task" raises error code 42501. PostgREST returns that as HTTP 403, and `TRANSIENT_STATUSES` (sync-engine.ts:66) treats 403 as worth retrying, so the change is never set aside.
  - Example: a task's create change is refused and quarantined, then the owner times it. That time entry is retried forever and every later change queues behind it.
- **Fix**: a new migration that redefines `sync.apply_time_entry_change` to raise 22023 in this case (data the server refuses, so the change is quarantined). The production table is already deployed, so this fixes forward.
- **Decision**: FIXED

### F3 — A forced close beats the owner's earlier real stop

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality (data)
- **Location**: supabase/migrations/20261230090000_time_entries.sql:122-124
- **Detail**:
  - When a new run closes an older open run, `ended_at` is stamped with the new change's `edited_at`.
  - Example: device B stops run T0 at 09:30 while offline. Device A starts T1 at 10:00, and the server closes T0 at 10:00 with a 10:00 stamp. B's 09:30 stop then arrives and loses in `winning_fields`, so T0 keeps 30 minutes that weren't worked.
- **Fix**: stamp the forced close with the closed run's own `started_at`, so any real stop (always later) wins. Change it in the same migration as F2.
  - Strength: one line; last-write-wins stays as it is.
  - Tradeoff: none known.
  - Confidence: HIGH. A real stop's `edited_at` is always after the run's start.
  - Blind spot: a device whose clock runs behind could stamp a stop earlier than the start. That edge was already ignored elsewhere.
- **Decision**: FIXED

### F4 — The Stop paths can stop the wrong run, and a plain Stop hides errors

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality (race)
- **Location**: src/components/long-run-prompt.tsx:26-28, 97; src/lib/sync-engine.ts (stopTimer)
- **Detail**:
  - `stopTimer` stops whatever run is open when it runs. If a sync brings in a newer run while the long-run prompt is open, "Keep 4 h" or the typed real time lands on the newer run.
  - The plain Stop (`void stopTimer()`) shows no error when saving fails, unlike Start.
- **Fix**: `stopTimer({ id, realMinutes })` resolves to null when that run is no longer open. The prompt and Stop pass the run's id, and Stop shows "Couldn't save on this device" on failure.
- **Decision**: FIXED

### F5 — Two devices syncing at the same moment can leave two open timers

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261230090000_time_entries.sql:113-125
- **Detail**: the close-other-runs check takes no lock, so two concurrent `apply_changes` calls that both start a timer can both stay open. After the newer one is stopped, the older one shows as running again. This is rare with one owner.
- **Fix**: `perform pg_advisory_xact_lock(hashtext(auth.uid()::text))` before the check, in the same migration as F2.
- **Decision**: FIXED

### F6 — "Keep 4 h" stores the uncapped end time

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/long-run-prompt.tsx:14-15, 28; src/lib/sync-engine.ts (stopTimer)
- **Detail**: "Keep 4 h" writes `ended_at = now`, while completion writes start + 4 h. Both count as 240 minutes, but the stored rows disagree, and the prompt's comment ("the device never learns the uncapped length") isn't true.
- **Fix**: end a run past the cap at start + 4 h when stopping without real minutes (in stopTimer), as completion does.
- **Decision**: FIXED: stopTimer (and startTimer closing another run) ends a run past 4 h at the 4-hour mark via `cappedEnd`, as completion does.

### F7 — The running clock starts from the time the screen opened

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/hooks/use-ticker.ts:5-10
- **Detail**: `now` is set at mount. The Today bar stays mounted, so when a timer starts later (or arrives by sync), the first second shows a stale time ("0:00") and a wrong accessible label.
- **Fix**: run the first tick immediately (a 0 ms timeout in the effect, which the lint rule allows), then once every second.
- **Decision**: FIXED: useTicker reads the time immediately (0 ms timeout), then every second.

### F8 — The estimate index is built two or three times per change

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality (performance)
- **Location**: src/hooks/use-estimates.ts:10
- **Detail**: Today, useWeekPlan, TaskEstimate and CalendarView each memoize their own index, so the same tasks and entries are indexed more than once. That's cheap now, but it grows with F1's longer history.
- **Fix**: cache the lookup per (tasks, timeEntries) pair in WeakMaps, like `indexOf` in use-tasks.ts.
- **Decision**: FIXED: useEstimates shares one lookup per (taskHistory, timeEntries) pair through WeakMaps.

### F9 — No test that the "how long?" picks appear only with timer time

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence (testing strategy)
- **Location**: src/hooks/use-complete-task.ts:26 (`timePicks`)
- **Detail**: the plan's testing strategy lists this, but no test references `timePicks`.
- **Fix**: add a unit test: no picks without timerMinutes; the labels "25m (timer)" and "4h (capped)"; Other last.
- **Decision**: FIXED: the picks moved to src/lib/time-picks.ts (pure) and are covered by src/lib/__tests__/time-picks.test.ts.

### F10 — Completing a parent stops a subtask's timer without asking "how long?"

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/sync-engine.ts (complete, timerMinutes)
- **Detail**: this follows the plan's wording ("the task's closed-run total"). The subtask's run is still logged on the subtask, but the owner sees no picks for that time.
- **Fix**: none needed. The time stays logged on the subtask. Record this as intended.
- **Decision**: ACCEPTED: intended. The time stays logged on the subtask; the parent's toast asks only about the parent's own timer time.
