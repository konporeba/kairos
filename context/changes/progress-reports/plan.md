# Progress Reports Implementation Plan

## Overview

Roadmap S-26 (PRD FR-032). A Reports page shows, by week or by month:
- completion
- planned vs done
- postpones
- estimate accuracy, including shared dates kept
- a breakdown by list and project

One "Write takeaways" button asks the AI for one line per section. The page feeds the weekly review (S-27).

## Current State Analysis

- **Completed tasks fade from the device.** It keeps open tasks, tasks completed in the last 7 days, and tasks with logged time for a year ([tasks.ts](../../../src/lib/tasks.ts), `taskEntity.keep`, `fullFetchFilters`). The server keeps every task. Only soft delete exists, and no purge.
- **Per-day plan outcomes are complete on the device.** `plan_days` holds one row per closed day, and every row is kept ([plan-days.ts](../../../src/lib/plan-days.ts)). A row has `outcome` (hit/miss/freeze/rest/off), `approved`, `planned`, `done`, `q1Planned`, `q1Done`. Only `jobs.close_owner_days` writes it.
- **Postponements are a complete event log.** `postponements` has one row per slip, with `from_date`, `to_date`, `kind` and `created_at`. The device keeps every row ([postponements.ts](../../../src/lib/postponements.ts)). Breaking them down by list or project needs the task, which the device may no longer hold.
- **Nothing records which estimate was in force at completion.** Precedence lives in `taskLength` ([day-plan.ts:120](../../../src/lib/day-plan.ts)): the owner's `durationMinutes`, then the learned `estimateFor`, then `DEFAULT_TASK_MINUTES` (30). The owner's length can be edited after completion, and learned estimates shift.
- **Actual time is on the device for a year.** It comes from `time_entries`, read through `actualMinutes` ([time-entries.ts:181](../../../src/lib/time-entries.ts)).
- **Shared ready-by dates are stored and kept** (`ready_by_shares`, [ready-by.ts](../../../src/lib/ready-by.ts)).
- **No aggregate queries exist.** The app reads only through the sync engine. Its only RPCs are `apply_changes` and `save_push_subscription`.
- **No AI-written summaries exist.** `read-calendar` is the Claude function to copy ([read.ts](../../../supabase/functions/read-calendar/read.ts), [_shared/claude.ts](../../../supabase/functions/_shared/claude.ts), `claude-haiku-5-5`).
- **No charting library.** Bars are plain `View`s.

## Desired End State

- The List tab has a **Reports** row. It opens `/reports`, which has a Weeks / Months switch.
  - Weeks shows the last 8 Monday–Sunday weeks.
  - Months shows the last 6 calendar months.
  - Both use the owner's time zone, and the current period is marked "so far".
- Five sections, each with simple bars per period and the numbers in words:
  1. **Completion**: completed tasks per period.
  2. **Planned vs done**: done over planned on approved days, the share, and hit and missed days. Rest, freeze, off and unplanned days are listed but kept out of the share.
  3. **Postpones**: count and days slipped per period, split into yours and automatic, with the three most-postponed tasks in the chosen period.
  4. **Estimates**: within ±25%, the typical ratio, the split by estimate source, and "Shared dates kept: 4 of 5".
  5. **By list and project**: completed and postponed per list and per project in the chosen period. It shows the top 5, and the rest is grouped as "Other (N)" and can be expanded.
- Tapping a period column picks the period used for the breakdown and the top postponed tasks. The default is the last full period.
- A section with too little data shows what it has, plus a note. For example: "Needs 5 timed tasks — 3 so far".
- **Write takeaways** writes one line per section that has data, in one AI call. Each line is stored for the view it was written for.
  - If the numbers change later, the line shows "Numbers changed since · Update".
  - If the AI fails, the page keeps the last stored line marked "from Mon 5 Jan". With no stored line it shows "Takeaway unavailable · Retry". The numbers always show.
- Offline, the device-computed sections work and the stored takeaways show. The server sections show "Needs a connection · Retry".

Verify with unit tests, pgTAP tests, function tests and the manual steps of each phase.

### Key Discoveries:

- `engine.complete` builds the completion batch at [sync-engine.ts:809-842](../../../src/lib/sync-engine.ts). The `{completed_at}` spec there is where the snapshot joins. It already holds `visible.task` and `visible.time_entry`, so the estimate index can be built there. Every completion path (rows, Kanban Done, follow-ups, Complete all) goes through it. The server never sets `completed_at` itself.
- `buildEstimateIndex` leaves out the task's own sample ([estimates.ts:43](../../../src/lib/estimates.ts)), so an estimate taken at completion is honest.
- The latest `sync.apply_task_change` is in [20270104090000_projects_goals.sql:310](../../../supabase/migrations/20270104090000_projects_goals.sql). The pattern for an owner-only field is the `project_id` guard at `:383`. Changing `taskEntity.columns` makes every device refetch everything once.
- `sync.owner_time_zone(p_owner)` and `sync.caller_today()` give the owner's zone and day. `date_trunc('week', …)` starts on Monday.
- `plan_days` ([plan-days.ts](../../../src/lib/plan-days.ts)) is the model for a synced entity that only the server writes: `fieldToKey: {}`, `create: () => null`, `keep: () => true`.
- The function test pattern, with injected `deps` and fake clients, is in [ai-preview/preview_test.ts](../../../supabase/functions/ai-preview/preview_test.ts). `npm run test:functions` lists each `index.ts`. Each function needs `verify_jwt: false` in `supabase/config.jsonc`.

## What We're NOT Doing

- No automatic or scheduled takeaways. They are written only when the owner taps (decided). There is no new job.
- No range beyond 8 weeks or 6 months, no custom dates, and no daily view.
- No history of a task's list or project. Breakdowns use the task's current list and project.
- No estimate accuracy before this release. Snapshots start when it ships (decided). No backfill.
- Subtasks are not counted on their own (decided). A subtask of a live parent is part of its parent. Each repeat copy counts once. A reopened task is not done. A task deleted after completion still counts in the period it was done.
- Takeaways are not AI changes to tasks. They change nothing and are not logged in `ai_changes`.
- No export, sharing or notifications from Reports. The weekly summary is S-27.
- No charting library and no SVG.
- No breakdown by tag, quadrant or goal.

## Implementation Approach

1. Start recording the estimate in force at completion, so data builds up while the rest is built.
2. Work out the numbers. Anything that needs old tasks comes from one read-only, RLS-bound server query: completion, postpones, promises and the breakdowns. Planned vs done and estimate accuracy come from data the device already holds. All the device maths is in pure functions in `src/lib/reports.ts`.
3. Build the screen on those functions.
4. Add takeaways last. A backend function receives the figures the device shows, asks Claude for one line per section, and stores each line with the figures it was written from. Comparing those figures with the current ones tells the page when a line is out of date.

## Critical Implementation Details

- **Timing & lifecycle:** apply each phase's migration to production before the web build that uses it ships. A device asking for a column the server lacks fails its whole sync. Phase 1's new task columns refetch every task once per device. That is small now and well inside the egress budget.
- **One definition of "done":** the server query and the device maths must count the same tasks:
  - top-level, meaning no parent, or a parent that is deleted;
  - `completed_at` not null;
  - bucketed by the local day of `completed_at` in the owner's zone.
  The pgTAP and unit tests pin the same cases.

## Phase 1: Estimate at completion

### Overview

Completing a task stores the estimate it would have been planned with.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270105090000_completion_estimates.sql` (new)

**Intent**: Two new task columns that the owner's device fills on completion.

**Contract**:
- `public.tasks.completed_estimate_minutes integer null` (check > 0).
- `public.tasks.completed_estimate_source text null` (check in `owner`, `learned`, `default`).
- `grant update` on both to `authenticated`.
- `sync.apply_task_change` is redefined from the latest version with both fields allowed:
  - minutes are cleaned to a positive integer or null;
  - an unknown source becomes null;
  - the AI may not set either field (`22023`).
- Everything else in the function is unchanged.

#### 2. pgTAP

**File**: `supabase/tests/completion_estimates.test.sql` (new)

**Contract**:
- The owner can set both fields with a completion.
- A bad source or a zero minutes value stores null.
- The AI is refused.
- Another owner can't see or change the fields.

#### 3. Device

**Files**: `src/lib/tasks.ts`, `src/lib/sync-engine.ts`, `src/lib/day-plan.ts`

**Intent**: Send the snapshot with the completion.

**Contract**:
- `Task` gains `completedEstimateMinutes` and `completedEstimateSource`, wired through `TaskFields`, `columns`, `FIELD_TO_KEY`, `fromRow` and `create`. `mayApply` refuses both from the AI.
- `day-plan.ts` exports `estimateInForce(task, estimate)`, which returns `{ minutes, source }`. It uses the same precedence as `taskLength`, and `taskLength` uses it, so the two can't drift.
- `complete(id, true)` sends both fields in the same `completed_at` spec. Reopening leaves them alone, because reports read them only when `completed_at` is set, and completing again overwrites them.
- `nextCopy` doesn't copy them.

#### 4. Unit tests

**Files**: `src/lib/__tests__/sync-engine.test.ts`, `src/lib/__tests__/day-plan.test.ts`

**Contract**:
- Your 45 minutes gives `owner`.
- No length plus three similar timed tasks gives `learned` with their estimate.
- Neither gives `default` 30.
- The task's own timer doesn't change its snapshot.
- A repeat copy starts without one.
- `taskLength` answers as before.

### Success Criteria:

#### Automated Verification:
- Migrations apply cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:
- Completing a task with your own length, one with a learned estimate, and one with neither stores minutes and the source you'd expect. Check in local Studio.

**Implementation Note**: Pause for manual confirmation before Phase 2.

---

## Phase 2: Report numbers

### Overview

The server query and the device maths, with no screen yet.

### Changes Required:

#### 1. Summary query

**File**: `supabase/migrations/20270106090000_report_summary.sql` (new)

**Intent**: Return per-period counts that need tasks the device no longer holds, in a few KB.

**Contract**: `public.report_summary(p_range text) returns jsonb`:
- `language sql stable security invoker set search_path = ''`. RLS limits it to the caller.
- `revoke all` from `public` and `anon`; grant execute to `authenticated`.
- `p_range`:
  - `'week'` covers the 8 Monday-start weeks ending with the current one;
  - `'month'` covers the 6 calendar months ending with the current one;
  - anything else raises `22023`.
  - Periods are computed in `sync.owner_time_zone(auth.uid())` up to `sync.caller_today()`.
- Result: `{ range, today, periods: [ { start, end, current, completed, postpones: { count, days, owner, auto, top: [{ taskId, title, count, days }] }, promises: { due, kept }, lists: [...], projects: [...] } ] }`.
- **Completed:** counts the "done" tasks defined above, placed by the local day of `completed_at`.
- **Postpones:** placed by the local day of `created_at`.
  - `days` sums `to_date - from_date`.
  - `top` holds up to 3 tasks, sorted by count, then days, then title, then id.
- **Promises:** for each task, the newest share with no `withdrawn_at`, placed by `late_on`.
  - It counts only when `late_on` is today or earlier, or the task is done.
  - It is kept when the task's local completion day is on or before `late_on`.
- **Lists:** one entry `{ id, name, completed, postponed }` per list with any activity in the period.
  - Tasks with no list go under `id: null`, named "Inbox".
  - A deleted list keeps its name.
  - Sorted by completed, then postponed, then name, then id.
- **Projects:** built the same way, using the task's own `project_id`, or its live parent's.
  - Tasks with no project are left out.
  - The device does the top 5 and "Other".

#### 2. pgTAP

**File**: `supabase/tests/report_summary.test.sql` (new)

**Contract**:
- Week and month boundaries in Warsaw: a task completed Sun 23:30 local belongs to that week, and one completed at Mon 00:10 belongs to the next.
- A subtask of a live parent doesn't count. One whose parent was deleted does.
- Each repeat copy counts.
- A reopened task doesn't count. A task deleted after completion does.
- Postpone days sum, with the owner/auto split and the top-3 tie rules.
- Promises:
  - a withdrawn share is ignored;
  - a future, open one doesn't count;
  - a task done a day late is not kept.
- List and project ties sort by name.
- Another owner's rows are invisible.
- `anon` is refused.
- A bad range raises `22023`.

#### 3. Device maths

**Files**: `src/lib/reports.ts` (new), `src/lib/report-api.ts` (new)

**Intent**: Pure functions for the sections the device computes, plus the call to the query.

**Contract**:
- `reportPeriods(range, today)` returns the same periods as the server, in the device's zone, which is the owner's zone.
- `plannedVsDone(periods, planDays)` returns, for each period:
  - `{ planned, done, share, hit, missed, rest, freeze, off, unplanned }`.
  - The share counts only approved days that are hit or missed. A period with none has a null share.
  - Today is left out until it is closed.
- `estimateAccuracy(periods, tasks, timeEntries)` returns:
  - for each period: `{ samples, within, ratio }`;
  - for the whole range: the same plus `bySource`.
  - It reads tasks that are done and have a snapshot and an `actualMinutes` above 0.
  - "Within" means `|actual − estimate| ≤ 25%` of the estimate.
  - `ratio` is the median of actual over estimate.
  - Fewer than 5 samples in the range gives `enough: false` with the count.
- `topRows(rows, 5)` returns `{ shown, other: { count, completed, postponed } }`.
- `fetchReportSummary(range)` returns the parsed result, or null when offline or on failure. It is cached in memory for each range until the app is reloaded or the page pulls to refresh.

#### 4. Unit tests

**File**: `src/lib/__tests__/reports.test.ts` (new)

**Contract**:
- Periods match the server cases, including a week that starts in one month and ends in the next.
- A rest-day week shows no bad share.
- A day with no approved plan counts as unplanned.
- Accuracy needs 5 samples. Exactly 25% over counts as within. The median works for even counts.
- An entry with no snapshot is left out.
- Top 5 with ties, and "Other" sums.

### Success Criteria:

#### Automated Verification:
- Migrations apply cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: No manual step. Go on once the checks pass.

---

## Phase 3: Reports screen

### Overview

The page, without takeaways.

### Changes Required:

#### 1. Route and entry

**Files**: `src/app/reports.tsx` (new), `src/app/(tabs)/list.tsx`

**Contract**:
- A "Reports" row on the List tab below "Projects". `NavRow` gains an optional `count`, so this row shows none.
- The header has "‹ Lists", as on `waiting.tsx`.
- A Weeks / Months switch at the top. Weeks is the default, and the choice is remembered for the session.
- Pull to refresh fetches the summary again.

#### 2. Sections

**Files**: `src/components/report-bars.tsx` (new), `src/components/report-section.tsx` (new)

**Contract**:
- `ReportBars`: one column per period, bar heights scaled to the largest value, the value written above each bar, and the current period hatched or lighter with "so far".
  - The chosen period is outlined. Tapping a column chooses it.
  - Each column has an accessibility label such as "Week of 5 Jan: 12 completed". Colour is never the only signal.
- `ReportSection`: a title, a one-line summary for the chosen period, the bars, and a slot for notes. Phase 4 adds the takeaway slot.
- Per section:
  - **Completion:** "12 done · 3 more than the week before".
  - **Planned vs done:** "31 of 40 planned (78%) · plan hit 3 days, missed 1 · 1 rest day, 2 without a plan".
  - **Postpones:** "7 postpones, 12 days slipped · 5 automatic". Below, the top 3 tasks, which open on tap when the device still holds them.
  - **Estimates:** "8 of 11 within 25% · tasks take 1.3× the estimate", then the source split ("Yours 5/6 · Learned 2/3 · Default 1/2"), then "Shared dates kept: 4 of 5". Below 5 samples: "Needs 5 timed tasks — 3 so far".
  - **By list and project:** two short tables (name, done, postponed) with the top 5, and "Other (7)" expands.
- Empty sections stay visible with a plain note ("Nothing completed yet").
- Offline or on failure, the server sections show "Needs a connection · Retry".

### Success Criteria:

#### Automated Verification:
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:
- With seeded local data, the weekly and monthly numbers match a count done by hand in Studio for one week and one month.
- Tapping a period changes the breakdown and the top postponed tasks.
- Sparse data shows the notes, not errors.
- Offline, Planned vs done and Estimates show. The other sections offer Retry.
- The page reads well at iPhone width, in light and dark, and with VoiceOver on the bars.

**Implementation Note**: Pause for manual confirmation before Phase 4.

---

## Phase 4: AI takeaways

### Overview

One tap writes a takeaway for each section.

### Changes Required:

#### 1. Storage

**File**: `supabase/migrations/20270107090000_report_takeaways.sql` (new)

**Contract**:
- `public.report_takeaways` has these columns:
  - `id`, `owner_id`
  - `range` (`week` / `month`)
  - `section` (`completion`, `planned`, `postpones`, `estimates`, `breakdown`)
  - `text` (1–200 characters)
  - `inputs jsonb`
  - `model`, `written_at`, `created_at`, `updated_at`
- Unique on `(owner_id, range, section)`.
- RLS with a select policy on `owner_id = (select auth.uid())`. No client insert, update or delete. The function writes as service role.
- An `(owner_id, updated_at)` index and the `set_updated_at` trigger.

#### 2. Function

**Files**: `supabase/functions/report-takeaways/index.ts` (new), `supabase/functions/report-takeaways/write.ts` (new), `supabase/functions/report-takeaways/write_test.ts` (new), `supabase/config.jsonc`, `package.json`

**Intent**: Turn the figures shown into one short line per section, and store them.

**Contract**:
- POST `{ range, sections: [{ section, inputs }] }` with the owner's token, following `read-calendar`: CORS, `ownerOf` → 401, and an admin client filtered by owner.
- Requests are refused with 400 when they have:
  - an unknown range or section;
  - repeated sections;
  - more than 5 sections;
  - more than 16 KB of inputs.
- One `messages.parse` call on `CLAUDE_MODEL` with a zod schema `{ takeaways: [{ section, text }] }`, a 20-second timeout and `effort: 'low'`.
- The system prompt asks for:
  - one plain sentence per section, of at most 160 characters;
  - concrete names and numbers from the inputs, comparing the chosen period with earlier ones;
  - no advice to contact anyone, and no invented figures.
- Lines for sections that weren't sent are dropped.
- Upserts one row per returned section with `inputs` exactly as received, then returns the rows.
- On a provider failure, refusal or bad output: 503 `{ error }`, and nothing is stored.
- `verify_jwt: false` in `config.jsonc`, and the function is added to `test:functions`.

#### 3. Device

**Files**: `src/lib/report-takeaways.ts` (new), `src/lib/entities.ts`, `src/lib/sync-model.ts`, `src/lib/report-api.ts`, `src/app/reports.tsx`, `src/components/report-section.tsx`

**Contract**:
- `reportTakeawayEntity` is read-only and kept, like `plan_days`. It is registered in `ENTITIES`, and state gains `reportTakeaways`.
- `takeawayInputs(section, …)` builds each section's inputs from what the page shows:
  - the periods with their figures;
  - the chosen period;
  - list, project and top-task names.
  Sections with no data are left out.
- `isStale(stored, current)` compares canonical JSON, with keys sorted.
- A "Write takeaways" button sits below the switch. It reads "Update takeaways" once any line exists.
  - While writing, the button is disabled and the sections show "Writing takeaway…".
  - The numbers never wait for the AI.
- Each section ends with:
  - its stored line, if any;
  - "Numbers changed since · Update", when the line is stale;
  - "from Mon 5 Jan", when the last write failed and an older line exists;
  - "Takeaway unavailable · Retry", when it failed and no line exists.
- A takeaway comes back through the response and through sync, so it shows on every device and offline.

#### 4. Tests

**Files**: `supabase/functions/report-takeaways/write_test.ts`, `supabase/tests/report_takeaways.test.sql` (new), `src/lib/__tests__/reports.test.ts`

**Contract**:
- Function:
  - each refused body;
  - a fake model reply stored per section, with an extra section dropped;
  - provider failure gives 503 and stores nothing;
  - another owner's rows are never touched.
- pgTAP: RLS, and no client writes.
- Unit:
  - inputs leave out empty sections;
  - staleness ignores key order but sees a changed number;
  - stored lines map to sections.

### Success Criteria:

#### Automated Verification:
- Migrations apply cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Function tests pass: `npm run test:functions`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:
- One tap writes a concrete line for each section that has data, in a few seconds.
- Completing a task makes the Completion line show "Numbers changed since · Update". Update refreshes it.
- With the function failing (key unset locally), the older line shows "from <date>" and the numbers are unaffected.
- A takeaway written on the web shows on the iPhone Home Screen app.

---

## Testing Strategy

### Unit Tests:
- `reports.test.ts`: periods, planned vs done, accuracy and its thresholds, top rows, takeaway inputs, staleness.
- Sync engine and day plan: the completion snapshot and its sources.

### Integration Tests:
- pgTAP for the snapshot fields, `report_summary` (boundaries, counting rules, ties, RLS) and `report_takeaways`.
- Deno tests for `report-takeaways`.

### Manual Testing Steps:
1. Seed local data across 3 weeks: completions near midnight on a Sunday, a repeat task, subtasks, a deleted done task, postpones of both kinds, two shared dates. Compare the page with counts done by hand.
2. Switch to Months and check that the current month is "so far".
3. Write takeaways, complete a task, and see the stale marker. Then update.
4. Turn the network off and check which sections still show.

## Performance Considerations

- The summary query reads one owner's tasks, postponements and shares for at most 6 months, through the existing owner and `updated_at` indexes. Add a partial index on `(owner_id, completed_at)` where `completed_at is not null` if `explain` shows a sequential scan in pgTAP seed sizes.
- One call per page open and range, cached in memory. The result is a few KB, well within the egress budget.
- Takeaways cost one Haiku call per tap.

## Migration Notes

- There are three additive migrations: two nullable task columns, a read function, and one new table. Nothing is backfilled.
- Production order for each phase:
  1. Take a backup.
  2. Run `npx supabase db push`.
  3. Deploy `report-takeaways` with `npx supabase functions deploy report-takeaways` in Phase 4. `ANTHROPIC_API_KEY` is already set.
  4. Merge to `main`.
- Phase 1 refetches every task once per device.
- Rolling the web app back is safe. Older builds ignore the new columns, function and table.

## References

- Roadmap: `context/foundation/roadmap.md` (S-26), PRD FR-032.
- Prior slices: `context/archive/*wrap-up-and-streaks/plan.md` (`plan_days`), `context/archive/*learned-estimates/plan.md`, `context/archive/*ready-by-forecast/plan.md`, `context/archive/2026-12-21-projects-goals-health/plan.md`.
- Patterns: `src/lib/plan-days.ts`, `supabase/functions/read-calendar/`, `src/app/waiting.tsx`.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Estimate at completion

#### Automated

- [x] 1.1 Migrations apply cleanly — bdedb5e
- [x] 1.2 Database tests pass — bdedb5e
- [x] 1.3 Unit tests pass — bdedb5e
- [x] 1.4 Type checking passes — bdedb5e
- [x] 1.5 Linting passes — bdedb5e

#### Manual

- [x] 1.6 Completing tasks with your own length, a learned estimate and neither stores the expected minutes and source — bdedb5e

### Phase 2: Report numbers

#### Automated

- [x] 2.1 Migrations apply cleanly — caa1a43
- [x] 2.2 Database tests pass — caa1a43
- [x] 2.3 Unit tests pass — caa1a43
- [x] 2.4 Type checking passes — caa1a43
- [x] 2.5 Linting passes — caa1a43

### Phase 3: Reports screen

#### Automated

- [x] 3.1 Unit tests pass — 9716872
- [x] 3.2 Type checking passes — 9716872
- [x] 3.3 Linting passes — 9716872
- [x] 3.4 Web build succeeds — 9716872

#### Manual

- [x] 3.5 Weekly and monthly numbers match a count by hand for one week and one month — 9716872
- [x] 3.6 Tapping a period changes the breakdown and the top postponed tasks — 9716872
- [x] 3.7 Sparse data shows the notes, not errors — 9716872
- [x] 3.8 Offline, Planned vs done and Estimates show and the other sections offer Retry — 9716872
- [x] 3.9 The page reads well at iPhone width, in light and dark, and with VoiceOver on the bars — 9716872

### Phase 4: AI takeaways

#### Automated

- [x] 4.1 Migrations apply cleanly — 0918582
- [x] 4.2 Database tests pass — 0918582
- [x] 4.3 Function tests pass — 0918582
- [x] 4.4 Unit tests pass — 0918582
- [x] 4.5 Type checking passes — 0918582
- [x] 4.6 Linting passes — 0918582
- [x] 4.7 Web build succeeds — 0918582

#### Manual

- [x] 4.8 One tap writes a concrete line for each section that has data — 0918582
- [x] 4.9 Completing a task marks the Completion line as changed, and Update refreshes it — 0918582
- [x] 4.10 With the function failing, the older line shows its date and the numbers are unaffected — 0918582
- [x] 4.11 A takeaway written on the web shows on the iPhone Home Screen app — 0918582
