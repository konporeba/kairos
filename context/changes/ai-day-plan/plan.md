# AI Day Plan Implementation Plan (S-05)

## Overview

Opening Kairos in the morning shows today's plan: tasks ordered by the PRD's placement rules, each in a time slot between the owner's meetings. The owner approves it or adjusts it (move up/down, pin a time), and it re-flows live as tasks are completed, added or slip. Meetings come from a work-calendar screenshot read by Claude Haiku, or are typed in by hand. Roadmap S-05 — US-01, FR-021, FR-035.

## Current State Analysis

- Tasks carry everything a planner needs: `due_date`/`due_time`, `start_date`/`start_time`, `duration_minutes`, `important`/`urgent` (quadrant via `quadrantOf`, `src/lib/priority.ts:43`).
- Today is a sorted list (`todayTasks`, `src/lib/tasks.ts:327`; screen `src/app/(tabs)/index.tsx`): due/overdue, started, or captured today; Q1→Q4, then overdue, timed before untimed, capture order.
- Sync is generic: an entity is declared once (`EntityDef`, `src/lib/sync-model.ts`; registry `src/lib/entities.ts`) and the server's `apply_changes` dispatches per entity (`sync.apply_<entity>_change`, pattern in `supabase/migrations/20261215220000_tags.sql` and `20261217090000_ai_change_log.sql:317`). Per field, the later edit wins; AI never overwrites owner fields.
- `owner_settings` holds only `time_zone`, is not a synced entity and is not read by the app.
- No estimates exist (S-19); most tasks have no duration.
- No Storage bucket, no image picker or image manipulation package.
- AI calls go through edge functions (`supabase/functions/`, shared helpers in `_shared/http.ts`, Claude client in `_shared/claude.ts`, Haiku 5.5 via `messages.parse` + zod). Keys are not set in production yet (S-04 setup pending).

## Desired End State

- Today shows a plan: one row per slot with its start–end time, meetings as busy blocks, done tasks greyed in their slot, and a "Doesn't fit today" section for what overflows the work day.
- The plan is built on the device, instantly, offline too, from tasks + meetings + the owner's hours; nothing waits on the network or AI.
- "Approve plan" stores the arrangement; moves and pinned times persist; new tasks arriving after approval are inserted by the rules and marked "new".
- "Read calendar screenshot" turns a photo/screenshot of the work calendar into that day's meetings, editable and removable; the image is never stored.
- Account screen: work day (default 08:00–17:00) and best hours (default 08:00–11:00).

### Key Discoveries:

- Generic sync makes new data kinds cheap: a migration with table + RLS + `sync.apply_<x>_change` + dispatch branch, and a device `EntityDef` (`src/lib/tags.ts` is the smallest example).
- The tasks merge rule already protects owner fields, so the plan never writes to tasks — it is its own record (owner decision).
- `supabase.functions.invoke` with `signal`/`timeout` is already used for previews (`src/lib/ai-api.ts`).
- Edge functions: `verify_jwt: false` + `ownerOf()` check (`supabase/functions/_shared/http.ts`), registered in `supabase/config.jsonc`, type-checked in the `test:functions` script.

## What We're NOT Doing

- Reasons for moved overdue tasks and postpone counts (S-06). Overdue tasks simply appear in today's plan.
- Overbooked warnings and one-tap defer (S-07); overflow is only listed under "Doesn't fit today".
- Suggesting deletion of Q4 tasks (S-21); Q4 is placed last, if it fits.
- Learned or AI time estimates (S-19); untimed tasks count as 30 min, shown as "~30m".
- Week plan, calendar/Kanban views (S-08, S-09).
- A server-side morning job; the device builds the plan on open (so no new `job_runs` job).
- Storing calendar screenshots; per-weekday hours; learning best hours.
- Writing slot times onto tasks or into the AI change log.
- Drag and drop; adjusting uses move up/down and a time picker.

## Implementation Approach

A pure planner (`src/lib/day-plan.ts`) takes tasks, meetings, the owner's hours, the stored plan (approved order, pins) and "now", and returns slots plus overflow. It is deterministic and unit-tested; the Today screen re-runs it on every render (tasks, meetings, plan or the minute changing). Storage is three synced things: `owner_settings` (hours, row id = owner id), `meetings` (per day) and `day_plans` (per day: approved order, pins, approved_at). The only AI is the screenshot reader, a separate edge function; failure there never affects the plan.

## Critical Implementation Details

**Placement rules (the planner contract).** Work window = today's work day intersected with [now, end) (past time is not planned). Busy = meetings + tasks with an owner-set `start_time` today (fixed blocks, placed at their time even if they overlap a meeting — shown as a conflict). Remaining tasks are placed in free gaps in this order: (1) pinned tasks at their pinned time; (2) if approved, the approved order for tasks still in it; (3) others by rule: tasks with `due_time` today (earliest first, must end by it when possible), Q1, Q2 (best hours first, then any free time), Q3, Q4; ties keep `todayTasks` order. Q2 fill: when free time remains after all of Today's tasks, open undated, unstarted Q2 tasks (oldest capture first) fill remaining best-hours time only. A task that fits in no gap goes to overflow (lowest priority leaves first, i.e. placement is in priority order so overflow is naturally the tail). Duration = `duration_minutes` or 30. Tasks completed today keep the slot they had in the last stored arrangement if any, else are listed at the top as done.

**Time zone.** "Today" and slot times use `owner_settings.time_zone` (default Europe/Warsaw), matching `localDay` in `src/lib/tasks.ts`.

**Screenshot size.** Compress on the device before sending (long side ~1600 px, JPEG ~0.7): the body must stay well under edge function limits and costs; never upload to Storage.

---

## Phase 1: Hours, meetings and plan storage

### Overview

The data the planner needs, synced to every device, protected by RLS and tested.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261219090000_day_plan.sql`

**Intent**: Add the owner's hours, a meetings table and a day plans table, all syncing through `apply_changes`.

**Contract**:
- `owner_settings`: add `id uuid` (= `owner_id`, for the generic sync), `work_start time default '08:00'`, `work_end time default '17:00'`, `best_start time default '08:00'`, `best_end time default '11:00'`, `field_edited_at`, `field_source`; checks `work_start < work_end`, `best_start < best_end`. Owner-only fields (source `owner`).
- `public.meetings(id, owner_id, plan_date date, starts_at time, ends_at time, title text ≤ 200, source text check in ('screenshot','owner'), deleted_at, created_at, updated_at, field_edited_at, field_source)`; check `starts_at < ends_at`; index `(owner_id, updated_at)`.
- `public.day_plans(id, owner_id, plan_date date, task_order uuid[], pins jsonb /* {taskId: "HH:MM"} */, approved_at timestamptz, created_at, updated_at, field_edited_at, field_source)`; unique `(owner_id, plan_date)`.
- RLS select/insert/update for `owner_id = auth.uid()` on both new tables (no delete policy; soft delete for meetings).
- `sync.apply_setting_change`, `sync.apply_meeting_change`, `sync.apply_day_plan_change` and their branches in `apply_changes` (entities `setting`, `meeting`, `day_plan`), with the same per-field merge as tags.

#### 2. Database tests

**File**: `supabase/tests/day_plan.test.sql`

**Intent**: RLS isolation for both tables; apply_changes creates/updates each entity; time checks reject bad ranges; settings defaults.

#### 3. Device entities

**Files**: `src/lib/settings.ts`, `src/lib/meetings.ts`, `src/lib/day-plans.ts` (new), `src/lib/entities.ts`, `src/lib/sync-model.ts` (`EntityName`), `src/hooks/use-tasks.ts`

**Intent**: Declare the three entities and expose `settings` (with defaults when no row yet), `meetings`, `dayPlans` and edit actions (`setHours`, `addMeeting`, `updateMeeting`, `removeMeeting`, `saveDayPlan`) through the existing engine.

**Contract**: models `Settings {workStart, workEnd, bestStart, bestEnd, timeZone}` (`"HH:MM"` strings), `Meeting {planDate, startsAt, endsAt, title, source, deletedAt}`, `DayPlan {planDate, taskOrder, pins, approvedAt}`. A day plan is looked up by `planDate` and created on first save (random id; the server's unique `(owner_id, plan_date)` rejects a second one).

#### 4. Account screen

**File**: `src/app/account.tsx`

**Intent**: "Work day" and "Best hours" time fields with validation (start before end, best hours inside the work day).

### Success Criteria:

#### Automated Verification:

- Migration applies and pgTAP passes: `npm run test:db`
- Unit tests pass (entity round-trips, settings defaults): `npm test`
- Type checking and lint pass: `npm run typecheck` and `npx expo lint`

#### Manual Verification:

- Changing hours on one device shows on another after sync

**Implementation Note**: After this phase's automated checks pass, pause for manual confirmation before the next phase.

---

## Phase 2: Planner and Today plan

### Overview

The pure planner and the Today screen showing slots, meetings, done tasks and overflow, re-flowing live; meetings can be added and edited by hand.

### Changes Required:

#### 1. Planner

**File**: `src/lib/day-plan.ts` (new), tests `src/lib/__tests__/day-plan.test.ts`

**Intent**: Implement the placement rules from "Critical Implementation Details".

**Contract**:
```ts
type PlanInput = { tasks: Task[]; meetings: Meeting[]; settings: Settings; plan: DayPlan | null; now: Date };
type Slot =
  | { kind: 'meeting'; meeting: Meeting; start: string; end: string }
  | { kind: 'task'; task: Task; start: string; end: string; fixed: boolean; pinned: boolean;
      estimated: boolean /* 30-min default */; fill: boolean /* pulled in Q2 */; isNew: boolean; conflict: boolean; done: boolean };
type DayPlanResult = { slots: Slot[]; overflow: Task[]; freeMinutes: number };
export function buildDayPlan(input: PlanInput): DayPlanResult;
```

#### 2. Today screen

**Files**: `src/app/(tabs)/index.tsx`, `src/components/plan-slot.tsx` (new), `src/components/meeting-editor.tsx` (new)

**Intent**: Replace the flat list with the plan: time column, task rows (reuse `TaskRow`), meeting blocks, "~30m" for estimated, "conflict" mark, "Doesn't fit today" section, and "Add meeting" (title, start, end). Recompute every minute (timer) and on data changes. Empty state unchanged when there is nothing to plan.

### Success Criteria:

#### Automated Verification:

- Planner tests pass (`npm test`), covering: gaps around meetings; fixed `start_time` task kept at its time with conflict; `due_time` task ends before its time; Q1 before Q2 before Q3; Q2 placed in best hours; Q2 fill of undated tasks only when time is left and only in best hours; 30-min default; overflow is the lowest-priority tail; opened at 14:00 plans only after 14:00; completed tasks shown done; after 17:00 everything open is overflow; ties keep `todayTasks` order
- Type checking, lint and web build pass: `npm run typecheck`, `npx expo lint`, `npm run build:web`

#### Manual Verification:

- On the iPhone, Today shows the plan around a hand-added meeting, and completing a task re-flows the rest
- Offline, the plan still shows and updates

**Implementation Note**: Pause for manual confirmation before the next phase.

---

## Phase 3: Approve and adjust

### Overview

The owner's choices are stored in the day plan and survive re-flow.

### Changes Required:

#### 1. Plan controls

**Files**: `src/app/(tabs)/index.tsx`, `src/components/plan-slot.tsx`, `src/lib/day-plan.ts`

**Intent**: "Approve plan" stores the current task order and `approved_at`; per task "Move up" / "Move down" (stores the new order, approves implicitly) and "Pin time" / "Unpin" (time picker; stored in `pins`). After approval, tasks not in `task_order` are placed by rule and shown as "new" until the next approve. Pins outside the work window or in the past are ignored (task placed by rule).

**Contract**: `saveDayPlan(planDate, {taskOrder?, pins?, approvedAt?})`; planner honours pins first, then approved order, then rules.

### Success Criteria:

#### Automated Verification:

- Planner tests pass for: approved order kept after a task completes; pinned task stays at its time; a new task after approval is placed by rule and flagged new; a pin in the past is ignored; moving a task down keeps others' relative order
- `npm run typecheck`, `npx expo lint`, `npm test`

#### Manual Verification:

- Approving on the iPhone, then adding a task on the web, shows it as "new" on both
- Daily planning takes under 5 minutes, mostly approving

**Implementation Note**: Pause for manual confirmation before the next phase.

---

## Phase 4: Reading a calendar screenshot

### Overview

A photo or screenshot of the work calendar becomes the day's meetings.

### Changes Required:

#### 1. Edge function

**Files**: `supabase/functions/read-calendar/index.ts`, `read.ts`, `read_test.ts`; `supabase/config.jsonc` (`verify_jwt: false`); `package.json` (`test:functions` check list)

**Intent**: Owner-JWT POST `{image: base64 JPEG, mediaType, date}`; validates size (≤ 4 MB) and date; asks Claude Haiku 5.5 (vision) via `messages.parse` with a zod schema for the meetings visible on that date; returns them. Writes nothing; the image is never stored or logged.

**Contract**: response `{meetings: {title: string, start: "HH:MM", end: "HH:MM"}[], note?: string}`; drops entries with end ≤ start or outside 00:00–24:00; errors as `{error}` 4xx/503 like `ai-preview`. Pure parsing/validation in `read.ts` with Deno tests (fake Claude).

#### 2. Device flow

**Files**: `src/lib/ai-api.ts` (`readCalendar`), `src/components/calendar-import.tsx` (new), `src/app/(tabs)/index.tsx`; packages via `npx expo install expo-image-picker expo-image-manipulator`

**Intent**: "Read calendar screenshot" picks an image (library or camera), compresses it (long side 1600 px, JPEG 0.7), sends it with today's date, then replaces today's `source: 'screenshot'` meetings with the result (owner-added meetings stay). Shows "Read N meetings" or a clear failure ("Couldn't read the screenshot. Add meetings by hand or try again."). Meetings stay editable/removable and show "from screenshot".

### Success Criteria:

#### Automated Verification:

- `npm run test:functions` (read-calendar parsing, validation, no-key failure)
- `npm test` (replace-screenshot-meetings rule keeps owner meetings), `npm run typecheck`, `npx expo lint`, `npm run build:web`

#### Manual Verification:

- With the Anthropic key set, a real work-calendar screenshot on the iPhone produces the right meetings and the plan flows around them
- Without network or key, the failure message shows and the plan is unaffected

**Implementation Note**: Production needs the S-04 secrets (`ANTHROPIC_API_KEY`) and `npx supabase functions deploy read-calendar` with the owner's yes.

---

## Testing Strategy

### Unit Tests:

- Planner rules and edge cases (listed per phase), entity round-trips, settings defaults, screenshot-meeting replacement.

### Integration Tests:

- pgTAP: RLS and apply_changes for `setting`, `meeting`, `day_plan`.
- Deno: read-calendar validation and parsing with a fake Claude.

### Manual Testing Steps:

1. Set hours 08–17, add a 10:00–11:00 meeting, check slots skip it.
2. Complete the first task; later tasks move earlier.
3. Approve, move a task down, pin one at 15:00; reload on another device.
4. Read a real calendar screenshot; fix one misread time by hand.

## Performance Considerations

The planner is O(tasks × gaps) over at most a few hundred tasks: trivial on device, re-run each minute. Screenshot reads are one Haiku call per screenshot; no polling or per-keystroke calls.

## Migration Notes

Additive only (new columns with defaults, new tables). Production: dry run, owner's yes, then push, as with S-04.

## References

- PRD: `context/foundation/prd.md` (US-01, FR-021, FR-035, Business Logic)
- Roadmap: `context/foundation/roadmap.md` (S-05)
- Similar: `src/lib/tags.ts` (entity), `supabase/migrations/20261215220000_tags.sql` (sync table), `supabase/functions/ai-preview/` (owner-JWT function)

## Deviations from this plan (recorded after implementation review)

These replace the matching text above; the phase blocks are kept as written.

- **Time zone**: "Today" and slot times follow the device's clock, like the rest of the app (`localDay` in `src/lib/tasks.ts`), not `owner_settings.time_zone`. `Settings` has no `timeZone`.
- **Done tasks**: tasks completed today are listed under "Done today" below the plan, not greyed in a slot. `day_plans` stores no slot times, so "the slot they had" can't be recovered.
- **Range checks**: the database does not check start < end for hours or meetings (a merged row from two devices could otherwise block the outbox). The Account screen and the meeting editor validate; the planner falls back to default hours and skips meetings that make no sense.
- **Day-plan id**: derived from owner + date (the same on every device), not random; `unique (owner_id, plan_date)` stays as a safety net.
- **Pins**: a pin holds until its slot has ended (a task pinned at 10:00 stays there while it is being worked on); the pin field refuses times outside the work day or already over.
- **Q2 fill**: only when every Today task fits; fill slots have no Move/Pin controls.
- **Screenshot reading**: a refusal or unreadable answer is an error (503), and a reading with no meetings never removes existing ones. Editing a screenshot meeting makes it the owner's, so later readings keep it.
- **Evening**: once the work day is over, open tasks are listed as "Left for tomorrow" instead of "Doesn't fit today".

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Hours, meetings and plan storage

#### Automated

- [x] 1.1 Migration applies and pgTAP passes — f0014b0
- [x] 1.2 Unit tests pass (entity round-trips, settings defaults) — f0014b0
- [x] 1.3 Type checking and lint pass — f0014b0

#### Manual

- [x] 1.4 Changing hours on one device shows on another after sync — verified on iPhone 2026-12-19

### Phase 2: Planner and Today plan

#### Automated

- [x] 2.1 Planner tests pass — c439501
- [x] 2.2 Type checking, lint and web build pass — c439501

#### Manual

- [x] 2.3 On the iPhone, Today shows the plan around a hand-added meeting, and completing a task re-flows the rest — verified on iPhone 2026-12-19
- [x] 2.4 Offline, the plan still shows and updates — verified on iPhone 2026-12-19

### Phase 3: Approve and adjust

#### Automated

- [x] 3.1 Planner tests pass for approval, pins and new tasks — 37ee378
- [x] 3.2 Typecheck, lint and unit tests pass — 37ee378

#### Manual

- [x] 3.3 Approving on the iPhone, then adding a task on the web, shows it as "new" on both — verified on iPhone 2026-12-19
- [x] 3.4 Daily planning takes under 5 minutes, mostly approving — verified by the owner 2026-12-19

### Phase 4: Reading a calendar screenshot

#### Automated

- [x] 4.1 Function tests pass — 057a760
- [x] 4.2 Unit tests, typecheck, lint and web build pass — 057a760

#### Manual

- [x] 4.3 A real work-calendar screenshot produces the right meetings and the plan flows around them — verified on iPhone 2026-12-19
- [x] 4.4 Without network or key, the failure message shows and the plan is unaffected — verified on iPhone 2026-12-19
