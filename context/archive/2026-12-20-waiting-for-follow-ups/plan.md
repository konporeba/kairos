# Waiting-for Follow-ups (S-11) Implementation Plan

## Overview

Roadmap S-11 (FR-027): the owner can mark a task as **waiting for** a person, with a **follow-up date**. On that date they are nudged by push and on Today. In one tap they then pick the next follow-up (2 / 3 / 7 days or a date), mark it received ("Got it"), or take it back ("Back to me"). Waiting tasks are someone else's work, so they stay out of planning, roll-over, overload and postponements. This also gives S-12 (meeting action items) a place for items owed by others.

## Current State Analysis

- **Task fields:** tasks have no person, waiting state or follow-up fields. The most recent owner-only fields show the pattern for a new synced task field:
  - S-08: `board_status` (`20261223090000_board_status.sql`);
  - S-10: `reminders`, `repeat_rule`, `repeat_from`, `repeat_of` (`20261225100000_reminders.sql`, `20261226090000_repeating_tasks.sql`).
  - The pattern is a column, a column-level grant (table-wide update was revoked in `20261219120000_ai_sort_review_fixes.sql:295-300`), and five spots in `sync.apply_task_change`. Its latest body is `20261227090000_review_fixes.sql:48-261`.
- **Device side:** the device is generic over `EntityDef`. A new field touches `src/lib/tasks.ts` only:
  - `Task`, `TaskFields`, `TaskRow`, `taskFromRow`;
  - `taskEntity`'s `FIELD_TO_KEY`, `columns`, `create`, `mayApply`, `normalise`.
  - Changing `columns` triggers one full refetch (`local-store-core.ts:31-33`).
- **Settings:** owner settings sync through `sync.apply_setting_change` (latest `20261225100000_reminders.sql:250-305`) and `src/lib/settings.ts` (`settingEntity`, `settingsOf`).
- **Reminders (S-10):**
  - `jobs.reminders_due` (latest `20261227090000_review_fixes.sql:263-357`) claims due moments into `public.reminder_sends`, which has `unique (task_id, fire_at)` (`20261225110000_reminder_job.sql:16-30`).
  - It then calls `send-reminders` with `{sweep:true}`, which builds the notification in `send.ts` (`reminderNotification` :95-108).
- **Planning:** everything that plans counts every open task:
  - `todayTasks` (`src/lib/tasks.ts:413-433`), used by the day plan and the week plan;
  - `buildDayPlan` (`src/lib/day-plan.ts:116-127`);
  - `src/lib/week-plan.ts:199-204, 291-311`;
  - `src/lib/overload.ts:67-80, 122-126, 188, 243-244`;
  - SQL `jobs.rollover_owner` (only definition `20261220090000_postponements.sql:129-168`, filter :143-145);
  - `public.record_owner_postponement` (latest `20261222090000_rollover_review_fixes.sql:46-84`, guard :56-59).
- **AI writers:** no AI path writes anything but the six sorting fields (`public.apply_ai_sort` hard-limits them). The SQL roll-over writes `due_date` with source `ai`.

## Desired End State

- **Marking a task as waiting:** in the task editor (or by quick add "waiting for Anna") the owner sets a person. The follow-up date defaults to 3 days ahead, or the due date if that is sooner.
- **The badge:** the task shows "⏳ Anna · follow up 23 Dec" and "Followed up 2×, last 18 Dec".
- **Out of planning:**
  - a waiting task never appears in the day plan, the week plan or overload hours;
  - it never rolls over and never counts as a postponement;
  - it still appears in List, Board, Matrix and Calendar views with the ⏳ badge.
- **On the follow-up day:**
  - a push "Follow up with Anna" arrives at the owner's follow-up time (Settings, default 09:00);
  - Today shows a **Follow up** section with the task and three actions: **Again in 2 / 3 / 7 days** (or a date), **Got it** (completes the task) and **Back to me** (clears waiting; the task re-enters planning).
- **Missed follow-up:** it stays in the section with "N days late" until the owner acts.
- **Waiting list:** a **Waiting** row in the List tab opens open waiting tasks grouped by person, late follow-ups first.
- **Verify:** database tests, function tests and device unit tests pass; on the iPhone a follow-up push arrives and each action works.

### Key Discoveries:

- `sync.apply_task_change` forces `reminders`/`repeat_of` empty without a due date (`20261227090000_review_fixes.sql:159-160`). Use the same place to force follow-up fields null when not waiting.
- The "missing row, AI half" allow-list (`20261227090000_review_fixes.sql:125-130`) must not gain the new fields.
- Owner-only guards exist on both sides: a server raise for `v_source = 'ai'` (`:85-104`) and `taskEntity.mayApply` (`src/lib/tasks.ts:282-288`).
- `reminder_sends` is unique on `(task_id, fire_at)`, so a follow-up at the same minute as a reminder would collide. The key must include a kind.
- `nextCopy` (`src/lib/sync-engine.ts:333-392`) and `sync.copy_missing_subtasks` copy a fixed field set. Waiting fields are not copied today.
- The roll-over writes `due_date` with source `ai`, and the postponement trigger only counts owner moves. Both need a waiting filter so a waiting task's dates never count.

## What We're NOT Doing

- No people table, contacts or contact details: the person is free text.
- No messages to the person: the app never sends anything (PRD Non-Goals). "Follow up" is the owner's own action.
- No per-task follow-up time: one owner-wide time.
- No follow-up history table: only the count and the last date.
- No AI that sets or changes waiting fields, and no AI follow-up suggestions. S-12 will set them from meeting notes as owner-equivalent capture, decided in that slice.
- No repeated pushes for a late follow-up: one push on the follow-up day, then the Today section.
- No "someone is waiting on me" urgency changes (Business Logic's urgent rule is unchanged).
- No changes to the Calendar view beyond the ⏳ badge where task rows already render.

## Implementation Approach

1. Build the data first, so every later phase reads one shape.
2. Put the planning exclusions in shared helpers (`isWaiting`) so the device and SQL use one rule.
3. Keep the push inside the S-10 job and sender: a second claim query and a `kind` on `reminder_sends`.
4. Quick add and repeat copies come last; they reuse the field rules.

## Critical Implementation Details

- **Server default for the follow-up date:** when a change sets `waiting_for` and leaves `follow_up_on` null, the server fills `sync.owner_today(owner) + 3`, or the due date if sooner. If the due date is already past, use today. This means every path (S-12, the AI tools of S-18, an old device) gets a follow-up, so none can slip. The device applies the same rule locally, so the UI shows the date offline.
- **Clearing waiting:** clearing `waiting_for` nulls `follow_up_on` and keeps `follow_up_count` and `followed_up_on` (history).
- **A stale push:** the sender skips a claim whose task is no longer waiting, is done or deleted, or whose follow-up date no longer gives that `fire_at`. It marks such a claim sent with detail "No longer due", like the existing skip of done tasks.

## Phase 1: Data and sync

### Overview

New owner-only task fields and a follow-up time setting, merged and validated on the server and the device. Roll-over and postponements skip waiting tasks.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261228090000_waiting_for.sql`

**Intent**: Add the waiting fields and the setting, teach the merge functions about them, and keep waiting tasks out of roll-over and postponements.

**Contract**:
- **`public.tasks` columns:**
  - `waiting_for text null`: trimmed, 1–80 chars; empty → null;
  - `follow_up_on date null`: null when `waiting_for` is null;
  - `follow_up_count integer not null default 0`, check ≥ 0;
  - `followed_up_on date null`.
  - Add `comment on column` for each, `grant update (…) to authenticated`, and a partial index on `(follow_up_on)` where open, live and waiting.
- **`public.owner_settings.follow_up_time`:** `time not null default '09:00'`.
- **`sync.owner_follow_up_time(owner)`:** like `sync.owner_time_zone`, falling back to 09:00.
- **`sync.apply_task_change` redefined** from the latest body:
  - the four fields go in the allowed list;
  - an AI change to any of them raises (owner only);
  - insert/update clauses validate shapes and drop odd values without refusing (like `sync.reminders`);
  - the default-follow-up and clear-on-not-waiting rules from Critical Implementation Details;
  - the missing-row AI allow-list is unchanged.
- **`sync.apply_setting_change` redefined** with `follow_up_time` (HH:MM).
- **`jobs.rollover_owner`:** adds `and t.waiting_for is null`.
- **`public.record_owner_postponement`:** returns early when `new.waiting_for is not null`.

#### 2. Database tests

**File**: `supabase/tests/waiting_for.test.sql`

**Intent**: Pin the rules.

**Contract**:
- column grants;
- AI change refused for each field;
- the default follow-up (3 days, capped by the due date, today when the due date is past);
- clearing waiting nulls the follow-up and keeps the count;
- odd values dropped;
- roll-over skips a waiting overdue task;
- the owner moving a waiting task's due date adds no postponement;
- the setting validates.

#### 3. Device model

**File**: `src/lib/tasks.ts`, `src/lib/settings.ts`, new `src/lib/waiting.ts`

**Intent**: Carry the fields on the device with the same rules, and give later phases one place for waiting logic.

**Contract**:
- **`Task`:** `waitingFor: string | null`, `followUpOn: string | null` (YYYY-MM-DD), `followUpCount: number`, `followedUpOn: string | null`.
- **`taskEntity`:** `TaskFields`, `TaskRow`, `taskFromRow`, `FIELD_TO_KEY`, `columns`, `create`, `mayApply` (AI refused) and `normalise` updated.
- **`Settings.followUpTime`:** wired the same way; default `'09:00'`.
- **`src/lib/waiting.ts`:**
  - `isWaiting(task)`;
  - `defaultFollowUp(today, dueDate)`;
  - `followUpsDue(tasks, today)`, which returns tasks with days late, late first;
  - `waitingGroups(tasks)`, by person (case-insensitive name match, the first spelling shown), late first;
  - `knownPeople(tasks)` for suggestions;
  - `followUpFields(action, today)` for the three actions.
- **Test factories:** every factory that builds a full `Task` gains the new fields (grep `repeatFrom: 'due'`).

### Success Criteria:

#### Automated Verification:

- Migrations apply from scratch: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Unit tests pass (incl. new `src/lib/__tests__/waiting.test.ts`): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- After the app loads on web, existing tasks still show and sync (one full refetch, no errors)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Waiting in the app

### Overview

The owner can mark and see waiting tasks, act on due follow-ups from Today, browse the Waiting list, and set the follow-up time. Waiting tasks leave the planners.

### Changes Required:

#### 1. Planning exclusions

**File**: `src/lib/tasks.ts` (`todayTasks`), `src/lib/day-plan.ts`, `src/lib/week-plan.ts`, `src/lib/overload.ts`

**Intent**: A waiting task never takes a plan slot, week-plan block or overload hours.

**Contract**:
- `todayTasks` excludes `isWaiting` tasks; Today shows them only in the Follow up section.
- The week-plan candidate and carry filters and the overload loops skip them.
- Tests: one waiting case per planner (excluded, and back in after "Back to me").

#### 2. Waiting field in the task editor

**File**: new `src/components/waiting-field.tsx`; `src/app/task/[id].tsx`

**Intent**: Set or clear the person and the follow-up date, and see the history.

**Contract**:
- Rendered after the repeat field.
- **Unset state:** a "Waiting for someone" toggle.
- **Set state:**
  - a name input with suggestions from `knownPeople`;
  - follow-up chips "In 2 / 3 / 7 days" and a date input, prefilled with `defaultFollowUp`;
  - the line "Followed up N×, last <date>".
- `collect()` adds `waiting_for`/`follow_up_on` diffs.

#### 3. Badge

**File**: `src/components/task-row.tsx`

**Intent**: A waiting task is recognisable everywhere it is listed.

**Contract**: a "⏳ Anna" badge in the badge row. When late it reads "⏳ Anna · late"; the badge has an accessibility label.

#### 4. Today "Follow up" section

**File**: new `src/components/follow-ups.tsx`; `src/app/(tabs)/index.tsx`; `src/lib/sync-engine.ts`

**Intent**: Due and late follow-ups with one-tap actions.

**Contract**:
- Rendered next to `<DueNow/>`, hidden when empty.
- **Each row shows** the task title, the person, and "due today" / "N days late".
- **Actions:**
  - **Again in 2 / 3 / 7 days / Pick date:** count +1, `followed_up_on` today, the new `follow_up_on`;
  - **Got it:** the existing complete path;
  - **Back to me:** `waiting_for` null.
- A sync-engine helper `followUp(taskId, action)` writes one owner change.
- **Undo:** the existing undo toast pattern.

#### 5. Waiting list

**File**: `src/app/(tabs)/list.tsx`; `src/app/lists/[id].tsx`

**Intent**: One place for everything owed to the owner.

**Contract**:
- A `NavRow` "Waiting" (count of open waiting tasks) after Inbox, routed to `/lists/waiting`.
- The list screen's `'waiting'` branch renders `waitingGroups` with section headers per person; no SortList.

#### 6. Follow-up time setting

**File**: `src/app/account.tsx` (next to reminder devices), `src/hooks/use-tasks.ts`

**Intent**: The owner picks when follow-up pushes arrive.

**Contract**: a time input labelled "Follow-up nudges at", saved through the setting change path like work hours.

### Success Criteria:

#### Automated Verification:

- Unit tests pass (planner exclusions, waiting helpers, follow-up actions): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Marking a task waiting for "Anna" shows the badge and a default follow-up 3 days out (or the due date if sooner)
- A waiting task due today is not in the day plan and does not count toward overload
- A follow-up due today appears in Today's Follow up section; each of Again in 3 days, Got it and Back to me does what it says, and Undo reverts it
- A follow-up dated 3 days ago shows "3 days late"
- The Waiting list groups tasks by person, late first
- The follow-up time saves in Settings

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

### Deviations (recorded at implementation review, 2026-12-20)

- **Waiting list:** its own route `src/app/waiting.tsx` at `/waiting`, not a `'waiting'` branch in `src/app/lists/[id].tsx`.
- **Follow-up actions:** no `followUp(taskId, action)` engine helper. `follow-ups.tsx` writes `followUpFields(...)` through `update`, which is still one owner change.
- **Pick date:** no button on Today. Tapping the row opens the task editor, where the date is set.
- **Editor:** a name input with suggestions and a "Not waiting" chip, instead of a "Waiting for someone" toggle in the unset state.
- **Settings:** the time input is its own component, `src/components/follow-up-time.tsx`. `src/hooks/use-tasks.ts` needed no change, because `setHours` is generic.

---

## Phase 3: Follow-up push

### Overview

The S-10 reminder job also claims due follow-ups, and `send-reminders` sends "Follow up with Anna".

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261228100000_follow_up_push.sql`

**Intent**: A follow-up becomes a second kind of moment, claimed once per date.

**Contract**:
- **`public.reminder_sends`:**
  - `kind text not null default 'reminder'` check in (`reminder`, `follow_up`);
  - the unique key becomes `(task_id, kind, fire_at)`.
- **`public.take_reminder_claims()`:** also returns `kind`.
- **`jobs.reminders_due` redefined:**
  - a second claim from open, live, waiting tasks: `fire_at = (follow_up_on + sync.owner_follow_up_time(owner)) at time zone sync.owner_time_zone(owner)`, within the last 15 minutes;
  - `on conflict (task_id, kind, fire_at) do nothing`;
  - heartbeat, retry and give-up are unchanged.
- **Tests** in `supabase/tests/follow_up_push.test.sql`:
  - a claim at the owner's time;
  - none for a task that is not waiting, done or deleted;
  - a follow-up and a reminder at the same minute both claimed;
  - claims are not repeated.

#### 2. Sender

**File**: `supabase/functions/send-reminders/send.ts`, `index.ts`, `send_test.ts`

**Intent**: Build and send the follow-up notification, and skip stale claims.

**Contract**:
- `Claim.kind`; the task read includes `waiting_for, follow_up_on`.
- **`followUpNotification(task, appUrl)`:** title "Follow up with <name>", body the task title, `navigate` to the task, tag `follow-<id>`, push topic `f<taskid>`.
- **Stale claim:** sent with "No longer due" when the task is not waiting or the date moved.
- **Tests:** the notification shape, the stale skip, and a mixed reminder + follow-up sweep.

### Success Criteria:

#### Automated Verification:

- Database tests pass: `npm run test:db`
- Function tests pass: `npm run test:functions`
- Unit tests, typecheck and lint pass: `npm test`, `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- On the local stack, a waiting task with today's follow-up and a follow-up time a minute ahead is claimed and sent by the cron job (job_runs ok)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Quick add and repeats

### Overview

Capture waiting tasks in one line; repeating waiting tasks stay waiting.

### Changes Required:

#### 1. Capture parser

**File**: `src/lib/capture-parser.ts`, `src/lib/__tests__/capture-parser.test.ts`, `src/lib/sync-engine.ts` (capture wiring ~:682)

**Intent**: Understand who the task is waiting on and when to follow up, and remove those words from the title.

**Contract**:
- **New phrases:**
  - `waiting for <Name>`, `waiting on <Name>` and `<Name> owes me`, where `<Name>` is one or two capitalised words;
  - `follow up in N days`, `follow up <date>`, which only counts with a person.
- **Output:** `ParsedCapture.waitingFor`, `ParsedCapture.followUpOn`; TokenKind `'waiting'` with a chip and dismiss.
- **The capture sets** `waiting_for`/`follow_up_on` as owner fields.
- **Tests:**
  - "Report waiting for Anna" → person Anna;
  - "Anna owes me the budget follow up in 2 days";
  - "book waiting room" stays a title;
  - "waiting for approval" (lowercase) stays a title;
  - dismissing the chip.

#### 2. Repeat copies

**File**: `src/lib/sync-engine.ts` (`nextCopy`); `supabase/migrations/20261228110000_waiting_repeat_copy.sql` (`sync.copy_missing_subtasks`)

**Intent**: The next copy of a repeating waiting task waits for the same person.

**Contract**: the copy carries `waiting_for`; `follow_up_on` is the default rule from the copy's due date; the count and last date reset.

### Success Criteria:

#### Automated Verification:

- Unit tests pass (parser, repeat copy): `npm test`
- Database tests pass: `npm run test:db`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- Quick add "Budget from Anna waiting for Anna follow up in 2 days" shows chips and saves a waiting task with the right follow-up
- Completing a monthly waiting task creates a next copy still waiting for the same person

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Production and iPhone checks

### Overview

Roll out and confirm on the owner's iPhone.

### Changes Required:

#### 1. Rollout

**File**: none (operations); `change.md` notes

**Intent**: Production schema, function and web app in step.

**Contract**:
1. `npx supabase db push --remote` (dry run first);
2. `npx supabase functions deploy send-reminders`;
3. merge to `main` (CI deploys the web app);
4. confirm the `reminders` job heartbeat stays ok.

### Success Criteria:

#### Automated Verification:

- CI passes on `main`: `gh run watch`
- Production migrations listed as applied: `npx supabase migration list --remote`

#### Manual Verification:

- A follow-up push arrives on the iPhone Home Screen app at the set time
- Follow up actions work from Today on the iPhone
- Existing reminders still arrive

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `waiting.ts`:
  - default follow-up (capped by the due date, today when the due date is past);
  - due and late lists, ordering, days late;
  - grouping by person ignoring case;
  - the three actions' fields.
- Planners: a waiting task is excluded from the day plan, week plan and overload, and included again after Back to me.
- Parser phrases and false positives; repeat copy fields.

### Integration Tests:

- pgTAP:
  - merge rules, AI refusal and defaults;
  - roll-over and postponement skips;
  - follow-up claims with kind.
- Deno: the follow-up notification, stale skip and mixed sweep.

### Manual Testing Steps:

1. Mark a task waiting for "Anna" with the follow-up today; check Today's Follow up section and the badge.
2. Tap "Again in 3 days"; check that the count reads "Followed up 1×" and the follow-up moves.
3. Set a follow-up a few minutes ahead with the follow-up time; wait for the push on the iPhone.
4. Tap Back to me; the task returns to the day plan.
5. Leave a follow-up dated in the past; it shows late and does not move overnight.

## Performance Considerations

- **Database:** the follow-up claim uses a partial index on open waiting tasks, so the per-minute job stays cheap.
- **Sync:** the new columns trigger one full refetch, which is acceptable at current task counts (Free plan egress).

## Migration Notes

The migrations only add columns with defaults: existing tasks are not waiting. Changing the `reminder_sends` unique key keeps existing rows (they get kind `reminder`).

## References

- Roadmap: `context/foundation/roadmap.md` S-11 (and S-12, which will fill the fields)
- Owner-only field pattern: `supabase/migrations/20261223090000_board_status.sql`, `20261225100000_reminders.sql`
- Latest task merge: `supabase/migrations/20261227090000_review_fixes.sql:48-261`
- Reminder job and sender: `supabase/migrations/20261227090000_review_fixes.sql:263-357`, `supabase/functions/send-reminders/send.ts`
- Prior plan style: `context/archive/2026-12-20-recurring-and-reminders/plan.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Data and sync

#### Automated

- [x] 1.1 Migrations apply from scratch: `npm run db:reset` — 8e534a0
- [x] 1.2 Database tests pass: `npm run test:db` — 8e534a0
- [x] 1.3 Unit tests pass (incl. new `src/lib/__tests__/waiting.test.ts`): `npm test` — 8e534a0
- [x] 1.4 Type checking passes: `npm run typecheck` — 8e534a0
- [x] 1.5 Linting passes: `npx expo lint` — 8e534a0

#### Manual

- [x] 1.6 After the app loads on web, existing tasks still show and sync (one full refetch, no errors) — 8e534a0

### Phase 2: Waiting in the app

#### Automated

- [x] 2.1 Unit tests pass (planner exclusions, waiting helpers, follow-up actions): `npm test` — 1926a89
- [x] 2.2 Type checking passes: `npm run typecheck` — 1926a89
- [x] 2.3 Linting passes: `npx expo lint` — 1926a89
- [x] 2.4 Web build succeeds: `npm run build:web` — 1926a89

#### Manual

- [x] 2.5 Marking a task waiting for "Anna" shows the badge and a default follow-up 3 days out (or the due date if sooner) — 1926a89
- [x] 2.6 A waiting task due today is not in the day plan and does not count toward overload — 1926a89
- [x] 2.7 A follow-up due today appears in Today's Follow up section; each of Again in 3 days, Got it and Back to me does what it says, and Undo reverts it — 1926a89
- [x] 2.8 A follow-up dated 3 days ago shows "3 days late" — 1926a89
- [x] 2.9 The Waiting list groups tasks by person, late first — 1926a89
- [x] 2.10 The follow-up time saves in Settings — 1926a89

### Phase 3: Follow-up push

#### Automated

- [x] 3.1 Database tests pass: `npm run test:db` — d3eb5d1
- [x] 3.2 Function tests pass: `npm run test:functions` — d3eb5d1
- [x] 3.3 Unit tests, typecheck and lint pass: `npm test`, `npm run typecheck`, `npx expo lint` — d3eb5d1

#### Manual

- [x] 3.4 On the local stack, a waiting task with today's follow-up and a follow-up time a minute ahead is claimed and sent by the cron job (job_runs ok) — d3eb5d1

### Phase 4: Quick add and repeats

#### Automated

- [x] 4.1 Unit tests pass (parser, repeat copy): `npm test` — 7b9f548
- [x] 4.2 Database tests pass: `npm run test:db` — 7b9f548
- [x] 4.3 Typecheck and lint pass: `npm run typecheck`, `npx expo lint` — 7b9f548

#### Manual

- [x] 4.4 Quick add "Budget from Anna waiting for Anna follow up in 2 days" shows chips and saves a waiting task with the right follow-up — 7b9f548
- [x] 4.5 Completing a monthly waiting task creates a next copy still waiting for the same person — 7b9f548

### Phase 5: Production and iPhone checks

#### Automated

- [x] 5.1 CI passes on `main`: `gh run watch` — 7b9f548
- [x] 5.2 Production migrations listed as applied: `npx supabase migration list --remote` — 33d8f7c

#### Manual

- [x] 5.3 A follow-up push arrives on the iPhone Home Screen app at the set time — 33d8f7c
- [x] 5.4 Follow up actions work from Today on the iPhone — 33d8f7c
- [x] 5.5 Existing reminders still arrive — 33d8f7c
