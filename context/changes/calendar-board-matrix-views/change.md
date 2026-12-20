---
change_id: calendar-board-matrix-views
title: Calendar, board and matrix views (S-08)
status: implementing
created: 2026-12-20
updated: 2026-12-20
archived_at: null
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
