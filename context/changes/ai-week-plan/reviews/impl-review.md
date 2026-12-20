<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: AI Week Plan (S-09)

- **Plan**: context/changes/ai-week-plan/plan.md
- **Scope**: All phases (1–5 of 5)
- **Date**: 2026-12-20
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 6 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | WARNING |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Success criteria were re-run for this review: `npm test` (350 passed), `npm run typecheck`, `npx expo lint`, `npm run test:db` (20 files, 289 tests, PASS) and `npm run build:web` all pass. All manual checks were confirmed by the owner. The migration is additive; RLS, grants and `apply_changes` match the existing pattern, with no existing branch dropped.

## Findings

### F1 — Gaps are shared but ordering is not: times shift on Approve, and a due-time task can be shown after its deadline

- **Severity**: ⚠️ WARNING
- **Impact**: 🔬 HIGH — architectural stakes; think carefully before deciding
- **Dimension**: Architecture / Plan Adherence
- **Location**: src/lib/week-plan.ts:236, src/lib/calendar-view.ts:135-148, src/lib/day-plan.ts:196-206
- **Detail**: Three different placement orders are in use.
  - Before approval, the week preview places draft moves first, then dated candidates (Q1–Q4), then undated Q1/Q2.
  - After approval, the same tasks are "kept" and the week screen and calendar re-sort them by quadrant alone.
  - The morning day plan puts tasks due at a time first, then sorts by quadrant.

  So preview times change the moment the owner taps Approve. A planned task with a due time can also be drawn after its deadline: `calendar-view.test.ts` ("ends a planned task due at a time…") pins exactly that case. Key Discovery #4 asked for no drift between the preview, the calendar and the morning plan. Only the gap helper is shared, not the order.
- **Fix A ⭐ Recommended**: Extract one shared "place a day's given tasks" function, using the day plan's order (due-at-time first, then quadrant), and use it for kept tasks in `buildWeekPlan` and for the calendar's future days.
  - Strength: One ordering for all three surfaces; removes the after-deadline block. The calendar matches the week screen after approval by construction.
  - Tradeoff: A refactor touching `week-plan.ts` and `calendar-view.ts`, and a few test expectations change.
  - Confidence: MED — the preview's step order before approval (dated before undated) still differs by design; only kept placement is unified.
  - Blind spot: The day plan's tie-break uses the Today list's order, which a future day can't fully reproduce.
- **Fix B**: Keep the orders as they are, but make kept/planned ordering put tasks due at a time that day first, then correct the `day-gaps.ts` comment.
  - Strength: A two-line change in each of two places; fixes the after-deadline case.
  - Tradeoff: Two copies of the rule remain and can drift again.
  - Confidence: HIGH — narrow and testable.
  - Blind spot: Preview-versus-approved time shifts remain.
- **Decision**: FIXED via Fix A — `placeGiven` in week-plan.ts places a future day's given tasks in the day plan's order (due at a time first); used by buildWeekPlan's kept tasks and calendarDay's future days. Tests: calendar due-time case now ends by its deadline; new test asserts week screen and calendar place a day identically.

### F2 — Today's best-hours filler tasks are proposed away to later days

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Plan Adherence
- **Location**: src/lib/week-plan.ts:150, 248-254, 330-338
- **Detail**: `buildDayPlan` fills today's free best hours with undated, top-level Q2 tasks, oldest first. The week planner's undated-Q2 candidates use the same filter and the same order. It excludes only `todayTasks`, not today's filler slots. So the tasks Today shows in today's best hours are the first ones proposed for tomorrow, and approving silently drops them from today's plan, possibly mid-work. The plan's candidate rule didn't cover fillers.
- **Fix**: Exclude the ids of `today.slots` with `fill === true` from the week candidates (they're planned for today), and add a test.
  - Strength: One-line filter; Today and the week plan stop competing for the same tasks.
  - Tradeoff: Those tasks never get a start date from the week plan while they keep filling today's best hours. That's consistent with the day plan owning today.
  - Confidence: HIGH — `today` is already an input to `buildWeekPlan`.
  - Blind spot: Fillers change minute by minute, so the candidate set (and "new") can shift during the day.
- **Decision**: FIXED — buildWeekPlan treats today's filler slots (`today.slots` with `fill`) as on Today, so they are never week candidates. New test; week-plan test helper now keeps today's best hours busy by default (`todayFree` opts out).

### F3 — Approve is disabled while proposals are shown, and when enabled it writes all proposals, not only new ones

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Plan Adherence
- **Location**: src/components/week-plan-view.tsx:38, 119-121; src/lib/week-plan.ts:352-362
- **Detail**: Some candidates were seen at the last approval but not placed: an undated Q2 with no room, a "Doesn't fit" task that later fits, or a task whose start date was cleared. These show up later as proposed but aren't new. The screen then says "✓ Week plan approved" above proposed rows that Approve can't write unless the owner makes a draft change, and Today's link shows no "new". Conversely, when one new task arrives, Approve writes every proposal, not only the new one as the Desired End State says. This follows the plan's own `needsWeekApproval` rule, so it is a gap in the plan.
- **Fix**: Enable Approve whenever `proposals.length > 0` (or a draft exists), and keep "new" only for the Today link count and the row marks.
  - Strength: The button state always matches what's on screen; no orphan proposals.
  - Tradeoff: "✓ approved" shows less often. Approving still writes all proposals; that is intended, since every proposal is shown to the owner.
  - Confidence: HIGH — a one-line condition change plus a wording check.
  - Blind spot: The plan text "Approve places only those [new]" would need a one-line addendum.
- **Decision**: FIXED — `needsWeekApproval` is true when never approved, any proposal exists, or new tasks are shown; the screen's `canApprove` (draft || needsWeekApproval) follows. Test updated; plan addendum added (Review addenda).

### F4 — Approve has no in-flight guard (double tap)

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/week-plan-view.tsx:49-82, 107-113
- **Detail**: `approve()` awaits N `update()` calls in turn. The button stays enabled until `saveWeekPlan` lands, so a second tap replays the same proposals from a stale closure. That gives duplicate outbox changes and a second toast. The writes are idempotent, so nothing is lost.
- **Fix**: Add a `saving` state that disables the button and returns early while an approval runs.
- **Decision**: FIXED — `saving` state + ref guard: Approve is disabled and ignores taps while an approval runs; the status line shows "Saving…".

### F5 — A partial Approve failure leaves start dates with no Undo, and Undo restores blindly with no error handling

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/components/week-plan-view.tsx:57-80
- **Detail**:
  - If update #k throws, tasks 1..k−1 keep their start dates, the approval isn't stored, and no Undo is offered.
  - Undo runs in a `void (async…)()` block: a failure part-way is an unhandled rejection and shows no message.
  - Undo also sets `start_date: null` even if the owner changed that task's day during the toast window.

  These are local outbox writes, so the risk is low.
- **Fix**: Track the applied proposals. On failure, offer Undo for those with a message saying some tasks were planned. Wrap Undo in try/catch with a message, and only clear a task whose start date still equals the proposed day.
  - Strength: Every path stays reversible; no silent overwrite of a later owner edit.
  - Tradeoff: About 20 lines in the component.
  - Confidence: HIGH — uses the existing `setProblem` and `showUndo` patterns.
  - Blind spot: Undo after a reload is still not possible (true app-wide).
- **Decision**: FIXED — Approve tracks the tasks actually written; on a failure part-way it says how many were planned and offers Undo for those. Undo is wrapped (a failure shows a toast), skips a task whose start day changed since, and restores the week-plan record only if it was saved. `useTasks` gains `currentTask(id)` for the up-to-date check.

### F6 — Change / Move to… can place a task after its due date without warning

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/week-plan-view.tsx:321-323
- **Detail**: The day chips offer every day in the window. If a task is moved past its due date, it then shows on Today only once it's overdue, and the nightly roll-over counts a postponement.
- **Fix**: For a dated task, mark chips after its due date ("after due") or leave them out.
- **Decision**: FIXED — day chips after a task's due date read "<day> · after due" (still choosable).

### F7 — Calendar edge cases: busy time differs from the week plan, and todayTasks is recomputed per day

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Architecture
- **Location**: src/lib/calendar-view.ts:103-119; src/lib/week-plan.ts:150, 170
- **Detail**: The calendar reserves time for every open task fixed at a time that day. The week planner skips fixed tasks already on Today (for example, overdue ones), so the two can place a day differently. The calendar also runs `todayTasks` once per future day, up to 6 times per render in Week mode, on every minute tick.
- **Fix**: Compute the on-Today set once in `CalendarView` and pass it in, and use the same fixed-task rule in both. This folds into F1 Fix A if that is chosen.
- **Decision**: FIXED (folded into F1) — calendar future days skip tasks already on Today (fixed and planned), matching the week planner; CalendarView computes the on-Today set once and passes it in.

### F8 — A stored "left out" never expires

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/week-plan.ts:131, 266
- **Detail**: A task left out once stays out of every later week until the owner taps Add back. It is visible only under the collapsed "Left out (n)". The plan didn't say whether this should be scoped to a week.
- **Fix**: Decide the intent. If it should be per week, ignore `left_out` when `stored.firstDay` is before the current window.
- **Decision**: FIXED (owner chose: reset each week) — stored `left_out` applies only while the approved window (`first_day` + 7 days) still overlaps the current one; `WeekApproval` gains `firstDay`. Test added.

### F9 — Dated Q4 tasks are planned; quadrants are judged from today

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/week-plan.ts:138, 287
- **Detail**: The PRD says Q4 is "suggested for deletion", but dated Q4 tasks due in the window are placed like any other, as the plan specifies. Quadrants are computed relative to now, not the planned day. That is consistent with the day plan.
- **Fix**: Leave as is, or add a "consider deleting" note to Q4 rows on the Week plan screen.
- **Decision**: FIXED (owner chose: add a hint) — a proposed Q4 task's reason ends "· consider deleting". Test added.

### F10 — Small undisclosed deviations

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/week-plan.ts:352; src/hooks/use-tasks.ts; src/lib/day-gaps.ts:2
- **Detail**:
  - `newTaskIds` counts only shown candidates, so an undated Q2 with no room isn't "new". This is sensible and pinned by a test.
  - `useTasks` exposes `weekPlan` (one row or null), not `weekPlans`.
  - The `day-gaps.ts` header claims all three surfaces place a task "in exactly the same gap", which F1 shows is not yet true.
- **Fix**: Add a short addendum to the plan for the first two, and correct the day-gaps comment (or fix F1).
- **Decision**: FIXED — plan Review addenda note `newTaskIds` (shown only) and `weekPlan` naming; day-gaps.ts header now states what is shared.
