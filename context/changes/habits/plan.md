# Habits (S-24) Implementation Plan

## Overview

The owner can track habits with check-ins and streaks (FR-015). A habit can run daily, on chosen weekdays, or N times a week. A check-in is one tap, or a count up to a daily target ("8 glasses"). The owner can check in today or any of the 7 days before. Each habit keeps its own streak, with banked freezes that work like the S-22 plan streak. Days the owner marked off pause every habit. Editing a schedule applies from today, so history is never re-judged. Habits appear as a strip on Today and on a Habits screen. An optional push per habit fires at a chosen time, but only while that day's check-in is still undone. Habits sync like everything else and work offline. AI tools and the in-app chat have no access to them.

## Current State Analysis

- No habit code or table exists. The only mention is [supabase/tests/sync.test.sql:109](supabase/tests/sync.test.sql#L109), which uses `"entity": "habit"` as its example of an unknown entity. That example must change once `habit` exists.
- Synced data is declared, not hand-built. Each kind has an `EntityDef` ([src/lib/sync-model.ts](src/lib/sync-model.ts)), is registered in [src/lib/entities.ts](src/lib/entities.ts) and `EntityName`, has a `sync.apply_<x>_change(change)` on the server, and has a case in `public.apply_changes`. The latest `apply_changes` is defined in `supabase/migrations/20270117100000_task_attachments.sql` (around line 416). The device's overlay and the server merge apply the same rule: per field, the later edit wins.
- One-row-per-key ids already exist. `stableId(key)` in [src/lib/day-plans.ts:147](src/lib/day-plans.ts#L147) gives every device the same uuid for the same key. This is how two offline devices that plan the same day end up writing to one row.
- The S-22 plan streak ([src/lib/streak.ts](src/lib/streak.ts), `plan_days`) sets the freeze rules the owner already knows: 2 banked at the start, at most 2, and one earned back every 5 hits. A hit on a rest day still counts.
- Days off are stored as `day_plans.day_off`. The device keeps only 14 days of day plans. Older days off survive as `plan_days.outcome = 'off'`, and every `plan_days` row is kept on the device.
- `jobs.reminders_due` (last defined in `supabase/migrations/20270101100000_wrap_up_push.sql`) claims `reminder_sends` rows for each kind: `reminder`, `follow_up`, `wrap_up` and `weekly_summary`. `supabase/functions/send-reminders/send.ts` re-checks each claim before sending. The kind check and the `reminder_sends_task_for_kind` constraint were last redefined in `20270109110000_weekly_summary_job.sql`.
- Every `public` table needs owner RLS and the restrictive "no tool tokens" policy (see `task_attachments`). `npm run test:db` (rls_guard, tool_token_guard) fails without them.

## Desired End State

- **Today** shows a "Habits" strip with each habit due today. A one-tap habit shows a check button. A counted habit shows `3/8` with a + button and a long-press to undo one. Each habit also shows its streak (`🔥 12` for day habits, `🔥 6 wk` for weekly ones). The strip is hidden when no habits exist.
- **Habits screen** (`/habits`, opened from the Today strip and from Account) lists every active habit with its streak, freezes, and a 7-day row of check-ins. Tapping a past day toggles or edits it. It also has Archived habits, **New habit**, and editing: name, schedule, target and reminder time.
- A reminder push ("Read — not done yet today") arrives at the habit's time only on a due day that isn't a day off, and only while the habit is incomplete. Tapping it opens `/habits`.
- Offline check-ins show at once and sync later. Two devices checking in on the same day write to one row.
- Verify with `npm test`, `npm run test:db`, `npm run test:functions`, plus manual checks on the iPhone over a weekend, a day off and an offline check-in.

### Key Discoveries:

- `stableId` gives the check-in id `stableId(ownerId|habit_checkin|habitId|day)`. A server twin `sync.habit_checkin_id` mirrors it in the same way `sync.weekly_review_id` does.
- Days off come from two sources (`day_plans` for recent days, `plan_days` 'off' for closed ones). Reading only `day_plans` would quietly break the habit streak after 14 days.
- The `send-reminders` `Claim` type and the topic-per-kind test ([send_test.ts:314](supabase/functions/send-reminders/send_test.ts#L314)) both need the new kind.
- No data export exists yet, so there is nothing to extend for habits.

## What We're NOT Doing

- No AI tool (MCP) or chat access to habits, read or write. The tables carry "no tool tokens", and `kairos-mcp` and `task-chat` are untouched.
- Habits are not scheduled into the day plan. They take no time slots and don't affect overload or the plan streak.
- No charts or reports of habits (S-26 stays task-only), and no weekly-review section.
- No check-ins older than 7 days, and no future check-ins.
- No numeric values per check-in (minutes, pages) beyond the daily target count.
- No rolling 7-day windows. Weekly habits use Mon–Sun weeks.
- Simultaneous offline counter taps on two devices are not added together. The later write wins (see Critical Implementation Details).
- No hard delete. A deleted habit is soft-deleted and hidden.
- No schedule history past the newest 100 entries per habit (review F7). Beyond that, the oldest entries are dropped: the habit's start moves forward, older days are judged by the oldest remaining entry, and check-ins before the new start are refused. It takes over 100 schedule, target or archive edits on one habit.

## Implementation Approach

Two new synced entities, `habit` and `habit_checkin`, follow the existing `EntityDef` pattern. Only the owner writes them. A habit's schedule is a dated list stored as one field, `schedules`: each entry applies from its `from` day until the next one starts. Editing appends an entry dated today, and archiving appends a `paused` entry, so neither ever re-judges the past. Streaks are worked out on the device by pure functions in `src/lib/habits.ts`, from the check-ins, the schedule list and the days off. There's no server close job (and so no `job_runs`/`JOBS` entry): back-fill can change the past, so a stored streak would go stale. The server computes only what the push needs: whether a habit is due and still incomplete today.

## Critical Implementation Details

**Rules (one source of truth: `habits.ts`; the server's `sync.habit_due_today` mirrors only the "due today" part).**
- *Schedule in force on day D*: the entry with the greatest `from ≤ D`. Days before the first entry don't exist for the habit. A `paused` entry means "not scheduled", and the habit counts as archived while its latest entry is `paused`.
- *Done on day D*: `count ≥ target` (default target 1).
- *Day habits* (`daily`, `weekdays` with isodow `days`): every day from the first entry's `from` up to yesterday is judged. Done → **hit** on any day, scheduled or not, the same as a hit on an S-22 rest day. Not done and not scheduled, paused, or a day off → **skip**. Not done and scheduled → **freeze** if one is banked, else **miss**. Today counts only once it's done; until then it's pending and never a miss.
- *Weekly habits* (`weekly`, `per_week` 1–7): Mon–Sun weeks. A week's quota is the `per_week` of the schedule in force on that week's Sunday, minus the days off in that week. The quota drops to 0 when the entry in force for the whole week is not weekly. A week whose weekly schedule started after its Monday can hit but never miss. Done days ≥ quota → **hit** (already during the week). A finished week below quota → freeze, else miss. Quota 0 → skip. The current week shows `done/quota` and never misses before it ends.
- *Streak*: hit +1, miss → 0, freeze and skip keep it. Freezes start at 2, max 2, and every 5 hits earn one back. These are the S-22 constants, imported from `streak.ts`, not copied.
- *Back-fill window*: days from owner-today − 7 to today. Older days are read-only on screen.

**Concurrent counters.** `habit_checkins.count` merges by last write wins, like every field. Two devices each tapping + offline on the same day keep the later count, not the sum. That's accepted (one owner, rarely two devices at once) and noted in the UI test, not worked around.

**Server window check.** `sync.apply_habit_checkin_change` judges the 7-day window against the change's `edited_at` in the owner's time zone, not against `now()`. A check-in queued offline for days must still sync. A day outside the window, or after the edit day, is refused with `22023`. The device never produces one, because it applies the same window.

## Phase 1: Server — tables, sync and tests

### Overview

Store habits and check-ins, accept them through `apply_changes`, and prove the rules with pgTAP.

### Changes Required:

#### 1. Migration: habits and check-ins

**File**: `supabase/migrations/20270119090000_habits.sql`

**Intent**: Create both tables with owner RLS, "no tool tokens", column-limited grants and `updated_at` triggers, following `time_entries`.

**Contract**:
- `public.habits`: `id uuid pk`, `owner_id` (default `auth.uid()`), `name text` (1–80 chars, trimmed), `target smallint not null default 1` (1–20), `reminder_time time null`, `schedules jsonb not null`, `sort_order integer not null default 0`, `deleted_at timestamptz null`, `field_edited_at`, `field_source`, `created_at`, `updated_at`. No delete grant.
- `schedules`: a non-empty array, sorted by `from`, at most one entry per `from`, each `{ "from": "YYYY-MM-DD", "kind": "daily" | "weekdays" | "weekly" | "paused", "days": [1..7] (weekdays only, non-empty), "per_week": 1..7 (weekly only) }`. It's normalised (sorted, de-duplicated by the last entry for a `from`, invalid entries dropped), and refused only when nothing valid remains.
- `public.habit_checkins`: `id uuid pk` (= `sync.habit_checkin_id(owner, habit, day)`), `owner_id`, `habit_id uuid not null references habits on delete cascade`, `day date not null`, `count smallint not null` (0–99), stamps, timestamps, `unique (habit_id, day)`.
- `sync.habit_checkin_id(owner uuid, habit uuid, day date)`: the same FNV-1a construction as `stableId`, mirroring `sync.weekly_review_id`.

#### 2. Sync functions

**File**: same migration

**Intent**: `sync.apply_habit_change` and `sync.apply_habit_checkin_change`, both owner-only (`42501` for any other source). Register them in a redefined `public.apply_changes` that keeps every existing case.

**Contract**:
- Habit fields: `name`, `target`, `reminder_time`, `schedules`, `sort_order`, `deleted_at`. A new habit needs `name` and `schedules`.
- Check-in fields: `habit_id`, `day`, `count`. `habit_id` and `day` never change. The row id must equal `sync.habit_checkin_id`. Refused for another owner's habit, a deleted habit, a day before the habit's first `from`, or a day outside the window (see Critical Implementation Details). `count` is clamped to 0–99.
- `apply_changes`: adds `when 'habit'` and `when 'habit_checkin'`, and their ids are returned like the others.

#### 3. Tests

**Files**: `supabase/tests/habits.test.sql`, `supabase/tests/sync.test.sql`

**Intent**: pgTAP for RLS, tool-token refusal, schedule normalisation, stable id agreement, window refusals (including an offline change synced 10 days after its `edited_at`), the deleted-habit refusal and AI-source refusal. Change the unknown-entity example in `sync.test.sql` from `habit` to `gadget`.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- pgTAP passes, including rls_guard and tool_token_guard: `npm run test:db`
- Lint and typecheck pass: `npx expo lint`, `npm run typecheck`

#### Manual Verification:

- In local Studio, a check-in for a day 8 days before its `edited_at` is refused, and one queued 10 days ago for its own edit day is accepted

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Device — entities and habit rules

### Overview

The device syncs both entities and computes due-today, progress and streaks with pure, tested functions.

### Changes Required:

#### 1. Entities

**Files**: `src/lib/habits.ts` (new), `src/lib/entities.ts`, `src/lib/sync-model.ts`

**Intent**: Add `habitEntity` and `habitCheckinEntity` with `mayApply` (owner only, `habit_id`/`day` fixed) and `normalise` rules mirroring the server's. Both keep every row (`keep: () => true`, no fetch filter). A few thousand small rows a year is far inside Free.

**Contract**: `Habit { id, name, target, reminderTime, schedules: HabitSchedule[], sortOrder, deletedAt }`, `HabitCheckin { id, habitId, day, count }`, `habitCheckinId(ownerId, habitId, day)` via `stableId`. `EntityName` gains `'habit' | 'habit_checkin'`.

#### 2. Rules

**File**: `src/lib/habits.ts`

**Intent**: Pure functions for the rules in Critical Implementation Details.

**Contract**:
- `scheduleOn(habit, day)`, `isArchived(habit, today)`
- `daysOff({ dayPlans, planDays })`: a `Set<string>` drawn from both sources
- `dueToday(habit, checkins, today, daysOff)`, `todayProgress(...)`: `{ count, target }` for day habits and `{ done, quota }` for the week
- `habitStreak(habit, checkins, today, daysOff)`: `{ streak, unit: 'day' | 'week', freezes, history: { day | weekStart, outcome }[] }`
- `editSchedule(habit, next, today)` and `archive`/`unarchive`: append or replace today's entry. Unarchive restores the last non-paused entry from today.
- `canCheckIn(day, today)`: the 7-day window

#### 3. Tests

**File**: `src/lib/__tests__/habits.test.ts`

**Intent**: Unit tests for every rule, named for its case. Required cases:
- An MWF habit skipping Tuesday keeps its streak
- An extra Tuesday check-in counts as a hit
- A missed Wednesday uses a freeze, and a third miss resets to 0
- Five hits earn a freeze back, never past 2
- Today undone is pending, not a miss
- A day off skips a daily habit, from `day_plans` and from `plan_days` older than 14 days
- 3×/week reaches a hit on Wednesday after 3 check-ins
- A finished 2/3 week uses a freeze
- A week with 1 day off needs 2
- A weekly habit created on Thursday can't miss its first week
- Switching daily → MWF today leaves yesterday's daily miss as it was
- Paused weeks skip
- A back-filled check-in from 6 days ago repairs the streak, and 8 days back is refused
- A count below target is not done
- The stable id matches the pgTAP value for the same key

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Lint and typecheck pass: `npx expo lint`, `npm run typecheck`
- Sync round-trip against local Supabase (existing sync-engine tests extended with a habit and a check-in): `npm test`

#### Manual Verification:

- None (no UI yet)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Screens — Today strip and Habits screen

### Overview

Check in from Today, and manage habits and recent days on a Habits screen.

### Changes Required:

#### 1. Today strip

**Files**: `src/components/habit-strip.tsx` (new), `src/app/(tabs)/index.tsx`

**Intent**: A compact row placed after the streak bar and banners, before the task list. It shows habits due today, one chip each: tap to check in or undo. For counted habits, tap adds 1 and long-press removes 1. It shows today's or this week's progress and the streak. It is hidden when the owner has no active habits, and shows "Day off" when today is off. A "Habits ›" link opens the screen.

**Contract**: Writes through the existing outbox (`source: 'owner'`) with the stable check-in id. Taps never wait on the network.

#### 2. Habits screen and editor

**Files**: `src/app/habits/index.tsx`, `src/app/habits/[id].tsx` (new; `id = new` creates), `src/components/habit-row.tsx`, `src/components/habit-form.tsx`, `src/app/account.tsx`

**Intent**:
- The list shows active habits, then an "Archived" section. Each row has its name, streak (days or weeks), freezes `❄ n`, and a 7-day row of the window's days. Tapping a day toggles it (one-tap habits) or opens a small count stepper.
- The editor covers name, schedule (Daily / Weekdays with day chips / N× a week), target (1–20), reminder time (optional, `TimeInput`), Archive/Unarchive and Delete with a confirm.
- Below the editor, a history list shows recent outcomes (hit, freeze, miss, skip).
- Account gets a "Habits" row.

**Contract**: Routes live only in `src/app/`. A schedule edit calls `editSchedule` (it applies from today), and the editor says so in one line: "Changes apply from today; past days keep their schedule."

### Success Criteria:

#### Automated Verification:

- Lint, typecheck, unit tests and web build pass: `npx expo lint`, `npm run typecheck`, `npm test`, `npm run build:web`

#### Manual Verification:

- On `npm run web` at phone width, Today's strip fits on one row with 4 habits (and scrolls sideways beyond that)
- Creating "Read daily", "Gym MWF", "Run 3× a week" and "Water 8" shows each on the right days with the right progress
- Back-filling yesterday on the Habits screen updates the streak at once, and the day 8 days back is not tappable
- Editing a schedule leaves past outcomes unchanged, and archiving hides the habit from Today
- Offline: a check-in shows at once and syncs on reconnect

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Push — habit reminders

### Overview

One push per habit on a due day at its reminder time, only while that day is incomplete.

### Changes Required:

#### 1. Migration: the habit kind

**File**: `supabase/migrations/20270119100000_habit_push.sql`

**Intent**: Add the kind `habit` to `reminder_sends`, with a nullable `habit_id` (FK on delete cascade) and a unique `(habit_id, fire_at)`. Add `sync.habit_due_today(habit_id, day)` (`security definer`, not granted to the device), mirroring `dueToday`. Redefine `jobs.reminders_due` from `20270101100000_wrap_up_push.sql` with a habit claim.

**Contract**:
- Constraints: the kind check gains `'habit'`. `task_id is null` iff kind in (`wrap_up`, `weekly_summary`, `habit`). `habit_id is not null` iff kind = `habit`.
- Claim: the habit has a `reminder_time`, is not deleted, has a latest schedule that isn't paused, and is due today and incomplete. The fire time is `owner_today + reminder_time` in the owner's time zone, inside the job's 15-minute window, at most once per habit per day.

#### 2. send-reminders

**Files**: `supabase/functions/send-reminders/send.ts`, `send_test.ts`

**Intent**: Before sending, re-check that the habit is still due and incomplete, and drop the claim as "done meanwhile" if not. Title is the habit's name; the body is "Not done yet today" for day habits, or "2 of 3 this week" for weekly ones. It opens `/habits` and gets its own topic.

**Contract**: `Claim.kind` gains `'habit'` and `Claim.habit_id`. The topic test covers the new kind.

#### 3. Tests

**File**: `supabase/tests/habit_push.test.sql`

**Intent**: pgTAP for the cases where the habit is not claimed: done, day off, not scheduled today, weekly quota met, paused, deleted, no time, a second run the same day. Also a claim at the right local time.

### Success Criteria:

#### Automated Verification:

- `npm run test:db` and `npm run test:functions` pass
- `npx expo lint`, `npm run typecheck`, `npm test` pass

#### Manual Verification:

- On the iPhone, a habit due in 5 minutes pushes once, tapping the push opens Habits, and checking in before the time sends nothing

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Production

### Overview

Ship to production and check behaviour over real days.

### Changes Required:

#### 1. Deploy

**Intent**: Merge to `main` so CI deploys the web app. Push the two migrations with `npx supabase db push` (the owner approves) and deploy `send-reminders`. No new secrets and no new job.

### Success Criteria:

#### Automated Verification:

- CI green on the merge, and the deployed build shows the new version on Account

#### Manual Verification:

- Over a weekend, an MWF habit and a daily habit keep the right streaks
- A day marked off keeps every habit's streak
- A check-in made offline on the iPhone appears on the web after reconnect
- A habit reminder arrives on the iPhone only when not yet done
- The Supabase dashboard's database size is unchanged in any meaningful way

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `habits.test.ts`: every case listed in Phase 2, covering schedule history, both streak units, freezes, both day-off sources, the back-fill window and the stable id.
- `send_test.ts`: the habit claim re-check and its topic.

### Integration Tests:

- pgTAP covers RLS and tool tokens, normalisation, the window against `edited_at`, refusals, and the reminder claim rules.
- Sync-engine tests cover a habit and a check-in round-trip, and two devices writing one day's check-in to one row.

### Manual Testing Steps:

1. Create four habits (daily, MWF, 3×/week, water target 8) and check in from Today.
2. Skip a scheduled day, then confirm the next day shows a freeze used.
3. Back-fill that day and confirm the freeze comes back.
4. Mark tomorrow off in the streak sheet and confirm habits show "Day off" and the streak holds.
5. Edit "Read daily" to MWF and confirm the history above is unchanged.
6. Set a reminder 5 minutes out, leave it undone, and receive one push.

## Performance Considerations

Streaks are computed on the device over every check-in of a habit: about 365 a year, linear and memoised per render. Nothing runs per keystroke or in a loop against the server. The reminders job gains one small query per run.

## Migration Notes

Both migrations only add things, except that `public.apply_changes` and `jobs.reminders_due` are redefined. Each must copy the latest definition (`20270117100000_task_attachments.sql` and `20270101100000_wrap_up_push.sql`) and add only the habit cases. No existing data changes.

## Addendum: implementation review fixes (2026-12-23)

From `reviews/impl-review.md`, all applied after the release, in migration `20270120090000_habit_review_fixes.sql` and the device rules:

- **F1 — check-in window slack.** The server accepts a check-in from its edit day −8 to +1, judged in the owner's time zone. The device still offers only today and the 7 days before, by its own clock. The day of slack covers a device whose clock is in another time zone from the owner's setting.
- **F2 — the target is dated too.** Each schedule entry carries its own `target`. A target edit starts an entry from today, the same as a schedule edit, and each day is done against the target in force on it (`targetOn` on the device, `sync.habit_target_on` on the server). `habits.target` stays the latest target, the fallback for an entry without its own. The migration copied each habit's current target into its existing entries.
- **F3 — days off.** `sync.habit_standing` now decides days off like the device's `daysOff`: a day plan's `day_off` when there is a day plan, otherwise a closed day's `'off'` outcome.
- **F4 — schedules must be normalised.** A check constraint requires `schedules` to equal `sync.habit_schedules(schedules)`, so a malformed schedule written straight through the API can't make `jobs.reminders_due` fail.
- **F6 — owner filter.** `sync.habit_standing` counts only the habit owner's check-ins.
- **F8 — push test near midnight.** `habit_push.test.sql` gives its owner a time zone that isn't near midnight.

Departures from the plan, kept as built (F5):

- Delete acts at once and shows an Undo toast, rather than asking to confirm first. This matches how the app deletes tasks.
- The Today strip sits after Due now and Follow-ups, before the wrap-up, promise, project and overload cards, rather than just above the task list.

## References

- Roadmap: `context/foundation/roadmap.md` § S-24
- Plan streak rules: `src/lib/streak.ts`, `context/archive/2026-12-21-wrap-up-and-streaks/plan.md`
- Entity pattern: `src/lib/time-entries.ts`, `supabase/migrations/20261230090000_time_entries.sql`
- Stable ids: `src/lib/day-plans.ts:139-157`
- Reminder kinds: `supabase/migrations/20270101100000_wrap_up_push.sql`, `20270109110000_weekly_summary_job.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Server — tables, sync and tests

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — 3c01163
- [x] 1.2 pgTAP passes, including rls_guard and tool_token_guard: `npm run test:db` — 3c01163
- [x] 1.3 Lint and typecheck pass: `npx expo lint`, `npm run typecheck` — 3c01163

#### Manual

- [x] 1.4 Check-in 8 days before its `edited_at` refused; one queued 10 days ago for its own day accepted — 3c01163

### Phase 2: Device — entities and habit rules

#### Automated

- [x] 2.1 Unit tests pass: `npm test` — 7437007
- [x] 2.2 Lint and typecheck pass: `npx expo lint`, `npm run typecheck` — 7437007
- [x] 2.3 Sync round-trip with a habit and a check-in: `npm test` — 7437007

### Phase 3: Screens — Today strip and Habits screen

#### Automated

- [x] 3.1 Lint, typecheck, unit tests and web build pass — 1a7ef85

#### Manual

- [x] 3.2 Today's strip fits one row with 4 habits at phone width — 1a7ef85
- [x] 3.3 Four example habits show on the right days with the right progress — 1a7ef85
- [x] 3.4 Back-fill updates the streak; 8 days back not tappable — 1a7ef85
- [x] 3.5 Schedule edit leaves past outcomes; archive hides from Today — 1a7ef85
- [x] 3.6 Offline check-in shows at once and syncs on reconnect — 1a7ef85

### Phase 4: Push — habit reminders

#### Automated

- [x] 4.1 `npm run test:db` and `npm run test:functions` pass — 8aa05df
- [x] 4.2 `npx expo lint`, `npm run typecheck`, `npm test` pass — 8aa05df

#### Manual

- [x] 4.3 iPhone: one push when undone, opens Habits; none when done before the time — 8aa05df

### Phase 5: Production

#### Automated

- [x] 5.1 CI green on the merge; deployed build shows the new version — ad72ec7

#### Manual

- [x] 5.2 Weekend: MWF and daily habits keep the right streaks — ad72ec7
- [x] 5.3 A day off keeps every habit's streak — ad72ec7
- [x] 5.4 Offline iPhone check-in appears on web after reconnect — ad72ec7
- [x] 5.5 Habit reminder arrives only when not yet done — ad72ec7
- [x] 5.6 Database size unchanged in any meaningful way — ad72ec7
