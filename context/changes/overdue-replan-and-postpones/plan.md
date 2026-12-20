# Overdue Re-plan and Postpone Count (S-06) Implementation Plan

## Overview

Overdue tasks are moved to today automatically every night, each with a one-line reason, and every such move counts as a postponement. The owner sees, for every task, how many times it was postponed, the total days slipped, and a chronic marker at 3 or more (FR-024, FR-028). These numbers feed later slices (S-21 stuck-task decisions, S-22 wrap-up, S-26 reports), so the counting rule is fixed here.

## Current State Analysis

- The Today plan (`src/lib/day-plan.ts`, `todayTasks` in `src/lib/tasks.ts:323`) already includes overdue open tasks, and `quadrantOf` (`src/lib/priority.ts:54`) makes them urgent with reason `overdue`. Nothing changes their due date, so rows keep showing "Overdue · Mon" (`src/components/task-row.tsx:94-96`, `formatDue` in `src/lib/tasks.ts:396`).
- Nothing records a postponement; owner edits to `due_date` go through `sync.apply_task_change` (latest definition in `supabase/migrations/20261217090000_ai_change_log.sql`) with per-field `field_edited_at` / `field_source` ('owner' | 'ai').
- The AI change log (`public.ai_changes`, server-written, owner may only change `status`) already supports undo of an applied field change: `undoAi` in `src/lib/sync-engine.ts:668` writes the `before` value back as an owner change. The task screen shows applied changes with Undo (`src/components/ai-suggestions.tsx:83-103`, `fieldLabel` in `src/lib/ai-changes.ts:86`).
- Scheduled jobs follow the `jobs.ai_sort_sweep()` pattern (`supabase/migrations/20261217120000_ai_sort.sql:85-121`): a `jobs` schema function run by `pg_cron`, a `job_runs` row per run, 14-day cleanup, and a `JOBS` entry (`src/lib/job-health.ts:22`).
- `owner_settings.time_zone` exists (default `Europe/Warsaw`); the device's "Today" uses the device clock (S-05 deviation).
- Synced read-only server tables are modelled as an `EntityDef` with `create: () => null` (see `aiChangeEntity`), registered in `src/lib/entities.ts`.

## Desired End State

- Shortly after local midnight (owner's settings time zone), every open, not-deleted task whose due date has passed has its due date set to today (time of day kept), logged in `ai_changes` (`model: 'rollover'`) with before/after, and recorded in a new `postponements` table with kind `auto` and a reason.
- Whenever a due date set by the owner moves to a later day, a `postponements` row with kind `owner` is recorded (moving earlier, changing only the time, or clearing the date records nothing).
- On every device: each task's postpone count, total days slipped and chronic flag (count ≥ 3) are shown as a badge on rows and plan slots; plan slots for tasks rolled over today show the reason line; the task screen lists every move.
- A task rolled over today offers **Move to…** (Tomorrow, Next Monday, Pick a date; tomorrow or later only) on its Today reason line and on the task screen. The chosen date replaces the roll-over: still one postponement, its days counted from the original due date to the chosen one. There is no Undo back to the old, past date (owner decision 2026-12-19: an overdue task should never come back).
- `rollover` is listed in `JOBS`, so a failing or stopped roll-over shows the existing job warning.

### Key Discoveries:

- `ai_changes.kind`/`status` constraints allow `applied` + `active`/`undone`; `field` is free text, so `due_date` entries need no schema change (`20261217090000_ai_change_log.sql:47-70`).
- Postponement rows must be server-written only (like `ai_changes`) so counts can't be edited from a device; the owner-move trigger therefore needs `security definer` with `search_path = ''`.
- `apply_task_change` stamps `field_source.due_date`; the trigger tells owner moves from roll-overs by `new.field_source ->> 'due_date' = 'owner'`.

## What We're NOT Doing

- No multi-day placement: an overdue task always goes to today; if it doesn't fit it sits in "Doesn't fit today" and rolls over again (week planning is S-09).
- No AI-written reasons; the reason is fixed wording built from the facts.
- No stuck-task prompt or breakdown (S-21), no wrap-up (S-22), no reports (S-26).
- No change to the device's "Today" clock; the job uses the settings time zone, so a device in another time zone can briefly disagree.
- Clearing a due date, moving it earlier, or changing only its time are not postponements.
- No catch-up of days the job did not run: a task moved after a 3-day gap counts once with 3 days.
- No Undo that restores a past due date (replaced by Move to…).

## Implementation Approach

Server first: a `postponements` table plus two writers — an `after update` trigger on `tasks` for owner moves later, and an hourly `jobs.rollover_overdue()` that moves overdue due dates, logs each in `ai_changes` and `postponements`, and writes `job_runs`. Then the device syncs postponements read-only and derives counts with pure, tested selectors. Finally the screens show the badge, reason, history and Move to…, which saves the chosen date through the existing task update.

## Critical Implementation Details

- **Move to… replaces the roll-over (one postponement)**: when the owner moves a due date later and the task's newest `auto` postponement has `to_date = old.due_date` and was created on the owner's current local day (settings time zone), the trigger updates that row (`to_date = new.due_date`, `rescheduled_at = now()`) instead of inserting a new one. A move on any later day is a new `owner` postponement. Because no past date is ever restored, the hourly job can't re-roll an "undone" task.
- **No Undo for roll-overs**: roll-over entries stay in `ai_changes` (before/after, the audit trail FR-008 needs) but are not listed in the AI-applied list with Undo; the "Postponed" section is their only place, with Move to….
- **Idempotence**: the job runs hourly; it only touches tasks with `due_date < today(owner tz)`, and a moved task's due date becomes today, so each task moves at most once per local day. Two overlapping runs must not double-move — lock per owner (`pg_try_advisory_xact_lock`) or update with `where due_date < today` and use the returned rows only.
- **Stamps**: the job sets `field_edited_at.due_date = now()` and `field_source.due_date = 'ai'`. Since the S-04 review fix (F3), an owner edit stamped after the task's capture beats an AI-set field, so an offline owner edit of the due date made before the roll-over still wins when it syncs. That is the intended outcome (owner wins); the server (`sync.apply_task_change`) and the device (`taskEntity.mayApply`) must agree, so Phase 1 tests the case on both.

## Phase 1: Postponement record and nightly roll-over (server)

### Overview

Store postponements, record owner moves later, and roll overdue tasks to today every night with a logged change.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20261220090000_postponements.sql`

**Intent**: Add the `postponements` table, the owner-move trigger and the roll-over job.

**Contract**:
- `public.postponements (id uuid pk, owner_id uuid → auth.users, task_id uuid → tasks on delete cascade, from_date date not null, to_date date not null check (to_date > from_date), kind text check in ('owner','auto'), reason text, ai_change_id uuid null → ai_changes on delete set null, rescheduled_at timestamptz null, created_at, updated_at)`; index `(owner_id, updated_at)`; RLS on with an owner-only select policy; `revoke all` from anon/authenticated, `grant select` to authenticated (no device writes); `set_updated_at` trigger.
- `public.record_owner_postponement()` trigger function, `security definer`, `search_path = ''`, `after update of due_date on public.tasks for each row`, acting only when `old.due_date is not null and new.due_date > old.due_date and new.field_source ->> 'due_date' = 'owner'`: if the task's newest `auto` postponement has `to_date = old.due_date` and was created on the owner's current local day, update it (`to_date`, `rescheduled_at`); otherwise insert kind `owner`.
- `jobs.rollover_overdue()`: for each owner, `today := (now() at time zone owner_settings.time_zone)::date`; for each task with `completed_at is null and deleted_at is null and due_date < today`: set `due_date = today` (keep `due_time`), stamp `field_edited_at`/`field_source` (`'ai'`) for `due_date`, insert an `ai_changes` row (`field 'due_date'`, before/after as JSON dates, `kind 'applied'`, `model 'rollover'`, `confidence null`), insert a `postponements` row (kind `auto`, reason, `ai_change_id`). Reason: `Moved from <Dy D Mon> — not done` (the device adds the ordinal). Writes one `job_runs` row per owner (`job_name 'rollover'`, ok with a count in `detail`, or failed with the error) and deletes its runs older than 14 days.
- `cron.schedule('rollover', '5 * * * *', 'select jobs.rollover_overdue()')`.

#### 2. Database tests

**File**: `supabase/tests/postponements.test.sql`

**Intent**: Prove the rules with pgTAP.

**Contract**: RLS on and owner-only select (another owner sees nothing; authenticated can't insert/update/delete); owner move Mon→Wed records 1 row (2 days); moving earlier, clearing, or a time-only change records nothing; an `ai` due-date change records nothing via the trigger; roll-over moves an overdue open task to today, keeps its time, logs `ai_changes` + `postponements` linked, writes a `job_runs` ok row; completed, deleted and not-yet-due tasks untouched; a second run the same day changes nothing; a gap (due 3 days ago) gives 1 row of 3 days; Move to… on the day of a roll-over updates that row (still 1 row, days to the chosen date) and a move on a later day adds an `owner` row; an offline owner due-date edit stamped before the roll-over but after capture wins over it; `rls_guard` still passes.

#### 3. Job health and rules

**Files**: `src/lib/job-health.ts`, `src/lib/__tests__/job-health.test.ts` (if it enumerates jobs), `AGENTS.md`

**Intent**: List the job so a stopped roll-over warns; record the named exception to the date rule.

**Contract**: `JOBS` gains `{ name: 'rollover', label: 'Overdue roll-over', intervalMs: 1h, graceMs: 2h }`. AGENTS.md hard rule becomes: AI never overwrites a date, list or priority the owner set by hand — except the nightly overdue roll-over (FR-024), which is logged in `ai_changes` with before/after, and the owner can pick another date in one step.

### Success Criteria:

#### Automated Verification:

- Database tests pass: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- On the local stack, a task due yesterday is moved to today after `select jobs.rollover_overdue()`, and the Account screen's job list shows "Overdue roll-over" as OK

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Postponements on the device

### Overview

Sync postponements read-only and derive per-task stats and today's reason.

### Changes Required:

#### 1. Entity

**File**: `src/lib/postponements.ts` (new), `src/lib/entities.ts`, `src/lib/sync-engine.ts`, `src/hooks/use-tasks.ts`

**Intent**: Model the table like `aiChangeEntity` (server-only rows) and expose it from `useTasks`.

**Contract**: `Postponement { id, taskId, fromDate, toDate, kind: 'owner'|'auto', reason, aiChangeId, createdAt }`; `postponementEntity` with `create: () => null`, `fieldToKey: {}`; kept while its task is kept (all rows; volume is tiny). Registered in `ENTITIES`; existing tests that list entity names updated.

#### 2. Selectors

**File**: `src/lib/postponements.ts`

**Intent**: Pure functions the screens use.

**Contract**:
- `postponeStats(taskId, postponements) → { count, days, chronic }` — one per row; `days` = sum of `toDate − fromDate` in days; `chronic = count >= CHRONIC_AT` (`CHRONIC_AT = 3`).
- `rolloverReason(taskId, today, postponements) → string | null` — the latest `auto` row with `toDate === today`, e.g. "Moved from Mon 15 Dec — not done · 3rd postponement, 5 days late".
- `canMoveRollover(taskId, today, postponements) → boolean` — a roll-over created today whose `toDate` is still the task's due date (Move to… is offered).
- `historyOf(taskId, …)` → rows newest first, each with by-whom ("rolled over", "rolled over, then you chose …", "by you"), from → to, days.
- `taskEntity.mayApply` test: the offline-edit-before-roll-over case resolves the same way as the server.

#### 3. Tests

**File**: `src/lib/__tests__/postponements.test.ts`

**Intent**: Cover the counting rules on the device.

**Contract**: three daily roll-overs → 3 / 3 days; owner Mon→Wed → 1 / 2 days; a rescheduled roll-over (Mon → today → Fri) counts 1 with days Mon→Fri; chronic at exactly 3 and not at 2; reason only on the day of the roll-over; Move to… offered only on that day; ordinals (1st, 2nd, 3rd, 4th, 11th–13th).

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- After a local roll-over, the web app syncs the new postponements without errors (no sync banner)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Reason, badge, history and Move to… on screen

### Overview

Show what moved and why, everywhere the owner decides, and let the owner pick the date for a rolled-over task.

### Changes Required:

#### 1. Badge on rows and plan slots

**Files**: `src/components/task-row.tsx`, `src/components/plan-slot.tsx`

**Intent**: Show "↻3 · 5d" once a task has been postponed; chronic (3+) in the accent colour with an accessible label ("Postponed 3 times, 5 days — chronic").

**Contract**: a small shared `PostponeBadge` (in `src/components/postpone-badge.tsx`) taking the stats; nothing rendered at count 0.

#### 2. Reason on Today

**File**: `src/components/plan-slot.tsx`, `src/app/(tabs)/index.tsx`

**Intent**: Under a rolled-over task's slot (and its "Doesn't fit today" row), show `rolloverReason` with a **Move to…** link.

**Contract**: one secondary-text line; Move to… opens Tomorrow / Next Monday / Pick a date (tomorrow or later), and saves the date as an owner change through the existing task update.

#### 3. History and Move to… on the task screen

**Files**: `src/app/task/[id].tsx`, `src/components/postpone-history.tsx` (new), `src/components/move-to.tsx` (new, shared with Today), `src/lib/ai-changes.ts`

**Intent**: A "Postponed" section listing each move (date, from → to, who, days), with Move to… on today's roll-over.

**Contract**: `fieldLabel('due_date')` returns "Due date"; roll-over changes (`model === 'rollover'`) are filtered out of the AI-applied list, so they have no Undo.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- In `npm run web`, a task rolled over locally shows its reason on Today and "↻1 · 1d" on its row
- A task postponed 3 times shows the chronic marker; at 2 it doesn't
- Move to… Friday on a task rolled over today: due date Friday, still ↻1, days counted to Friday
- Moving a due date later by hand adds a "by you" entry; moving it earlier adds nothing

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Production and iPhone checks

### Overview

Ship to production with the owner's approval and check the real nightly run on the iPhone.

### Changes Required:

#### 1. Deploy

**Intent**: Apply the migration and push the web app.

**Contract**: `npx supabase db push --remote --dry-run` shown to the owner first; then `db push`, and `git push origin main` (CI deploys the web app) — each only after the owner's yes. The first hourly run after midnight rolls over every task already overdue, each counting once with its full gap.

### Success Criteria:

#### Automated Verification:

- CI passes on `main`

#### Manual Verification:

- After the first night, overdue tasks are on Today with their reason, and the Account screen shows "Overdue roll-over" OK
- On the iPhone, Move to… on a rolled-over task sets the chosen date and keeps the count at one

---

## Testing Strategy

### Unit Tests:

- Counting, days, chronic threshold, rescheduled roll-over counted once, reason wording and ordinals (`postponements.test.ts`).
- `JOBS` includes `rollover`.

### Integration Tests:

- pgTAP: RLS, trigger rules (later / earlier / cleared / time-only / AI source), roll-over (moves, keeps time, logs both tables, job_runs, idempotent same day, gap counts once).

### Manual Testing Steps:

1. Locally create a task due yesterday; run `select jobs.rollover_overdue()`; open Today — it's in the plan with "Moved from … — not done · 1st postponement, 1 day late".
2. Edit another task's due date two days later; its row shows "↻1 · 2d".
3. Use Move to… → Next Monday on the rolled-over task; its date becomes Monday, the badge stays ↻1 with days to Monday, and it leaves Today.

## Performance Considerations

One row per postponement — at most one per open overdue task per day; a few thousand rows a year, far inside the Free plan. The hourly job only scans overdue open tasks (existing indexes on owner; add a partial index on `(owner_id, due_date) where completed_at is null and deleted_at is null` if the plan shows a seq scan).

## Migration Notes

New table and job only; no existing data changes until the job runs. Tasks already overdue at deploy are rolled over on the first run, each counting once with its full gap. Production apply is Phase 4 and waits for the owner's yes (`npx supabase db push --remote --dry-run` first).

## References

- Roadmap: `context/foundation/roadmap.md` (S-06)
- Day plan: `context/changes/ai-day-plan/plan.md`, `src/lib/day-plan.ts`
- Job pattern: `supabase/migrations/20261217120000_ai_sort.sql:85-121`
- AI change log: `supabase/migrations/20261217090000_ai_change_log.sql`, `src/lib/sync-engine.ts:668`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Postponement record and nightly roll-over (server)

#### Automated

- [x] 1.1 Database tests pass — 8857789
- [x] 1.2 Unit tests pass — 8857789
- [x] 1.3 Type checking passes — 8857789
- [x] 1.4 Linting passes — 8857789

#### Manual

- [x] 1.5 Local roll-over moves a task due yesterday and the job shows OK — 8857789

### Phase 2: Postponements on the device

#### Automated

- [x] 2.1 Unit tests pass — 4cdc461
- [x] 2.2 Type checking passes — 4cdc461
- [x] 2.3 Linting passes — 4cdc461

#### Manual

- [x] 2.4 Web app syncs postponements without errors — 4cdc461

### Phase 3: Reason, badge, history and Move to… on screen

#### Automated

- [x] 3.1 Unit tests pass — 1176f6e
- [x] 3.2 Type checking passes — 1176f6e
- [x] 3.3 Linting passes — 1176f6e
- [x] 3.4 Web build succeeds — 1176f6e

#### Manual

- [x] 3.5 Rolled-over task shows its reason and badge — 1176f6e
- [x] 3.6 Chronic marker at 3, not at 2 — 1176f6e
- [x] 3.7 Move to… sets the chosen date and keeps one postponement — 1176f6e
- [x] 3.8 Own later move counts; earlier move doesn't — 1176f6e

### Phase 4: Production and iPhone checks

#### Automated

- [x] 4.1 CI passes on main — e02d906

#### Manual

- [x] 4.2 First night: overdue tasks rolled over with reason; job OK — e02d906
- [x] 4.3 Move to… on the iPhone sets the date and keeps the count at one — e02d906
