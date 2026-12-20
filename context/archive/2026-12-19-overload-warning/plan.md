# Overload Warning (S-07) Implementation Plan

## Overview

Warn the owner when today or the next 7 days hold more work than the free time, and suggest what to defer (FR-023; US-01: "If the day holds more work than free hours, the owner is told and offered what to defer"). A banner at the top of Today names the shortfall and lists the lowest-priority tasks to defer, each with a "defer to" date; one tap moves the due date.

## Current State Analysis

- The day planner `buildDayPlan` (`src/lib/day-plan.ts:144`) already places today's open tasks into free time from now to the end of the work day, never splitting a task, and returns what fits nowhere as `overflow` plus `freeMinutes`. A task without a duration counts as 30 minutes (`DEFAULT_TASK_MINUTES`, `src/lib/day-plan.ts:24`). Today shows overflow under "Doesn't fit today" (`src/app/(tabs)/index.tsx`), with no warning, total or suggestion.
- No week view or week plan exists (S-08/S-09). Settings hold one daily window (work and best hours) and no working days (`src/lib/settings.ts`, `owner_settings` columns from `supabase/migrations/20261219090000_day_plan.sql:15-20`, merged by `sync.apply_setting_change` there at line 29).
- Meetings are per day and the device keeps every future day's meetings (`fullFetchFilters` from `firstKeptDay`, `src/lib/meetings.ts:36`), so future days' busy time is known where screenshots or hand-added meetings exist.
- S-06 counts any owner move of a due date to a later day as a postponement (trigger `public.record_owner_postponement`, `supabase/migrations/20261220090000_postponements.sql`).
- Quadrants come from `quadrantOf` (`src/lib/priority.ts`); the PRD placement order is fixed-time and hard deadlines, then Q1, Q2, Q3, with Q4 suggested for deletion.

## Desired End State

- Settings carry **work days** (default Mon–Fri), editable next to Working hours and synced like the hours.
- **Today is overloaded** when any task lands in "Doesn't fit today" (owner decision: the warning and the list never disagree). The banner says "Today is over by 1 h 30m" (the minutes of the tasks that don't fit).
- **The next 7 days are overloaded** (rolling: today + 6 days) when, for some day, the open work due on or before it exceeds the free time from now to that day's end (by deadline). Today's tasks that don't fit carry into tomorrow, because they will roll over. The banner says e.g. "Next 7 days: 6 h due by Wed 23 Dec, 4 h free until then".
- Both parts list **suggested deferrals**: lowest priority first (Q4 with "or delete it?", then Q3, then Q2), never Q1, tasks with a set time today, pinned tasks or tasks due at a time today; just enough to make it fit. Each says where it goes: the first working day in the 7 days where it fits without causing overload, else the first working day after them. **Defer** moves the due date there as the owner's change; S-06 counts it as a postponement (owner decision: one counting rule).
- When everything fits, no banner.

### Key Discoveries:

- Re-running `buildDayPlan` with a task left out is the only exact way to know whether deferring it makes today fit (fit depends on gaps, not totals) — the planner is pure and fast, so the day suggester simulates instead of estimating.
- `buildDayPlan` uses the work hours on every day, including days that are not work days; Today keeps doing so (if the owner opens Today on a Saturday, the plan exists). Work days only shape the week check's future days.
- `sync.apply_setting_change` lists its fields in `sync.check_change(…, array['work_start', …])`; a new field must be added there, in the update, and in `settingEntity.fieldToKey`.

## What We're NOT Doing

- No push notification or badge (needs S-10); in-app banner only.
- No week view or week plan (S-08/S-09); the week check lives on Today.
- Undated tasks never count as week load (owner decision: only real commitments); tasks with only a start date don't count either.
- No splitting of tasks across gaps; the planner's "one gap per task" stays.
- No separate counting for deferrals: a deferral is a postponement like any owner move later.
- No AI: the warning, ranking and dates are rules, computed on the device, offline too.

## Implementation Approach

Server change only for the work days setting. Everything else is pure, deterministic functions on the device (like the day plan), re-run by Today on every change and every minute, then a banner component. Day overload reuses the planner; week overload is a new by-deadline capacity check over per-day free minutes.

## Critical Implementation Details

- **Week capacity**: today's capacity is what the day plan works with (free time from now plus the minutes of today's placed, non-filler tasks); a future day's capacity is its work window minus its meetings and minus tasks fixed at a time that day, or 0 when it is not a work day. Load per day: today = today's open plan tasks (not fillers), with today's overflow minutes moved to tomorrow; future days = open tasks due that day. Checking day d: Σ load(≤ d) > Σ capacity(≤ d). The reported day is the first failing one; the shortfall is the largest difference.
- **Week suggestions** only come from tasks due on or before the first failing day, and each suggested move must keep the check passing up to its target day.

## Phase 1: Work days setting

### Overview

Store which weekdays are working days and let the owner edit them.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261221090000_work_days.sql`

**Intent**: Add the setting and merge it like the hours.

**Contract**: `owner_settings.work_days smallint[] not null default '{1,2,3,4,5}'` (ISO weekdays, Monday = 1 … Sunday = 7) with a check: non-empty, values 1–7, no duplicates. `sync.apply_setting_change` redefined with `work_days` in its allowed fields and update (a value that isn't a valid set is refused with 22023, like other bad fields).

#### 2. Database tests

**File**: `supabase/tests/work_days.test.sql`

**Contract**: default Mon–Fri; a change sets it; an older change loses; invalid sets (empty, 0, 8, duplicates, not an array) are refused; another owner's settings can't be changed; `rls_guard` still passes.

#### 3. Device settings and UI

**Files**: `src/lib/settings.ts`, `src/components/work-hours.tsx`, `src/lib/__tests__/day-plan-data.test.ts`

**Intent**: Model `workDays: number[]` (default `[1,2,3,4,5]`), sync it, and add seven day toggles (Mon … Sun) under Working hours; at least one stays on.

**Contract**: `SettingFields.work_days?: number[]`; `settingEntity` columns/fromRow/fieldToKey/create include it; `DEFAULT_WORK_DAYS`; `isWorkDay(date: string, settings)`.

### Success Criteria:

#### Automated Verification:

- Database tests pass: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- In `npm run web`, turning Saturday on under Working hours saves, and shows on reload

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Overload model

### Overview

Pure functions that decide whether today and the next 7 days are overloaded and what to defer where.

### Changes Required:

#### 1. Overload

**File**: `src/lib/overload.ts` (new)

**Intent**: The rules above, deterministic and testable.

**Contract**:
- `dayOverload(input: PlanInput, plan: DayPlanResult) → { overMinutes: number; suggestions: Deferral[] } | null` — null when nothing overflows; suggestions by re-running `buildDayPlan` without candidates (lowest priority first) until overflow is empty or candidates run out.
- `weekOverload({ tasks, meetings, settings, plan, now, dayPlan }) → { day: string; dueMinutes: number; freeMinutes: number; suggestions: Deferral[] } | null`.
- `Deferral = { task, to: string /* YYYY-MM-DD */, deleteHint: boolean /* Q4 */ }`.
- `deferrable(task, slot?)`: not Q1, not fixed/pinned, not due at a time today, not done.
- Helpers: `dayCapacity(date, …)`, `formatMinutes(m)` ("1 h 30m").

#### 2. Tests

**File**: `src/lib/__tests__/overload.test.ts`

**Contract**: fragmentation case (3 h work, six 30 m gaps, a 1 h task) is overloaded; nothing overflows → null; suggestions pick Q4 before Q3 before Q2, never Q1/fixed/pinned/timed-due; suggests only as many as needed; the deadline example (work due Mon/Wed vs free time) fails on the right day; work due later in the week can use earlier free days; weekends with Mon–Fri give 0 capacity and with Saturday on give hours; today's overflow carries to tomorrow; undated tasks don't count; defer-to is the first work day that keeps the check passing, else the first work day after the window; Q4 suggestions carry the delete hint.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Overload banner on Today

### Overview

Show the warning and the suggestions at the top of Today, with one-tap Defer.

### Changes Required:

#### 1. Banner

**Files**: `src/components/overload-banner.tsx` (new), `src/app/(tabs)/index.tsx`

**Intent**: Under the header (above Approve plan), "Today is over by 1 h 30m" and/or "Next 7 days: 6 h due by Wed 23 Dec, 4 h free until then", then each suggestion: title, quadrant, "Defer to Tue 22 Dec" (and "or delete it?" for Q4, opening the task). Defer writes `due_date` as the owner's change through the existing task update; the banner re-computes and disappears when everything fits.

**Contract**: `OverloadBanner({ day, week })`; accessible role `alert` region; nothing rendered when both are null.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- With more tasks than free time today, the banner shows the overage and suggests a Q4/Q3 task, not a Q1
- Defer moves the task to the named day, the banner updates, and the task shows ↻1
- With work due later in the week beyond the free hours, the week line names the right day
- When everything fits, no banner

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Production and iPhone checks

### Overview

Ship with the owner's approval and check on the iPhone.

### Changes Required:

#### 1. Deploy

**Intent**: Apply the migration and push the web app.

**Contract**: `npx supabase db push --remote --dry-run` shown first; then `db push` and `git push origin main` (CI deploys), each only after the owner's yes. Existing settings get Mon–Fri.

### Success Criteria:

#### Automated Verification:

- CI passes on main

#### Manual Verification:

- On the iPhone, an overloaded day shows the banner and Defer works
- Work days set on the iPhone show on the web

---

## Testing Strategy

### Unit Tests:

- Overload rules and suggestions (`overload.test.ts`), work days in settings (`day-plan-data.test.ts`).

### Integration Tests:

- pgTAP: work days default, merge and validation (`work_days.test.sql`).

### Manual Testing Steps:

1. Locally, add tasks with durations totalling more than today's free time; the banner shows and suggests the lowest-priority one.
2. Tap Defer; the task moves to the named day, gets ↻1, the banner updates.
3. Add tasks due Wednesday beyond the free hours until then; the week line names Wednesday.

## Performance Considerations

The day suggester re-runs the planner once per candidate (a handful of runs, each over today's tasks only); the week check is linear in open tasks due within 7 days. Both run on Today's existing re-render cadence; memoise on the same inputs as the day plan.

## Migration Notes

One additive column with a default; existing owners get Mon–Fri. No data changes.

## References

- Roadmap: `context/foundation/roadmap.md` (S-07)
- Day planner: `src/lib/day-plan.ts`
- Postponement counting: `supabase/migrations/20261220090000_postponements.sql`
- Settings merge: `supabase/migrations/20261219090000_day_plan.sql:29`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Work days setting

#### Automated

- [x] 1.1 Database tests pass — 81ac311
- [x] 1.2 Unit tests pass — 81ac311
- [x] 1.3 Type checking passes — 81ac311
- [x] 1.4 Linting passes — 81ac311

#### Manual

- [x] 1.5 Turning Saturday on saves and shows on reload — 81ac311

### Phase 2: Overload model

#### Automated

- [x] 2.1 Unit tests pass — 3915bbf
- [x] 2.2 Type checking passes — 3915bbf
- [x] 2.3 Linting passes — 3915bbf

### Phase 3: Overload banner on Today

#### Automated

- [x] 3.1 Unit tests pass — ce2b9d2
- [x] 3.2 Type checking passes — ce2b9d2
- [x] 3.3 Linting passes — ce2b9d2
- [x] 3.4 Web build succeeds — ce2b9d2

#### Manual

- [x] 3.5 Overloaded day shows the overage and suggests a low-priority task — ce2b9d2
- [x] 3.6 Defer moves the task, updates the banner, shows ↻1 — ce2b9d2
- [x] 3.7 Week line names the right day — ce2b9d2
- [x] 3.8 No banner when everything fits — ce2b9d2

### Phase 4: Production and iPhone checks

#### Automated

- [x] 4.1 CI passes on main — b9d2aaa

#### Manual

- [x] 4.2 iPhone: banner on an overloaded day and Defer works (waived by the owner 2026-12-20; iPhone check not done) — b9d2aaa
- [x] 4.3 Work days set on the iPhone show on the web — b9d2aaa
