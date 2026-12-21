# Ready-by Forecast Implementation Plan

## Overview

Roadmap S-20 (PRD FR-025). For any open task of yours, Kairos shows a ready-by date range with a confidence level. You copy it as Polish or English text for a client, and Kairos then watches that promise and warns you on Today when it is at risk.

The forecast is computed on the device. Only the shared dates are stored, in one new synced table.

## Current State Analysis

- **Effort exists.** `taskLength()` gives your length, else the learned median, else 30 minutes ([day-plan.ts](../../../src/lib/day-plan.ts)). `Estimate` carries `minutes`, `low`, `high` (25–75%) and `count` ([estimates.ts:25](../../../src/lib/estimates.ts#L25)). The task screen already shows it through `TaskEstimate`.
- **No planner answers "when".** `buildWeekPlan` covers 7 days, skips undated Q3/Q4 tasks and tasks due later, and never splits a task ([week-plan.ts](../../../src/lib/week-plan.ts)).
- **Capacity by day exists.** `dayCapacity()` gives a future day's free minutes: the work window minus meetings and tasks fixed at a time ([overload.ts](../../../src/lib/overload.ts)). It treats a day with no stored meetings as free, and ignores days off.
- **Meetings** come from screenshots or typing. The device keeps 14 days back and every day ahead (`KEPT_DAYS`, [meetings.ts](../../../src/lib/meetings.ts)).
- **Planned days off** are stored ahead as `day_plans.day_off` (S-22).
- **A due date can't hold a promise.** The nightly roll-over moves an overdue due date to the next work day.
- **Copying is new.** `expo-clipboard` is not installed.

## Desired End State

- The task screen shows "Ready Tue 29 – Thu 31 Dec · Medium confidence" with a one-line reason.
- **Copy PL** or **Copy EN** puts a ready sentence on the clipboard and records the late date as promised. A toast offers "Set due Thu 31 Dec" (when useful) and "Not shared".
- A task with a promise shows it and its state: on track, tight, at risk or missed.
- Today shows a card for promises that are at risk or missed, with the new range and a way to copy it.
- It works offline, and promises sync to every device.

Verify with the unit tests, the pgTAP tests and the manual steps of each phase.

### Key Discoveries:

- `src/lib/time-entries.ts` and `supabase/migrations/20261230090000_time_entries.sql` are the closest pattern for a small owner-only synced entity. That migration also holds the latest `public.apply_changes`.
- A missing task must be refused with `22023`, not `42501`: the device retries a 403 forever and blocks every later change (`TRANSIENT_STATUSES`, [sync-engine.ts:67](../../../src/lib/sync-engine.ts#L67); S-19 review F2).
- Overload already treats today's capacity as free minutes plus the minutes of placed tasks. The forecast uses the same rule.
- Two sync tests list every entity by name: `sync-api.test.ts:138` and `sync-engine.test.ts:197`.

## What We're NOT Doing

- No push for at-risk promises and no server-side forecast. The server can't know the forecast without a second copy of the planner.
- No change to the day plan, week plan or overload. They still never split a task, so a long task can have a forecast and still show as not fitting.
- The older undated backlog in the same quadrant is not counted as work ahead (decided).
- The due date is never set without a tap.
- No AI call, and no AI-written text for the client.
- No sending: Kairos only copies text (PRD).
- No confidence learned from past promises, and no report of promises kept. The rows are stored so S-26 can report on them.
- No forecast on task rows, plan slots or projects (S-25).
- No public-holiday calendar. Mark holidays as days off.
- No languages other than Polish and English. The rest of the app stays in English.
- No separate promises for different clients on one task. The newest share is the one watched.

## Implementation Approach

1. `forecast.ts` runs a day-by-day simulation in minutes, twice: a good case and a bad case. It works on minutes rather than gaps, so long work spreads over days.
2. `ready-by.ts` holds the synced share, its state (tight, at risk, missed) and the text in both languages. All of it is pure.
3. The task screen and Today read both through one hook, which shares its inputs with the week plan.

## Critical Implementation Details

- **Timing & lifecycle:** on iPhone (WebKit), the clipboard write must start directly in the tap. Work out the text during render, call `Clipboard.setStringAsync(text)` as the first statement of the press handler, and save the share only after it resolves to true. If saving or awaiting anything comes first, the copy fails. API reference: https://docs.expo.dev/versions/v58.0.0/sdk/clipboard/.
- **State sequencing:** apply the migration to production before the web build that uses it ships. A device that fetches a table the server lacks fails its whole sync.

## Phase 1: Forecast rules

### Overview

A pure calculation from tasks, meetings, hours and estimates to a date range with confidence. No UI and no storage.

### Changes Required:

#### 1. Forecast

**File**: `src/lib/forecast.ts` (new)

**Intent**: Answer "when will this task be ready?" as a good-case and a bad-case day, with a confidence level and the reason for it. Shared inputs are prepared once, so several tasks can be forecast cheaply.

**Contract**:

- `buildForecastContext(input): ForecastContext`. The input is `tasks`, `meetings`, `settings`, `dayPlans`, `timeEntries`, `today: DayPlanResult`, `now`, `estimates`.
- `forecastFor(task, context): Forecast | null`. It is null for a completed or deleted task.
- `Forecast` is one of:
  - `{ kind: 'range', early, late, confidence: 'high' | 'medium' | 'low', reason }`, with dates as "YYYY-MM-DD"
  - `{ kind: 'too-far', early: string | null }`, when the bad case passes the horizon (`early` is null when the good case does too)
  - `{ kind: 'waiting', name }`, for a waiting task (S-11)

**Effort** (minutes per task, used for the task itself and for work ahead):

- Good case: `taskLength(task, estimate).minutes`.
- Bad case: good × `high / minutes` of the learned estimate (at least 1), else × `UNKNOWN_SPREAD = 1.5`. Your own length scales by the same ratio. Round up to 5 minutes.
- Time already logged by stopped timer runs is taken off both cases, down to a floor of 15 minutes. A running timer is not counted, so the range doesn't flicker.
- A parent without its own length counts the sum of its open subtasks. A parent with its own length counts that length for the whole family.
- An open subtask that waits on someone adds no minutes, and forces Low confidence.

**Capacity** (minutes per day):

- Today: the day plan's `freeMinutes` plus the minutes of its placed tasks, fillers included.
- Later days: `dayCapacity()`. On a work day with no stored meetings, subtract the usual meeting load.
- Usual meeting load: the average meeting minutes inside the work window, over work days in the last 14 days (before today) that had at least one meeting. Overlapping meetings count once. With no such day it is 0, and confidence drops one level.
- Zero on non-work days and on planned days off, today included.
- Bad case: 80% of the above (`NEW_WORK_SHARE = 0.2`).

**Work ahead of the task**:

- Today's plan: placed tasks and those that don't fit, in `plannedOrder`, without best-hours fillers. When the task itself is on Today, only the ones before it count.
- Tasks given a later day (`startDate` without a time). They count from that day on, whatever their quadrant.
- Open tasks in a higher quadrant, dated or not. One with a later start date counts from that date.
- Open tasks in the same quadrant with a due date. When the task has a due date too, only those the planner places before it (due date, due time, older capture, id).
- Never counted: waiting, completed or deleted tasks, tasks fixed at a time (already out of the capacity), the task's own parent and subtasks, and a subtask whose parent is already counted.

**Simulation**: for each day from today, the work ahead uses the capacity first. What is left goes to the task, from its own start date (or the latest start date of its open subtasks) on. The task is ready on the day its effort is used up. The horizon is `HORIZON_DAYS = 56`. A task fixed at a time on a day from today on is ready that day in both cases.

**Confidence**, counting work days that are not days off:

- Low: no length and no learned estimate; or `late` is more than 10 work days away; or a subtask waits on someone.
- High: your own length or at least 8 similar tasks, `late` within 5 work days, and `early` to `late` at most 2 work days apart.
- Medium: everything else.
- `reason` is one short line naming the main limit, e.g. "no similar tasks timed yet", "more than 2 weeks of work days away", "no recent meetings to judge your free time", "from 9 similar tasks".

#### 2. Hook

**File**: `src/hooks/use-forecast.ts` (new)

**Intent**: Give screens one `(task) => Forecast | null` lookup, built from the same inputs as `useWeekPlan`.

**Contract**: `useForecast(now, todayPlan?)`. It memoizes the context, remembers answers per task, and computes nothing until asked.

#### 3. Unit tests

**File**: `src/lib/__tests__/forecast.test.ts` (new)

**Intent**: Pin every rule above with named cases.

**Contract**: Includes the decided counterexamples:

- 30 older undated Q2 tasks don't delay an undated Q2 task; a dated Q2 task and a Q1 task do.
- A 6-hour task on days with 3 free hours is ready on the second day.
- A future work day with no stored meetings uses the usual load; a day with one short stored meeting uses only that.
- No meetings in the last 14 days gives a load of 0 and one level lower confidence.
- A planned day off and a weekend add no capacity.
- A Q4 task given next Tuesday counts from Tuesday, not before.
- A task on Today counts only what comes before it in the plan.
- Logged time shortens the remaining effort, never below 15 minutes.
- `late` is never before `early`, across generated inputs.
- Exact limits: 5 and 10 work days away, 2 work days apart, 7 and 8 similar tasks.

### Success Criteria:

#### Automated Verification:

- Forecast unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: No manual step in this phase; go on once the checks pass.

---

## Phase 2: Shared dates

### Overview

Store each shared range so every device can watch it. No UI yet.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270103090000_ready_by_shares.sql` (new)

**Intent**: An owner-only log of shared ranges, written through `apply_changes`, following `time_entries`.

**Contract**:

- Table `public.ready_by_shares`:
  - `id uuid pk`, `owner_id uuid default auth.uid()` (cascade), `task_id uuid` references `tasks` (cascade)
  - `early_on date`, `late_on date` (the promised day), check `early_on <= late_on`
  - `confidence text` in ('high', 'medium', 'low')
  - `shared_at timestamptz`, `withdrawn_at timestamptz null` ("Not shared")
  - `field_edited_at`, `field_source`, `created_at`, `updated_at` with the usual trigger
  - Indexes on `(owner_id, updated_at)` and `(task_id)`
- RLS on, with select, insert and update policies on `owner_id = (select auth.uid())`. No delete. Column grants: only `withdrawn_at` and the two stamp columns can be updated.
- `sync.apply_ready_by_share_change(change jsonb)`: owner only. A new row needs a task of yours, both dates, a confidence and `shared_at`, else `22023`. An early date after the late one becomes the late one. After insert only `withdrawn_at` changes, last write wins.
- `public.apply_changes` redefined from `20261230090000_time_entries.sql` with a `'ready_by_share'` branch and result key. Same revokes and grants as the other `sync` functions.

#### 2. pgTAP

**File**: `supabase/tests/ready_by_shares.test.sql` (new)

**Intent**: Prove access and server rules.

**Contract**: RLS is on; another owner's rows are hidden; another owner's task is refused with `22023`; an AI change is refused; missing fields are refused; swapped dates are fixed; dates and task don't change after insert; `withdrawn_at` can be set and cleared; deleting a task removes its shares.

#### 3. Entity, state and text

**File**: `src/lib/ready-by.ts` (new)

**Intent**: The device model of a share, which one is the active promise, how it stands, and the text to copy.

**Contract**:

- `readyByShareEntity: EntityDef<ReadyByShare>`, with rules matching the server. Keep every row.
- `activePromise(taskId, shares)`: the share with the newest `shared_at` that isn't withdrawn (ties by id), or null. Withdrawing the newest brings the previous one back.
- `promiseStatus(promise, forecast, today, settings)`:
  - `missed`: today is after the promised day
  - `at-risk`: the good case is after the promised day, or the forecast is too far with no good case by then
  - `tight`: only the bad case is after it
  - `on-track`: otherwise. Finishing on the promised day is on time.
  - A waiting task is `at-risk` from the last work day before the promised day, else `on-track`.
- `readyByText(title, forecast, language)`, with fixed weekday and month words (not `Intl`, whose output varies by browser):

  | Case | Polish | English |
  | --- | --- | --- |
  | Same month | `Umowa: gotowe między wt. 29 a czw. 31 grudnia (pewność: średnia)` | `Contract: ready between Tue 29 and Thu 31 Dec (medium confidence)` |
  | Two months | `Umowa: gotowe między śr. 30 grudnia a pon. 4 stycznia (pewność: średnia)` | `Contract: ready between Wed 30 Dec and Mon 4 Jan (medium confidence)` |
  | One day | `Umowa: gotowe: wt. 29 grudnia (pewność: wysoka)` | `Contract: ready on Tue 29 Dec (high confidence)` |

#### 4. Sync wiring

**Files**: `src/lib/sync-model.ts`, `src/lib/entities.ts`, `src/lib/sync-engine.ts`, `src/hooks/use-tasks.ts`, `src/lib/__tests__/sync-api.test.ts`, `src/lib/__tests__/sync-engine.test.ts`

**Intent**: Register the entity and expose the rows and two actions.

**Contract**:

- State gains `readyByShares`.
- `shareReadyBy(taskId, { early, late, confidence })` resolves with the share's id and whether it was created. When the active promise already has the same dates, it writes nothing (copying PL and then EN is one promise).
- `withdrawShare(id)` sets `withdrawn_at`.

#### 5. Unit tests

**File**: `src/lib/__tests__/ready-by.test.ts` (new)

**Intent**: Cover the active promise, every status and its boundary, and every text form.

**Contract**: Includes the decided example: promised Thu 31 Dec with a forecast of Wed 30 Dec – Mon 4 Jan is `tight`; a good case of Mon 4 Jan is `at-risk`; a good case on Thu 31 Dec is not at risk. All 7 weekdays and 12 months are checked in both languages.

### Success Criteria:

#### Automated Verification:

- Migrations apply cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Unit tests pass, sync tests included: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: No manual step in this phase; go on once the checks pass.

---

## Phase 3: Task screen

### Overview

See the forecast, copy it, and see how an existing promise stands.

### Changes Required:

#### 1. Clipboard

**File**: `package.json`

**Intent**: Add copying with `npx expo install expo-clipboard`.

**Contract**: Version per SDK 58 (`~58.0.4` in the docs). Never `npm install`.

#### 2. Copy buttons

**Files**: `src/components/copy-ready-by.tsx` (new), `src/lib/device-prefs.ts`

**Intent**: Copy the text in one tap, record the promise and offer the follow-up steps. Both the task screen and the Today card use it.

**Contract**:

- Two buttons, "Copy PL" and "Copy EN". The language used last on this device comes first (a `device-prefs` value; Polish until one is used).
- On success: `shareReadyBy`, then a toast "Copied · promised Thu 31 Dec" shown for `PICK_MS`, with:
  - "Set due Thu 31 Dec", only when the task has no due date or a later one. It is your own edit.
  - "Not shared", which withdraws the share. Hidden when copying added no new share.
- When the clipboard refuses, nothing is recorded, and the text is shown so you can select it.
- When the save fails after copying: "Copied, but the promise couldn't be saved on this device."

#### 3. Ready-by section

**Files**: `src/components/ready-by.tsx` (new), `src/app/task/[id].tsx`

**Intent**: Show the range, confidence and reason below the Duration section, and the active promise with its state.

**Contract**:

- Range: "Ready Tue 29 – Thu 31 Dec", then "Medium confidence · from 5 similar tasks".
- Too far: "More than 8 weeks of work away, too far to forecast", with no Copy. When only the bad case is too far: "Earliest Tue 2 Feb, could take more than 8 weeks", also with no Copy.
- Waiting: "Waiting for Anna, no forecast".
- Promise: "Promised Thu 31 Dec · on track", or "tight", "at risk" or "missed", with "Not shared", and "Set due…" while it still applies.
- Hidden for completed and deleted tasks. Uses the saved task, so unsaved edits count after Save.
- "Set due" updates the open form through the existing `takeAiValue('due_date', …)`, as `PostponeHistory` does, so a later Save doesn't revert it.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- A task shows a believable range, and adding a Q1 task moves it later
- Copy PL and Copy EN paste the right text, and copying both leaves one promise
- "Set due" sets the date, and a later Save keeps it
- "Not shared" removes the promise, and an earlier one comes back
- Copying works in the Home Screen app on the iPhone
- A waiting task and a task more than 8 weeks away offer no Copy

**Implementation Note**: Pause for manual confirmation before Phase 4. The iPhone check needs a build served over HTTPS with the migration applied; if that isn't available yet, do it after the production rollout and say so.

---

## Phase 4: At-risk card on Today

### Overview

Warn about promises in trouble while there is still time to tell the client.

### Changes Required:

#### 1. Selection

**File**: `src/lib/ready-by.ts`

**Intent**: Pick what the card lists.

**Contract**: `promisesInTrouble(tasks, shares, forecast, today, settings)` returns open, live tasks whose promise is `at-risk` or `missed`, earliest promised day first. `tight` promises are left out.

#### 2. Card

**Files**: `src/components/promise-card.tsx` (new), `src/app/(tabs)/index.tsx`

**Intent**: List each promise with the new range and actions, in the style of `OverloadBanner` and just above it.

**Contract**:

- Per task: the title (opens the task), then "Promised Thu 31 Dec · now Mon 4 – Wed 6 Jan", or "Promised Thu 31 Dec has passed · now …".
- The copy buttons, labelled for a new date. Copying records a new promise, so the task leaves the card.
- A waiting task shows "Waiting for Anna", and a task that is too far says so. Neither has copy buttons.
- Renders nothing when no promise is in trouble. Only the headline has the alert role, so changing dates aren't read out every minute.
- Uses Today's existing `plan` through `useForecast(now, plan)`.

#### 3. Unit tests

**File**: `src/lib/__tests__/ready-by.test.ts`

**Intent**: Cover the selection.

**Contract**: Completed, deleted and withdrawn are left out; tight is left out; order by promised day; a completed task that is reopened comes back.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Promise a date, then add enough Q1 work: the task screen says "tight" first, and the card appears once the good case misses
- "Copy new date" clears the card, and completing the task clears it too
- With the network off, the card still shows, and a copied promise syncs once back online
- A promise shared on the iPhone shows on the web
- Today still scrolls and types smoothly with several promises

---

## Testing Strategy

### Unit Tests:

- `forecast.test.ts`: effort, capacity, work ahead, simulation, confidence and their limits
- `ready-by.test.ts`: active promise, status boundaries, both languages, card selection
- Sync engine: share, repeated share with the same dates, withdraw

### Integration Tests:

- pgTAP for `ready_by_shares` and the redefined `apply_changes`

### Manual Testing Steps:

1. Seed a week with meetings, two Q1 tasks and an undated Q2 task; check the Q2 range by hand.
2. Copy PL, paste into a note, then tap "Set due".
3. Add a 6-hour Q1 task and follow the promise from on track to at risk.
4. Copy the new date from the card and check that the card clears.

## Performance Considerations

Today recomputes every minute. Build the context once per change of inputs and forecast only the tasks asked for: the open one on the task screen, and those with an active promise on Today. Each forecast is linear in open tasks plus 56 days. Index logged time by task once, not per lookup.

## Migration Notes

- One new, empty table; nothing to backfill. No Edge Function deploy.
- Production order: take a backup per `ops/backup/`, run `npx supabase db push`, then merge to `main`. A human approves the merge.
- Rolling the web app back is safe, because an older build ignores the table.
- Storage is tiny: one small row per share, well within the Free plan.

## References

- Roadmap: `context/foundation/roadmap.md` (S-20); PRD FR-025
- Prior slice: `context/archive/2026-12-21-learned-estimates/plan.md`
- Similar implementation: `src/lib/time-entries.ts`, `src/components/overload-banner.tsx`

## Addendum (2026-12-21): changes made while building

- **Today's cards scroll with the plan.** They were in the fixed header, where several cards on a phone pushed the capture field and the toast off the screen. Only the title and the running timer stay fixed. "Wrap up" sits where its card opens, and a meeting is edited next to the plan.
- **The web build calls the browser's clipboard directly** (`src/lib/copy-text.web.ts`). `expo-clipboard` reports success on the web even when the browser refuses, which would record a promise for text that was never copied. It stays installed for the native build (`src/lib/copy-text.ts`).
- **Long toast buttons go below the message** (`src/components/undo-toast.tsx`).
- **Today's capacity counts only the part of a placed slot still ahead of now and in free work time**, not its full minutes as Phase 1 says. A slot after work, during a meeting or over another task gives no capacity, and those minutes come off that task's own effort instead (review F1, F5).
- **A subtask set at a time on a later day adds no effort to its parent**, because that day's capacity already leaves it out (review F3).

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Forecast rules

#### Automated

- [x] 1.1 Forecast unit tests pass — d67d12c
- [x] 1.2 Type checking passes — d67d12c
- [x] 1.3 Linting passes — d67d12c

### Phase 2: Shared dates

#### Automated

- [x] 2.1 Migrations apply cleanly — 09c7170
- [x] 2.2 Database tests pass — 09c7170
- [x] 2.3 Unit tests pass, sync tests included — 09c7170
- [x] 2.4 Type checking passes — 09c7170
- [x] 2.5 Linting passes — 09c7170

### Phase 3: Task screen

#### Automated

- [x] 3.1 Unit tests pass — cda3d90
- [x] 3.2 Type checking passes — cda3d90
- [x] 3.3 Linting passes — cda3d90
- [x] 3.4 Web build succeeds — cda3d90

#### Manual

- [x] 3.5 A task shows a believable range, and adding a Q1 task moves it later — cda3d90
- [x] 3.6 Copy PL and Copy EN paste the right text, and copying both leaves one promise — cda3d90
- [x] 3.7 "Set due" sets the date, and a later Save keeps it — cda3d90
- [x] 3.8 "Not shared" removes the promise, and an earlier one comes back — cda3d90
- [ ] 3.9 Copying works in the Home Screen app on the iPhone
- [x] 3.10 A waiting task and a task more than 8 weeks away offer no Copy — cda3d90

### Phase 4: At-risk card on Today

#### Automated

- [x] 4.1 Unit tests pass — 9dc8538
- [x] 4.2 Type checking passes — 9dc8538
- [x] 4.3 Linting passes — 9dc8538
- [x] 4.4 Web build succeeds — 9dc8538

#### Manual

- [x] 4.5 The task screen says "tight" first, and the card appears once the good case misses — 9dc8538
- [x] 4.6 "Copy new date" clears the card, and completing the task clears it too — 9dc8538
- [x] 4.7 With the network off, the card still shows, and a copied promise syncs once back online — 9dc8538
- [ ] 4.8 A promise shared on the iPhone shows on the web
- [x] 4.9 Today still scrolls and types smoothly with several promises — 9dc8538
