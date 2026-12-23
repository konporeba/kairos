# Habits (S-24) — Plan Brief

> Full plan: `context/changes/habits/plan.md`

## What & Why

The owner tracks habits with check-ins and streaks (FR-015). The streak follows the S-22 plan-streak idea: one bad day or a holiday doesn't wipe months of progress.

## Starting Point

There are no habits yet. Kairos already has what this needs: a declarative sync model with stable per-key ids, the S-22 freeze rules and days off, and a reminders job with task-less push kinds.

## Desired End State

- Today shows a habit strip: tap to check in (or `3/8 +` for counted habits) and see `🔥 12` or `🔥 6 wk`.
- A Habits screen lists every habit with its streak, freezes and the last 7 days, which you can fill in afterwards. It also handles creating, editing, archiving and deleting.
- An optional push arrives at a habit's time, only on a due day and only while the habit is still undone.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Schedules | Daily, chosen weekdays, or N× a week | Covers "read daily", "gym MWF" and "run 3× a week, any days" |
| Check-in | Done or not done, with an optional daily target count (1–20) | Water or pages need a count; most habits need one tap |
| Back-fill | Today and up to 7 days back | A forgotten tap never breaks a real streak |
| Missed day | Each habit has its own freezes: 2, +1 per 5 hits, max 2 | Same rule as the plan streak; one bad day doesn't reset it |
| Weekly habits | Mon–Sun weeks, judged when the week ends; streak shown in weeks | Matches how you'd count it; a week never drops mid-way |
| Days off | Days off (S-22) pause all habits; weekends follow each habit's schedule | Holidays cost no freezes |
| Schedule edits | Dated schedule list; an edit applies from today | Editing never rewrites a streak or history |
| Archive | A `paused` schedule entry | No extra state; paused stretches simply don't count |
| Where streaks are computed | On the device, by pure functions; no server job | Back-fill changes the past, so a stored streak would go stale |
| Placement | Today strip plus a Habits screen (from Today and Account) | Check-ins fit the screen you already open daily |
| Reminders | Optional time per habit; push only if not done | Nudges only when needed; reuses the reminders job |
| AI access | None (owner-only; "no tool tokens") | Keeps the slice independent; the PRD gives habits no AI role |

## Scope

**In scope:** the `habits` and `habit_checkins` tables with sync and pgTAP; `habits.ts` rules and tests; the Today strip; the Habits screen and editor; the habit reminder push; production checks.

**Out of scope:**
- AI or chat access
- Habits in the day plan, overload or plan streak
- Habit reports and a weekly-review section
- Per-check-in values
- Rolling weeks
- Adding up counter taps made at the same time on two offline devices (the later one wins)
- Hard delete

## Architecture / Approach

The device writes habits and check-ins through the existing outbox; the server merges them with `apply_changes`. A check-in's id comes from the habit and the day, so two offline devices write to one row. A habit's `schedules` field is a dated list. Streaks, freezes and progress come from pure functions over check-ins, the schedule list and days off (`day_plans` plus `plan_days` 'off', so days older than 14 still count). The server knows only "due and incomplete today", which the habit kind in `jobs.reminders_due` and `send-reminders` use.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Server | Tables, owner-only sync functions, `apply_changes` cases, pgTAP | Redefining `apply_changes` without dropping a case |
| 2. Device rules | Entities, `habits.ts` streak and progress rules, tests | Week rules and schedule-history edge cases |
| 3. Screens | Today strip, Habits screen, editor, Account link | A crowded Today on a small screen |
| 4. Push | Habit reminder kind, claim rules, send re-check | Keeping SQL "due today" in step with `habits.ts` |
| 5. Production | Deploy; iPhone checks over a weekend and a day off | Push timing on the device |

**Prerequisites:** F-01, F-02 (done). S-22 days off and S-10 push are already live.
**Estimated effort:** about 3–4 sessions across 5 phases.

## Open Risks & Assumptions

- Counter taps made offline on two devices on the same day keep the later count, not the sum.
- The device's "today" uses the device clock, while the server window uses the settings time zone (a known S-06 risk). When travelling, the two can disagree by a day at the window's edge.
- The push's "due today" rule is written twice (SQL and TS). It's kept narrow and covered by matching tests.

## Success Criteria (Summary)

- Checking in takes one tap from Today, offline too.
- Streaks survive scheduled rest days, days off, one missed day and a forgotten tap.
- Editing a habit never rewrites its past.
