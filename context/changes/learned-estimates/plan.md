# Learned Estimates Implementation Plan

## Overview

Roadmap S-19 (FR-016, FR-026). You can time a task with a simple start/stop timer, or answer "how long did this take?" in one tap when you complete it. Those real times teach Kairos how long similar tasks take. Plans then use a learned estimate instead of the flat 30-minute default for tasks you haven't sized. For tasks you have sized, the task screen shows what similar tasks really took and offers a one-tap "Use N".

## Current State Analysis

- **Lengths:** a task has one length, `tasks.duration_minutes` (added in `20261215180000_priority_and_dates.sql:17`, normalised by `sync.duration`). Only you set it, in the task editor ([task/[id].tsx:296](src/app/task/[id].tsx#L296)). Nothing estimates lengths: AI sorting never writes this field and the capture line doesn't read lengths.
- **How plans size a task:**
  - Every planner gets a length from `taskLength(task)` in [day-plan.ts:111](src/lib/day-plan.ts#L111). It returns your duration, else `DEFAULT_TASK_MINUTES = 30` marked `estimated` (shown as "~30m" in [plan-slot.tsx:76](src/components/plan-slot.tsx#L76) and [week-plan-view.tsx:323](src/components/week-plan-view.tsx#L323)).
  - Users of it: the day plan, the week plan ([week-plan.ts](src/lib/week-plan.ts)) and overload ([overload.ts](src/lib/overload.ts), via `taskMinutes`).
  - One spot bypasses it: `durationMinutes || 30` in [index.tsx:165](src/app/(tabs)/index.tsx#L165).
- **Completion:** `complete(id, done)` ([sync-engine.ts:752](src/lib/sync-engine.ts#L752)) returns a `CompleteResult`. `useCompleteTask` ([use-complete-task.ts:20](src/hooks/use-complete-task.ts#L20)) shows the undo / "Complete all" toast through [undo-toast](src/components/undo-toast.tsx). The follow-ups "Got it" path ([follow-ups.tsx:30](src/components/follow-ups.tsx#L30)) completes on its own.
- **What "similar" can use:**
  - `repeat_of` (each copy points to the one before it, [sync-engine.ts:358](src/lib/sync-engine.ts#L358)).
  - AI-written `keywords` (unique ignoring case).
  - `list_id` and tags.
  - There are no embeddings.
- **Device and Free-plan constraints:**
  - The app cannot run in the background on the iPhone and locks after 5 minutes away. A timer must therefore be a stored start time, not a running clock.
  - History starts at zero, because only active tasks are imported (PRD FR-019).
- **Pattern for a table the device writes:** day plans, which have a device entity, `sync.apply_day_plan_change` (`20261219090000_day_plan.sql:227`) and a branch in `sync.apply_changes` (latest definition: `20261229120000_meeting_notes_sync.sql`).

## Desired End State

- **Timer:**
  - The task screen has a timer: Start/Stop, the time so far, and the total logged on the task.
  - While a timer runs, a slim bar on Today shows the task and the time so far, with Stop.
  - Only one timer runs at a time. Starting another stops the first, with a toast "Stopped <title> · 25m".
  - A timer survives closing the app and shows on every device.
- **Long runs:** a run longer than 4 hours counts as 4 hours. On stopping, you're asked "Timer ran 14 h — keep 4 h or enter the real time?".
- **Completing a task:**
  - It stops any timer running on that task.
  - When the task has timer time (a timer running at completion, or runs already logged on it), the completion toast offers "How long?" quick picks: the timer total first, then 15m · 30m · 1h · 2h · Other. Ignoring it skips.
  - Completing a task with no timer time shows the usual toast with no prompt. You can still enter "Time spent" on the task screen.
  - "Other" opens the task screen's "Time spent" row.
  - Your answer is the task's actual time. Without an answer, the timer total is.
- **Learned estimates:**
  - For any task, an estimate is computed on the device from completed tasks' actual times:
    1. the repeat series (at least 3 samples),
    2. else the shared keyword with the most samples (at least 3),
    3. else the same list (at least 3),
    4. else none.
  - The estimate is the median of the group's last 20 samples, with a 25–75% range and the sample count.
  - The day plan, week plan, overload and the Today pin check use the learned estimate for tasks you haven't sized. These stay marked "~".
- **Task screen:**
  - It shows "Estimate ~45m (from 7 similar · keyword 'plumber')".
  - When your own length differs a lot from the estimate, it shows "Similar tasks took ~60m · Use 60". Tapping sets the length as yours.
  - A learned estimate is never written onto a task, so it never overrides what you set.

Verify with the automated checks per phase and the manual steps in Testing Strategy.

### Key Discoveries:

- `taskLength` is the single place lengths come from. Giving it an optional estimate updates all three planners, and its `estimated` flag already drives the "~" display ([day-plan.ts:111-115](src/lib/day-plan.ts#L111-L115)).
- The repeat copy carries `duration_minutes` under its original source ([sync-engine.ts:375-379](src/lib/sync-engine.ts#L375-L379)), so a series keeps your own length. Learning only adds the hint.
- Day plans are the pattern for a synced entity the device writes; postponements (server-only) are not.
- Estimates are deterministic and never written to tasks, so they create no `ai_changes` rows and need no undo. The "Use N" tap is your own edit.

## What We're NOT Doing

- No AI-judged similarity and no Claude call for estimates. Grouping is series, then keyword, then list.
- Learned values never replace a length you set. You get only the hint and "Use N".
- Only one timer at a time, no parallel timers, no Pomodoro or break features (PRD FR-016 note).
- No timer button on day-plan slots or task rows.
- No estimate shown in task rows.
- No server job and no estimates stored server-side. S-20 may add server use later.
- No ready-by forecast, at-risk warning or confidence wording. Those are S-20; this plan only exposes the range and count it needs.
- No editing or deleting of individual timer runs. A newer answer counts over older ones.
- No timer notifications or reminders for a long-running timer. The cap and the Today bar cover a forgotten timer.
- No duration parsing in the capture line.

## Implementation Approach

1. A synced, device-written `time_entries` table records two kinds of rows. A `timer` run (start; end when stopped; optional `minutes` when you entered the real time for a capped run). An `answer` (minutes from the completion prompt or the "Time spent" row).
2. The open timer is a row with no end, so it survives closing the app and syncs across devices. The server closes any other open run of yours when a new one starts, which enforces one timer at a time even across offline devices.
3. A pure `estimates.ts` derives each completed task's actual time and the learned estimate.
4. The planners receive estimates through `taskLength`.
5. The order is data → timer UI → completion prompt → estimates, so real data starts collecting before estimates are shown.

## Critical Implementation Details

- **Timing & lifecycle:** completing a task must stop its open timer in the same engine call, before the toast is built, so the toast can pre-fill the timer total. When completion is undone, the stopped run stays: the time was really spent.
- **State sequencing:** "Stop" on a run longer than 4 hours writes the run's end only after you choose "Keep 4 h" or enter the real time. Dismissing the prompt keeps 4 h. Never write an uncapped run and correct it afterwards, or the device would briefly learn the wrong number.
- **Performance constraints:** estimates are recomputed on every Today render. Build one index per render (tasks by series root, by keyword in lower case, by list, with their actual times), not a scan per task.

## Phase 1: Time log

### Overview

Store timer runs and answers in a synced table, with engine actions for start, stop and answer. There is no UI yet.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261230090000_time_entries.sql`

**Intent**: Create the owner-only time log that the device writes, and teach `apply_changes` to apply it. Starting a run closes any other open run of yours.

**Contract**:
- Table `public.time_entries`:
  - `id uuid pk`, `owner_id uuid default auth.uid()`
  - `task_id uuid` references `tasks` on delete cascade
  - `kind text check in ('timer','answer')`
  - `started_at timestamptz` (timer: required), `ended_at timestamptz null` (timer only, `>= started_at`)
  - `minutes integer null` (answer: required, 1–1440; timer: optional override when you entered the real time)
  - `created_at`, `updated_at` (trigger)
  - `field_edited_at`, `field_source jsonb`
  - Index `(owner_id, updated_at)`
  - Partial index on `(owner_id)` where `kind='timer' and ended_at is null`
- RLS: select/insert/update where `owner_id = auth.uid()`, with column grants as day plans have. No delete.
- `sync.apply_time_entry_change(change jsonb)`:
  - Refuses AI changes.
  - Insert needs a task of yours. `kind` cannot change.
  - An insert of an open timer sets `ended_at = new.started_at` on your other open timers, capped at 4 hours after their start.
  - `ended_at` and `minutes` are last-write-wins per field, as in `stamp`.
- `public.apply_changes` is redefined with a `'time_entry'` branch returning `time_entry` rows.

#### 2. pgTAP

**File**: `supabase/tests/time_entries.test.sql`

**Intent**: Prove the access rules and server rules.

**Contract**:
- RLS is on and covers your own rows only.
- Another owner's task is refused.
- AI is refused.
- An answer needs minutes from 1 to 1440.
- A timer needs `started_at`, and `ended_at` cannot be earlier than it.
- Starting a second open timer closes the first, capped at 4 h.
- `kind` cannot change.
- Deleting a task removes its entries.

#### 3. Device entity and engine

**Files**: `src/lib/time-entries.ts` (new), `src/lib/entities.ts`, `src/lib/sync-model.ts`, `src/lib/sync-engine.ts`, `src/hooks/use-tasks.ts`

**Intent**: Sync time entries like day plans, and add the actions the UI needs.

**Contract**:
- `TimeEntry {id, taskId, kind, startedAt, endedAt, minutes, createdAt, fieldEditedAt, fieldSource}`.
- `timeEntryEntity`:
  - Owner-writable.
  - `keep`: the last 365 days by `startedAt` or `createdAt`, plus open runs.
  - Full-fetch filter: the same.
- `TIMER_CAP_MINUTES = 240`, with helpers:
  - `runMinutes(entry)`: `minutes` if set, else `min(end - start, cap)`.
  - `openTimer(entries)`.
  - `timeSpent(taskId, entries)`: total of closed runs.
- Engine actions:
  - `startTimer(taskId)` closes your open run if there is one, then inserts an open run. It returns `{stopped?: {taskId, minutes}}` for the toast.
  - `stopTimer({realMinutes?})` closes the open run. `realMinutes` sets the override.
  - `logTime(taskId, minutes)` inserts an answer.
- Exposed through `useTasks` with `timeEntries` in state.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- Database tests pass, including time_entries: `npm run test:db`
- Unit tests pass, including the time-entry helpers and engine timer actions: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- With the local stack, calling startTimer / stopTimer from the app (temporary dev button or console) creates rows visible on a second signed-in browser after sync

**Implementation Note**: After automated verification passes, pause for manual confirmation before Phase 2.

---

## Phase 2: Timer on screen

### Overview

Start and stop timers from the task screen, see a running timer on Today, and handle runs over 4 hours.

### Changes Required:

#### 1. Task screen timer row

**Files**: `src/components/task-timer.tsx` (new), `src/app/task/[id].tsx`

**Intent**: A "Time" section with Start/Stop, the time so far while running (ticking each second while the screen is open), and "Total 1h 25m" from closed runs.

**Contract**:
- `TaskTimer({ task })`. It uses `startTimer` and `stopTimer`.
- Starting while another task's timer runs shows the toast "Stopped <title> · 25m".
- Hidden for deleted tasks.
- Accessible labels: "Start timer" and "Stop timer, 12 minutes".

#### 2. Running bar on Today

**Files**: `src/components/running-timer-bar.tsx` (new), `src/app/(tabs)/index.tsx`

**Intent**: While a timer runs, a slim bar at the top of Today shows "⏱ <title> · 12:34", with Stop. Tapping the title opens the task.

**Contract**:
- Renders nothing when no timer runs.
- After 4 hours it reads "<title> · 4h+ — still working?".

#### 3. Long-run prompt

**Files**: `src/components/long-run-prompt.tsx` (new), used by both Stop controls

**Intent**: When you stop a run longer than `TIMER_CAP_MINUTES`, ask "Timer ran 14 h — keep 4 h or enter the real time?" before writing anything.

**Contract**:
- "Keep 4 h" calls `stopTimer()`.
- Entering minutes (1–1440) calls `stopTimer({ realMinutes })`.
- Dismissing counts as "Keep 4 h".

### Success Criteria:

#### Automated Verification:

- Unit tests pass, including the formatting helpers and the long-run decision: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On `npm run web`: start a timer, close the tab, reopen, and the timer is still running with the right time so far
- Starting a timer on a second task stops the first, with the toast
- The Today bar appears while running, Stop works from it, and tapping the title opens the task
- A run older than 4 h (seed one locally) triggers the prompt, and both choices record the expected minutes

**Implementation Note**: Pause for manual confirmation before Phase 3.

---

## Phase 3: "How long did this take?"

### Overview

Ask for the actual time on completions of tasks with timer time, pre-filled from the timer, and keep "Time spent" editable on the task screen for any completed task.

### Changes Required:

#### 1. Completion stops the timer

**File**: `src/lib/sync-engine.ts`

**Intent**: `complete(id, true)` stops an open run on that task, or any of its subtasks, as part of completing. Undoing completion leaves the stopped run in place.

**Contract**:
- `CompleteResult` gains `timerMinutes?: number`: the task's closed-run total after stopping.
- A run over the cap is closed at the cap, and `timerCapped: true` is set.

#### 2. Completion toast quick picks

**Files**: `src/hooks/use-complete-task.ts`, `src/components/undo-toast.tsx`, `src/components/follow-ups.tsx`

**Intent**: When the completed task has timer time (`timerMinutes` > 0: a run stopped by this completion, or runs logged earlier), the completion toast offers "How long?" with quick picks. Picking logs an answer through `logTime`. Ignoring the toast skips, with no row written, and the timer total stays the actual time. A completion with no timer time shows the toast as today.

**Contract**:
- Picks: `timer total · 15m · 30m · 1h · 2h · Other`. The timer pick is labelled "25m (timer)", and "4h (capped)" when capped.
- "Other" opens `/task/<id>` and focuses "Time spent".
- Undo and "Complete all" keep working.
- The toast stays at its current duration while the picks are showing; the implementer may lengthen it if the picks need more time.
- The follow-ups "Got it" path gets the same picks.

#### 3. "Time spent" row

**File**: `src/components/task-timer.tsx`

**Intent**: On a completed task, "Time spent" shows the actual time: your latest answer, else the timer total. It is editable in minutes, and saving logs a new answer.

**Contract**:
- `actualMinutes(taskId, entries)` lives in `time-entries.ts`: the newest answer's minutes, else the closed-run total, else null.

### Success Criteria:

#### Automated Verification:

- Unit tests pass, including that completion stops the timer and actualMinutes prefers the newest answer: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Completing a timed task shows "Nm (timer)" first, its running timer stops, and picking 1h records an answer, visible as "Time spent 1h"
- Stopping the timer and then completing the task still shows the picks
- Completing a task with no timer time shows no picks; typing "Time spent" on its screen records an answer
- Ignoring the toast writes nothing, and Undo still reopens the task
- "Other" opens the task with "Time spent" ready to type

**Implementation Note**: Pause for manual confirmation before Phase 4.

---

## Phase 4: Learned estimates

### Overview

Compute estimates from actual times. Plans use them for tasks you haven't sized, and the task screen explains them and offers "Use N".

### Changes Required:

#### 1. Estimates

**File**: `src/lib/estimates.ts` (new)

**Intent**: A pure index over tasks and time entries that answers "how long will this task take?" from completed similar tasks.

**Contract**:
- `buildEstimateIndex(tasks, entries): EstimateIndex`.
- `estimateFor(task, index): Estimate | null`, where `Estimate = { minutes, low, high, count, basis: { kind: 'series' | 'keyword' | 'list', label } }`.
- Samples: completed, non-deleted tasks with `actualMinutes > 0`, newest by `completedAt` first, up to 20 per group. The task itself is excluded.
- Group order:
  1. the series (all tasks sharing the series root, found by following `repeat_of`),
  2. the keyword (case-insensitive) with the most samples,
  3. `list_id`.
  Each level needs `MIN_SAMPLES = 3`.
- `minutes` is the median, rounded to 5 and at least 5. `low` and `high` are the 25th and 75th percentiles, each rounded to 5.

#### 2. Planners use estimates

**Files**: `src/lib/day-plan.ts`, `src/lib/week-plan.ts`, `src/lib/overload.ts`, `src/app/(tabs)/index.tsx`, the callers that build plans

**Intent**: `taskLength` takes an optional estimate. For a task with no length of yours, it uses the estimate (`estimated: true`, `learned: true`), else 30. The pin check at [index.tsx:165](src/app/(tabs)/index.tsx#L165) goes through `taskLength`.

**Contract**:
- `taskLength(task, estimate?: Estimate | null): { minutes, estimated, learned }`.
- Planner inputs gain an optional `estimates?: (task) => Estimate | null`. Default: none, so existing behaviour holds.
- "~" display is unchanged.

#### 3. Estimate on the task screen

**File**: `src/components/task-estimate.tsx` (new), `src/app/task/[id].tsx`

**Intent**: Show the estimate and where it came from. When your length differs a lot, show the hint and "Use N".

**Contract**:
- Line: "Estimate ~45m (30–60m · from 7 similar · keyword 'plumber' | this series | list 'Work')".
- Nothing is shown without an estimate.
- Hint "Similar tasks took ~60m · Use 60": shown when you set `durationMinutes` and it differs from `minutes` by at least 15 minutes and at least 25%.
- "Use N" sets `duration_minutes` as your own edit.

### Success Criteria:

#### Automated Verification:

- Unit tests pass. They cover: series → keyword → list fallback with fewer than 3 samples, median and quartiles, the last-20 window, excluding the task itself, a sized task keeping its own length in the day plan, week plan and overload, an unsized task using the estimate, and the hint threshold: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`
- All earlier checks still pass: `npm run test:db`, `npm run test:functions`

#### Manual Verification:

- After completing 3 tasks sharing a keyword with answers of 40, 45 and 60 minutes, a new unsized task with that keyword shows "~45m" in today's plan and "Estimate ~45m (… keyword …)" on its screen
- A task you sized at 15m with such an estimate shows the hint, and "Use 45" changes its plan slot to 45m
- Tasks with no similar history still show "~30m"

**Implementation Note**: Pause for manual confirmation before closing the plan.

---

## Testing Strategy

### Unit Tests:

- `time-entries`:
  - `runMinutes` with the cap and the override.
  - `actualMinutes`: newest answer wins, else the timer total.
  - `timeSpent` ignores open runs.
- Engine:
  - Start closes the previous open run (one at a time) and reports it.
  - Stop with `realMinutes`.
  - Completion stops the task's timer and returns `timerMinutes` / `timerCapped`.
  - The completion toast offers picks only when `timerMinutes` > 0.
  - Undo of completion keeps the run.
- `estimates`:
  - The fallback order and `MIN_SAMPLES`.
  - The case-insensitive keyword choice by sample count.
  - The series found through a `repeat_of` chain.
  - The median and quartiles on odd and even counts, and rounding.
  - The window of 20.
  - Excluding the task itself and deleted or incomplete tasks.
- Planners:
  - `taskLength` precedence (yours > learned > 30) in the day plan, week plan and overload.
  - Existing tests are unchanged when no estimates are passed.

### Integration Tests:

- pgTAP `time_entries.test.sql`: RLS, server rules, the one-open-timer rule across devices, and the cascade.

### Manual Testing Steps:

1. Start a timer on task A, close the app, and reopen it on another device. The timer is still running there.
2. Start a timer on B. A stops, with the toast.
3. Complete B. The toast offers "Nm (timer)". Pick it, and "Time spent" shows it. Completing an untimed task shows no picks.
4. Complete three keyword-sharing tasks with answers. A new unsized one gets "~45m" in the plan.
5. Leave a timer running past 4 h (or seed it) and stop it. The prompt appears.

## Performance Considerations

- The estimate index is built once per render of Today and the week plan, in linear time over kept tasks and entries.
- The device keeps 365 days of entries: at most a few thousand rows of a few dozen bytes each. That fits the Free-plan egress budget with incremental sync.

## Migration Notes

- New table only. Nothing existing changes, so there is no backfill.
- Production rollout: apply `20261230090000_time_entries.sql` with `npx supabase db push --remote`. No function deploy is needed.

## References

- Roadmap: `context/foundation/roadmap.md` § S-19; PRD FR-016, FR-026
- Default length to replace: `src/lib/day-plan.ts:111`
- Device-written entity pattern: `supabase/migrations/20261219090000_day_plan.sql:227`, `src/lib/day-plans.ts`
- Completion toast: `src/hooks/use-complete-task.ts:20`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Time log

#### Automated

- [x] 1.1 Migration applies cleanly — a32303c
- [x] 1.2 Database tests pass, including time_entries — a32303c
- [x] 1.3 Unit tests pass, including time-entry helpers and engine timer actions — a32303c
- [x] 1.4 Type checking passes — a32303c
- [x] 1.5 Linting passes — a32303c

#### Manual

- [x] 1.6 Timer rows sync to a second signed-in browser — a32303c

### Phase 2: Timer on screen

#### Automated

- [x] 2.1 Unit tests pass, including formatting helpers and the long-run decision — d4d92af
- [x] 2.2 Type checking passes — d4d92af
- [x] 2.3 Linting passes — d4d92af
- [x] 2.4 Web build succeeds — d4d92af

#### Manual

- [x] 2.5 A timer survives closing and reopening the app — d4d92af
- [x] 2.6 Starting a second timer stops the first, with the toast — d4d92af
- [x] 2.7 Today bar shows, stops and opens the task — d4d92af
- [x] 2.8 Long-run prompt records the expected minutes — d4d92af

### Phase 3: "How long did this take?"

#### Automated

- [x] 3.1 Unit tests pass, including completion stops the timer and newest-answer-wins — 08c556c
- [x] 3.2 Type checking passes — 08c556c
- [x] 3.3 Linting passes — 08c556c
- [x] 3.4 Web build succeeds — 08c556c

#### Manual

- [x] 3.5 Timed completion offers the timer total, stops the timer and records a picked answer — 08c556c
- [x] 3.6 Stopping then completing still shows the picks; untimed completion shows none — 08c556c
- [x] 3.7 Ignoring the toast writes nothing; Undo still works — 08c556c
- [x] 3.8 "Other" opens Time spent ready to type — 08c556c

### Phase 4: Learned estimates

#### Automated

- [x] 4.1 Unit tests pass for estimates, planner precedence and the hint threshold — 68ecc3d
- [x] 4.2 Type checking passes — 68ecc3d
- [x] 4.3 Linting passes — 68ecc3d
- [x] 4.4 Web build succeeds — 68ecc3d
- [x] 4.5 Database and function tests still pass — 68ecc3d

#### Manual

- [x] 4.6 An unsized keyword task shows the learned estimate in the plan and on its screen — 68ecc3d
- [x] 4.7 The hint appears on a sized task and "Use N" updates the plan slot — 68ecc3d
- [x] 4.8 Tasks without history still show ~30m — 68ecc3d
