<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Wrap-up and Streaks (S-22)

- **Plan**: context/changes/wrap-up-and-streaks/plan.md
- **Scope**: Phases 1–4 of 5 (phase 5, production, not started)
- **Date**: 2026-12-21
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 4 warnings, 5 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated criteria re-run on 2026-12-21:
- db:reset: pass
- test:db: 38 files, 549 tests, pass
- npm test: 526 tests, pass
- typecheck: pass
- lint: pass
- test:functions: 130 tests, pass
- build:web: pass

Every manual item for phases 1–4 was confirmed by the owner in this session.

## Findings

### F1 — Move to… after a weekend roll-over adds an extra postponement

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270101090000_wrap_up_and_streaks.sql:105-120, together with src/lib/postponements.ts:125-129
- **Detail**:
  - The roll-over now runs on a rest day and moves a task forward: on Saturday it moves Fri → Mon.
  - On Monday the device shows "Moved from Fri" and offers Move to… as a replacement, because `todaysRollover` checks only `toDate === today`.
  - The server trigger replaces a roll-over only when its `created_at` falls on today in the owner's time zone. The Saturday roll-over doesn't, so the server inserts a new owner postponement.
  - Result: Move to… after a weekend counts 2 postponements, while the device promised to replace the AI's date (count 1). This breaks the S-06 owner decision for every weekend roll-over.
  - No test covers it.
- **Fix**: In `record_owner_postponement`, match the roll-over on `p.to_date = old.due_date and old.due_date = v_today` (the device's rule) instead of `created_at` being today. Redefine the trigger in a new migration and add a pgTAP case: roll over on Saturday, Move to… on Monday → still 1 postponement, `rescheduled_at` set.
  - Strength: server and device use one rule again, and S-06's "replaces once" holds after weekends.
  - Tradeoff: changes an S-06 function, so the S-06 Move to… tests must still pass.
  - Confidence: HIGH — on a work day, "created today" and "to_date is today" pick the same row, so only the weekend case changes.
  - Blind spot: a roll-over whose target day is reached only after several rest days (custom work days). The same rule covers it.
- **Decision**: FIXED — migration 20270102090000_wrap_up_review_fixes.sql matches the device rule; wrap_up_review_fixes.test.sql (weekend case); S-06 case in postponements.test.sql updated to expect the replacement

### F2 — Wrap-up stays forced open after approve, and into the next day

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/(tabs)/index.tsx:77-84
- **Detail**:
  - `wrapAsked` and the `?wrapup=1` param are cleared only by "Not now".
  - After Approve, the collapsed line has no close button, so both stay set.
  - If the Home Screen app stays alive overnight, the next day's full wrap-up card shows all day.
- **Fix**: Reset `wrapAsked` and clear the param when `date` changes, and after a successful approve.
- **Decision**: FIXED — the forced wrap-up is keyed to the day it was asked for and closes after approval; the "✓ Wrapped up" line stays for the day

### F3 — Wrapped-up line loses its count after sync; moved tasks not listed under it

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Plan Adherence
- **Location**: src/components/wrap-up-card.tsx:41-48; src/lib/day-plans.ts (wrapMoves is device-only); src/app/(tabs)/index.tsx:62-66
- **Detail**:
  - `wrapMoves` exists only on the device. `fromRow` resets it to `[]`, so once the day plan syncs back, "✓ Wrapped up · N moved to Mon" becomes "✓ Wrapped up", and other devices never show the count.
  - The plan's "Today shows the listed tasks under that line until sync confirms" was not built: the tasks are only hidden from the plan.
  - There may be a brief moment between the day-plan echo and the task refetch where the tasks reappear.
- **Fix A ⭐ Recommended**: Derive the line from data that syncs: count today's owner postponements with reason "Wrap-up: moved to …", plus the tasks whose start date equals the next work day and was set at `wrapped_at`. Drop the "listed under the line" promise with a plan addendum.
  - Strength: correct on every device and after sync; no schema change.
  - Tradeoff: undated moves are counted by matching start date and stamp, which is a little indirect.
  - Confidence: MED — postponement rows sync quickly; start-date matching needs care.
  - Blind spot: tasks the owner moved by hand to the same day at that moment.
- **Fix B**: Simplify to "✓ Wrapped up" only, with an addendum, and keep hiding the tasks until sync.
  - Strength: smallest change, nothing can be wrong.
  - Tradeoff: the owner loses the "N moved to Mon" confirmation.
  - Confidence: HIGH.
  - Blind spot: None significant.
- **Decision**: FIXED via Fix A — wrappedUp() counts pending moves plus tasks carrying the wrap-up edit stamp; plan addendum drops "listed under the line"

### F4 — A task can join the Q1 set at a later approval

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/streak.ts:188-202 (approvalSets)
- **Detail**:
  - The plan's rule is "Q1 at the approval where they were added".
  - The code adds any slotted task that is Q1 at *any* approval. A task planned at 08:00 as Q2 that becomes urgent by noon joins the Q1 set on the next approval (moving any task counts as an approval), and a Q1 task left open then makes the day a miss.
- **Fix**: Add a task to `q1_ids` only when it is added to `planned_ids` in the same approval (it wasn't planned before); test it.
- **Decision**: FIXED — Q1 is judged only when a task first joins the planned set; unit test added

### F5 — Close-day carry skips an owner-cleared start date; wrap-up doesn't

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/migrations/20270101090000_wrap_up_and_streaks.sql:436 vs sync.wrap_up (L159-164) and streak.ts wrapUpLists
- **Detail**: The carry respects a start date the owner cleared; wrap-up and its device list move such a task anyway. Skipping and approving then end differently.
- **Fix**: Apply the same `field_source.start_date <> 'owner'` rule in `sync.wrap_up` and `wrapUpLists` (the task then "stays"), with tests.
- **Decision**: FIXED — sync.wrap_up and wrapUpLists leave an owner-cleared start date; pgTAP and unit tests added

### F6 — First close after deploy can score a pre-migration approved day as a free hit

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270101090000_wrap_up_and_streaks.sql:367-374, 399
- **Detail**:
  - Existing day plans have empty `planned_ids`, and "approved with nothing planned" is a hit.
  - If yesterday was approved before the deploy, the first close records a hit (streak 1) for a day nothing was measured on.
- **Fix**: In the first-run rule, also require yesterday's plan to have a non-empty `planned_ids`, so launch starts from the first day the app recorded.
- **Decision**: FIXED — first close requires cardinality(planned_ids) > 0 (migration 20270102090000); pgTAP case added

### F7 — "Days off…" accepts only tomorrow onwards

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/streak-sheet.tsx:39-41
- **Detail**: The plan said "today or later"; the range parser rejects today. Today has its own toggle, so nothing is lost.
- **Fix**: Record a plan addendum (today via the toggle, ranges from tomorrow on).
- **Decision**: FIXED — plan addendum (today via the toggle, ranges from tomorrow)

### F8 — No pgTAP case for "never approved, freeze banked → freeze"

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/wrap_up_and_streaks.test.sql
- **Detail**: Thu 7 only shows an unapproved day becoming a miss with an empty bank. The freeze path for an unapproved day is untested on the server.
- **Fix**: Add an owner whose first closed work day after a hit is unapproved, and expect `freeze`.
- **Decision**: FIXED — pgTAP case in wrap_up_review_fixes.test.sql

### F9 — Device day vs owner time zone can make a wrap-up's moves never run

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: sync.apply_day_plan_change L286-288 with wrap-up-card.tsx:37
- **Detail**:
  - The device keys the plan on its local day; the server uses the settings time zone.
  - If the device is ahead, its wrap-up for "today" is a future day on the server. `wrapped_at` is stored (once) but `wrap_up` never runs; the overnight jobs still move the tasks.
  - This is the existing, accepted S-06 time-zone risk (TimeZonePrompt).
- **Fix**: Accept; note it in the plan's risks.
- **Decision**: ACCEPTED — existing S-06 time-zone risk; noted in the plan addenda
