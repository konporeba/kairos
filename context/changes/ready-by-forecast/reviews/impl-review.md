<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Ready-by Forecast

- **Plan**: context/changes/ready-by-forecast/plan.md
- **Scope**: All 4 phases (commits d67d12c, 09c7170, cda3d90, 9dc8538)
- **Date**: 2026-12-21
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 1 observation

Reviewed inline, by the session that wrote the code; no independent reviewer.

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | WARNING |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

Automated checks, all rerun: 579 unit tests, 580 database tests, function tests, typecheck, lint and web build pass. Manual checks 3.9 and 4.8 (iPhone) are pending until after the production rollout.

## Findings

### F1 — Task slots that have already passed count as free time today

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/forecast.ts:136
- **Detail**: Today's capacity is the plan's free minutes plus the full length of every placed task. A task fixed or pinned earlier today and still open adds minutes that are already gone. Confirmed: at 17:30, work day over, with a 3 h task fixed at 09:00 and 3 h logged on it, another task's good case is still "today". That date can be copied to a client. The plan specifies this rule, so the plan has the same flaw.
- **Fix**: Count only the part of each placed slot that is still ahead of now, with a test.
- **Decision**: FIXED (2026-12-21)

### F2 — Two quick taps on Copy store two promises

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/sync-engine.ts (shareReadyBy)
- **Detail**: shareReadyBy looks for an existing promise, then saves; a second call before the first save finishes sees none. Confirmed: two calls at once store two rows, and one "Not shared" leaves the other promise active. The plan says the same dates are one promise.
- **Fix**: Run shares one after another in the engine, with a test.
- **Decision**: FIXED (2026-12-21)

### F3 — A subtask set at a time is counted twice in its parent's forecast

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/forecast.ts (effort)
- **Detail**: Its time is already taken out of that day's capacity, and its length is also added to the parent's effort. Confirmed: a parent whose only subtask is 08:00–13:00 on Tuesday is forecast for Wednesday, while the subtask itself says Tuesday. The range is too late, never too early.
- **Fix**: Leave subtasks set at a time on a later day out of the parent's effort; the parent still can't be ready before that day. Add a test.
- **Decision**: FIXED (2026-12-21)

### F4 — Three changes are not in the plan

- **Severity**: OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: src/app/(tabs)/index.tsx, src/lib/copy-text.web.ts, src/components/undo-toast.tsx
- **Detail**: Today's cards scroll instead of staying fixed; the web build calls the browser's clipboard directly instead of expo-clipboard; long toast buttons sit below the message. All three were needed, reported to the owner and named in or covered by the phase commits, but the plan doesn't record them.
- **Fix**: Add a short addendum to the plan.
- **Decision**: FIXED (2026-12-21)

## Follow-up review (2026-12-21)

Scope: the two commits made after the review above, `06b70a8` (review fixes) and `8642f02` (notification fix). Reviewed by the session that wrote them. F2 and F3 hold; F1 was only partly fixed.

### F5 — An evening task with logged time still frees time that isn't there

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/forecast.ts:133
- **Detail**: Today's capacity counts the full slot of a task set for after work hours, while time already logged shortens that task's effort. The difference looks free. Confirmed: at 17:30 with work ending at 17:00, a 2 h task at 19:00 with 1 h logged makes another task's good case "today" instead of tomorrow. The late date, which is the promised one, stayed right.
- **Fix**: Count a slot only inside the work window, and take the same minutes off that task's own effort today, with tests.
- **Decision**: FIXED (2026-12-21)

### F6 — "Send test" doesn't show why it was refused

- **Severity**: OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/reminder-devices.tsx:26
- **Detail**: The function now returns the push service's reason, but the Account screen shows only the status, and a test send is stored nowhere. For tests the reason is still lost.
- **Fix**: Show the reason after the status.
- **Decision**: FIXED (2026-12-21)
