# Learned Estimates — Plan Brief

> Full plan: `context/changes/learned-estimates/plan.md`

## What & Why

This plan delivers roadmap slice S-19 (PRD FR-016 and FR-026). You can time a task with a start/stop timer, or answer "how long did this take?" in one tap when you complete it. Kairos then learns how long similar tasks really take. Today every task you haven't sized counts as 30 minutes, so the day plan, week plan and overload warnings are often off. S-20 (ready-by forecasts) and S-26 (reports) need this real-time data.

## Starting Point

Tasks have one length, set only by you. Every planner gets lengths from `taskLength()`, which falls back to 30 minutes, shown as "~30m". Nothing records real time spent, and history starts at zero because only active tasks are imported.

## Desired End State

You can start a timer on a task and close the app; the timer keeps running and shows on every device. While it runs, a bar on Today shows it.

Completing a timed task stops its timer and offers quick picks for the time it took. Those answers, or the timer totals, teach estimates. Untimed tasks complete as before; you can type "Time spent" on any completed task.

A task you haven't sized gets a learned "~45m" in plans. A task you have sized keeps your number, but its screen says "Similar tasks took ~60m · Use 60".

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| What counts as "similar" | Repeat series → shared keyword → same list, at least 3 samples each | The closest available match wins, and it learns early even with little history. |
| Your length vs the learned one | Yours wins; a hint offers "Use N" | Keeps the rule that the AI never overrides what you set. |
| Forgotten timer | Runs count up to 4 h; stopping a longer run asks "keep 4 h or enter the real time?" | One forgotten timer never skews learning silently. |
| Timer vs your answer | Your answer wins; the timer pre-fills it | You know about time spent away from the timer. |
| Timers at once | One; starting another stops the first | Matches one person working, with no double-counted hours. |
| When to ask "how long?" | Only on completions with timer time (running or logged), skippable, on the existing toast | Asks only when there's a timer total to confirm; untimed completions stay quiet. |
| Estimate formula | Median and 25–75% range of the last 20 samples, with the count | Robust to odd tasks; gives S-20 a range and confidence for free. |
| Where estimates show | Plans (as "~") and the task screen | Plans improve immediately, and the task screen explains each number. |
| Storage | A synced `time_entries` table (timer runs and answers) | The open timer survives app close; history is kept for reports. |
| Where computed | On the device, as a pure function | Instant, offline, no Edge Function calls on the Free plan. |
| Timer UI | Task screen plus a running bar on Today | Always reachable, and hard to forget. |

## Scope

**In scope:**
- The time log table with sync and server rules.
- The timer on the task screen, the Today bar, and the long-run prompt.
- The completion quick picks and an editable "Time spent".
- Learned estimates in the day plan, week plan, overload and pin check.
- The estimate line and "Use N" hint on the task screen.

**Out of scope:**
- AI similarity and parallel timers.
- Timer buttons on plan slots or rows.
- Estimates in task rows.
- Server-side estimates.
- Ready-by forecasts and at-risk warnings (S-20).
- Editing or deleting timer runs.
- Long-timer notifications.

## Architecture / Approach

The device writes `time_entries` rows: an open `timer` run (start, no end), closed runs, and `answer` rows. The server enforces one open timer per owner. A pure `estimates.ts` derives each completed task's actual time and builds per-group samples (series, keyword, list), and `taskLength(task, estimate)` gives planners your length, else the learned estimate, else 30. Nothing is written onto tasks, so there are no AI-change rows and nothing to undo.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Time log | Table, server rules, sync entity, start/stop/answer actions | One-timer rule across offline devices |
| 2. Timer on screen | Task-screen timer, Today bar, long-run prompt | Time so far stays correct after the app closes |
| 3. "How long did this take?" | Completion picks, timer stops on completion, Time spent | Crowding the completion toast |
| 4. Learned estimates | `estimates.ts`, planners use it, task-screen line and hint | Plans shifting as estimates learn |

**Prerequisites:** S-05 day plan (done). The Supabase Free plan is enough: one new table and no new functions.

**Estimated effort:** about 3–4 sessions across 4 phases.

## Open Risks & Assumptions

- Estimates start empty: until about 3 similar tasks have real times, plans keep showing "~30m". Since untimed completions aren't asked, learning comes from timed tasks and "Time spent" entries, so it fills more slowly.
- AI keywords decide many groups; a poor keyword groups unlike tasks. The basis is shown, so you can judge.
- The 4-hour cap and the "Use N" threshold (15 min and 25%) are first guesses, easy to tune later.

## Success Criteria (Summary)

- You can time a task across app restarts and devices, and see it running on Today.
- Completing a task records how long it took in one tap or none.
- Plans use real, learned lengths for unsized tasks, and your own lengths are never overridden.
