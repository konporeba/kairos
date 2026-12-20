# AI Week Plan (S-09) — Plan Brief

> Full plan: `context/changes/ai-week-plan/plan.md`

## What & Why

The owner gets a plan for the next 7 days: tasks placed by Eisenhower priority into each work day's free time, reviewed on one screen and approved in one tap (FR-022). Planning the week then means approving a proposal instead of placing tasks by hand, and Q2 work finally gets days.

## Starting Point

The day planner plans today only. The calendar shows future days as meetings, fixed tasks and an "all-day" row of tasks due that day, and it explicitly leaves future planning to S-09. Today already shows any task whose start date has arrived, and S-07 already knows each future day's free time.

## Desired End State

**Plan next 7 days** (in Calendar, and under Today's plan) opens a screen listing tomorrow through +6. Each day has its tasks with a one-line reason, then come "Doesn't fit this week" and "Left out". The owner moves or leaves out tasks and taps Approve, which sets each task's start date, with Undo. On that day the task is on Today and the day plan gives it a time. Calendar shows planned tasks as preview blocks on their days. New tasks since approval are counted ("3 new") and placed on re-approve without disturbing approved days.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Window | Rolling 7 days from tomorrow | Owner's choice: no gap when planning midweek; today is the day plan's job |
| What Approve writes | Task start dates (day only), as the owner's change, with Undo | Today, List, Calendar and sync just work; no postponement, due dates untouched |
| Times | Preview only; re-flow each morning | Next week's meetings are rarely known yet; the day plan stays the only source of times |
| Tasks in | Due in the window, then undated important (Q1/Q2) | Commitments first, then Q2 work in best hours |
| Spread | Earliest work day with room | Same rule as the day plan; later days absorb surprises |
| Can't fit by deadline | "Doesn't fit this week" list | Never pretends; owner decides |
| Engine | Rules on the device, one-line reasons, no LLM | Instant, offline, free, and it agrees with Today |
| Where | Dedicated Week plan screen; Calendar shows blocks | Readable on iPhone; no 7-column grid on a phone |
| After approval | Approved days kept; only new tasks placed, marked "new" | Mirrors the day plan's re-flow; owner's days stay put |
| What's remembered | Small synced `week_plans` row (approval time, tasks seen, left out) | iPhone and web agree on "new" and "left out" |

## Scope

**In scope:** shared gap helper (refactor of `buildDayPlan`), pure `buildWeekPlan` with tests, `week_plans` table (RLS, sync, pgTAP) and entity, Week plan screen with move / leave out / approve / undo, entry points in Calendar and Today, planned blocks in Calendar, production deploy and iPhone checks.

**Out of scope:** LLM planning, calendar-week (Mon–Sun) window, stored times or pins, undated Q3/Q4, tasks due after the window, auto-deferral, even spreading, AI-sourced writes, dragging blocks between days, a scheduled Sunday prompt (S-27), external calendars.

## Architecture / Approach

The gap placement inside `buildDayPlan` moves to a shared helper, so Today, the week plan and the calendar place tasks identically. `buildWeekPlan(tasks, meetings, settings, todayPlan, stored, draft, now)` is pure. Per work day it reserves meetings and fixed tasks, places tasks already given that day (plus today's overflow on the first work day) and draft moves, then dated candidates by quadrant at the earliest day by their deadline (Q2 in best hours first), then undated Q1, then undated Q2 in best hours. Approve = `update(start_date)` per task + `saveWeekPlan(...)`. Any task with a start date is never moved again by the planner.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Week planner | Shared gap helper + `buildWeekPlan`, tested | The refactor changing Today's plan (guarded by existing tests) |
| 2. Storage | `week_plans` table, sync, entity | Redefining `apply_changes` without dropping a branch |
| 3. Week plan screen | Review, move, leave out, approve, undo, entry points | A long screen at phone width |
| 4. Calendar blocks | Planned tasks as preview blocks on future days | Preview times mistaken for fixed ones |
| 5. Production | Migration, deploy, iPhone checks | — |

**Prerequisites:** S-05, S-07, S-08 done (all archived).
**Estimated effort:** ~3–4 sessions across 5 phases.

## Open Risks & Assumptions

- Future days only know meetings already imported or typed in, so preview days look freer than they will be. Times re-flow on the day, but a day can still turn out overbooked (S-07 warns).
- Tasks without a duration count as 30 minutes until S-19, so the week's fit is approximate.
- Because the window rolls, tasks due on each newly added 7th day show as "new" the next day. This is intended, but it may prompt re-approval most days.
- An approved task that isn't done stays on Today every day after (existing Today rule). The week plan doesn't re-place it.

## Success Criteria (Summary)

- The owner opens Plan next 7 days, adjusts a little, and approves in under 5 minutes.
- An approved task is on its day's Today and shows as a block on that day in Calendar before then.
- Nothing the owner dated by hand is moved, and Undo restores the week exactly.
