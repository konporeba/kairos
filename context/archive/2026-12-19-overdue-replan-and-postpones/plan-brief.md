# Overdue Re-plan and Postpone Count — Plan Brief

> Full plan: `context/changes/overdue-replan-and-postpones/plan.md`

## What & Why

Overdue tasks move to today on their own every night, with a one-line reason, and every move counts as a postponement. Each task shows how often it was postponed, how many days it slipped, and a chronic marker from 3 (FR-024, FR-028). Later slices (stuck-task decisions, wrap-up, reports) read these numbers.

## Starting Point

Today's plan already pulls in overdue tasks as urgent, but their due dates never change ("Overdue · Mon" forever) and nothing records a slip.

## Desired End State

Just after midnight the server moves each overdue open task's due date to today, logs it, and records a postponement. Rows and plan slots show "↻3 · 5d" (chronic in the accent colour); Today shows "Moved from Mon 15 Dec — not done · 3rd postponement, 5 days late" with **Move to…**; the task screen lists every move.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Due date on roll-over | Moved to today, logged | The task is really re-placed; named exception to "never change owner dates" |
| Correcting a roll-over | Move to… a date from tomorrow on; no Undo to the past date | Owner 2026-12-19: an overdue task should never come back; still one postponement, days to the chosen date |
| Counting | Each roll-over = 1 postponement + its days | Matches FR-024; ~3 roll-overs trigger the S-21 prompt |
| Own edits | Only moving later counts | Same as "postpone" in the current app |
| Where it runs | Hourly server job, acts after local midnight | Counts days the app isn't opened; no double counting |
| Full day | Still today, shown in "Doesn't fit today" | Nothing hides in the future; S-07 handles deferral |
| Reason | Fixed wording | Free, offline, never wrong |
| Display | Badge on rows/slots + task history; chronic at 3+ | Visible where you decide |

## Scope

**In scope:** `postponements` table, owner-move trigger, hourly roll-over job with heartbeat, device sync and counts, badge, reason, history, Move to…, AGENTS.md exception note, production deploy with iPhone checks.

**Out of scope:** multi-day placement, AI reasons, Undo to a past date, stuck-task prompt (S-21), wrap-up (S-22), reports (S-26).

## Architecture / Approach

Server writes everything that counts: a trigger records owner moves later; `jobs.rollover_overdue()` moves overdue dates, logs each in `ai_changes` (before/after) and `postponements` (for counts), and writes `job_runs`. Devices sync postponements read-only and compute stats with pure selectors; Move to… on the day of a roll-over updates that postponement instead of adding one.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Server | Table, trigger, roll-over job, job health, tests | Double moves from overlapping runs; time-zone day boundary |
| 2. Device | Synced postponements, counts, reason | A rescheduled roll-over counted twice |
| 3. Screens | Badge, reason, history, Move to… | Busy rows |
| 4. Production | Migration, deploy, iPhone checks after the first night | Every already-overdue task rolls over on the first run |

**Prerequisites:** S-05 done (one morning check left).
**Estimated effort:** ~2–3 sessions across 4 phases.

## Open Risks & Assumptions

- The job uses the settings time zone; the app's "Today" uses the device clock — travelling can disagree by a day.
- An offline owner edit of the due date made before the roll-over wins when it syncs (owner wins, S-04 rule); server and device are tested to agree.

## Success Criteria (Summary)

- No open task stays overdue past midnight; each move shows why, and the owner can pick another date in one step.
- Every task shows its postpone count and days slipped; chronic tasks stand out at 3.
