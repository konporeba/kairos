# Overload Warning (S-07) — Plan Brief

> Full plan: `context/changes/overload-warning/plan.md`

## What & Why

When today or the next 7 days hold more work than the free time, Kairos says so at the top of Today and suggests what to defer, each to the first day with room (FR-023; US-01). Today the plan quietly lists "Doesn't fit today" and nothing looks at the week.

## Starting Point

The day planner already places today's tasks into free time and returns what doesn't fit. There is no week check, and settings have no working days.

## Desired End State

A banner on Today: "Today is over by 1 h 30m" and/or "Next 7 days: 6 h due by Wed 23 Dec, 4 h free until then", with the lowest-priority tasks to defer and a one-tap **Defer to Tue 22 Dec**. It disappears when everything fits. Work days (default Mon–Fri) are a new, editable setting.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Today overloaded when | Anything lands in "Doesn't fit today" | The warning and the list never disagree |
| Week | Rolling next 7 days | Always looks a full week ahead |
| Working days | New setting, default Mon–Fri | Correct by default, editable; S-09 needs it too |
| Week rule | By deadline: work due by each day vs free time until then | Work due Wednesday can be done Monday |
| Week load | Open tasks due in the 7 days (+ today's plan); undated excluded | Only real commitments warn |
| What to suggest | Q4 (or delete), Q3, Q2; never Q1, fixed, pinned or timed-due | PRD placement order |
| Defer to | First work day with room; counts as a postponement | One counting rule (S-06) |
| Where | Banner at the top of Today with Defer buttons | Seen where the owner plans |

## Scope

**In scope:** work days setting (DB, sync, UI), pure overload model with tests, banner with Defer, production deploy with iPhone checks.

**Out of scope:** push or badge (S-10), week view/plan (S-08/S-09), counting undated tasks, splitting tasks, AI.

## Architecture / Approach

One additive settings column on the server. Everything else runs on the device like the day plan: the day check reuses `buildDayPlan` (and re-runs it to test each suggested deferral), the week check sums per-day free time (work days, meetings, fixed tasks) against work due by each day, carrying today's overflow into tomorrow. Defer writes the due date as an owner change.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Work days setting | Synced Mon–Fri default, day toggles | Settings merge drift between server and device |
| 2. Overload model | Day/week checks and suggestions, tested | Capacity edge cases (weekends, carry-over) |
| 3. Banner on Today | Warning, suggestions, one-tap Defer | Busy header on overloaded days |
| 4. Production | Migration, deploy, iPhone checks | — |

**Prerequisites:** S-05 done; S-06 live (deferrals count as postponements).
**Estimated effort:** ~2 sessions across 4 phases.

## Open Risks & Assumptions

- Tasks without a duration count as 30 minutes, so warnings rest partly on estimates.
- Future days only know meetings you imported or added; an unknown meeting-heavy day looks freer than it is.
- Today's plan uses work hours even on a non-work day (Today still plans if you open it on Saturday); work days only shape future days.

## Success Criteria (Summary)

- An overloaded day or week is named on Today with how much is over and where.
- One tap defers a suggested task to a day with room, and the warning updates.
- No banner when everything fits.
