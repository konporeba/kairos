---
change_id: calendar-board-matrix-views
title: Calendar, board and matrix views (S-08)
status: archived
created: 2026-12-20
updated: 2026-12-20
archived_at: 2026-12-20T09:47:10Z
---

## Notes

Roadmap S-08 (FR-020): view tasks as time blocks in the in-app calendar, as a Kanban board, and as an Eisenhower matrix, on web and iPhone (one Home Screen web app, so both come together; every view must work at phone width).

Owner decisions (2026-12-20, planning):
- Kanban columns are a new task status: To do / Doing / Done. Done = completed (both ways): moving to Done completes the task, ticking it off moves it to Done, reopening puts it back in To do. Done shows tasks completed in the last 7 days.
- One "Views" tab (Today, List, Views) with a Calendar / Board / Matrix switcher that remembers the last view.
- Calendar opens on one day (time grid) with a 3-day / week toggle (7 days on wide screens).
- Calendar content: today = the day plan's slots, exactly as Today; other days = meetings and tasks fixed at a time as blocks, plus an all-day row for tasks due that day without a time. No planning of future days (S-09).
- Moving cards: tap chips everywhere, plus drag on wide screens.
- Board and matrix show all open tasks (parent tasks as cards, subtasks counted on the card), with a list filter shared by both.
- Phase order: Views tab + Matrix, then status + Board, then Calendar, then drag, then production.

## Deviations from the plan

- Drag start (review F8): with a mouse or trackpad a card lifts after any 6 px move (any direction, so Q1 → Q3 works); with touch it needs a 300 ms long press. The plan said "horizontal movement or long press"; the aim (columns still scroll) holds.
- Extras (review F9): the list filter has an Inbox option (`openCards(tasks, lists, filter)`, filter = all / inbox / list id); a subtask whose parent is deleted shows as its own card; the board's phone pages have column tabs with counts above them; the week view starts on Monday; cards show "Not synced" like task rows.
- Signatures: `boardColumns(tasks, lists, filter, now)` and `calendarDay(date, { tasks, meetings, plan, now })` (no settings); matrix cards sort undated last.

## Open follow-up (from review)

- F4: undoing an AI change that completed a task restores `completed_at` only, so the task would reopen in its old board column (possibly Doing). Not reachable today (no AI writer of `completed_at`); handle in the slice that lets agents complete tasks (FR-008): undo should also write `board_status: 'todo'` as an owner change.
