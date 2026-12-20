# Waiting-for Follow-ups (S-11) — Plan Brief

> Full plan: `context/changes/waiting-for-follow-ups/plan.md`

## What & Why

The owner can mark a task as waiting for a person, with a follow-up date. On that date they are nudged by push and on Today, and then pick the next follow-up in one tap. This serves the primary success criterion "no delegated / waiting-for task passes its follow-up date unnoticed" (FR-027). It also gives S-12 (meeting action items) a place for items owed by others.

## Starting Point

Tasks have no person or follow-up fields. Every planner (day plan, week plan, overload, roll-over, postponements) counts every open task. S-10 delivered a working push channel: a per-minute `reminders` job and the `send-reminders` function.

## Desired End State

- **Marking:** a task can be "⏳ waiting for Anna, follow up 23 Dec", set in the editor or by quick add.
- **Planning:** it never fills the owner's plan, rolls over or counts as a postponement.
- **Follow-up day:** a push "Follow up with Anna" arrives at the owner's set time, and Today lists it with **Again in 2 / 3 / 7 days**, **Got it** and **Back to me**.
- **Missed follow-ups** stay visibly late.
- **Waiting list:** in the List tab, grouped by person.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Planning | Waiting tasks are out of day/week plan, overload, roll-over and postponements | Someone else's work shouldn't fill the owner's day or count as their slip. |
| Missed follow-up | Stays on Today as "N days late"; the date never moves by itself | A silent roll would hide exactly the slip this slice prevents. |
| Person | Free-text name with suggestions | One field, works offline, S-12 can fill it from meeting notes. |
| Nudge | Push at an owner-wide time (default 09:00) plus a Today section | Reuses the S-10 channel; Today catches it if push fails. |
| Actions | Again in 2/3/7 days (or date), Got it, Back to me | Every outcome of a chase in one tap. |
| History | Follow-up count + last date on the task | Shows how long a chase has run, without a new table. |
| Default follow-up | 3 days, never after the due date (set by the server too) | Every waiting task gets a follow-up, from any path. |
| Quick add | "waiting for Anna", "Anna owes me", "follow up in N days"; Waiting list | Fast capture after a call; one overview of what is owed. |
| Repeats | The next copy stays waiting for the same person, with a fresh follow-up | A recurring delivery from someone keeps being tracked. |
| AI | Never sets or changes waiting fields | Same owner-only rule as reminders. |

## Scope

**In scope:**
- four task fields and a follow-up time setting;
- merge rules;
- planning exclusions;
- the editor field, badge, Today section and Waiting list;
- the follow-up push;
- quick add;
- repeat copies;
- production rollout.

**Out of scope:**
- a people table or contacts;
- sending messages to anyone;
- per-task follow-up times;
- a follow-up history table;
- AI-set waiting fields;
- repeated pushes for late follow-ups.

## Architecture / Approach

The task fields are owner-only synced columns (the S-08/S-10 pattern), validated in `sync.apply_task_change` and in `taskEntity`. One device module, `src/lib/waiting.ts`, holds the rules. The planners, Today and the list use it. The SQL roll-over and postponement trigger get a `waiting_for is null` filter. The push is a second claim kind in `jobs.reminders_due` (`reminder_sends.kind`), sent by `send-reminders` with its own notification.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Data and sync | Fields, setting, merge rules, roll-over/postponement skips | Redefining the large `apply_task_change` without regressions |
| 2. Waiting in the app | Editor field, badge, Today Follow up, Waiting list, planner exclusions, setting | Missing a planner path that still counts waiting tasks |
| 3. Follow-up push | Follow-up claims and notification | Changing the `reminder_sends` unique key in production |
| 4. Quick add and repeats | Parser phrases, repeat copies keep waiting | False positives such as "waiting room" |
| 5. Production and iPhone | Rollout and real push check | — |

**Prerequisites:** S-10 is done (push channel and reminder job live).
**Estimated effort:** ~2–3 sessions across 5 phases.

## Open Risks & Assumptions

- Name matching is case-insensitive only: "Anna" and "Anna K." are two people.
- "Today" for follow-ups is the device's day, like the rest of Today. The push uses the owner's time zone.

## Success Criteria (Summary)

- No waiting task passes its follow-up date without showing on Today and, on the day, as a push.
- The owner's plan and postponement count contain only their own work.
- After a chase, picking the next follow-up takes one tap.
