# Projects, Goals and Health (S-25) — Plan Brief

> Full plan: `context/changes/projects-goals-health/plan.md`

## What & Why

Tasks belong to projects, projects belong to goals, and each project shows whether it is on track, at risk or stalled (PRD FR-017). You learn that a project won't make its deadline while you can still act, instead of finding out task by task.

## Starting Point

Kairos has lists, folders and tags, but no projects or goals. The ready-by forecast (S-20) answers for one task at a time. The device keeps completed tasks for only 7 days, too short for the 14-day stalled rule. A task's importance comes only from your mark or the AI's.

## Desired End State

The List tab opens your projects grouped by goal, each with a health label and a one-line reason such as "Finishes Wed 4 Feb, deadline Fri 30 Jan". You put tasks in a project from the task, by capturing inside the project, or by ticking existing ones. Today shows a card when a project is at risk or stalled. It all works offline.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Project and list | Separate: a task has a list and, optionally, one project | A project can hold tasks from several lists. |
| Importance | Unmarked tasks in any active project count as important; your Yes or No wins | It is the PRD's rule and gives project work your best hours. |
| Stalled | 14 days without a completion, counted from creation or reopening at the earliest | New projects get a fair start. |
| At risk | Only when the good case misses the deadline; a bad-case miss shows as "tight" | The words mean the same as for promised dates. |
| Stalled and at risk | Shows At risk, with the idle days in the reason | One label, the one with a date at stake. |
| No open tasks | Says so at once, stalled after 14 days | Asks whether to finish the project or add the next step. |
| Waiting on someone | At risk from the last work day before the deadline | Same rule as promised dates. |
| Placement | List tab, plus a card on Today | Problems come to you without a new tab. |
| Linking | By hand only, no AI and no typed shortcut | Keeps the slice small and every link yours. |
| Completing a project | Asks when tasks are open, and leaves them open | Never changes a task without you. |
| Goals | Name, optional date, projects and their counts | Covers the PRD, which defines health for projects only. |

## Scope

**In scope:** projects, goals and the task link, synced; whole-project forecast; health with a reason; projects, project and goal screens; importance from projects; the card on Today.

**Out of scope:** AI linking, health for goals, push notifications, project names on task rows, progress bars, project reports (S-26), templates, nested projects.

## Architecture / Approach

Two small synced tables and `tasks.project_id` follow the lists pattern. A database trigger keeps each project's last completion. The device computes health from that and from a group version of the S-20 forecast. The sync engine marks tasks in active projects, and the one priority function reads that mark, so every planner and view follows.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Data and sync | Tables, trigger, sync, actions with Undo | The trigger missing a completion that arrives out of order |
| 2. Health rules | Group forecast and labels, fully tested | Two projects both claiming the same free hours |
| 3. Screens and linking | Everything you use to run projects | Linking feels slow if it takes too many taps |
| 4. Priority | Project tasks count as important | Your day and week plans change noticeably |
| 5. Card on Today | At-risk and stalled projects on Today | Today slows down with many projects |

**Prerequisites:** S-20 (done). The migration must reach production before the web build.
**Estimated effort:** five phases, with checks by you after phases 3, 4 and 5.

## Open Risks & Assumptions

- **Competing projects:** a project due sooner takes free time first, even when its tasks are undated. You weren't asked about this; without it, two projects could both look on track on the same hours.
- Deadlines more than 8 weeks away can only be checked once the work ends within 8 weeks. Until then the project reads "Too far ahead to check".
- Finish dates are only as good as task lengths. Projects with few timed tasks will often read "tight".
- Small chores in a project also become important until you mark them No.
- A weekly repeating task keeps its project from ever showing as stalled.

## Success Criteria (Summary)

- Each project's label and reason match what you would conclude from its tasks and calendar.
- A project that can't make its deadline, or has gone quiet, shows on Today without you looking for it.
- Project tasks stop being suggested for deletion, and your own marks still win.
