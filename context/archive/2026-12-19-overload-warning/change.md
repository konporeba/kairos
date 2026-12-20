---
change_id: overload-warning
title: Overload warning with deferral suggestions (S-07)
status: archived
created: 2026-12-19
updated: 2026-12-20
archived_at: 2026-12-20T07:51:49Z
---

## Notes

Roadmap S-07 (FR-023): warn the owner when a day or week holds more work than available hours, with concrete suggestions of what to defer.

Owner decisions (2026-12-19, planning): today is overloaded when anything doesn't fit; the week is the rolling next 7 days, checked by deadline; work days become a setting (default Mon–Fri); only open tasks due in the window count (undated excluded); suggest Q4 (or delete), then Q3, then Q2, never Q1/fixed/pinned/timed-due; defer to the first work day with room, counted as a postponement; banner at the top of Today.

Plan approved by the owner on 2026-12-19.

### Deviations from the plan (impl-review 2026-12-20, F10)

- One `overloadOf(input, plan?)` returns `{ day, week }` instead of separate `dayOverload` / `weekOverload`: the week check runs after today's suggested deferrals are taken out.
- Today's tasks that don't fit carry to the next work day in the 7 days, not to tomorrow (weekends have no time).
- No day warning once the work day is over: the list then reads "Left for tomorrow", and the warning and the list never disagree.
- The week line reports the due and free totals at the first failing day; the "largest difference" rule is unused.
- Defer (`deferFields`): a task due by the target day has its due date moved (a postponement), plus its start date when that would keep it on Today; a task due later, or undated, only has its start moved (F1). Moving a start clears an old start time (F9).
- Best-hours fillers count as free time in the week check (F2); a suggestion stays only if it reduces what is left over (F3).

### Accepted behaviour (impl-review 2026-12-20)

- F7: if no work day falls in the next 6 days, today's overflow drops out of the week check; on a non-work day, today still counts its full work window (Today plans every day).
- F8: subtasks count alongside their parents, as in the day plan; a shared rule is its own change.

### Open follow-up

- F4: Defer has not been seen reaching a server (local session was stale; iPhone check 4.2 waived). Do one Defer on the iPhone when the banner next shows and confirm the task shows ↻1.
