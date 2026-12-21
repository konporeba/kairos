# Wrap-up and Streaks (S-22) Implementation Plan

## Overview

At the end of the work day, a wrap-up card on Today closes the day in one tap. It shows what got done, lists what moves to the next work day, and moves it on approval. The wrap-up is safe to skip: the overnight jobs then do the same moves, with the same postponement counts. A server job closes every day with a result (hit, miss, freeze, rest or day off) and keeps a plan streak. Rest days and banked freezes mean one bad day doesn't reset it (FR-030, FR-031; PRD Business Logic: a day **hits the plan** when all of its Q1 tasks and at least 80% of planned tasks are done).

## Current State Analysis

- **The plan is rebuilt on every render** (`buildDayPlan`, `src/lib/day-plan.ts:136`). Only the owner's choices are stored, in `day_plans` (`task_order`, `pins`, `approved_at`). `task_order` is rewritten on every move up or down (`movedOrder → approve`, `src/app/(tabs)/index.tsx:166`), so it is not a stable record of what the owner committed to. Nothing records what was planned on a past day.
- **Devices keep only 14 days of day plans** (`firstKeptDay`, `src/lib/meetings.ts:36`), and they prune old completed tasks (`taskEntity.keep`, `src/lib/tasks.ts:466`). A streak needs every day back to the last break, so it can't be computed on the device.
- **The roll-over** (`jobs.rollover_owner`, `supabase/migrations/20261220090000_postponements.sql`, redefined in `20261222090000_rollover_review_fixes.sql`) runs at minute 5 of every hour. Once the owner's day has begun, it moves every open task due before today to today, logs the move in `ai_changes`, and inserts an `auto` postponement. It runs on every calendar day, so a task left open on Friday is moved Sat, Sun and Mon: 3 postponements and "chronic" by Monday.
- **Owner moves later are counted** by the trigger `record_owner_postponement`. Its "Move to…" rule *replaces* a roll-over made today instead of adding a postponement. A wrap-up move must **not** go through that rule (see Critical Implementation Details).
- **Undated tasks captured today** are on Today only because of their capture day (`todayTasks`, `src/lib/tasks.ts:536`). If they aren't done, they drop off Today tomorrow without being moved.
- **Work days** (`owner_settings.work_days`, ISO 1–7, default Mon–Fri) and the owner's day in their time zone (`sync.owner_today`, `sync.owner_time_zone`) already exist on the server; the device has `workDaysOf`, `weekdayName` (`src/lib/settings.ts`).
- **Push**: the reminders job (`jobs.reminders_due`, every minute) claims moments in `reminder_sends` (`unique (task_id, kind, fire_at)`, `task_id not null`; kinds `reminder` and `follow_up`). `send-reminders` sends them. Every message is tied to a task today.
- **Read-only synced entities** follow `postponementEntity` (`src/lib/postponements.ts:45`): `fieldToKey: {}`, `create: () => null`, and `keep: () => true`.
- **Job health**: every scheduled job writes `job_runs` and is listed in `JOBS` (`src/lib/job-health.ts:23`).

## Desired End State

- **Today header**: the streak and freezes left, e.g. "🔥 12 · ❄ 2", plus today's live progress, e.g. "Q1 2/3 · 6/8 planned". Tapping it opens a sheet with the last 14 days (hit / miss / freeze / rest / off), a "Day off today" switch and a "Days off…" range for planned time off.
- **Every approval** (Approve plan, Approve again, move up/down) adds the ids of the tasks that currently have a time slot to the day's approved set, and their Q1 tasks to the Q1 set. Tasks are never removed from these sets. The server merges them as a union.
- **The wrap-up card** shows on Today on work days, from one hour before work-day end until midnight. A "Wrap up" link opens it any time. It lists:
  - Done today.
  - "Moves to Mon 22 Dec": open dated tasks due today or earlier, and open undated tasks captured today. Each row offers ✓ done and Move to….
  - "Stays on Today": tasks with a start date and no due date.
  - Today's result if the day closed now ("Hits the plan" or "Misses: 1 Q1 task open · 5/8 done", and whether a freeze would be used).

  One tap on **Approve wrap-up** moves the listed tasks on the server. A dated task gets due date = next work day (time kept) and one new `owner` postponement. An undated one gets start date = next work day, which is not a postponement. After approval the card shows "✓ Wrapped up · 4 moved to Mon".
- **Skipping the wrap-up** gives the same end state. The roll-over moves overdue tasks to the next work day (on a rest day it moves them to the next work day, not to that day), and the close-day job carries undated tasks captured that day to the next work day (logged in `ai_changes`, undoable).
- **Closing each day**: after the owner's midnight, an hourly `close-day` job closes every unclosed day up to yesterday, writing one `plan_days` row each (outcome, counts, streak, freezes) and a `job_runs` row.
- **Push**: on work days at work-day end, one push "Time to wrap up your day" opens the wrap-up. It isn't sent when the day is already wrapped up or marked off.

Verify by checking `npm run test:db`, `npm test`, `npm run test:functions`, and on the iPhone: one evening wrap-up, one skipped evening, and one Friday-to-Monday.

### Key Discoveries:

- The planner never stores what it planned: `plannedOrder` (`src/lib/day-plan.ts:290`) is only stored on approve, and moves overwrite it. The approved set needs its own field that only grows.
- The trigger's replace rule (postponements migration, `record_owner_postponement`) would turn "rolled over this morning, wrapped up tonight" into 1 postponement. The skip path gives 2. The wrap-up therefore moves tasks on the server inside a function that bypasses the trigger and writes its own postponement.
- `reminder_sends.task_id` is `not null` with `unique (task_id, kind, fire_at)` (`20261225110000_reminder_job.sql:19,28`; kind added in `20261228100000_follow_up_push.sql`). A per-owner wrap-up push needs a nullable `task_id` and its own uniqueness.
- The sync functions for day plans (`sync.apply_day_plan_change`, `sync.plan_pins`) and `public.apply_changes` were last redefined in `20261230090000_time_entries.sql`. New migrations must start from that latest body.

## What We're NOT Doing

- Changing the planner for days off (Today still plans a day marked off; the day just doesn't count).
- Backfilling streak history before launch: the first closed day is the day before the first job run.
- AI-written wrap-up text, a "what got done" summary beyond the lists, or the weekly review (S-27) and reports (S-26).
- Changing per-task postpone display (S-06) or the stuck-task prompt (S-21).
- A configurable wrap-up push time (it fires at work-day end).
- Fixing the device-clock vs settings-time-zone mismatch (known S-06 risk, unchanged).
- Counting "Doesn't fit today" tasks or best-hours fillers in the streak (owner decision).

## Implementation Approach

The server owns everything that counts. The device records the owner's choices on the existing `day_plans` row: the approved set, the Q1 set, day off, and the wrap-up request. The server merges the sets as unions, applies wrap-up moves, closes days in a job, and stores outcomes in a new read-only `plan_days` table. The device syncs `plan_days` (tiny, kept forever) for history and the streak. It computes only today's live progress, with a pure TypeScript copy of the rule. Matching cases in pgTAP and Jest keep the two copies in step. One helper, "next work day" (SQL and TS), is shared by the roll-over, the wrap-up and the carry.

### Streak rules (decided with the owner, 2026-12-21)

- **Approved set** of day D: every task that had a time slot in the plan when the owner approved, at any approval on D. Overflow and best-hours fillers are excluded. Tasks moved off the day still count. Tasks deleted by close time drop out.
- **Q1 set**: approved tasks in Q1 at the approval where they were added.
- **Done**: `completed_at` on D in the owner's time zone.
- **Hit**: approved on D, every live Q1 task done, and `done × 100 ≥ planned × 80` (inclusive: 4/5 hits). Approved with 0 planned also counts as a hit.
- **Outcome**, checked in this order:
  1. Day off → `off`.
  2. Hit → `hit` (also on a rest day).
  3. Non-work weekday → `rest`.
  4. Work day, not hit (including never approved): with a freeze banked → `freeze` (bank − 1); else → `miss`.
- **Streak**: `hit` adds 1. `rest`, `off` and `freeze` keep it as it is. `miss` resets it to 0.
- **Freezes**: start at 2, max 2. Each `hit` adds 1 to `hits_toward_freeze`. At 5, it resets to 0 and, if the bank is under 2, the bank gains 1.
- **Day off** can be set for today or any future date. Changes to earlier dates are ignored by the server.

## Critical Implementation Details

- **Wrap-up moves bypass the owner-move trigger.** The server's wrap-up step updates `due_date` with `field_source.due_date = 'owner'`. That would fire `record_owner_postponement`, whose "Move to…" rule replaces today's roll-over. The wrap-up step sets a transaction-local flag (`set_config('kairos.wrap_up', 'on', true)`) that the trigger checks to return early. The step then inserts its own `owner` postponement, so every wrap-up move is +1, the same as the skip path.
- **Set fields merge as unions, not last-write-wins.** `planned_ids` and `q1_ids` in `apply_day_plan_change` are stored as the union of the stored and incoming values, so two devices approving offline converge. The device also sends its local union. `wrapped_at` is set once; a later value is ignored. The `wrap_moves` payload is processed only on the change that first sets `wrapped_at`.
- **The wrap-up re-checks eligibility on the server.** It acts only on listed tasks that are still open, live and not waiting, and either due on or before the plan date (gets due = next work day after the plan date) or undated, unstarted and captured on the plan date (gets start = that day). A wrap-up synced the next morning, after the roll-over already moved a task, finds it no longer due on or before the plan date (it is due today) and skips it. This keeps the two paths from double-counting.
- **Order of the overnight jobs doesn't matter.** Close-day reads only the approved and Q1 sets, `completed_at`, `deleted_at` and `day_off`. The roll-over changes only due dates, so either job may run first.

## Phase 1: Server — approved sets, day outcomes, close-day job, work-day roll-over

### Overview

Schema, merge rules, the wrap-up step, the close-day job, the next-work-day roll-over and job health, all covered by pgTAP tests.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270101090000_wrap_up_and_streaks.sql`

**Intent**: Add the stored pieces and server rules for wrap-up and streaks. The migration is not destructive (new columns with defaults, a new table, redefined functions, one new cron job).

**Contract**:
- `public.day_plans` adds:
  - `planned_ids uuid[] not null default '{}'`
  - `q1_ids uuid[] not null default '{}'`
  - `day_off boolean not null default false`
  - `wrapped_at timestamptz`
- `sync.apply_day_plan_change` (redefined from the latest body) accepts:
  - `planned_ids` and `q1_ids`: union-merged.
  - `day_off`: per-field later-wins, ignored when `plan_date < sync.owner_today(owner)`.
  - `wrapped_at`: set once.
  - `wrap_moves uuid[]`: transient, not stored. When it comes with the first `wrapped_at`, the function calls `sync.wrap_up(owner, plan_date, ids)`.
- `sync.next_work_day(p_owner uuid, p_from date) returns date`: the first date ≥ `p_from` whose ISO weekday is in the owner's `work_days`.
- `sync.wrap_up(...)`: sets the `kairos.wrap_up` flag and applies the eligible moves from Critical Implementation Details, with owner-source field stamps. Each due-date move inserts `postponements(kind 'owner', reason 'Wrap-up: moved to <Dy D Mon>')`.
- `public.record_owner_postponement`: returns early when `current_setting('kairos.wrap_up', true) = 'on'`.
- `public.plan_days`:
  - Columns: `id`, `owner_id`, `day date`, `outcome text check in ('hit','miss','freeze','rest','off')`, `approved boolean`, `planned int`, `done int`, `q1_planned int`, `q1_done int`, `streak int`, `freezes int`, `hits_toward_freeze int`, `closed_at`, `updated_at`.
  - `unique (owner_id, day)`, an `(owner_id, updated_at)` index.
  - RLS: select-only for `owner_id = auth.uid()`; written only by the job.
- `jobs.close_owner_days(p_owner) returns integer`:
  - Closes every day from the day after the last `plan_days.day` up to `owner_today − 1`, at most 60 days.
  - With no rows yet (first run), it starts at `owner_today − 1` only if that day has an approved day plan; otherwise it closes nothing until tomorrow (see Migration Notes).
  - Applies the outcome, streak and freeze rules in date order.
  - For each closed day D, carries open, undated, unstarted, not-waiting tasks captured on D to `start_date = sync.next_work_day(greatest(D + 1, owner_today))`. Source `ai`, logged in `ai_changes` (model `close-day`, before/after).
- `jobs.close_days()`:
  - Advisory lock; one `job_runs` row per owner (`close-day`, ok with "Closed N days" or failed); prunes its own `job_runs` older than 14 days.
  - Scheduled with `cron.schedule('close-day', '10 * * * *', …)`.
- `jobs.rollover_owner` (redefined):
  - Target = `sync.next_work_day(p_owner, owner_today)`; moves open tasks with `due_date < owner_today`.
  - Reason text is unchanged. Postponement `to_date` and the `ai_changes` "after" value are the target.
- The `public.apply_changes` and sync read paths carry the new `day_plans` columns (redefined from the latest body).
- **Ordering:** add the columns before redefining the functions, and the trigger guard before `sync.wrap_up`.

#### 2. pgTAP tests

**File**: `supabase/tests/wrap_up_and_streaks.test.sql`, `supabase/tests/rollover_work_days.test.sql`

**Intent**: Pin every decided rule on the server.

**Contract**: Named cases:
- Sets and day off:
  - Union merge from two "devices".
  - `day_off` ignored for a past date.
  - `wrapped_at` set once.
- Outcomes:
  - 4/5 with all Q1 done → hit; 3/5 → miss or freeze.
  - Q1 open, 9/10 done → not a hit.
  - Approved with 0 planned → hit.
  - Never approved on a work day → freeze, then miss when the bank is empty.
  - Hit on a Saturday → hit; nothing on a Saturday → rest; day off → off.
  - A task deleted before close drops out of planned.
  - A task completed the next morning doesn't count.
- Streak and freezes:
  - Streak carries over rest, off and freeze; resets on miss.
  - A freeze is earned after 5 hits, capped at 2.
  - Catch-up closes 3 missed days in order.
  - Re-running the job closes nothing twice.
- Carry:
  - An undated task captured on D gets the next work day as its start date, with an `ai_changes` row.
  - A task captured after the last approval is carried too.
  - Fillers that weren't captured on D are not carried.
- Wrap-up:
  - A dated task moves to the next work day with exactly one new `owner` postponement, even when it was rolled over that morning; the total is 2, the same as the skip path.
  - Friday → Monday.
  - A wrap-up arriving after the roll-over skips moved tasks.
- Roll-over:
  - On Saturday, a Friday task → Monday, with 1 postponement of 3 days.
  - No move on Sunday.
  - Work-day behaviour unchanged.
- `job_runs` rows for `close-day`.
- `rls_guard` passes for `plan_days`.

Update existing S-06 roll-over tests whose expectations assumed calendar days.

#### 3. Job health

**File**: `src/lib/job-health.ts`

**Intent**: Warn when closing days stops.

**Contract**: Add `{ name: 'close-day', label: 'Plan streak', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS }` with an S-22 comment; extend `src/lib/__tests__/job-health.test.ts` if it lists jobs.

#### 4. AGENTS.md note

**File**: `AGENTS.md`

**Intent**: The roll-over exception now names the next work day, and the close-day carry is a logged AI change.

**Contract**: Adjust the FR-024 hard-rule sentence: "moves an overdue due date to today (the next work day on a rest day)". Add that undated tasks captured on a day are carried to the next work day's start date, logged in `ai_changes`.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- pgTAP passes, including new and updated roll-over tests and the RLS guard: `npm run test:db`
- Typecheck, lint and unit tests pass: `npm run typecheck`, `npx expo lint`, `npm test`

#### Manual Verification:

- In local Supabase, `select jobs.close_days()` on seeded data writes the expected `plan_days` rows and a `close-day` `job_runs` row

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Device — synced outcomes, approval sets, streak rules

### Overview

The device stores the approved and Q1 sets on approval, syncs `plan_days`, and has pure, tested helpers for today's live progress, the streak display, the next work day and the wrap-up lists.

### Changes Required:

#### 1. Day plan fields

**File**: `src/lib/day-plans.ts`

**Intent**: Carry the new fields on `DayPlan`.

**Contract**:
- `DayPlan` gains `plannedIds: string[]`, `q1Ids: string[]`, `dayOff: boolean`, `wrappedAt: string | null`. `DayPlanFields` gains `planned_ids`, `q1_ids`, `day_off`, `wrapped_at`, `wrap_moves`.
- `columns`, `fromRow`, `fieldToKey` (no key for `wrap_moves`), `create` and `normalise` are extended.
- `keep` / `fullFetchFilters` also keep today and future dates, so planned days off survive (rows from 14 days back stay as now).

#### 2. Plan days entity

**File**: `src/lib/plan-days.ts` (new), registered in `src/lib/entities.ts`, `src/lib/sync-model.ts` (`EntityName` gains `'plan_day'`), and wherever `sync-engine.ts` exposes visible rows (like `postponements`)

**Intent**: A read-only synced copy of closed days.

**Contract**: `PlanDay { id, day, outcome, approved, planned, done, q1Planned, q1Done, streak, freezes, hitsTowardFreeze, closedAt }`. The entity follows the `postponementEntity` pattern (server-written, `keep: () => true`).

#### 3. Streak rules

**File**: `src/lib/streak.ts` (new)

**Intent**: The TypeScript copy of the server rules for today, plus wrap-up helpers.

**Contract**:
- `nextWorkDay(from: string, workDays: number[]): string`
- `dayProgress({ plan, tasks, date }) → { approved, planned, done, q1Planned, q1Done, hits }`: the same counting as the server.
- `outcomeIfClosedNow(progress, { workDay, dayOff, freezes }) → Outcome`: the same order of checks as the server.
- `streakNow(planDays, todayProgress) → { streak, freezes, today: 'hit' | 'on-track' | 'at-risk' | 'rest' | 'off' }`: the streak and freezes come from the latest `plan_day`, and from 0 and 2 when there are none.
- `wrapUpLists(tasks, date, now) → { done, moves: { task, kind: 'due' | 'start' }[], stays }`: the same eligibility as `sync.wrap_up`.
- `approvalSets(result, now, stored) → { planned_ids, q1_ids }`: union of the stored sets with the current slotted, non-filler task ids, and the Q1 ids among them.

#### 4. Approve with sets

**File**: `src/app/(tabs)/index.tsx` (the `approve` helper)

**Intent**: Every approval also sends the union sets.

**Contract**: `saveDayPlan(date, { task_order, approved_at, ...approvalSets(plan, now, stored) })`.

#### 5. Unit tests

**File**: `src/lib/__tests__/streak.test.ts`, `src/lib/__tests__/day-plans.test.ts` (or the existing `day-plan-data.test.ts`)

**Intent**: The same named cases as the pgTAP outcome, streak and freeze tests, so the two rule copies can't drift.

**Contract**:
- The pgTAP outcome, streak and freeze cases, by name.
- `nextWorkDay` across a weekend and with custom work days.
- `wrapUpLists`: rolled-over task, undated captured today, start-date task, waiting task excluded, filler excluded.
- `approvalSets`: union keeps a task moved out; excludes overflow and fillers.
- The `plan_day` entity maps rows.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`
- pgTAP still passes: `npm run test:db`

#### Manual Verification:

- On `npm run web`, approving the plan stores `planned_ids` / `q1_ids` on the day plan row (seen in local Supabase); moving a task up keeps every earlier id

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Screens — streak header, history and days off, wrap-up card

### Overview

The owner sees the streak while working, can mark days off, and can close the day in one tap.

### Changes Required:

#### 1. Streak header

**File**: `src/components/streak-bar.tsx` (new), used in `src/app/(tabs)/index.tsx` header

**Intent**: One compact line with the streak, freezes and today's progress, styled for risk.

**Contract**:
- The line reads "🔥 12 · ❄ 2 · Q1 2/3 · 6/8 planned".
- When the plan isn't approved: "Approve your plan to count today".
- On a rest day or day off: "Rest day" / "Day off".
- Open Q1 tasks are shown in the accent colour.
- Tapping opens the streak sheet.

#### 2. Streak sheet

**File**: `src/components/streak-sheet.tsx` (new)

**Intent**: History and days off.

**Contract**:
- The last 14 `plan_days`, newest first, with outcome, done/planned and Q1, plus today's live row.
- A "Day off today" switch, which saves `day_off` on today's day plan.
- "Days off…": a from–to date range, today or later, that writes `day_off: true` to each date's day plan via `dayPlanId`. It also lists upcoming days off with a remove action.
- Freeze explanation: "A missed work day uses a freeze. You earn one back every 5 hit days (max 2)."

#### 3. Wrap-up card

**File**: `src/components/wrap-up-card.tsx` (new), used on Today; Today reads `?wrapup=1` (Expo Router search params, check the docs for SDK 58) to open it

**Intent**: One-tap end of day.

**Contract**:
- **When it shows**: on work days, not on a day off, from work-day end − 60 min until midnight, or when opened through the "Wrap up" header link or the push.
- **Sections**:
  - Done today.
  - "Moves to <next work day label>", with each row's ✓ and Move to… (existing `move-to.tsx`).
  - "Stays on Today".
  - The result if closed now: "Hits the plan" / "Misses: …" / "Uses a freeze (1 left)".
- **Approve wrap-up** saves `{ wrapped_at: now, wrap_moves: ids }` on today's day plan.
- **After approval** the card collapses to "✓ Wrapped up · N moved to Mon". Until sync confirms the moves, Today shows the listed tasks under that line rather than in the plan.
- The design guide topic isn't needed: it follows the existing `overload-banner` / `follow-ups` card styling.

### Success Criteria:

#### Automated Verification:

- Typecheck, lint, unit tests pass: `npm run typecheck`, `npx expo lint`, `npm test`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On `npm run web` with local Supabase:
  - The streak line updates live as tasks complete.
  - Marking a Q1 task done switches "at risk" to "on track".
- Wrap-up:
  - Lists the right tasks.
  - ✓ and Move to… work per row.
  - Approve moves dated tasks to the next work day with one postponement each, and undated tasks to a start date.
  - The card collapses afterwards.
- On a Friday (or with work days set to make tomorrow a rest day), the wrap-up says "Moves to Mon".
- Day off today and a future range save; a day off hides the wrap-up card.
- `select jobs.close_days()` after changing the local clock or date data shows the day in the history sheet.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Wrap-up push

### Overview

One push per work day at work-day end. It isn't sent once the day is wrapped up or off.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270101100000_wrap_up_push.sql`

**Intent**: A third kind of moment in the reminders job.

**Contract**:
- `reminder_sends`:
  - `task_id` becomes nullable.
  - `kind` check gains `'wrap_up'`.
  - Check `(kind = 'wrap_up') = (task_id is null)`.
  - Partial unique `(owner_id, kind, fire_at) where kind = 'wrap_up'`.
- `jobs.reminders_due` (redefined from its latest body) also claims a `wrap_up` moment at the owner's `work_end` in their time zone, on dates whose ISO weekday is a work day. It skips the claim when that date's day plan has `wrapped_at` set or `day_off`.
- `take_reminder_claims` is unchanged in shape (it already returns `kind`; `task_id` may be null).

#### 2. Sender

**File**: `supabase/functions/send-reminders/index.ts` (+ its tests)

**Intent**: Send `wrap_up` claims without a task.

**Contract**: For a `wrap_up` claim, it skips the task lookup and sends title "Time to wrap up your day", with the URL opening Today with `?wrapup=1`. It re-checks `wrapped_at` and `day_off` before sending and records it like other claims.

#### 3. Tests

**File**: `supabase/tests/wrap_up_push.test.sql`, Deno tests beside `send-reminders`

**Intent**: Pin the claim rules.

**Contract**:
- One claim per owner per work day at work end; none on a rest day, a wrapped-up day or a day off.
- Re-running the job doesn't claim twice.
- The sender handles a null task and the deep link.
- Existing reminder and follow-up tests stay green.

### Success Criteria:

#### Automated Verification:

- Migration applies: `npm run db:reset`
- pgTAP passes: `npm run test:db`
- Edge function tests pass: `npm run test:functions`
- `npm test`, `npm run typecheck`, `npx expo lint` pass

#### Manual Verification:

- Locally, with work end set a few minutes ahead, the push arrives on web, and tapping it opens the wrap-up card
- After wrapping up, no push for that day

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Production

### Overview

Ship and check over real evenings and one weekend.

### Changes Required:

#### 1. Deploy

**File**: none (operations)

**Intent**: Apply both migrations to production, deploy `send-reminders`, and merge to `main` (CI deploys the web app).

**Contract**: `npx supabase db push`, then `npx supabase functions deploy send-reminders`. The migrations aren't destructive, but take a backup first per `ops/backup/` because the roll-over changes. A human approves the merge.

### Success Criteria:

#### Automated Verification:

- CI on `main` passes (lint, typecheck, `npm test`, web build)
- Production `job_runs` shows `close-day` ok within 2 hours of deploy

#### Manual Verification:

- On the iPhone Home Screen app:
  - The wrap-up push arrives at work end; one-tap approve moves tasks and they appear on the next work day.
  - After a skipped evening, the next morning shows the same moves (roll-over note on dated tasks, undated tasks on Today).
- After the first night, the streak sheet shows yesterday's outcome.
- After the first weekend, Friday's open tasks were moved once to Monday (1 postponement each).
- Account → scheduled jobs shows "Plan streak" healthy.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `streak.ts`: every outcome, streak and freeze case named the same as in pgTAP; `nextWorkDay`; `wrapUpLists`; `approvalSets`.
- Entity mapping for `plan_day` and the new `day_plan` fields.

### Integration Tests:

- pgTAP: union merge, wrap-up moves and counts vs. the skip path, close-day catch-up and idempotence, carry, roll-over on rest days, push claims, RLS.
- Deno: `send-reminders` with a `wrap_up` claim.

### Manual Testing Steps:

1. Approve a plan with 5 slotted tasks (1 Q1). Move 1 to tomorrow and complete 4, including the Q1. The live line shows "4/5", and the next morning the day shows as a hit.
2. Leave a Q1 open and complete 9/10. The day uses a freeze (or misses when none are left).
3. On Friday evening, wrap up: tasks move to Monday, one postponement each.
4. Skip the wrap-up on a weekday: the next morning, dated tasks show the roll-over note and undated ones are on Today.
5. Mark next Monday–Wednesday as days off: they close as `off`, and the streak is kept.

## Performance Considerations

`plan_days` adds one row per day (about 365 a year), kept on the device for good. The close-day job does a handful of indexed queries per owner per hour and acts only after midnight. The push adds one claim check per minute in the existing job.

## Migration Notes

Not destructive. Existing `day_plans` rows get empty sets, so days before launch aren't evaluated. So that launch doesn't spend a freeze on an unrecorded day, the first run starts at `owner_today − 1` only when that day has an approved day plan, and otherwise waits for the first full day after launch. The roll-over change applies from the next hourly run.

## References

- Roadmap: `context/foundation/roadmap.md` § S-22
- Day planner: `src/lib/day-plan.ts`, `src/lib/day-plans.ts`, `src/app/(tabs)/index.tsx`
- Roll-over and postponements: `supabase/migrations/20261220090000_postponements.sql`, `20261222090000_rollover_review_fixes.sql`, `src/lib/postponements.ts`
- Push: `supabase/migrations/20261225110000_reminder_job.sql`, `20261228100000_follow_up_push.sql`, `supabase/functions/send-reminders/`
- Prior plans: `context/archive/2026-12-18-ai-day-plan/`, `context/archive/2026-12-19-overdue-replan-and-postpones/`, `context/archive/2026-12-20-waiting-for-follow-ups/`

## Review Addenda (2026-12-21)

Changes decided while triaging `reviews/impl-review.md`. Where they differ from a phase above, they replace it.

- **F1 — Move to… after a weekend roll-over.** The roll-over now runs on rest days too (Saturday moves Friday's task to Monday), so "Move to…" replaces the roll-over whose target is the task's due date when that date is today, whenever it ran. This is the rule the device already used (`todaysRollover`). Migration `20270102090000_wrap_up_review_fixes.sql`; the S-06 case in `postponements.test.sql` that expected a new postponement now expects the replacement.
- **F2 — Opening the wrap-up.** The link or the push (`?wrapup=1`) opens the card for that day only; it closes after approval and does not carry into the next day. Once approved, the "✓ Wrapped up" line stays on Today for the day.
- **F3 — The wrapped-up line.** "N moved to Mon" is counted from data every device has: the tasks this device still waits on, plus the tasks whose due or start date carries the wrap-up's edit stamp (the day plan's `wrapped_at` stamp). It replaces "Today shows the listed tasks under that line until sync confirms": the moved tasks just leave the plan.
- **F4 — Q1 set.** A task's quadrant counts at the approval that first adds it to the planned set; a planned task that becomes Q1 later doesn't join the Q1 set.
- **F5 — Owner-cleared start dates.** The wrap-up (server and device) leaves an undated task whose start date the owner cleared, as the overnight carry does; the card lists it as staying.
- **F7 — Days off.** Today's day off uses the toggle; "Days off…" ranges start tomorrow.
- **F9 — Device day vs settings time zone (accepted).** If the device's date differs from the time zone in settings, a wrap-up for the device's "today" can be a future day on the server; `wrapped_at` is stored but no tasks move. The overnight roll-over and carry still move them. This is the time-zone risk already accepted in S-06 (`TimeZonePrompt`).
- **F6 — First close after deploy.** The first close scores yesterday only when its approved plan recorded planned tasks; a plan approved before this release (empty sets) is skipped, so the streak starts on the first measured day. This tightens the rule in Migration Notes.
- **F8 — Test gap.** `wrap_up_review_fixes.test.sql` covers a never-approved work day with a freeze banked (→ freeze, streak kept).

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Server — approved sets, day outcomes, close-day job, work-day roll-over

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — fd19eb2
- [x] 1.2 pgTAP passes, including new and updated roll-over tests and the RLS guard: `npm run test:db` — fd19eb2
- [x] 1.3 Typecheck, lint and unit tests pass: `npm run typecheck`, `npx expo lint`, `npm test` — fd19eb2

#### Manual

- [x] 1.4 In local Supabase, `select jobs.close_days()` on seeded data writes the expected `plan_days` rows and a `close-day` `job_runs` row — fd19eb2

### Phase 2: Device — synced outcomes, approval sets, streak rules

#### Automated

- [x] 2.1 Unit tests pass: `npm test` — 4abf997
- [x] 2.2 Typecheck and lint pass: `npm run typecheck`, `npx expo lint` — 4abf997
- [x] 2.3 pgTAP still passes: `npm run test:db` — 4abf997

#### Manual

- [x] 2.4 On `npm run web`, approving the plan stores `planned_ids` / `q1_ids`; moving a task up keeps every earlier id — 4abf997

### Phase 3: Screens — streak header, history and days off, wrap-up card

#### Automated

- [x] 3.1 Typecheck, lint, unit tests pass — 66ab84e
- [x] 3.2 Web build succeeds: `npm run build:web` — 66ab84e

#### Manual

- [x] 3.3 The streak line updates live; a done Q1 switches at-risk to on-track — 66ab84e
- [x] 3.4 Wrap-up lists the right tasks; ✓ and Move to… per row work; Approve moves dated tasks to the next work day with one postponement each and undated tasks to a start date; card collapses — 66ab84e
- [x] 3.5 On a Friday (or with tomorrow a rest day), the wrap-up says "Moves to Mon" — 66ab84e
- [x] 3.6 Day off today and a future range save; a day off hides the wrap-up card — 66ab84e
- [x] 3.7 `select jobs.close_days()` shows the closed day in the history sheet — 66ab84e

### Phase 4: Wrap-up push

#### Automated

- [x] 4.1 Migration applies: `npm run db:reset` — dea71ff
- [x] 4.2 pgTAP passes: `npm run test:db` — dea71ff
- [x] 4.3 Edge function tests pass: `npm run test:functions` — dea71ff
- [x] 4.4 `npm test`, `npm run typecheck`, `npx expo lint` pass — dea71ff

#### Manual

- [x] 4.5 With work end a few minutes ahead, the push arrives on web and opens the wrap-up card — dea71ff
- [x] 4.6 After wrapping up, no push for that day — dea71ff

### Phase 5: Production

#### Automated

- [x] 5.1 CI on `main` passes — 20e4ba8
- [x] 5.2 Production `job_runs` shows `close-day` ok within 2 hours of deploy

#### Manual

- [x] 5.3 iPhone: the wrap-up push arrives at work end; one-tap approve moves tasks to the next work day
- [x] 5.4 After a skipped evening, the next morning shows the same moves
- [x] 5.5 After the first night, the streak sheet shows yesterday's outcome
- [x] 5.6 After the first weekend, Friday's open tasks moved once to Monday (1 postponement each)
- [x] 5.7 Account → scheduled jobs shows "Plan streak" healthy
