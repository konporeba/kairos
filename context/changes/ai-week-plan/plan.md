# AI Week Plan (S-09) Implementation Plan

## Overview

Give the owner a plan for the next 7 days, with tasks placed by Eisenhower priority into each work day's free time, reviewed on a Week plan screen and approved in one tap (FR-022). Approving sets each planned task's **start date** to its day, so the task shows on that day's Today and as a block on that day in the in-app calendar. Times are only a preview: each morning the day plan places the day's tasks around that day's meetings, as it does today. No external calendar is read or written (PRD Non-Goals).

## Current State Analysis

- The day planner `buildDayPlan` (`src/lib/day-plan.ts:144`) is pure and rule-based and plans **today only**. It places, in order: meetings and tasks fixed at a time, pins, the approved order, then by rule (due at a time today, Q1, Q2 in best hours, Q3, Q4), and finally undated Q2 tasks filling free best hours (`src/lib/day-plan.ts:272-296`). Each task takes one free gap and is never split. A task with no duration counts as 30 minutes (`DEFAULT_TASK_MINUTES`). The gap code (`subtract`, `firstFit`, `place`/`pick`) is private to the function.
- Today shows a task when its start date or due date is today or earlier, or when it was captured today with neither date (`todayTasks`, `src/lib/tasks.ts:347-355`). A task with a **future start date and a future (or no) due date stays off Today until the start date**, then stays on Today until done. So setting a start date is enough to put a task on a chosen day.
- The owner's per-day choices live in `day_plans` (`src/lib/day-plans.ts`; `sync.apply_day_plan_change`, `supabase/migrations/20261219090000_day_plan.sql:227`). Synced entities are registered in `src/lib/entities.ts` and `EntityName` (`src/lib/sync-model.ts:11`), and changes reach the server through `public.apply_changes`. Its latest definition is `supabase/migrations/20261219090000_day_plan.sql:293`.
- S-07 (`src/lib/overload.ts`) already computes a future day's free time (`dayCapacity`: work days, meetings, tasks fixed at a time). It carries today's overflow into the next work day and finds the "first work day with room". Work days are a setting (`isWorkDay`, `src/lib/settings.ts:50`).
- The calendar (`src/lib/calendar-view.ts`) shows today as the day plan. Other days show meetings, fixed-time tasks and an all-day row of tasks **due** that day. Tasks that only have a start date that day **are not shown at all**. The file says outright that future days are S-09's job. `src/components/calendar-view.tsx` has Day and 3-days/Week modes (the Week mode starts on Monday, on wide screens).
- The S-06 postponement trigger counts only owner moves of a **due date** to a later day, so writing start dates never counts as a postponement.
- `UndoToast` (`src/components/undo-toast.tsx`) is the app-wide undo pattern. `engine.update(id, fields)` writes owner changes that sync offline.

## Desired End State

- A **Plan next 7 days** button in Calendar and a link under Today's plan open `/week-plan`. When tasks have arrived since the last approval, the link says how many ("3 new").
- The Week plan screen lists **tomorrow through tomorrow+6**. Each day shows a header (date and free time left, or "Not a work day"), then its tasks in preview time order. Each task has a one-line reason ("Due Thu 24", "Important · best hours", "Your day", "Left from today"). At the bottom is **Doesn't fit this week**: tasks due in the window that fit nowhere before their deadline. A collapsed **Left out** section holds tasks the owner left out.
- On a proposed task the owner can **move it to another day** (day chips) or **leave it out**. Both are drafts until approval. On a task that already has its day, **Move to…** changes its start date immediately.
- **Approve** writes `start_date` = its day on every proposed, placed task as the owner's change (start time stays empty; due dates never change) and stores the approval. An Undo toast reverses both.
- After approval: tasks with a start date are never moved by the planner. Re-opening the screen shows the approved days, marks newly arrived candidates **new**, and Approve places only those.
- On the planned day, the task is on Today and the day plan places it. If it isn't done, it stays on Today the next day (existing behaviour).
- In Calendar, future days show tasks that start that day as **planned blocks** in the day's free time (preview times), alongside meetings and fixed tasks. Tasks only due that day stay in the all-day row.

### Key Discoveries:

- Setting `start_date` reuses Today, List, Calendar and sync without new rules. The postponement trigger ignores start dates (`supabase/migrations/20261220090000_postponements.sql`).
- **Any** start date takes a task out of the week planner's hands: a past or today start means it's on Today, and a future one is a day already chosen (by the owner, by Defer, or by an earlier approval). So "re-plan keeps your days" needs no extra rule.
- A task captured today with no dates is already on Today (`todayTasks`), so "not on Today" must be part of the candidate rule, or such a task would be planned twice.
- Gap placement must be shared, not copied. Otherwise the week preview, the calendar's planned blocks and the morning day plan will drift apart.
- `public.apply_changes` is redefined whole by every migration that adds an entity. Copy the definition from `20261219090000_day_plan.sql:293` and add the new branch.

## What We're NOT Doing

- No LLM. The plan is rules on the device, instant and offline (owner decision). The "AI" is the rule engine, as in S-05.
- No calendar-week (Mon–Sun) window, and no planning of today. The window is the rolling 7 days from tomorrow (owner decision); today belongs to the day plan.
- No stored times: approval stores the day only, and pins are not created (owner decision: times re-flow).
- No undated Q3/Q4 tasks and no tasks due after the window (owner decision). Undated important tasks that don't fit are simply not planned this week; they don't go in "Doesn't fit".
- No automatic deferral to make room. "Doesn't fit" lists tasks for the owner to act on; S-07's banner keeps its own suggestions.
- No even spreading or daily caps: earliest day with room (owner decision).
- No AI-sourced writes or `ai_changes` rows. Approval is the owner's change, undone from the toast (owner decision).
- No dragging of calendar blocks between days, no scheduled or Sunday prompt (S-27 adds the weekly entry point), no external calendar.
- No new packages.

## Implementation Approach

Five phases, mirroring S-05/S-08: first the pure planner (with the shared gap helper, guarded by the existing day-plan tests), then a small synced record of the last approval, then the screen, then the calendar, then production. Everything is computed on the device on the same re-render cadence as Today.

## Critical Implementation Details

- **Candidates and placement order** (load-bearing; tests pin each). A task is a candidate when it is open, not deleted, **not on Today** (`todayTasks`), has **no start date**, and either has a due date inside the window or has no due date and is Q1/Q2 (top-level only, like the day plan's fillers). Each work day starts from its work window minus meetings and tasks fixed at a time that day. Then, in order: (1) tasks already given that day (start date that day, no time) and, on the first work day only, today's overflow (from `buildDayPlan`, as S-07 carries it); (2) draft moves, forced onto their chosen day; (3) dated candidates by Q1, Q2, Q3, Q4, ties broken by earlier due date, then due time (none last), then older capture, then id. Each goes to the earliest work day on or before its due date with a gap; on the due day it must end by its due time. Q2 tries best-hours gaps across those days first, then any gap. (4) Undated Q1 to the earliest gap; (5) undated Q2 into best hours only, oldest capture first. A dated candidate with no gap by its deadline goes to "Doesn't fit this week".
- **New since approval**: the stored record keeps every candidate id the owner saw at approval (`task_ids`) and the ones left out (`left_out`). A candidate not in `task_ids` is new. A candidate in `left_out` goes to "Left out" and is not placed. Because the window rolls, tasks due on the newly added 7th day show as new the next day. That is intended.

## Phase 1: Week planner (pure)

### Overview

Share the day planner's gap placement and build the week plan on top of it, fully tested, with no UI.

### Changes Required:

#### 1. Shared gap placement

**File**: `src/lib/day-gaps.ts` (new), `src/lib/day-plan.ts`

**Intent**: Move the free-range logic out of `buildDayPlan` so the week planner and the calendar place tasks exactly as Today does. `buildDayPlan`'s behaviour must not change.

**Contract**: a small per-day gap tracker built from a work range, a best-hours range and busy ranges. It answers "earliest start for N minutes (optionally inside best hours, optionally ending by a minute)", records a placement, and reports the free minutes left. `buildDayPlan` uses it in place of its private `subtract`/`firstFit`. `src/lib/__tests__/day-plan.test.ts` passes unchanged.

#### 2. Week planner

**File**: `src/lib/week-plan.ts` (new)

**Intent**: Turn tasks, meetings, settings, today's plan result, the stored week plan and the screen's draft into the 7 days, applying the rules in Critical Implementation Details.

**Contract**:

```ts
type WeekDraft = Record<string, string | 'out'>; // task id → day (YYYY-MM-DD) or left out
type WeekTaskSlot<T> = {
  task: T; start: string; end: string; estimated: boolean;
  kind: 'kept' | 'carried' | 'moved' | 'proposed';
  reason: string;   // one line, fixed wording, e.g. "Due Thu 24", "Important · best hours"
  isNew: boolean;
};
type WeekDay<T> = { date: string; workDay: boolean; slots: (MeetingSlot | WeekTaskSlot<T>)[];
                    unslotted: WeekTaskSlot<T>[] /* given this day but no gap */; freeMinutes: number };
type WeekPlanResult<T> = { days: WeekDay<T>[]; doesntFit: T[]; leftOut: T[]; newTaskIds: string[];
                           /** proposed tasks and their day: what Approve writes */ proposals: { taskId: string; day: string }[];
                           /** every candidate seen: what Approve stores */ candidateIds: string[] };
buildWeekPlan<T extends Task>(input: { tasks: T[]; meetings: Meeting[]; settings: …hours & workDays;
  today: DayPlanResult<T>; stored: WeekPlan | null; draft: WeekDraft; now: Date }): WeekPlanResult<T>;
needsWeekApproval(result, stored): boolean; // never approved, or any new candidate
```

Days are `addDays(tomorrow, 0..6)` (device calendar). A non-work day gets no proposed or carried tasks; tasks already given to it still show.

#### 3. Tests

**File**: `src/lib/__tests__/week-plan.test.ts` (new)

**Intent**: Pin the owner's decisions and the counterexamples (see Testing Strategy).

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test` (including unchanged `day-plan.test.ts` and new `week-plan.test.ts`)
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

---

## Phase 2: Week plan storage

### Overview

A synced, owner-only record of the last approval, so every device knows what was approved and what is new.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261224090000_week_plans.sql`

**Intent**: One row per owner holding the last approval, merged per field like other entities. The AI never writes it.

**Contract**: table `public.week_plans` (`owner_id uuid primary key default auth.uid()` referencing `auth.users` on delete cascade; `id uuid generated always as (owner_id) stored` with a unique index, as `owner_settings` does; `first_day date`, `approved_at timestamptz`, `task_ids uuid[] not null default '{}'`, `left_out uuid[] not null default '{}'`, `field_edited_at`, `field_source`, `created_at`, `updated_at` with the `set_updated_at` trigger; an `(owner_id, updated_at)` index). RLS with select/insert/update policies on `owner_id = (select auth.uid())` and no delete policy. `sync.apply_week_plan_change(change)`: allowed fields as above; `row_id` must equal `auth.uid()` (as `sync.apply_setting_change` requires); the row is created on the first change; per-field last-write-wins via `sync.winning_fields`; a change with source `ai` is refused. Arrays are cleaned to uuid sets (`sync.uuid_set`). Execute rights as for the day-plan function. `public.apply_changes` is redefined from its latest definition, with a `'week_plan'` branch added.

#### 2. Device entity and action

**File**: `src/lib/week-plans.ts` (new), `src/lib/entities.ts`, `src/lib/sync-model.ts`, `src/lib/sync-engine.ts`, `src/hooks/use-tasks.ts`

**Intent**: Sync the row like `day_plan`/`setting`, and give the screen one write.

**Contract**: `WeekPlan = { id; firstDay: string | null; approvedAt: string | null; taskIds: string[]; leftOut: string[]; fieldEditedAt; fieldSource }`; `weekPlanEntity` (table `week_plans`, `fieldToKey`, `create`, `normalise` with `idSet`). `EntityName` gains `'week_plan'`, `EntityRows`/`ENTITIES`/`emptyRows` gain it, and the engine gets `saveWeekPlan(fields)`, which enqueues `'week_plan'` with row id = owner id. `useTasks()` exposes `weekPlans` and `saveWeekPlan`. Helper `weekPlanOf(rows)` returns the single row or null.

#### 3. Tests

**File**: `supabase/tests/week_plans.test.sql` (new), `src/lib/__tests__/day-plan-data.test.ts` (or a new `week-plans.test.ts`)

**Intent**: RLS and merge rules are proven in the database, and the entity's parsing on the device.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db` (new `week_plans.test.sql`; `rls_guard` still green)
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- With `npm run web` against the local stack, a saved week plan row reaches the server (visible in Studio) and comes back after clearing local data

**Implementation Note**: pause for the owner's confirmation of the manual check before Phase 3.

---

## Phase 3: Week plan screen

### Overview

Review, adjust, approve and undo, on web and iPhone.

### Changes Required:

#### 1. Route and component

**File**: `src/app/week-plan.tsx` (new), `src/components/week-plan-view.tsx` (new)

**Intent**: The screen described in Desired End State. Readable at phone width: one column of days, never a 7-column grid.

**Contract**: holds the `WeekDraft` in component state (not synced; it resets when the screen closes). It calls `buildWeekPlan` with today's `buildDayPlan` result (same inputs as Today), memoised like the calendar. Per proposed task: day chips for the 7 days (work days first; choosing a non-work day is allowed and shown as moved) and **Leave out**. Per kept task: **Move to…** (reuse `src/components/move-to.tsx` if its contract fits, otherwise day chips), writing `start_date` at once. Each day header shows free time, or "Over by 20m" when moved tasks exceed it. "Doesn't fit this week" rows open the task. **Left out** rows have **Add back**.

#### 2. Approve and Undo

**File**: `src/components/week-plan-view.tsx`

**Intent**: One tap writes the plan; one tap within the toast reverses it.

**Contract**: Approve calls `update(id, { start_date: day })` for each entry in `proposals`, then `saveWeekPlan({ first_day: days[0], approved_at: now, task_ids: candidateIds ∪ stored.task_ids still candidates, left_out: draft 'out' ids ∪ stored left_out still candidates })`, then clears the draft and offers Undo ("Planned 9 tasks over 5 days · Undo"). Undo sets `start_date: null` on those same tasks and restores the previous week-plan field values. Approve is disabled when there is nothing to approve (`!needsWeekApproval` and an empty draft).

#### 3. Entry points

**File**: `src/components/calendar-view.tsx`, `src/app/(tabs)/index.tsx`

**Intent**: Reach the screen from where the owner plans.

**Contract**: a **Plan next 7 days** button in the calendar controls. A link under Today's plan reads "Plan next 7 days" or "Plan next 7 days · 3 new" (count from `newTaskIds` when a stored approval exists). Both push `/week-plan`.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On `npm run web` with seeded tasks: the screen lists tomorrow through +6, with reasons; undated Q2 tasks sit in best hours on the earliest days; a too-large task due in the window shows under "Doesn't fit this week"
- Moving a task to another day and leaving one out change the preview; Approve sets start dates (the task disappears from Today and is on its day in List's dates); Undo restores everything
- After approval, capturing a new undated important task shows "1 new" on Today's link; re-approving places only it and keeps the other days
- At phone width (or on the iPhone dev build), the screen reads cleanly and every control is tappable

**Implementation Note**: pause for the owner's confirmation before Phase 4.

---

## Phase 4: Calendar shows planned blocks

### Overview

Future days in Calendar show tasks planned for them as blocks (FR-022: "placed as blocks in the app's own calendar view").

### Changes Required:

#### 1. Calendar selector

**File**: `src/lib/calendar-view.ts`, `src/components/calendar-view.tsx`

**Intent**: For a date after today, tasks with that start date and no start time are placed into the day's free time with the shared gap helper and day-plan order (Q1 → Q4, Q2 in best hours). Today's column stays exactly the day plan.

**Contract**: `Block` task variant gains `planned: boolean` (preview time). `calendarDay` takes `settings` (hours, work days) for future days. Planned tasks that find no gap go to the all-day row. Tasks only due that day stay in the all-day row as now. The component draws planned blocks with a dashed or lighter border and "~" before the time, and the accessibility label says "planned, time not fixed".

#### 2. Tests

**File**: `src/lib/__tests__/calendar-view.test.ts`

**Intent**: A future day shows its planned blocks around meetings; a due-only task stays all-day; today unchanged.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- After approving a week plan on `npm run web`, Calendar 3-days/Week shows the planned tasks as blocks on their days, around meetings, with preview styling; tapping one opens the task

**Implementation Note**: pause for the owner's confirmation before Phase 5.

---

## Phase 5: Production and iPhone checks

### Overview

Ship with the owner's approval and check on the iPhone.

### Changes Required:

#### 1. Deploy

**Intent**: Apply the migration and push the web app.

**Contract**: run `npx supabase db push --remote --dry-run` first and show the output; then `db push`, then `git push origin main` (CI deploys), each only after the owner's yes. The migration is additive only: one new empty table.

### Success Criteria:

#### Automated Verification:

- CI passes on main

#### Manual Verification:

- On the iPhone, Plan next 7 days shows a sensible plan for real tasks and approving takes under 5 minutes
- A task approved for tomorrow is on tomorrow's Today (check the next morning) and in the calendar before then
- An approval made on the iPhone shows on the web (same days, no "new" marks)

---

## Testing Strategy

### Unit Tests:

`week-plan.test.ts`:
- Window: on Wed 23 Dec the days are Thu 24 – Wed 30. Today is never planned.
- Non-work days get no proposed or carried tasks; a task with an owner start date on a Saturday still shows on that Saturday.
- Any start date excludes a task from proposals: start ≤ today means it's on Today; a start in the window keeps it on that day as "kept"; a start after the window keeps it out.
- A task captured today with no dates (on Today) is not proposed.
- Today's overflow lands first on the first work day ("Left from today").
- Order: Q1 before Q2 before Q3/Q4. Equal quadrant: earlier due date, then due time, then older capture, then id.
- Earliest day with room: five 1-hour undated Q2 tasks with 3 best hours a day give 3 tomorrow, 2 the next work day.
- Q2 due Fri prefers best hours on any day up to Fri before non-best time tomorrow.
- A task due Thu at 11:00 placed on Thu ends by 11:00.
- A task due Thu longer than any gap until Thu goes to doesn't-fit. An undated Q2 task that doesn't fit is simply absent.
- Undated Q3/Q4 and tasks due after the window are never proposed.
- Draft: moved tasks land on the chosen day (unslotted when there's no gap, with the day shown over); 'out' tasks go to leftOut.
- Stored approval: candidates not in `task_ids` are new; stored `left_out` tasks are not placed; `needsWeekApproval` is false when nothing is new.
- `proposals` and `candidateIds` match what is shown.

`day-plan.test.ts`: unchanged and green after the gap-helper refactor.

`calendar-view.test.ts`: planned blocks on future days; due-only tasks stay all-day; today unchanged.

### Integration Tests:

- pgTAP `week_plans.test.sql`: an owner reads and writes only their row; `row_id` other than the owner is refused; per-field merge (a later stamp wins, a replay is a no-op); `ai` source refused; arrays cleaned; `rls_guard` passes.

### Manual Testing Steps:

1. Seed tasks: two due later this week with durations, three undated important, one huge due in 2 days. Open Plan next 7 days and check the placement and reasons.
2. Move one, leave one out, Approve. Today and List reflect the start dates; Calendar shows blocks.
3. Undo, then confirm everything is back. Approve again.
4. Capture a new undated important task; Today's link shows "1 new"; re-approve places only it.

## Performance Considerations

The week planner is linear in open tasks times 7 days of gap checks. Memoise on the same inputs as the day plan plus the draft, and compute it only on the Week plan screen and Today's link (the link needs only `newTaskIds`; compute it with the same memoised call). Approve issues one owner change per task through the existing outbox, and they sync batched. Free plan impact: one tiny row per owner.

## Migration Notes

Additive: a new table with no backfill. Existing tasks are unaffected until the owner approves a plan.

## References

- Roadmap: `context/foundation/roadmap.md` (S-09)
- Day planner: `src/lib/day-plan.ts`; Today selection: `src/lib/tasks.ts:347`
- Capacity and carry-over pattern: `src/lib/overload.ts` (`dayCapacity`, carry to next work day)
- Calendar: `src/lib/calendar-view.ts`, `src/components/calendar-view.tsx`
- Entity + sync pattern: `src/lib/day-plans.ts`, `supabase/migrations/20261219090000_day_plan.sql:227,293`
- Prior plans: `context/archive/2026-12-18-ai-day-plan/`, `context/archive/2026-12-19-overload-warning/`, `context/archive/2026-12-20-calendar-board-matrix-views/`

## Review addenda (2026-12-20)

From the implementation review (`reviews/impl-review.md`):

- F1: a future day's given tasks are placed by one shared function (`placeGiven`, week-plan.ts) in the day plan's order (tasks due at a time that day first), used by the week plan's kept tasks and the calendar's future days.
- F2: tasks filling today's free best hours in today's plan are today's, never week candidates.
- F3: Approve is enabled whenever any task is proposed (or new tasks are shown, or a draft exists), and it writes every proposal shown, not only new ones. "New" marks rows and counts on Today's link.
- F8: a left-out choice lasts for the approved week only; once its 7 days have passed (`first_day` + 7 ≤ the window's first day), the task is planned again.
- F9: a proposed Q4 task's reason ends "· consider deleting" (PRD: Q4 is suggested for deletion).
- F10: `newTaskIds` counts only candidates that are shown (an undated Q2 with no room is not "new"); `useTasks` exposes the single row as `weekPlan`, not `weekPlans`.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Week planner (pure)

#### Automated

- [x] 1.1 Unit tests pass: `npm test` (including unchanged `day-plan.test.ts` and new `week-plan.test.ts`) — c63454b
- [x] 1.2 Type checking passes: `npm run typecheck` — c63454b
- [x] 1.3 Linting passes: `npx expo lint` — c63454b

### Phase 2: Week plan storage

#### Automated

- [x] 2.1 Migration applies cleanly: `npm run db:reset` — cfd05aa
- [x] 2.2 Database tests pass: `npm run test:db` (new `week_plans.test.sql`; `rls_guard` still green) — cfd05aa
- [x] 2.3 Unit tests pass: `npm test` — cfd05aa
- [x] 2.4 Type checking passes: `npm run typecheck` — cfd05aa
- [x] 2.5 Linting passes: `npx expo lint` — cfd05aa

#### Manual

- [x] 2.6 With `npm run web` against the local stack, a saved week plan row reaches the server and comes back after clearing local data — cfd05aa

### Phase 3: Week plan screen

#### Automated

- [x] 3.1 Unit tests pass: `npm test` — 66451a9
- [x] 3.2 Type checking passes: `npm run typecheck` — 66451a9
- [x] 3.3 Linting passes: `npx expo lint` — 66451a9
- [x] 3.4 Web build succeeds: `npm run build:web` — 66451a9

#### Manual

- [x] 3.5 Screen lists tomorrow through +6 with reasons; Q2 in best hours on earliest days; too-large due task under "Doesn't fit this week" — 66451a9
- [x] 3.6 Move and leave out change the preview; Approve sets start dates; Undo restores everything — 66451a9
- [x] 3.7 After approval, a new undated important task shows "1 new"; re-approving places only it — 66451a9
- [x] 3.8 Reads cleanly and every control is tappable at phone width — 66451a9

### Phase 4: Calendar shows planned blocks

#### Automated

- [x] 4.1 Unit tests pass: `npm test` — 8dcc378
- [x] 4.2 Type checking passes: `npm run typecheck` — 8dcc378
- [x] 4.3 Linting passes: `npx expo lint` — 8dcc378

#### Manual

- [x] 4.4 After approving, Calendar shows planned tasks as preview blocks on their days around meetings; tapping opens the task — 8dcc378

### Phase 5: Production and iPhone checks

#### Automated

- [x] 5.1 CI passes on main — a5d6c33

#### Manual

- [x] 5.2 On the iPhone, Plan next 7 days shows a sensible plan and approving takes under 5 minutes — a5d6c33
- [x] 5.3 A task approved for tomorrow is on tomorrow's Today and in the calendar before then — a5d6c33
- [x] 5.4 An approval made on the iPhone shows on the web — a5d6c33
