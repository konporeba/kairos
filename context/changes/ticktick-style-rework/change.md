---
change_id: ticktick-style-rework
title: TickTick-style rework and TickTick import
status: in-progress
created: 2026-12-25
updated: 2026-12-25
---

## Notes

The owner found Kairos too complicated to navigate and asked for it to work like TickTick, their current task app: the same placement of features, a simpler task page with the rest under ⋯, and an import of their TickTick lists, tags and open tasks to see the real workload. Every Kairos feature stays; most moved. No product rule changed: capture still saves before any AI step, the AI never overwrites what the owner set, and every write goes through the existing sync engine. No database or edge-function change.

### Navigation

- **Tabs**: Tasks, Calendar, Matrix, Habits, plus Ask (chat). Phone: a flat bottom bar. Wide (≥ 960 px): a 76 px icon rail with Search (⌘K), the sun/moon toggle and Settings.
- **Tasks tab** (`src/app/(tabs)/index.tsx`) is TickTick's list screen: smart lists (Today, Tomorrow, Next 7 days, Inbox, All, Waiting for, Completed), then folders and lists, then tags, in a drawer (☰) on the phone and a sidebar on wide screens (`src/components/list-nav.tsx`). "More" there opens Projects & goals, Meeting notes, Weekly review, Reports and AI activity; the footer holds Settings and Import from TickTick. The list in view is in the address (`/?list=today|inbox|all|waiting|completed|list:<id>|tag:<id>`); the logic is pure and tested in `src/lib/smart-lists.ts`.
- **⋯ on a list**: group by date, priority, list or person (Waiting for), board view (To do · Doing · Done, lists only), hide completed, hide details, Sort with AI, Edit list / tag. Kept per device and list (`kairos-task-view`).
- **Today** shows its tasks first. Above them, one row of chips: the AI day plan (ready to approve, wrap up, or approved), follow-ups due (tap to open their 2/3/7-day actions), and the weekly review when it is due. Job warnings, the time-zone prompt and fired reminders stay as cards; they show only when needed.
- **Day plan** moved to `/plan` (one tap from Today's chip or the Calendar tab). `/?wrapup=1` still opens the wrap-up, so push links keep working; `/waiting` and `/lists/<id>` redirect into the Tasks tab.
- **Capture bar**: placeholder names the list in view, and a capture there goes to that list or tag (Tomorrow adds "tomorrow"). While typing, a toolbar offers Date, Priority, List and Tag; each writes the same plain-language words the parser already reads, so the preview and save path are unchanged.

### Task row and task page

- **Row**: a priority-coloured check circle, the title, and on the right the date (red when overdue) with repeat and reminder icons. One quiet details line: list, waiting for, checklist and subtask progress, notes, tags. The postpone badge shows on a row only for chronic postponers (3+, FR-028); the task page shows every count.
- **Task page** (`src/app/task/[id].tsx`): top bar with Back, the list chip (move to list) and ⋯. Under it the check circle, the date chip (due date, reminders, repeat and start in one sheet) and the priority flag; then the title, notes, checklist, subtasks, tags, and one tappable line for each detail that has a value (waiting for, start, duration, project, postponements, keywords). Everything else is in ⋯: Break down with AI, Ask Kairos, Research, Sort with AI, Waiting for, Duration/estimate/timer, Project, Keywords, Attachments, Delete. AI suggestions, stuck-task decisions, the task's source and photo reading still show at the top when they apply.
- **Autosave** replaces the Save button: 0.6 s after the last edit, sending only the fields that changed (an edit synced in from another device or the AI is not reverted). While the date or waiting sheet is open nothing saves, so a half-typed date is never recorded as a postponement; it saves once on Done. Leaving the page saves too.
- **Priority sheet** names the quadrants in TickTick terms (High = urgent and important, Medium = important, urgent-not-important, Low = not important, Not set = Kairos decides), with coloured flags.

### Import from TickTick (S-03, FR-019)

- Settings → Connections → Import from TickTick (also `/account?import=1`, linked from the list drawer and the ⌘K palette). The owner picks the TickTick backup file (Settings → Account → Backup & Restore → Generate backup, a .csv); nothing connects to TickTick.
- Preview: each TickTick list with its open-task count and whether it already exists in Kairos; untick a list to leave it. 💼WORK MEETINGS starts unticked (meetings come from screenshots, FR-035). The summary says what will be added and what stays behind (completed, TickTick notes, unticked lists, already in Kairos).
- What comes over (`src/lib/ticktick-import.ts`, pure and tested): folders, lists, tags (matched to existing ones by name), open tasks and subtasks (deeper levels hang under the top-level task), notes, `- [ ]`/`- [x]` lines as a checklist, start/due dates and times in the task's own zone (a same-day timed range becomes a time and a duration; all-day ranges end exclusive), reminders TickTick and Kairos share, repeats Kairos can follow (anything else is dropped with a line in the notes), and TickTick priority as Eisenhower marks (high → important + urgent, medium → important, low → not important; urgency otherwise comes from the due date). TickTick notes (some hold credentials) and completed tasks are never imported.
- Saved as the owner's own edits through the sync engine (`importRows`, in steps of 100), so the AI only fills what TickTick left empty (keywords, unset priority) and never changes what came over. Each task keeps TickTick's "Created Time" as its capture time (else the backup's date), so an imported backlog does not land in Today or get a start date when the day is closed (S-22).
- Importing again adds only what is new (same parent, title and due date). Undo import deletes everything that import added.

### Second round: TickTick's date picker, row menu and three columns

The owner asked for as much of TickTick as fits: its layout, the task's settings, and how dates, duration, reminders and repeats are picked. No product rule changed; still no database or edge-function change (the repeat format the server reads is unchanged, and `_shared/recurrence.ts` stays a byte-identical copy).

- **Date picker** (`src/components/date-picker.tsx`, logic in `src/lib/date-picker.ts`): one sheet with Date and Duration tabs, like TickTick. Date: Today / Tomorrow / Next week / Next month icons, a month calendar (Monday first), then Time, Reminder and Repeat rows. Duration: All day, start and end day and time. Reminder: TickTick's presets for timed and all-day tasks, up to 3, or typed. Repeat: Daily, Weekly on the day, Every weekday, Monthly on the day, Monthly on the nth weekday (and the last), Yearly, Repeat from due or completion, and Custom (every N days/weeks/months/years, weekdays, day N or nth weekday of the month, ending never, on a date, or after N times). It is used by the task page's date chip, the row menu's Pick…, and the capture bar's Date button. OK saves once (`whenEdit` sends only what changed, so a repeat keeps its anchor unless its due day or rule changed). A picked date in quick add replaces the date words in the text; a date typed afterwards wins.
- **Repeats**: monthly on the nth weekday (`BYDAY=2WE`, `-1MO`) is new in `src/lib/recurrence.ts`. "Ends after N times" is stored as the end date it comes to.
- **Row menu** (`src/components/task-menu.tsx`): long-press a task, or right-click it on the web. It offers date (Today, Tomorrow, Next week, Pick…), the four priority flags, Open, Move to, Tags, Duplicate, Copy link (web) and Delete with Undo. A single host sits in the signed-in root.
- **Three columns** on the Tasks tab from 1180 px (not on the board): lists | tasks | the open task (`?task=<id>`). The pane is the task page itself (`src/components/task-detail.tsx`, also used by `/task/[id]`).
- **Task page ⋯**: Duplicate (copies fields, checklist and open subtasks; Undo removes the copy) and Copy link (web). Postponements open their history.
- **Lists**: ⋯ → Sort by Date, Priority or Title, per device and list. Next 7 days has one section per day ("Wednesday, 30 Dec"). Completed and Trash moved under the lists and tags. **Trash** shows tasks deleted in the last 30 days with Restore (subtasks deleted with a task come back with it). Deleted tasks are still kept, so nothing is lost for good.
- **TickTick import fixes** found with the real backup: repeats written without `RRULE:` and bare reminder durations (`-PT5M`, `PT0S`, several to a cell) are read. YEARLY, nth-weekday, COUNT and TT_WORKDAY repeats are kept (COUNT and work-day shifts add a note). Importing the same backup again fills in repeats and reminders on tasks imported earlier that have none (undoable).

### Third round: full width, the calendar, icons and the shell

The owner asked for TickTick's calendar, popups next to the pointer, a floating task window, interface icons for lists and tags, every place inside the app shell, and pages at full width. **One rule changed** (owner's TickTick meaning, see below), and this round adds a migration and an edge-function change.

- **A task's time is when it happens.** A due time is no longer a deadline: `fixedTimeOn` (`src/lib/day-plan.ts`) fixes a task at its start time, or at its due time on a due day it does not start before ("dentist 3pm" is at 3pm). The day plan, the week plan (such a task is kept at its time, never proposed for another day) and the calendar use it. A task over several days keeps its due time as a deadline.
- **Calendar** (`src/components/calendar-view.tsx`, maths in `src/lib/calendar-grid.ts`): the window's full height and width; Day / 3 days / Week (Monday first, ISO week number), Today and ‹ ›; an all-day row where tasks over several days are bars; zoom with − / + or Ctrl/⌘ and the wheel (kept per device). Blocks have a tick and are tinted by priority; ✦ and a dashed edge mark what the AI plan placed. On the web: drag on the grid to add a task for that time (a click adds 30 minutes), drag a block to move it, drag its lower edge to change its length (`moveFields`: a start time moves the start, a due time the due day and time, a planned task gets that time). A phone taps to add. Day plan and Plan 7 days lead the toolbar.
- **Matrix**: four fixed quadrants, 2×2 on every screen, each scrolling inside (`TaskScreen fill`); compact rows with a tick; a day filter (any, today and next 7 days with overdue, tomorrow, no date, a picked day: `onDays` in `src/lib/views.ts`); right-click or long-press moves a task to another quadrant.
- **Full width**: no page is capped at 760 px. The Tasks list fills the window; its task pane shows only while a task is open and is resized by dragging its edge (kept per device). Settings, Reports and the day plan sit in two columns from 1100 px (`TwoColumns`).
- **Floating task window**: outside the Tasks tab, a task opens over the page near the pointer on a wide window (`TaskPeekHost`); a phone still opens its page. Menus and the date picker open beside the pointer (`Sheet anchored`).
- **Icons**: lists and tags show an interface icon (Lucide, `src/lib/list-icons.ts`) instead of a dot, guessed from the name or an emoji until the owner picks one, and their names without the emoji. Right-click or long-press a list, tag or folder in the sidebar for Edit (name, icon, colour, folder) or Delete (`ItemEditor`). New columns `lists.icon` and `tags.icon`.
- **One shell**: Plan, Projects, Meetings, Review, Reports, AI activity, the chat, folders and habit pages sit inside the tabs, so the rail (wide) or bar (phone) stays; the rail lists them all, Settings once at its foot. The Tasks sidebar no longer repeats them on a wide window; on a phone its drawer still does. Import from TickTick is in Settings only ("for now").
- **Meeting notes (prod bug)**: tasks for the owner landed in Waiting for when the notes wrote the owner's name differently. Settings → Connections → Your names in meetings (`owner_settings.owner_names`, up to 8; the AI may not change it) feeds the meeting-notes reader, which now treats any of those names, a shortened last name ("Konrad P.") or the first name alone (when no one else has it) as the owner, and never makes such an item a waiting-for. Tasks already waiting for one of those names can be made the owner's in one tap there, with Undo (an owner edit; nothing is changed on the server directly).
- **Notes** grow with their text. **Subtasks** are full tasks: each row in its parent has a date button (date, time, length, reminders, repeat), and they show in the calendar at their time.
- **Local data**: the seed tasks and tags (deep-work, calls, errands, finance) were soft-deleted on the local stack only.

**Deploy order**: apply migration `20270123090000_ticktick_round_three.sql`, deploy the `meeting-notes` function, then the web app (the app writes `icon` and `owner_names`, which the old server functions refuse).

### Verification

`npx expo lint`, `npm run typecheck`, `npm test` (62 suites, 996 tests), `npm run test:functions` (292), `npm run test:db` (1151), `npm run build:web`. Third round: `npm test` (68 suites, 1020 tests), `npm run test:functions` (295), `npm run test:db` (1160), lint, typecheck and the web build pass. In the browser at 1440 px and 390 px: the calendar (week, 3 days, day; drag to add, move and resize a test task, then removed; Ctrl+wheel zoom), the matrix with its floating task window, the Tasks pane and its resize, the sidebar's right-click menu, Settings, Reports and the day plan in two columns, and the chat inside the shell. In the browser on the local stack (phone 390 px and desktop 1280 px): Today, the drawer, list menu, task page with each sheet, Settings import (preview, import, re-import adds nothing, Undo import), Calendar and Matrix tabs. A sample backup checked that times convert to Europe/Warsaw, reminders, checklist, subtask, tags and flags arrive, and Today's count does not change. Second round at 1280 px and 390 px: Next 7 days by day, the task pane, the row menu (right-click and long-press), the quick-add picker (Date and Duration tabs, picked Tomorrow shown on the chip), Sort by, and Trash.

### Open (owner)

- Import the real TickTick backup on the deployed app and check the lists, repeats and reminders against TickTick.
- S-25 review F3: with the imported tasks, check that Today and a project's Add tasks stay smooth.
- On the iPhone Home Screen: the drawer, sheets and capture toolbar with the keyboard open.
- Set Your names in meetings on production, then use "Make them yours" for the tasks that landed in Waiting for.
- Check the day plan with due times now fixed at their time: a task that was a deadline ("report by 11") now needs a start time or no time.
