<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Overload Warning (S-07)

- **Plan**: context/changes/overload-warning/plan.md
- **Scope**: All 4 phases
- **Date**: 2026-12-20
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 4 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | WARNING |

## Findings

### F1 — Defer can move a due date earlier, or add one the task never had

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/components/overload-banner.tsx:37-41, src/lib/overload.ts:243-249
- **Detail**: Today's suggestions include tasks on Today because of their start date (due later) or with no dates (captured today). The target is the first day with room after today, and Defer always writes `due_date`. A task starting today and due Friday can be "deferred" to Tuesday, which moves the owner's deadline earlier; an undated task gets a due date it never had. Neither counts as a postponement, contrary to the banner's description.
- **Fix**: When the task has no due date, or its due date is after the target, Defer moves only the start date; otherwise it moves the due date as now (and the start date when on or before today). Unit-test both cases.
  - Strength: Defer never shortens or invents a deadline the owner set.
  - Tradeoff: Such moves don't count as postponements (nothing was postponed).
  - Confidence: HIGH — confirmed against `todayTasks` and the S-06 trigger.
  - Blind spot: None significant.
- **Decision**: FIXED (deferFields in src/lib/overload.ts used by the banner; tests in overload.test.ts)

### F2 — Best-hours fillers shrink today's free time in the week check

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/overload.ts:194-199
- **Detail**: The day plan's free minutes are counted after optional filler tasks are placed, but today's capacity adds back only non-filler tasks. With fillers on screen, today looks fuller than it is, which can raise a false "Next 7 days" warning.
- **Fix**: Today's capacity = free minutes + all placed task minutes (fillers included); load still counts only non-filler tasks. Add a test.
- **Decision**: FIXED (filler minutes count as free today; test in overload.test.ts)

### F3 — When nothing makes the day fit, every deferrable task is suggested

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/overload.ts:172-189 (day), 224-238 (week)
- **Detail**: The put-back pass only runs when the greedy pass made everything fit. If a Q1 task can never fit (too long for any gap), the banner suggests deferring every Q2–Q4 task on Today, though none helps. Same for the week.
- **Fix**: When it still doesn't fit, keep only suggestions that reduce the overflow (day) or shortfall (week); put back the rest. Add a test with a Q1 task that can never fit.
  - Strength: Suggestions stay "just enough", as the plan intends.
  - Tradeoff: A few extra re-plans when overloaded; negligible.
  - Confidence: HIGH — loop logic confirmed.
  - Blind spot: None significant.
- **Decision**: FIXED (day: put back deferrals that do not reduce overflow; week: same rule by shortfall, where every earlier deferral helps; tests in overload.test.ts)

### F4 — Defer was never checked end to end against a server

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: plan.md Progress 3.6, 4.2
- **Detail**: The local Defer taps (3.6) never reached the local server (stale session), and iPhone check 4.2 was waived. Defer reuses the same update path as Move to…, which was verified in production for S-06, so risk is low, but no stored deferral or ↻1 from Defer has been seen on a server.
- **Fix**: Do one Defer on the iPhone the next time the banner shows and confirm ↻1 (no code change).
- **Decision**: ACCEPTED — open follow-up: one Defer on the iPhone when the banner next shows, confirm ↻1

### F5 — `sync.valid_work_days` lacks the usual revokes

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: supabase/migrations/20261221090000_work_days.sql:6-16
- **Detail**: Unlike its siblings it has no `revoke … from public, anon, service_role`. No real exposure (schema `sync` is limited to authenticated; it returns a boolean).
- **Fix**: Add the sibling revoke list (keep execute for authenticated, which the check constraint needs) in the next migration.
- **Decision**: SKIPPED — no exposure; fold into a later migration

### F6 — Undated tasks rank as the most time-bound when picking deferrals

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/overload.ts:113-123
- **Detail**: Within a quadrant, a missing due date sorts as the earliest deadline, so an undated task is kept over a dated one. An unparsable capture time can also make the order inconsistent.
- **Fix**: Treat a missing due date as the latest; compare capture times as strings.
- **Decision**: FIXED (undated sorts last; capture times compared as text; test)

### F7 — Edge cases with very few work days

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/overload.ts:199-202
- **Detail**: If no work day falls in the next 6 days (e.g. only Monday on, and today is Monday), today's overflow drops out of the week check. Today's capacity also uses the full work window even on a non-work day (Today plans every day).
- **Fix**: Document as accepted, or carry overflow to the last day of the window.
- **Decision**: ACCEPTED — noted in change.md

### F8 — Subtasks count alongside their parents

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/overload.ts:204-212
- **Detail**: A parent and its subtasks each add minutes, as in the day plan today, so the warning matches "Doesn't fit today" but can overstate load.
- **Fix**: A shared rule for the day plan and overload later.
- **Decision**: ACCEPTED — consistent with the day plan; revisit as its own change (noted in change.md)

### F9 — Banner details

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/overload-banner.tsx
- **Detail**: The whole card is an alert, so screen readers re-announce it after every Defer. When a past start date carries a start time, Defer keeps the time, so the task becomes fixed at that time on the target day.
- **Fix**: Make only the headline lines the alert; clear the start time when Defer moves the start date.
- **Decision**: FIXED (headline-only alert; Defer clears an old start time; test)

### F10 — Plan text no longer matches the code in four places

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: context/changes/overload-warning/plan.md
- **Detail**: Faithful adaptations not written back: one `overloadOf` instead of `dayOverload`/`weekOverload`; overflow carries to the next work day, not tomorrow; Defer also moves the start date; the unused "largest difference" shortfall rule; no day warning after the work day ends.
- **Fix**: Add a short "Deviations" note to change.md before archiving.
- **Decision**: FIXED (Deviations, accepted behaviour and follow-up notes in change.md)
