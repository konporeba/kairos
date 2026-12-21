# Wrap-up and Streaks (S-22) — Plan Brief

> Full plan: `context/changes/wrap-up-and-streaks/plan.md`

## What & Why

The owner closes the day in one tap: what got done, and what moves to the next work day. Skipping that is safe, because the overnight jobs make the same moves. A plan streak counts days that hit the plan (all Q1 tasks and ≥ 80% of planned tasks done). Rest days, days off and banked freezes keep one bad day from resetting it (FR-030, FR-031).

## Starting Point

The planner rebuilds the plan on every render and stores only the owner's choices. Nothing records what was planned on a past day, and devices keep just 14 days of plans. The S-06 roll-over moves overdue tasks to today every night, including weekends: a task left open on Friday collects 3 postponements by Monday. Undated tasks captured today drop off Today tomorrow.

## Desired End State

- The Today header shows "🔥 12 · ❄ 2 · Q1 2/3 · 6/8 planned"; tapping it opens 14 days of history and the days-off controls.
- From the end of the work day, a wrap-up card (and one push) lists what's done, what moves to the next work day and what stays. **Approve wrap-up** moves the tasks to the next work day.
- Each night the server closes the day with a result: hit, miss, freeze, rest or off.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Planned set | Every slotted task in any approval that day; never removed; deleted tasks drop out | Moving work to tomorrow can't fake a hit |
| Overflow and fillers | Not counted | The streak measures the plan the app said was doable |
| Unapproved work day | Miss (a freeze can cover it) | Supports the morning approval habit |
| Done | Completed on that day; 80% inclusive; 0 planned + approved = hit | Matches the PRD's wording |
| Rest and freezes | Non-work days rest, owner days off, 2 freezes, +1 per 5 hits | One bad day never resets it; repeated misses still do |
| Approve wrap-up | Moves tasks now: due date → next work day (+1 owner postponement); undated → start date | Tomorrow is right tonight; same count as skipping |
| Undated tasks captured today | Carried to the next work day, not counted as postponements | Nothing silently drops off Today |
| Friday and weekends | Wrap-up **and** roll-over go to the next work day | Weekends stop inflating postpone counts |
| Where it's computed | Server job closes days; device computes only today's progress | Correct when the app isn't opened; full history |
| Prompt | Card from 1 h before work end, plus a push at work end | An evening habit you don't have to remember |
| Display | Today header + wrap-up + 14-day sheet | You see what's at stake while you work |

## Scope

**In scope:**
- Approved and Q1 sets on day plans (union-merged)
- Days off
- `plan_days` table and the hourly `close-day` job (with `job_runs` and a `JOBS` entry)
- The roll-over moving to the next work day
- The server-side wrap-up step
- Streak header, history sheet and wrap-up card
- The wrap-up push
- Production checks

**Out of scope:**
- Changing the planner for days off
- History before launch
- AI wrap-up text
- Weekly review and reports (S-26/S-27)
- A configurable push time
- The stuck-task prompt (S-21)

## Architecture / Approach

The device writes the owner's choices onto the existing `day_plans` row: approved set, Q1 set, day off, and the wrap-up with its task list. The server merges the sets, applies wrap-up moves, and runs an hourly job that closes each day into a read-only `plan_days` row with the outcome, streak and freezes. That job also carries undated tasks to the next work day. The wrap-up step bypasses the S-06 "Move to… replaces the roll-over" trigger so that its counts match the skip path. A pure `streak.ts` mirrors the SQL rules for today's live progress, and the two are pinned by identically named tests.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Server | Schema, merges, wrap-up step, close-day job, work-day roll-over, pgTAP | Wrap-up vs skip counting the same; S-06 tests updated |
| 2. Device | Approval sets, `plan_day` sync, `streak.ts` | SQL and TS rules drifting apart |
| 3. Screens | Streak header, history and days off, wrap-up card | Busy header on a small screen |
| 4. Push | Wrap-up push at work end via the reminders job | Making `reminder_sends.task_id` nullable |
| 5. Production | Deploy; iPhone checks over evenings and a weekend | The roll-over change on live data |

**Prerequisites:** S-06 (done). Push already working on the iPhone (S-10).
**Estimated effort:** ~4–5 sessions across 5 phases.

## Open Risks & Assumptions

- Device "today" uses the device clock while the server uses the settings time zone (known S-06 risk); travel can disagree by a day.
- An offline wrap-up synced after the roll-over is skipped for tasks already moved: correct, but the owner's evening approval then does nothing visible.
- Rest is judged by the current work-days setting when the day is closed.

## Success Criteria (Summary)

- Wrapping up takes one tap, and skipping it leaves tomorrow the same, with the same postpone counts.
- The streak survives weekends, days off and one bad day, and can't be gamed by moving tasks away.
- Friday's leftovers land on Monday with one postponement, not three.
