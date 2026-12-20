# Calendar, Board and Matrix Views (S-08) Implementation Plan

## Overview

Add the three task views FR-020 still lacks — an in-app calendar of time blocks, a Kanban board and an Eisenhower matrix — under one new **Views** tab. They read existing data; the only data change is a task status (to do / doing) for the board. The calendar is the surface S-09 will later fill with the AI week plan.

## Current State Analysis

- Two tabs, Today and List (`src/app/(tabs)/_layout.tsx`), JavaScript tabs on the web build. Today renders the day plan (`buildDayPlan`, `src/lib/day-plan.ts`) with `PlanSlot` rows; List navigates folders, lists and tags.
- Every task already has a quadrant from `quadrantOf` (`src/lib/priority.ts:43`): important = `important === true`; urgent = marked `urgent`, else overdue or due within ~2 working days, and an explicit `urgent: false` wins. Owner edits are stamped `owner` and beat AI values (F3 rule; `taskEntity.mayApply`, `src/lib/tasks.ts:239`; server `sync.apply_task_change`, `supabase/migrations/20261219120000_ai_sort_review_fixes.sql:45`).
- Tasks have no status. Completion is `completed_at`, set through `useTasks().complete` (`src/lib/sync-engine.ts:573`) and `useCompleteTask` (`src/hooks/use-complete-task.ts`), which also offers to complete open subtasks.
- Only today has planned time slots. Future days know meetings (kept on the device from `firstKeptDay`, `src/lib/meetings.ts`), tasks fixed at a time (start date + start time) and tasks due that day.
- `react-native-gesture-handler` ~3.3 and `react-native-reanimated` 4.7 are dependencies but unused in `src/`.

## Desired End State

- Tabs: **Today, List, Views**. Views has a Calendar / Board / Matrix switcher at the top and opens on the last view used.
- **Matrix**: open parent tasks in four quadrants (2×2 on wide screens, stacked on a phone), each card with title, due date and subtask count; chips Q1–Q4 move a card by setting importance and urgency as the owner's choice. A list filter (All lists / one list) is shared with the board.
- **Board**: columns To do / Doing / Done. Done = tasks completed in the last 7 days. Chips move a card; moving to Done completes it (with the usual "complete subtasks too?" prompt), ticking a task off anywhere moves it to Done, reopening puts it in To do.
- **Calendar**: a day time grid (scrolled to the work day) with ‹ › and Today; a toggle shows 3 days on a phone or 7 on a wide screen. Today shows the day plan's slots exactly as Today does; other days show meetings and fixed-time tasks as blocks and an all-day row with tasks due that day without a time. Tapping a block opens the task (or the meeting editor).
- On wide screens cards can also be dragged between columns and quadrants.
- Everything works offline from the device's data, like Today.

### Key Discoveries:

- A field the device may sync must be listed in `sync.apply_task_change`'s `allowed` array, in `taskEntity` (`columns`, `fromRow`, `fieldToKey`, `create`, `normalise`) and covered by `mayApply`; the migration redefines the function (copy the latest definition from `20261219120000_ai_sort_review_fixes.sql`, change only the field list and the status check).
- Quadrant moves must write both `important` and `urgent` explicitly (`false`, not `null`), or a due-soon task would stay urgent after "move to Q2".
- The day plan is pure and already re-run every minute on Today (`useNow`); the calendar's today column reuses it so the two screens never disagree.

## What We're NOT Doing

- No planning of future days in the calendar (S-09 builds the week plan); future days show only meetings, fixed-time tasks and the all-day row.
- No editing by dragging blocks in the calendar (moving times, resizing); tap opens the task.
- No custom columns, swimlanes or WIP limits on the board; no board per list.
- The AI never sets or changes the status.
- No status shown on Today or List rows (only on the board).
- No new native code or extra packages beyond what is installed; no external calendar.

## Implementation Approach

Pure selectors in `src/lib/` (unit-tested), thin screens in `src/components/` and one route. The switcher is a segmented `Choice` at the top of the Views screen; the chosen view and list filter live in the screen and are remembered for the session via a route param. Phones get chips; wide screens (≥ 768 px, `useWindowDimensions`) also get drag.

## Critical Implementation Details

- **Status and completion**: the stored status only holds `todo` / `doing`; Done is `completed_at` within the last 7 days by the device's day. Reopening (`complete(id, false)`) must also write `board_status: 'todo'` in the same change, so a reopened task never reappears in Doing by surprise.
- **Drag on the web build**: gesture-handler needs a `GestureHandlerRootView` at the app root; read the Expo SDK 58 docs for gesture-handler and reanimated on web before writing it (AGENTS.md). Drag must not block vertical scrolling of a column (activate on horizontal movement or long press).

## Phase 1: Views tab and matrix

### Overview

The Views tab with its switcher and the list filter, and the Eisenhower matrix with Q1–Q4 chips.

### Changes Required:

#### 1. Tab and route

**Files**: `src/app/(tabs)/_layout.tsx`, `src/app/(tabs)/views.tsx` (new)

**Intent**: A third tab "Views" with a Calendar / Board / Matrix switcher (Board and Calendar show "coming soon" until their phases) and the shared list filter.

**Contract**: route `/(tabs)/views?view=matrix|board|calendar&list=<id>`; default view = last used this session, else Matrix.

#### 2. Matrix selectors

**File**: `src/lib/views.ts` (new)

**Intent**: Which tasks each view shows and how a quadrant move is written.

**Contract**: `openCards(tasks, listId|null)` → open, non-deleted parent tasks (subtask counts attached); `byQuadrant(cards, now)` → `{1..4: Card[]}` in Today's order; `quadrantFields(q)` → `{ important: boolean, urgent: boolean }` (both explicit).

#### 3. Matrix screen

**File**: `src/components/matrix-view.tsx` (new)

**Intent**: Four quadrants with labels (`QUADRANT_LABEL`) and counts; each card shows title, due date, subtask count and chips for the other three quadrants; tapping the title opens the task. 2×2 at ≥ 768 px, stacked below.

**Contract**: a chip calls `update(task.id, quadrantFields(q))` (owner change).

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- The Views tab opens on the matrix; tasks sit in the quadrants Today's badges show
- A Q2 chip on a task due tomorrow moves it to Q2, and it stays there after reload
- The list filter shows only that list's tasks
- On a phone the quadrants stack; on a wide window they form a 2×2 grid

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Status and board

### Overview

A synced task status and the To do / Doing / Done board.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261223090000_board_status.sql` (new)

**Intent**: Store whether an open task is being worked on.

**Contract**: `tasks.board_status text not null default 'todo' check (board_status in ('todo','doing'))`; `sync.apply_task_change` redefined from its latest version with `board_status` added to `allowed`, and a change with source `ai` that carries `board_status` refused (22023).

#### 2. Database tests

**File**: `supabase/tests/board_status.test.sql` (new)

**Contract**: default `todo`; an owner change to `doing` applies; an older change loses; a bad value is refused; an AI change carrying `board_status` is refused; another owner cannot change it; `rls_guard` still passes.

#### 3. Device

**Files**: `src/lib/tasks.ts`, `src/lib/sync-engine.ts`, `src/lib/views.ts`, tests

**Intent**: The task entity carries `boardStatus`; reopening a task writes `board_status: 'todo'` with `completed_at: null`; selectors place cards in columns.

**Contract**: `Task.boardStatus: 'todo' | 'doing'`; `boardColumns(cards, completedRecently, now)` → `{ todo, doing, done }` with Done = completed in the last 7 days (device day), newest first.

#### 4. Board screen

**File**: `src/components/board-view.tsx` (new)

**Intent**: Three columns (side by side on wide screens, swipeable pages on a phone) with counts; cards show title, quadrant, due date, subtask count and chips (→ To do / → Doing / → Done). → Done goes through `useCompleteTask` (prompt for open subtasks); leaving Done reopens.

**Contract**: uses the shared list filter; tapping a title opens the task.

### Success Criteria:

#### Automated Verification:

- Database tests pass: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Moving a card to Doing keeps it there after reload
- Moving a card to Done ticks it off (Today shows it done); ticking a task off on Today puts it in Done
- Moving a card out of Done reopens it into the chosen column
- On a phone the columns are pages you can swipe between

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Calendar

### Overview

The in-app calendar: one day or several, as a time grid with blocks and an all-day row.

### Changes Required:

#### 1. Calendar selectors

**File**: `src/lib/calendar-view.ts` (new)

**Intent**: Blocks per day without inventing a plan for future days.

**Contract**: `calendarDay(date, { tasks, meetings, settings, plan, now })` → `{ allDay: Task[], blocks: Block[] }`. For today: the `buildDayPlan` slots (meetings, placed tasks, fixed, pinned, fillers marked) and an all-day row of tasks that don't fit; for other days: meetings and open tasks fixed at a time that day as blocks, and open tasks due that day without a fixed time in the all-day row. `layoutColumns(blocks)` assigns side-by-side columns to overlapping blocks.

#### 2. Calendar screen

**File**: `src/components/calendar-view.tsx` (new)

**Intent**: A time grid scrolled to the work day start (hours 00–24, work hours shaded), ‹ › and Today, and a 1-day / multi-day toggle (3 days below 768 px, 7 above). A block shows time and title (meetings styled apart); tapping opens the task or the meeting editor. A now-line on today.

**Contract**: reads the same inputs as Today (`useTasks`, `useNow`, `planFor`).

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Today's column shows the same tasks at the same times as Today
- A future day shows its meetings, a task fixed at a time, and tasks due that day in the all-day row
- The 3-day / week toggle and ‹ › Today move as expected; overlapping blocks sit side by side
- Tapping a block opens the task (or the meeting)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Drag on wide screens

### Overview

Drag cards between board columns and matrix quadrants on wide screens; chips stay.

### Changes Required:

#### 1. Drag

**Files**: `src/app/_layout.tsx` (root `GestureHandlerRootView`), `src/components/draggable-card.tsx` (new), `board-view.tsx`, `matrix-view.tsx`

**Intent**: Long-press or horizontal drag lifts a card; dropping on a column or quadrant applies the same change as its chip; on phones (< 768 px) drag is off.

**Contract**: drop targets measured per column/quadrant; drop outside any target does nothing; the chip path is unchanged.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On a wide window, dragging a card to Doing or to Q1 moves it, as the chip does
- Columns still scroll vertically while drag is available
- On a phone width, drag is off and chips work

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Production and iPhone checks

### Overview

Ship with the owner's approval and check on the iPhone.

### Changes Required:

#### 1. Deploy

**Intent**: Apply the migration and push the web app.

**Contract**: `npx supabase db push --remote --dry-run` shown first; then `db push` and `git push origin main` (CI deploys), each only after the owner's yes. Existing tasks get `todo`.

### Success Criteria:

#### Automated Verification:

- CI passes on main

#### Manual Verification:

- On the iPhone, the three views open from the Views tab and a chip move syncs to the web
- The calendar's today matches Today on the iPhone

---

## Testing Strategy

### Unit Tests:

- `views.ts`: open parent cards only, subtask counts, list filter; quadrant grouping matches `quadrantOf`; `quadrantFields` writes explicit booleans (a due-soon task moved to Q2 is Q2); board columns, Done window of 7 days, reopened tasks in To do.
- `calendar-view.ts`: today equals the day plan's slots; future days only meetings, fixed tasks and the all-day row; completed/deleted tasks excluded; overlap columns.
- Task entity: `boardStatus` default, merge, reopen writes `todo`.

### Integration Tests:

- pgTAP for the status field and the AI refusal.

### Manual Testing Steps:

1. Matrix: move a due-tomorrow task to Q2; reload; it stays.
2. Board: Doing, Done (ticks it off), back to To do (reopens).
3. Calendar: compare today with Today; check a future day with a meeting and a fixed task.
4. Wide window: drag a card; phone width: chips only.

## Performance Considerations

Selectors run on every change and every minute like the day plan; group tasks once per render (one pass) rather than filtering per column. The 7-day calendar runs `buildDayPlan` only for today.

## Migration Notes

Additive column with a default; existing tasks become `todo`. The redefined `sync.apply_task_change` must keep every behaviour of its latest version.

## References

- Day plan: `src/lib/day-plan.ts`, Today: `src/app/(tabs)/index.tsx`
- Quadrants: `src/lib/priority.ts`
- Task sync: `src/lib/tasks.ts`, `supabase/migrations/20261219120000_ai_sort_review_fixes.sql`
- Prior slice: `context/archive/2026-12-18-ai-day-plan/`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Views tab and matrix

#### Automated

- [x] 1.1 Unit tests pass — 13b5304
- [x] 1.2 Type checking passes — 13b5304
- [x] 1.3 Linting passes — 13b5304
- [x] 1.4 Web build succeeds — 13b5304

#### Manual

- [x] 1.5 Views opens on the matrix with the right quadrants — 13b5304
- [x] 1.6 A Q2 chip moves a due-tomorrow task and it stays after reload — 13b5304
- [x] 1.7 The list filter works — 13b5304
- [x] 1.8 Quadrants stack on a phone and form a grid on a wide window — 13b5304

### Phase 2: Status and board

#### Automated

- [x] 2.1 Database tests pass — 78b1397
- [x] 2.2 Unit tests pass — 78b1397
- [x] 2.3 Type checking passes — 78b1397
- [x] 2.4 Linting passes — 78b1397
- [x] 2.5 Web build succeeds — 78b1397

#### Manual

- [x] 2.6 Doing survives a reload — 78b1397
- [x] 2.7 Done ticks the task off, and ticking off on Today puts it in Done — 78b1397
- [x] 2.8 Moving out of Done reopens the task — 78b1397
- [x] 2.9 Columns are swipeable pages on a phone — 78b1397

### Phase 3: Calendar

#### Automated

- [x] 3.1 Unit tests pass — d8e8eda
- [x] 3.2 Type checking passes — d8e8eda
- [x] 3.3 Linting passes — d8e8eda
- [x] 3.4 Web build succeeds — d8e8eda

#### Manual

- [x] 3.5 Today's column matches Today — d8e8eda
- [x] 3.6 A future day shows meetings, fixed tasks and the all-day row — d8e8eda
- [x] 3.7 Toggle and day navigation work; overlaps sit side by side — d8e8eda
- [x] 3.8 Tapping a block opens the task or meeting — d8e8eda

### Phase 4: Drag on wide screens

#### Automated

- [x] 4.1 Unit tests pass — aa10d57
- [x] 4.2 Type checking passes — aa10d57
- [x] 4.3 Linting passes — aa10d57
- [x] 4.4 Web build succeeds — aa10d57

#### Manual

- [x] 4.5 Dragging on a wide window moves a card like its chip — aa10d57
- [x] 4.6 Columns still scroll vertically — aa10d57
- [x] 4.7 Drag is off at phone width and chips work — aa10d57

### Phase 5: Production and iPhone checks

#### Automated

- [x] 5.1 CI passes on main — b0d3871

#### Manual

- [x] 5.2 iPhone: the three views open and a chip move syncs to the web — b0d3871
- [x] 5.3 iPhone: the calendar's today matches Today — b0d3871
