# Weekly Review (S-27) Implementation Plan

## Overview

Roadmap S-27 / FR-033. Each week, at a day and time the owner sets (default Sunday 18:00), the server stores a summary of the week. That summary holds the figures and 2–3 AI-written sentences, and the owner's devices get a push with a figures headline. The push opens a guided review with four steps: **Summary → Wins → Slipped → Next week**. The review is finished by approving next week's plan from its last step. The app records which weeks were reviewed, so the PRD's "weekly review is a habit" criterion can be measured. Skipping a review is safe: nothing changes automatically, and the review stays reachable until the next summary replaces it.

## Current State Analysis

- **Weekly figures exist, but only for the device and only on request.** `public.report_summary(p_range)` (latest body in `supabase/migrations/20270108090000_report_summary_scan.sql`) returns, per Mon–Sun week, the completions, postpones (owner/auto, top 3), kept promises and list/project tables for the caller (`auth.uid()`, `sync.caller_time_zone()`). It cannot run from a scheduled job, which has no caller. Planned vs done is worked out on the device from `plan_days` (`plannedVsDone`, `src/lib/reports.ts:174`).
- **AI lines exist, but only when the owner taps.** `report-takeaways` (`supabase/functions/report-takeaways/`) calls Claude Haiku (`CLAUDE_MODEL`, `supabase/functions/_shared/claude.ts:10`) with figures and stores rows that sync down read-only. No scheduled AI job exists.
- **Per-owner pushes exist.** `jobs.reminders_due` (latest body in `supabase/migrations/20270101100000_wrap_up_push.sql`) claims `reminder_sends` rows of kind `reminder`, `follow_up` or `wrap_up`; `wrap_up` has `task_id` null. `send-reminders` (`supabase/functions/send-reminders/send.ts`) words each kind, re-checks before sending, and opens a URL (`/?wrapup=1`).
- **Scheduled jobs that call a function exist.** `jobs.meeting_notes_sweep` (`supabase/migrations/20261229110000_meeting_notes_job.sql`) posts to a function URL read from Vault with `kairos_cron_secret`, and records a failed run when setup is missing.
- **The week plan is reusable.** `WeekPlanView({ now })` (`src/components/week-plan-view.tsx:28`) builds, adjusts and approves the next 7 days from tomorrow (`weekPlanDays`, `src/lib/week-plan.ts:119`), with Undo. It has no callback for "approved".
- **Slipped-task data is fully on the device.** Postponements are kept in full (`postponementEntity.keep`, `src/lib/postponements.ts:70`) and so are open tasks; `followUpsDue` (`src/lib/waiting.ts:40`) lists late follow-ups. Completed tasks are kept for only 7 days (`taskEntity.keep`, `src/lib/tasks.ts:516`), so a week's wins must come from the server.
- **Settings sync one row per owner.** `owner_settings` carries `follow_up_time`; the device entity is `settingEntity` (`src/lib/settings.ts`) and the server rule is `sync.apply_setting_change` (latest body in `supabase/migrations/20261228090000_waiting_for.sql`). Account shows `FollowUpTime` (`src/components/follow-up-time.tsx`).
- **Stuck-task decisions (S-21) are not built**, so a slipped task can only be moved, deleted or opened.

## Desired End State

- **Account → Weekly review** shows "Sundays at 18:00", editable as a day and a time, synced to every device.
- **At that moment** (within 5 minutes) a `weekly_reviews` row for the Mon–Sun week holding the moment gets its figures and an AI summary. Every subscribed device gets one push: "Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped. Review and plan next week." Tapping it opens `/weekly-review`. No push is sent if that week's review is already finished.
- **`/weekly-review`** shows the week of the latest summary moment that has passed (the current week, marked "so far", until the first summary exists). Its four steps:
  1. **Summary:** the AI text (or "Summary text unavailable · Retry"), with the headline figures.
  2. **Wins:** finished projects, then the top 5 done tasks, with "and N more".
  3. **Slipped:** open tasks postponed that week, plus late follow-ups, each with actions.
  4. **Next week:** the embedded week plan. Approving it, or tapping **Finish review** when nothing is left to approve, stamps the review finished.
- **Past weeks** are listed under the review with their summary text and ✓ or "not reviewed". Reports shows "Reviews: 5 of the last 8 weeks".
- **Today** shows a "Weekly review ready" banner from the summary moment until that review is finished or the next summary arrives.
- **Health checks.** The `weekly-summary` job writes `job_runs` and is in `JOBS`, so a stopped job shows on Account.

Verify with: `npm run test:db`, `npm run test:functions`, `npm test`, `npm run typecheck`, `npx expo lint`, then a real summary push on the owner's iPhone (with the summary time set a few minutes ahead).

### Key Discoveries:

- `report_summary` cannot be reused by a job: it reads `auth.uid()` and the caller's time zone (`20270108090000_report_summary_scan.sql:14-15`). The week's figures need an owner-parameterised internal function, plus a public wrapper for the device.
- A per-owner push with no task is already allowed: `reminder_sends_task_for_kind` checks `(kind = 'wrap_up') = (task_id is null)` (`20270101100000_wrap_up_push.sql:12-13`). This check must be widened for the new kind, as must `reminder_sends_kind_check`.
- Deterministic row ids let two devices, and the server, write one row per day (`dayPlanId`, `src/lib/day-plans.ts:139`). Use the same scheme per week, so a review the owner opens before the summary exists lands on the row the job fills later.
- Read-only synced tables (`plan_days`, `report_takeaways`) have no `apply_changes` branch. `weekly_reviews` needs one (latest `apply_changes` body in `20270104090000_projects_goals.sql`), because the owner writes `opened_at` and `finished_at`.
- Quadrants depend on time: urgent means overdue or due within 2 working days, unless the owner marked it (`quadrantOf`, `src/lib/priority.ts:47`). For wins, evaluate the quadrant as of the completion day, in SQL and in TS, with the same named cases.

## What We're NOT Doing

- No automatic actions on a skipped review: no auto-approval of the week plan and no second push.
- No stuck-task decisions (break down / delegate / book a slot); those belong to S-21. Slipped rows offer Move to…, Delete and Open only.
- Planned-but-not-done undated tasks are not listed as slipped. The wrap-up already carries them, and they have no postponement.
- Chronic tasks with no postponement in the week are not listed.
- No AI ranking of wins, and no AI text in the push.
- No change to `WeekPlanView`'s planning rules or window (rolling 7 days from tomorrow).
- No email or other channel. Push plus the in-app banner only.
- No editing of the AI summary, and no regeneration after the week's figures change. The text says "as of Sun 18:00".
- No review history before release, and no backfill of earlier weeks.

## Implementation Approach

**Server.** A `weekly_reviews` table holds one row per owner and week. The owner writes `opened_at` and `finished_at`; the server writes `summarised_at`, `figures`, the AI text and its status. `sync.week_review_figures(owner, week_start)` is the single source of the week's figures, using the same "done" and postpone rules as `report_summary`. A `weekly-summary` pg_cron job runs every 5 minutes. For each owner whose summary moment has passed this week and whose row is not yet summarised, it fills the figures and claims a `weekly_summary` push if the moment is recent. It then posts to `send-reminders` (when it claimed something) and to the new `weekly-summary` function, which writes the AI text.

**Device.** A pure `weekly-review.ts` decides which week to show and builds the wins order, the slipped list and the headline. Its slipped rule mirrors the SQL with identically named tests, as `streak.ts` mirrors `close_days`. The screen reads live wins from the `weekly_review` RPC when online and falls back to the stored snapshot offline. It computes the slipped list from synced data, so actions work offline, and embeds `WeekPlanView` with a new `onApproved` callback.

## Critical Implementation Details

**Which week, and catch-up.** A week's summary moment is `week_start + (review_day − 1)` at `review_time` in the owner's time zone. The job summarises the week holding the most recent passed moment if that week's row has no `summarised_at`, so a missed run catches up later in the same week. It claims the push only when the moment is less than 2 hours old, so an outage never sends a stale push at 3 a.m. When the setting moves to a day already past this week, the summary is made at once, without a push if more than 2 hours have passed.

**Snapshot and live figures.** The row's `figures` are a snapshot for the push, the AI text and offline viewing. The screen shows live wins and slipped counts when it can. The summary text is labelled with `summarised_at`, so a Sunday-evening completion after 18:00 doesn't make the numbers look wrong.

**Finished means approved in the review.** `finished_at` is set only from the review's last step. A week plan approved from Calendar does not finish the review. If it was approved there and nothing new needs approval (`needsWeekApproval` is false), the last step shows **Finish review** instead.

## Phase 1: Server — settings, reviews, figures, job

### Overview

Everything the server needs except the AI text: the settings fields, the table and its sync, the figures function and RPC, the job, and the push kind.

### Changes Required:

#### 1. Settings and the reviews table

**File**: `supabase/migrations/20270109090000_weekly_review.sql`

**Intent**: Add the owner's review day and time, and the synced per-week review row the owner and the server both write to.

**Contract**:
- `owner_settings.review_day smallint not null default 7 check (review_day between 1 and 7)` (ISO weekday) and `review_time time not null default '18:00'`. `sync.apply_setting_change` is redefined from its latest body (`20261228090000_waiting_for.sql`) to accept `review_day` and `review_time` with the existing per-field `field_edited_at` rules. The AI may not write them.
- `public.weekly_reviews`:
  - `id uuid pk`, `owner_id`, `week_start date` (a Monday, checked), `unique (owner_id, week_start)`.
  - Owner-written: `opened_at timestamptz`, `finished_at timestamptz`.
  - Server-written: `summarised_at timestamptz`, `figures jsonb`, `summary_text text`, `summary_model text`, `summary_status text check in ('pending','ok','failed')`, `summary_attempts smallint default 0`.
  - `field_edited_at`, `field_source`, `created_at`, `updated_at`, and an index on `(owner_id, updated_at)`.
  - RLS: select, insert and update for `owner_id = auth.uid()`; no delete.
- `sync.apply_weekly_review_change(change jsonb)`:
  - Creates the row if it is missing (the device's deterministic id), else updates.
  - Accepts only `opened_at` and `finished_at`. Both are first-write-wins: a later value never replaces an earlier one, so two devices agree. Any other field is refused.
  - `sync.apply_changes` is redefined from its latest body (`20270104090000_projects_goals.sql`) with a `when 'weekly_review'` branch. No existing branch may be dropped.
- `sync.weekly_review_id(owner uuid, week_start date) returns uuid` must give the same id as the device's `weeklyReviewId` (Phase 3). Use the same FNV scheme as `dayPlanId` and pin it with a shared case.

#### 2. The week's figures

**File**: `supabase/migrations/20270109100000_weekly_review_figures.sql`

**Intent**: One owner-parameterised function computes the figures used by the job, the AI and the device, so the push, the summary and the screen agree with each other and with Reports.

**Contract**: `sync.week_review_figures(p_owner uuid, p_week_start date) returns jsonb` is security definer, revoked from public. The day is the owner's local day (`sync.owner_time_zone`); the window is Mon–Sun, capped at the owner's today ("so far"). Keys:
- **Week:** `week_start`, `week_end`, `so_far`.
- **Completion:** `completed`, with the same "done" rule as `report_summary`: top-level, each repeat copy once, reopened not done, deleted-after-done counted.
- **Planned vs done:** `planned: {planned, done, hit, missed, rest, freeze, off, unplanned}`, from `plan_days` in the window, with the same rule as `plannedVsDone`.
- **Postpones and promises:** `postpones: {count, days, owner, auto}` and `promises: {due, kept}`, with the same rules as `report_summary`.
- **Wins:**
  - `wins`: the top 5 of `[{task_id, title, quadrant, kept_promise, completed_at}]`, plus `wins_total`.
  - Order: Q1, then Q2, then any other task that kept a promise, then the rest; within a group, newest completion first, then title, then id.
  - The quadrant is taken as of the completion day: importance is the owner's mark, else being in an active project; urgency is the owner's mark, else a due date no more than 2 working days after the completion day (the `quadrantOf` rule).
- **Projects:** `projects_done: [{id, name}]`, the projects completed in the window.
- **Slipped:**
  - `slipped`: the top 10 of `[{task_id, title, count, days}]`, plus `slipped_total`.
  - The tasks are open, top-level and not deleted, with ≥ 1 postponement created in the window.
  - Order: count in the window descending, then days, then title, then id.
- **Follow-ups:** `late_follow_ups`, the open waiting tasks with `follow_up_on` < the owner's today. When the summary is made, that is the moment's day.

`public.weekly_review(p_week_start date) returns jsonb` is security definer and calls `sync.week_review_figures((select auth.uid()), p_week_start)`. It raises if there is no caller, or if `p_week_start` is not a Monday or lies more than 53 weeks back. Grant it to `authenticated` only.

#### 3. The weekly-summary job and push kind

**File**: `supabase/migrations/20270109110000_weekly_summary_job.sql`

**Intent**: Make the summary at the owner's moment, push once, and hand the AI text to the function, recording every run.

**Contract**:
- `reminder_sends.kind` allows `'weekly_summary'`; `reminder_sends_task_for_kind` becomes `(kind in ('wrap_up','weekly_summary')) = (task_id is null)`; add a unique index `(owner_id, fire_at) where kind = 'weekly_summary'`.
- `jobs.weekly_summary_due()` (security definer, advisory lock, revoked from public), scheduled `'*/5 * * * *'` as `weekly-summary`. Per owner:
  1. Compute this week's moment.
  2. If it has passed and the week's row has no `summarised_at`, upsert the row (`sync.weekly_review_id`) with `figures`, `summarised_at = now()`, `summary_status = 'pending'`.
  3. If the moment is < 2 h old and the row has no `finished_at`, claim a `weekly_summary` push (`task_id` null, `fire_at` = the moment), at most one per owner and week.
- Then:
  - If it claimed a push, post `{sweep:true}` to the `kairos_send_reminders_url` secret.
  - If any row is `pending` with `summary_attempts < 3`, post `{sweep:true}` to the new Vault secret `kairos_weekly_summary_url`.
  - Missing secrets record a failed run, as `meeting_notes_sweep` does.
  - Write a `job_runs` row `weekly-summary` on the hour (ok, or failed with a reason), and purge its rows older than 14 days.
- `send-reminders` (`send.ts`) handles `weekly_summary` as follows:
  - Re-read the row; if it is finished, skip it as sent.
  - Title: "Weekly review". Body: the headline built from `figures`, "Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped. Review and plan next week.", with parts that have no data left out.
  - Navigate to `${appUrl}/weekly-review`.
  - Widen the `Claim['kind']` type.

#### 4. Device job entry

**File**: `src/lib/job-health.ts`

**Intent**: The app warns when the weekly-summary job stops or fails.

**Contract**: `JOBS` gains `{ name: 'weekly-summary', label: 'Weekly summary', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS }`, with an S-27 comment.

#### 5. Database tests

**File**: `supabase/tests/weekly_review.test.sql`

**Intent**: Pin the rules above.

**Contract**:
- RLS: other owner, anon, and the `rls_guard` table list.
- The settings fields sync, and the AI may not write them.
- `opened_at` and `finished_at` are first-write-wins; server fields are refused from sync.
- Figures agree with `report_summary` for the same week (completed and postpones).
- The wins order across Q1, Q2, kept promise and the rest, with equal completion times broken by title then id.
- The quadrant as of the completion day (a task due 5 days after completion is not urgent).
- Slipped includes A (postponed this week), excludes B (chronic, none this week) and C (planned and missed, undated); ties are broken by days then title.
- The job:
  - Makes one row and one push at the moment.
  - Makes no push when the review is finished early.
  - Catches up without a push when > 2 h late.
  - Makes no second push when the time moves later.
  - With the setting moved to an earlier day this week, summarises at once.
  - Records a failed run when secrets are missing.
- `sync.weekly_review_id` matches the shared case. Update `wrap_up_push.test.sql` for the widened constraint.

### Success Criteria:

#### Automated Verification:

- Migrations apply cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Function tests pass: `npm run test:functions`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- Locally, with the review time set 2 minutes ahead, a `weekly_reviews` row appears with figures, and a `weekly_summary` claim is sent to a subscribed browser
- Account → Scheduled jobs lists "Weekly summary" as ok after its first hourly heartbeat

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: AI summary function

### Overview

The `weekly-summary` edge function writes the 2–3 sentence summary from the stored figures, either for the job's sweep or as the owner's Retry.

### Changes Required:

#### 1. The function

**Files**: `supabase/functions/weekly-summary/index.ts`, `write.ts`, `write_test.ts`; `supabase/config.jsonc` (`verify_jwt` off, as for `report-takeaways`)

**Intent**: Turn a week's figures into a short, concrete summary without ever blocking the numbers.

**Contract**:
- `POST {sweep:true}` with the `x-kairos-cron` secret handles every `pending` row with `summary_attempts < 3`. `POST {week_start}` with the owner's JWT retries that week; it is allowed when the row is `failed` or `pending`.
- For each row:
  - Increment `summary_attempts` first.
  - Call Claude (`createClaude`, `CLAUDE_MODEL`) with `figures` only: titles, project names and counts, the same class of data `report-takeaways` sends.
  - Ask for 2–3 plain sentences on what went well, what slipped and one focus for next week, with no task invented and no numbers that aren't in the figures.
  - Store `summary_text`, `summary_model` and `summary_status='ok'`. On a provider error, or after 3 attempts, store `'failed'`. On the third failure, write a `job_runs` row `weekly-summary` failed: "Summary text not written for week of …".
- The handler's dependencies are injected (`client`, `store`), as `report-takeaways/write.ts` does, so `write_test.ts` covers:
  - success;
  - a provider error;
  - empty or oversized output (capped at 600 characters);
  - the attempt cap;
  - refusing another owner's week;
  - a week with no data, which stores a fixed line without calling the AI: "A quiet week: nothing was done or postponed."
- The service key bypasses RLS, so every write filters on `owner_id`.

### Success Criteria:

#### Automated Verification:

- Function tests pass: `npm run test:functions`
- Database tests pass: `npm run test:db`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- Locally (`npx supabase functions serve` with a test key), the job's sweep fills `summary_text` for the row made in Phase 1, and the text matches its figures
- With an invalid key, the row becomes `failed` after 3 sweeps and a failed `weekly-summary` run is recorded

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Device rules and data

### Overview

The synced entities and the pure rules the screen needs, unit-tested, with the slipped rule mirrored from SQL.

### Changes Required:

#### 1. Settings fields

**File**: `src/lib/settings.ts`

**Intent**: The review day and time sync like the follow-up time.

**Contract**: `Settings` gains `reviewDay: number` (1–7, default 7) and `reviewTime: string` ("HH:MM", default "18:00"). It also gains `review_day` / `review_time` in `SettingFields`, `columns`, `fieldToKey`, `create`, `normalise`, the `settingsOf` defaults, and exported `DEFAULT_REVIEW_DAY` / `DEFAULT_REVIEW_TIME`.

#### 2. The review entity

**File**: `src/lib/weekly-reviews.ts`, registered in `src/lib/entities.ts`

**Intent**: Sync review rows so every device knows which weeks are summarised and finished.

**Contract**:
- `WeeklyReview = { id, weekStart, openedAt, finishedAt, summarisedAt, figures: WeekFigures | null, summaryText, summaryStatus, … }` with a lenient `parseWeekFigures`.
- `weeklyReviewId(ownerId, weekStart)` follows the `dayPlanId` scheme with key `|weekly_review|`.
- `fieldToKey` covers only `opened_at` and `finished_at`; `create` makes a row from those fields; `keep: () => true` (about 52 small rows a year).

#### 3. Review rules

**File**: `src/lib/weekly-review.ts`

**Intent**: Pure rules for which week, what slipped and the wording, matching the server.

**Contract**:
- `summaryMoment(weekStart, settings): Date` gives the review day and time in the settings' time zone.
- `reviewWeek(now, settings, reviews): { weekStart: string; soFar: boolean }` returns the Monday of the week holding the latest passed moment. With no reviews stored at all, it returns the current week with `soFar: true`.
- `slippedTasks(tasks, postponements, weekStart, weekEnd): {task, count, days}[]` uses the same rule and order as the SQL `slipped`, with test names identical to the pgTAP cases (A, B, C, and the ties).
- `lateFollowUps` reuses `followUpsDue` (`src/lib/waiting.ts:40`).
- `orderWins(...)` follows the server's wins order. It is used only to merge offline snapshot rows with tasks still on the device, so the order stays stable.
- `headline(figures)` gives the same string as the push, with parts that have no data left out; the server copy is pinned by shared cases.
- `reviewBanner(now, settings, reviews): WeeklyReview | null` returns the review to announce on Today: summarised and not finished, from its moment until the next moment.
- `reviewedCount(reviews, lastWeeks = 8)` gives "Reviews: 5 of the last 8 weeks". Only weeks since the first stored row count.

#### 4. Device API

**File**: `src/lib/weekly-review-api.ts`

**Intent**: The online parts: live figures and Retry.

**Contract**:
- `fetchWeekReview(weekStart): Promise<WeekFigures | null>` calls the `weekly_review` RPC with a 15 s timeout, cached for the day as `fetchReportSummary` is; it returns null offline.
- `retryWeekSummary(weekStart): Promise<boolean>` invokes `weekly-summary` with the owner JWT.

#### 5. Tests

**Files**: `src/lib/__tests__/weekly-review.test.ts`, `weekly-reviews.test.ts`, `settings.test.ts`

**Intent**: Pin every rule above.

**Contract**:
- `reviewWeek`:
  - Sunday 17:59 vs 18:00.
  - Monday 09:00 after a Sunday summary, which gives last week.
  - Wednesday with a Friday setting.
  - No rows yet, which gives this week "so far".
  - A day moved earlier.
  - A DST weekend in Europe/Warsaw.
- `slippedTasks` with the shared A/B/C and tie cases, and a deleted task left out.
- `headline` with each part missing.
- `reviewBanner`, both shown and hidden.
- `reviewedCount` before 8 weeks of history.
- The `weeklyReviewId` shared case.
- The settings defaults and round-trip.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Database tests still pass (shared id and slipped cases): `npm run test:db`

#### Manual Verification:

- After a sync on web, the local store holds the Phase 1 review row and the new settings fields

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Review screen and entry points

### Overview

The four-step review, the week plan hook, and every way in.

### Changes Required:

#### 1. Week plan callback

**File**: `src/components/week-plan-view.tsx`

**Intent**: Let the review know the plan was approved.

**Contract**: `WeekPlanView({ now, onApproved?: () => void })` calls `onApproved` after a successful approval, not after a partial failure or an Undo. The Week plan screen's behaviour stays the same.

#### 2. The review screen

**Files**: `src/app/weekly-review.tsx`; components `src/components/weekly-review-summary.tsx`, `weekly-review-wins.tsx`, `weekly-review-slipped.tsx`

**Intent**: A short, phone-width guided review that ends in an approved week.

**Contract**:
- **The route.** `/weekly-review` takes an optional `?week=YYYY-MM-DD` for past weeks, which are read-only (no step 4).
- **Opening.** On open, write `opened_at` once through the outbox (`weeklyReviewId`).
- **Steps.** Steps are sections with Next/Back and a step indicator ("2 of 4"); every step stays reachable.
- **Step 1, Summary.**
  - The week label, with "so far" when it applies.
  - The `headline`.
  - `summaryText`, labelled "as of Sun 18:00".
  - When there is no text: "Writing summary…" while it is `pending`, or "Summary text unavailable · Retry" when it has `failed` (Retry calls `retryWeekSummary`). The figures always show.
- **Step 2, Wins.**
  - The line "Finished: Project A, Project B" when there are any.
  - The top 5 wins, with a quadrant chip and "kept promise".
  - "and N more", which expands to the full completed list from the RPC.
  - Offline, the snapshot's top 5 and the note "Showing the summary as of Sun 18:00".
  - With no wins: "Nothing done this week."
- **Step 3, Slipped.**
  - "Postponed this week" from `slippedTasks`, each row with its count and days, and the actions Move to… (the existing `move-to.tsx`), Delete (with Undo) and Open.
  - "Follow-ups late", each row with the existing 2/3/7-day follow-up actions.
  - With nothing in either: "Nothing slipped."
- **Step 4, Next week.**
  - `<WeekPlanView now onApproved={finish} />`.
  - When `needsWeekApproval` is false, a **Finish review** button.
  - `finish` writes `finished_at` and shows "✓ Review done".
- **Past weeks.** Under the steps, the list of earlier rows (newest first): the week, the first sentence of the summary, and ✓ or "not reviewed"; each opens `?week=`.

#### 3. Entry points

**Files**: `src/app/(tabs)/index.tsx` (with a new `src/components/weekly-review-banner.tsx`), `src/app/(tabs)/list.tsx`, `src/app/reports.tsx`, `src/app/account.tsx` (with a new `src/components/review-time.tsx`)

**Intent**: The review is easy to reach and its setting easy to change.

**Contract**:
- **Today.** A banner "Weekly review ready · Week of 4 Jan" opens `/weekly-review` while `reviewBanner` returns a row. It sits below `JobWarning` and above the `WrapUpCard`.
- **List tab.** A "Weekly review" `NavRow` next to Reports.
- **Reports.** A "Reviews: 5 of the last 8 weeks" line with a link.
- **Account.** A `ReviewTime` box modelled on `FollowUpTime`: "Weekly review · Sundays at 18:00 · Edit", with a weekday choice and a `TimeInput`, saved through `setHours` (or an equivalent settings write).
- **Push.** The push opens `/weekly-review` (the service worker's existing click handler uses the payload URL), and the screen must work as a cold start.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On `npm run web` at phone width, the four steps read well and Next/Back work
- Approving from step 4 sets ✓ and the banner disappears on Today; Undo of the approval leaves the review finished (it was approved in the review), and that is acceptable
- With the week plan already approved from Calendar, step 4 shows Finish review, and that finishes the review
- Moving a slipped task with Move to… removes it from the list and doesn't add a postponement beyond the existing Move to… rules
- Offline: steps 1–3 show the snapshot and live slipped tasks; Retry and "and N more" say they need a connection
- Account changes the day and time, and the other device shows the change after sync

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Production

### Overview

Ship it and see a real summary arrive on the iPhone.

### Changes Required:

#### 1. Deploy

**Intent**: Migrations, the function and the Vault secret in production, each with the owner's explicit yes.

**Contract**:
- `npx supabase db push` for the three migrations.
- `npx supabase functions deploy weekly-summary` and `send-reminders`.
- The Vault secret `kairos_weekly_summary_url` set to the function URL (`kairos_cron_secret` exists already).
- Merge to `main`, which deploys the web app through CI.
- Record the steps in the change folder.

### Success Criteria:

#### Automated Verification:

- CI passes on the PR (lint, typecheck, tests, web build)
- `npx wrangler deployments list` shows the new version

#### Manual Verification:

- With the review time set 5 minutes ahead, the iPhone Home Screen app receives one "Weekly review" push with the figures headline, and tapping it opens the review
- The summary text appears within a few minutes and reads correctly for the week
- Approving next week from the review shows ✓ on both iPhone and web
- Account → Scheduled jobs shows "Weekly summary" ok an hour later
- The first real Sunday 18:00 summary arrives (checked the following Monday)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful.

---

## Testing Strategy

### Unit Tests:

- `reviewWeek` boundaries (the moment minute, Monday after skipping, a Friday setting, first use, DST).
- `slippedTasks`, with the same named cases as pgTAP.
- `headline` parts; `reviewBanner`; `reviewedCount`; the settings round-trip; the `weeklyReviewId` shared case.

### Integration Tests:

- pgTAP: RLS; sync first-write-wins; figures agreeing with `report_summary`; the wins order and quadrant as of the completion day; the slipped A/B/C cases; the job's moment, early finish, catch-up, time moved, missing secrets and widened push constraint.
- Deno: the `weekly-summary` handler (success, failure, attempt cap, empty week, owner check); `send-reminders` with the `weekly_summary` kind (a finished review is skipped, the headline, the URL).

### Manual Testing Steps:

1. Set the review time 2 minutes ahead on web, with notifications on, and wait: one push arrives, and the row has figures and then text.
2. Open from the push and walk the steps; move one slipped task, follow up one late waiting task, and approve the week.
3. Confirm ✓ in past weeks, the Today banner gone, and "Reviews: 1 of the last 1 week" on Reports.
4. Set the time again on the same day: no second summary and no push for that week.
5. Go offline and reopen: the snapshot shows, and slipped actions queue.

## Performance Considerations

- The job runs every 5 minutes but does nothing until a moment has passed. It is one query per owner, with figures computed once a week.
- `week_review_figures` reads completions and postponements through the owner-first indexes for one week only, as `report_summary_scan` does.
- One Claude call a week, plus Retries. Supabase Free invocations and egress are unaffected.

## Migration Notes

- Additive: two settings columns with defaults, a new table, new functions, and a widened check on `reminder_sends`. Redefining `apply_changes` and `apply_setting_change` must keep every existing branch and field (compare against their latest bodies).
- No backfill: history starts with the first summary after release.

## References

- Roadmap: `context/foundation/roadmap.md` § S-27
- Week plan: `context/archive/2026-12-20-ai-week-plan/plan.md`, `src/components/week-plan-view.tsx`
- Reports and takeaways: `context/archive/2026-12-21-progress-reports/plan.md`, `supabase/migrations/20270108090000_report_summary_scan.sql`, `supabase/functions/report-takeaways/`
- Wrap-up push: `supabase/migrations/20270101100000_wrap_up_push.sql`, `supabase/functions/send-reminders/send.ts`
- Function job pattern: `supabase/migrations/20261229110000_meeting_notes_job.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Server — settings, reviews, figures, job

#### Automated

- [x] 1.1 Migrations apply cleanly — c5d91a3
- [x] 1.2 Database tests pass — c5d91a3
- [x] 1.3 Function tests pass — c5d91a3
- [x] 1.4 Unit tests pass — c5d91a3
- [x] 1.5 Type checking passes — c5d91a3
- [x] 1.6 Linting passes — c5d91a3

#### Manual

- [x] 1.7 Local review row and summary push at the set time — c5d91a3
- [x] 1.8 Weekly summary job listed as ok — c5d91a3

### Phase 2: AI summary function

#### Automated

- [x] 2.1 Function tests pass — 5f9ab97
- [x] 2.2 Database tests pass — 5f9ab97
- [x] 2.3 Type checking passes — 5f9ab97
- [x] 2.4 Linting passes — 5f9ab97

#### Manual

- [x] 2.5 Sweep writes summary text matching the figures — 5f9ab97
- [x] 2.6 Invalid key ends failed after 3 sweeps with a failed run — 5f9ab97

### Phase 3: Device rules and data

#### Automated

- [x] 3.1 Unit tests pass — 0470d9e
- [x] 3.2 Type checking passes — 0470d9e
- [x] 3.3 Linting passes — 0470d9e
- [x] 3.4 Database tests still pass — 0470d9e

#### Manual

- [x] 3.5 Review row and settings fields synced to the web store — 0470d9e

### Phase 4: Review screen and entry points

#### Automated

- [x] 4.1 Unit tests pass — 3b4123f
- [x] 4.2 Type checking passes — 3b4123f
- [x] 4.3 Linting passes — 3b4123f
- [x] 4.4 Web build succeeds — 3b4123f

#### Manual

- [x] 4.5 Four steps read well at phone width — 3b4123f
- [x] 4.6 Approving in the review finishes it and clears the banner — 3b4123f
- [x] 4.7 Finish review when the week is already approved — 3b4123f
- [x] 4.8 Slipped-task Move to… behaves — 3b4123f
- [x] 4.9 Offline snapshot and queued actions — 3b4123f
- [x] 4.10 Review day and time sync between devices — 3b4123f

### Phase 5: Production

#### Automated

- [x] 5.1 CI passes on the PR — ab6fed5
- [x] 5.2 New web version deployed — ab6fed5

#### Manual

- [x] 5.3 iPhone receives one summary push that opens the review — ab6fed5
- [x] 5.4 Summary text appears and reads correctly — ab6fed5
- [x] 5.5 Approval shows on iPhone and web — ab6fed5
- [x] 5.6 Weekly summary job ok on Account — ab6fed5
- [ ] 5.7 First real Sunday summary arrived
