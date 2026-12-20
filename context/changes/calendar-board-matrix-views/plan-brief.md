# Calendar, Board and Matrix Views (S-08) — Plan Brief

> Full plan: `context/changes/calendar-board-matrix-views/plan.md`

## What & Why

FR-020 asks for Today, List, Calendar, Kanban and Eisenhower views; Kairos has the first two. S-08 adds the other three under one Views tab, so the owner can see time blocks, work in progress and priorities at a glance. The calendar is also the surface S-09's AI week plan will fill.

## Starting Point

Two tabs (Today, List). Today's day plan places tasks in time slots; every task already has a quadrant; meetings and fixed-time tasks are known for future days. Tasks have no "in progress" status.

## Desired End State

Tabs Today, List, Views. Views switches between a matrix (Q1–Q4 chips set priority as the owner's choice), a board (To do / Doing / Done, where Done means ticked off), and a calendar (one day or 3/7 days; today = the day plan, other days = meetings, fixed-time tasks and an all-day row). Wide screens can also drag cards. Works offline, on web and iPhone.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Kanban columns | New status To do / Doing / Done | Shows real work in progress, which no other view shows |
| Done vs ticking off | Same thing, both ways; Done = last 7 days | The board never disagrees with Today or List |
| Navigation | One Views tab with a switcher | Keeps the phone tab bar uncluttered |
| Calendar range | Day, with a 3-day / week toggle | Readable on a phone; week layout ready for S-09 |
| Calendar content | Today = plan; other days = fixed + all-day row | Never invents a plan for future days (S-09's job) |
| Moving cards | Chips everywhere, drag on wide screens | Reliable on iPhone Safari, fluid on desktop |
| Which tasks | All open parent tasks, list filter shared | Nothing hidden, including undated Q2 work |
| Order | Matrix → Board → Calendar → Drag | Smallest risk first; the one migration lands alone |

## Scope

**In scope:** Views tab and switcher; matrix with quadrant chips; task status + board; calendar day/3-day/week; drag on wide screens; production deploy.

**Out of scope:** planning future days; editing times by dragging calendar blocks; custom columns or WIP limits; AI touching status; status on Today/List rows; new packages; external calendars.

## Architecture / Approach

Pure selectors (`src/lib/views.ts`, `src/lib/calendar-view.ts`) feed three components (`matrix-view`, `board-view`, `calendar-view`) on one route (`/(tabs)/views`). One migration adds `tasks.board_status` (todo/doing) to the generic sync, refused when sent by the AI. Today's calendar column reuses `buildDayPlan`, so it always matches Today.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Views tab + matrix | Tab, switcher, list filter, matrix with chips | Quadrant moves must write explicit booleans |
| 2. Status + board | Migration, synced status, board | Redefining the task merge without losing behaviour |
| 3. Calendar | Day / 3-day / week time grid | Layout of overlapping blocks at phone width |
| 4. Drag (wide screens) | Drag between columns and quadrants | Gesture library on the web build vs scrolling |
| 5. Production | Migration + deploy, iPhone checks | — |

**Prerequisites:** S-04/S-05 done (quadrants, day plan, meetings).
**Estimated effort:** ~3–4 sessions across 5 phases.

## Open Risks & Assumptions

- Drag uses the installed gesture-handler/reanimated on the web build; if it fights page scrolling on wide screens, chips remain the fallback.
- Future days look sparse until S-09 plans the week (accepted).

## Success Criteria (Summary)

- The owner opens Views on the iPhone and sees the matrix, board and calendar of their real tasks.
- Moving a card (chip or drag) changes the task everywhere, synced.
- The calendar's today always matches Today.
