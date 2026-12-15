# Organise Tasks (S-02) Implementation Plan

## Overview

S-02 (FR-011) lets the owner organise tasks in folders, lists and tags, with subtasks, checklists, and start/due dates that are all-day or timed with a duration, under one priority model: the Eisenhower quadrant derived from importance + urgency, where the owner's own marking always wins. It replaces S-01's None/Low/Medium/High priority, and first generalises the offline sync engine so every new kind of data syncs the same way and only changed rows are downloaded (Supabase Free egress).

Five phases, each pushed to production on its own and usable by itself.

## Current State Analysis

From `research.md` (same folder):

- One synced entity, `tasks`, merged per field with "later edit wins" through `apply_task_changes` (`supabase/migrations/20261215090000_tasks_due_time_follows_date.sql:6-115`); the device mirrors the merge in `applyChanges` (`src/lib/tasks.ts:94-133`). Nothing in the engine is generic: `TaskChange`, store keys, `SyncApi`, overlay and RPC are task-specific.
- Each sync ends with a full paged refetch (`src/lib/task-sync-api.ts:50-73`); no `updated_at` trigger or index on `tasks`.
- `field_edited_at` holds per-field edit times; nothing records who set a field.
- `priority smallint 0..3` (`20261214200000_tasks.sql:13`) is used by the parser (`capture-parser.ts:7, 95-100`), sort order (`tasks.ts:167-204`), row (`task-row.tsx:10, 69-76`) and detail editor (`src/app/task/[id].tsx:17-22`).
- The device store (`task-store-core.ts`) has no schema version.
- UI: tabs Today and List, a detail screen `task/[id]` (title, date/time, priority), capture bar with parse chips. No pickers, sheets or icon library.

## Desired End State

- A task shows its quadrant (Q1–Q4). The owner marks Important (yes/no) and Urgent (auto/yes/no); unmarked urgency follows the due date (overdue or due within 2 working days). Today and List order by quadrant.
- Tasks have optional start date/time, due date/time and a duration. Today also shows tasks whose start date has arrived.
- Folders hold lists; a task is in at most one list or the Inbox. The List tab browses Inbox, folders, lists and tags.
- Flat coloured tags, held as a set on each task.
- Quick capture understands `#tag` and `~list` as well as dates, times and `!` marks.
- One level of subtasks (full tasks) and checklist items on a task.
- Every field records its source (`owner` now; `ai` from S-04), and the server refuses to let an `ai` change overwrite an `owner` value.
- Sync downloads only rows changed since the last sync, with a full check at most daily.

Verified by unit tests, pgTAP, the web build, and manual checks on web and the iPhone Home Screen app after each phase.

### Key Discoveries:

- Rules that span fields must be normalised in the RPC **and** in the device overlay, never enforced by a rejecting CHECK (S-01 review F1: a rejected change blocks the outbox) — `context/archive/2026-12-14-instant-quick-capture/reviews/impl-review.md`.
- No hard deletes anywhere (no delete policies); removals are timestamp fields.
- The fetch must stay paged (server `max_rows` 1000) — `task-sync-api.ts:10-11`.
- `editTime` is monotonic above existing stamps (`task-sync.ts:150-160`) — keep it for every entity.
- pgTAP pattern and the `rls_guard` test (`supabase/tests/`) apply to every new table.
- react-native-web 0.21 ignores `accessibilityState`: use `role=` with `aria-*`.

## What We're NOT Doing

- No AI assignment of list, tags, keywords or quadrant (S-04); keywords are not built.
- No Calendar, Kanban or Eisenhower matrix views (S-08); quadrant is shown on rows and in the detail screen only.
- No recurrence or reminders (S-10), no waiting-for (S-11; it will add "someone is waiting on the owner" to urgency).
- No hard-deadline flag; urgency comes from the due date or the owner's mark.
- No nested folders, nested tags, or subtasks more than one level deep.
- No drag-and-drop reordering; lists and folders sort by name.
- No public-holiday awareness in "working days" (Mon–Fri only).
- No import from TickTick (S-03).
- No per-item merge inside a checklist or a tag set: each is one field, later edit wins.

## Implementation Approach

Generalise first, then add each kind of data on top of the general engine. Every phase keeps the S-01 contract: a capture is saved on the device first and is never lost; server and device apply the same per-field merge; references between rows never reject a change.

Deploy order for every phase with a migration: **migration to hosted Supabase first** (dry run, then apply — human approval), **then push the app**. The server keeps accepting the previous app version's calls for the length of S-02, so an iPhone still running a cached bundle keeps syncing until it reloads.

## Critical Implementation Details

- **State sequencing (phase 1 store upgrade):** upgrade the device store by writing the new-format state under new keys, then removing the old keys, inside the store's serialized write queue, so a crash mid-upgrade leaves either the old state (upgrade reruns) or the new state — never neither. A queued S-01 change (`task_id`) becomes `{entity: 'task', row_id}` unchanged in its id and edit time, so a replay stays idempotent on the server.
- **Incremental cursor:** take the cursor from the largest server `updated_at` seen, never the device clock, and re-read a 5-minute overlap, because rows committed in parallel transactions can carry an `updated_at` earlier than one already seen.
- **References before their target:** a task can point at a list, tag or parent that arrives later (same batch or another device). No foreign keys on `list_id`, `folder_id`, `tag_ids` or `parent_id`; the UI treats an unknown or deleted reference as absent (Inbox, no tag, top-level task).
- **Creating a list or tag from capture:** the outbox must hold the new list/tag change before the task change that references it, so it is sent first in the same batch.

## Phase 1: Sync groundwork

### Overview

One sync engine for every kind of data, per-field source, `updated_at` maintained by triggers, incremental fetch, and a versioned device store. Only tasks use it in this phase; nothing visible changes.

### Changes Required:

#### 1. Server: generic changes and provenance

**File**: `supabase/migrations/<ts>_generic_sync.sql`

**Intent**: Add a single RPC that applies changes for any whitelisted entity with the existing per-field merge, record each field's source, and keep `updated_at` correct for incremental fetch.

**Contract**:
- `tasks.field_source jsonb not null default '{}'` (field → `'owner' | 'ai'`); existing rows backfilled `'owner'` for every key present in `field_edited_at`.
- Trigger `set_updated_at` on `tasks` (reuse `public.set_updated_at()` from `owner_settings`); index `(owner_id, updated_at)`.
- `public.apply_changes(changes jsonb) returns jsonb` — each change `{id, entity, row_id, edited_at, source, fields}`; `entity` whitelist (`'task'` now); per-entity field whitelist; unknown entity or field raises `22023`; returns `{task: [rows…]}` keyed by entity. `security invoker`, `search_path = ''`, execute for `authenticated` only.
- Merge rule per field: apply when `edited_at` is strictly later than the stored stamp **and not** (`source = 'ai'` and the stored source is `'owner'`). Stamp and source are written together.
- Per-entity logic lives in internal functions (`apply_task_change`) called by the dispatcher; keep hand-written column lists (no dynamic SQL).
- `apply_task_changes` stays as a wrapper that maps the S-01 shape (`task_id`, no source → `'owner'`) to `apply_changes`, for cached old bundles; removed in phase 5.

**File**: `supabase/tests/sync.test.sql` (new) and `supabase/tests/tasks.test.sql`

**Intent**: Prove the dispatcher, provenance and wrapper under the owner, another user and anon.

**Contract**: covers unknown entity, `ai` cannot overwrite `owner`, `ai` may overwrite `ai`, `owner` overwrites `ai`, equal stamp is a no-op, `updated_at` moves on every write, the S-01 wrapper still works, cross-owner and anon refused.

#### 2. Device: generic model, store and overlay

**Files**: `src/lib/sync-model.ts` (new), `src/lib/tasks.ts`, `src/lib/task-store-core.ts` → `src/lib/local-store-core.ts` (+ `.ts`/`.web.ts` backends)

**Intent**: Describe entities generically so later phases add a table by declaring it, and version the stored state.

**Contract**:
- `Change = {id, entity, row_id, edited_at, source: 'owner' | 'ai', fields}`; an entity definition gives its server table, columns, row↔model mapping, the device-side merge normalisations, and its local retention rule.
- Stored state `{version: 2, rows: {task: Task[]}, outbox: Change[], quarantine, cursors: {task: string | null}, lastFullSyncAt, lastSyncedAt, lastError}`; upgrade from the S-01 keys as described under Critical Implementation Details.
- The overlay applies outbox changes per entity with the same rules as the server, including source.
- Local retention: completed or deleted tasks older than 7 days are pruned from the device copy after each sync (keeps today's behaviour).

#### 3. Device: engine and API

**Files**: `src/lib/task-sync.ts` → `src/lib/sync-engine.ts`, `src/lib/task-sync-api.ts` → `src/lib/sync-api.ts`, `src/hooks/use-tasks.ts`

**Intent**: Same send/merge/quarantine/back-off loop as today, over all entities, followed by an incremental fetch.

**Contract**:
- Send the whole outbox through `apply_changes`; on a data rejection resend one by one and quarantine (unchanged rules, `TRANSIENT_STATUSES` unchanged).
- Fetch per entity: rows with `updated_at > cursor − 5 min`, paged by `(updated_at, id)`; merge into the device copy (server row wins over the copy, outbox overlay still on top).
- Full fetch (today's query) when there is no cursor, when the last full fetch is older than 24 h, or after a store upgrade.
- `useTasks()` keeps its current return shape so screens don't change in this phase.

### Success Criteria:

#### Automated Verification:

- Migration applies locally and pgTAP passes: `npm run db:reset && npm run test:db`
- Unit tests pass, including new ones for store upgrade, generic overlay, provenance, incremental cursor overlap and paging: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On web with existing local data from S-01: after reload, all tasks and any queued offline captures are still there and sync.
- Offline capture on the iPhone app, then back online: the task syncs and appears on web.
- Network panel shows a later sync fetching only changed rows (small response), and a full fetch at most once a day.
- After the hosted migration and before the app push, the old app version still captures and syncs.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Priority and dates

### Overview

Importance + urgency with a derived quadrant replace the priority; start date/time and duration are added; Today and List use them.

### Changes Required:

#### 1. Schema and data migration

**File**: `supabase/migrations/<ts>_priority_and_dates.sql`

**Intent**: Add the new fields, convert existing priorities, and extend the task merge.

**Contract**:
- `tasks.important boolean null` (null = not marked), `tasks.urgent boolean null` (null = automatic), `start_date date null`, `start_time time null`, `duration_minutes integer null` (positive; non-positive values are normalised to null, not rejected).
- Conversion: priority 3 → important true, urgent true; 2 → important true; 1 → important false; 0 → both null. Stamps copy the priority's edit time, source `'owner'`.
- Merge normalisation (RPC and device): an empty `start_date` clears `start_time` (same as due).
- `priority` is no longer written by the new app; the S-01 wrapper maps an incoming `priority` to important/urgent with the same conversion. The column is dropped in phase 5.

#### 2. Quadrant rule

**File**: `src/lib/priority.ts` (new), `src/lib/__tests__/priority.test.ts`

**Intent**: One pure function used by every screen (and later ported for S-05's server-side planner).

**Contract**: `quadrant(task, today) → {quadrant: 1|2|3|4, important: boolean, urgent: boolean, urgentReason: 'marked' | 'overdue' | 'due-soon' | null}`. Automatic urgency: open task whose due date is on or before the second working day counting today (Mon–Fri). Tests include: Friday → a Saturday, Sunday or Monday due date is urgent and Tuesday is not; Saturday counts Monday and Tuesday; overdue is urgent; no due date is not urgent; marked yes/no overrides.

#### 3. Parser, selectors and UI

**Files**: `src/lib/capture-parser.ts`, `src/lib/tasks.ts`, `src/components/task-row.tsx`, `src/components/capture-bar.tsx`, `src/app/task/[id].tsx`

**Intent**: Capture and screens speak in quadrants and the new dates.

**Contract**:
- Parser: `!!!`/`!3`/`!high` → important + urgent; `!!`/`!2`/`!med` → important; `!`/`!1`/`!low` → not important. Chips show "Important · Urgent", "Important", "Not important".
- Today: open tasks due today or overdue, or whose start date is today or earlier, plus undated tasks captured today; completed today stays. Sort: quadrant 1→4, then today's existing keys (date, time, capture). List: same quadrant key replaces priority.
- Row: quadrant badge (Q1–Q4 with a short accessible label, e.g. "Urgent and important") instead of `!` marks; start date shown when it is the reason the task is on Today.
- Detail: Important (Yes/No/—) and Urgent (Auto/Yes/No) choice pills with the resulting quadrant and reason ("Urgent — due tomorrow"); start date/time with the same quick picks as due; duration quick picks (15, 30, 60, 90 min) plus typed minutes. Setting a start after the due date moves the due date to the start date in the same save.

### Success Criteria:

#### Automated Verification:

- Migration applies locally and pgTAP passes (conversion of each priority value, start-time normalisation, wrapper maps priority): `npm run db:reset && npm run test:db`
- Unit tests pass (quadrant rule, parser marks, Today/List membership and order with start dates): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Existing tasks show the expected quadrant after the hosted migration (High → Q1, Medium → Q2 or Q1 when due soon, Low → Q4 or Q3).
- Capturing "report fri !!" shows the Important chip and the task lands in the right quadrant.
- A task with start today and due next week appears on Today; one starting tomorrow does not.
- Marking Urgent "No" on a task due tomorrow moves it out of Q1/Q3 and survives a reload and a sync from the iPhone.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Folders and lists

### Overview

Folders containing lists, an Inbox for tasks without a list, list browsing in the List tab, a list picker, and `~list` in capture.

### Changes Required:

#### 1. Schema and sync entities

**File**: `supabase/migrations/<ts>_folders_lists.sql`, `supabase/tests/lists.test.sql`

**Intent**: Two new synced tables and a list reference on tasks.

**Contract**:
- `folders(id uuid pk, owner_id, name, deleted_at, field_edited_at, field_source, created_at, updated_at)`; `lists(… , folder_id uuid null, name, colour text null, deleted_at, …)`; RLS select/insert/update for the owner, no delete policy; `updated_at` trigger and `(owner_id, updated_at)` index.
- `tasks.list_id uuid null` (no FK).
- Entities `folder` and `list` in `apply_changes`; non-blank name normalised by trimming (a blank name keeps the previous one rather than rejecting).
- pgTAP as for tasks (owner, other user, anon, no hard delete, unknown field).

#### 2. Device and UI

**Files**: `src/lib/sync-model.ts`, `src/lib/lists.ts` (new), `src/hooks/use-lists.ts` (new), `src/app/(tabs)/list.tsx`, `src/app/list/[id].tsx` (new), `src/app/task/[id].tsx`, `src/lib/capture-parser.ts`, `src/components/capture-bar.tsx`

**Intent**: Browse and manage lists offline-first; put tasks in lists.

**Contract**:
- List tab: "All tasks" (today's list view), Inbox, folders (expandable) with their lists, lists without a folder, each with its open count; add/rename/delete folder and list.
- `list/[id]` (and `list/inbox`): that list's tasks, with the capture bar capturing into that list.
- Detail screen: list picker (Inbox + lists grouped by folder).
- Delete list: enqueue `list_id = null` for its tasks, then the list's `deleted_at`; undo toast reverses both. Delete folder: its lists move out of the folder.
- Capture `~name`: matches a non-deleted list whose name equals the token ignoring case, spaces and hyphens; shown as a removable chip; an unmatched `~word` stays in the title. Capturing inside a list screen uses that list unless `~` names another.

### Success Criteria:

#### Automated Verification:

- Migration applies locally and pgTAP passes: `npm run db:reset && npm run test:db`
- Unit tests pass (list matching in the parser, Inbox membership incl. deleted/unknown list, delete-list changes and undo): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Create a folder and two lists on web; they appear on the iPhone after sync.
- "call plumber ~home tomorrow" lands in Home with a due date; "~nosuchlist" stays in the title.
- Deleting a list moves its tasks to the Inbox; Undo restores the list and its tasks.
- Lists created offline on the iPhone sync once online, with their tasks.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Tags

### Overview

Flat coloured tags held as a set on each task, `#tag` in capture, chips on rows, and tag browsing.

### Changes Required:

#### 1. Schema and sync entity

**File**: `supabase/migrations/<ts>_tags.sql`, `supabase/tests/tags.test.sql`

**Intent**: A synced tags table and a tag set on tasks.

**Contract**: `tags(id uuid pk, owner_id, name, colour text null, deleted_at, field_edited_at, field_source, created_at, updated_at)` with the same RLS, trigger, index and tests as lists; `tasks.tag_ids uuid[] not null default '{}'` merged as one field (duplicates removed by normalisation); entity `tag` in `apply_changes`.

#### 2. Device and UI

**Files**: `src/lib/sync-model.ts`, `src/lib/tags.ts` (new), `src/hooks/use-tags.ts` (new), `src/lib/capture-parser.ts`, `src/components/capture-bar.tsx`, `src/components/task-row.tsx`, `src/app/task/[id].tsx`, `src/app/(tabs)/list.tsx`, `src/app/tag/[id].tsx` (new)

**Intent**: Tag tasks while capturing or editing, and find tasks by tag.

**Contract**:
- Capture `#name` adds an existing tag (matched ignoring case) or creates a new one (tag change queued before the task change); chips are removable. The existing test "keeps list words like #work in the title" is replaced by its tag equivalent.
- Row shows tag chips (deleted or unknown tags hidden); detail screen adds/removes tags and can create one.
- List tab gains a Tags section; `tag/[id]` lists open tasks with that tag. Rename and colour change apply everywhere; deleting a tag hides it on all tasks (undo restores).

### Success Criteria:

#### Automated Verification:

- Migration applies locally and pgTAP passes: `npm run db:reset && npm run test:db`
- Unit tests pass (tag parsing incl. new-tag creation order, set normalisation, tag filter): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- "draft offer #client #urgent-ish fri" creates any missing tags and shows both chips on the row.
- Renaming a tag on the iPhone updates every task's chip on web after sync.
- The tag screen lists exactly the open tasks with that tag.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Subtasks, checklists and cleanup

### Overview

One level of subtasks and a checklist on each task; then remove S-01 compatibility once every device runs the new app.

### Changes Required:

#### 1. Schema

**File**: `supabase/migrations/<ts>_subtasks_checklists.sql`

**Intent**: Parent reference and checklist on tasks.

**Contract**: `tasks.parent_id uuid null` (no FK; a task naming itself as parent is normalised to null); `tasks.checklist jsonb not null default '[]'` — array of `{id, text, done}`, merged as one field (non-array values normalised to `[]`). Both added to the task entity whitelist.

#### 2. Device and UI

**Files**: `src/lib/tasks.ts`, `src/app/task/[id].tsx`, `src/components/task-row.tsx`, `src/lib/sync-model.ts`

**Intent**: Break a task down into dated subtasks or tick-off checklist items.

**Contract**:
- Detail screen: Subtasks section (add, open, complete) shown only on top-level tasks; a new subtask copies the parent's list. Checklist section (add, tick, edit, remove).
- Subtasks are full tasks: they appear on Today and in lists on their own, with the parent's title shown small; a subtask whose parent is deleted or unknown is shown as top-level.
- Completing a parent with open subtasks asks "Also complete N subtasks?"; deleting a parent deletes its subtasks with one undo.
- Row shows checklist progress ("2/5") and subtask count when present.

#### 3. Cleanup

**File**: `supabase/migrations/<ts>_drop_s01_compat.sql`

**Intent**: Remove the S-01 compatibility layer once no device runs the S-01 app.

**Contract**: drop `apply_task_changes` and `tasks.priority`. Destructive: take a backup first (the Pi's nightly backup plus a manual run) and apply only after the owner confirms each device shows the S-02 build number.

### Success Criteria:

#### Automated Verification:

- Migration applies locally and pgTAP passes (self-parent normalised, checklist normalisation, compat layer gone): `npm run db:reset && npm run test:db`
- Unit tests pass (subtask membership in Today/lists, orphan subtasks, complete/delete parent with subtasks): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Add three subtasks with different due dates; each appears on Today on its day with the parent's title.
- Completing the parent offers to complete open subtasks; Undo after deleting the parent restores all.
- Checklist ticks made offline on the iPhone sync to web.
- Before the cleanup migration: web and iPhone both show the S-02 build; after it, both still capture and sync.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- Store upgrade from S-01 state (snapshot, outbox, quarantine) including a crash between writing new keys and deleting old ones.
- Generic overlay = server merge for every entity: later edit wins, equal stamp no-op, `ai` cannot overwrite `owner`, normalisations (empty date clears time, self-parent, non-positive duration, duplicate tags).
- Incremental fetch: cursor from server time, 5-minute overlap, paging by `(updated_at, id)`, daily full fetch, retention pruning.
- Quadrant rule across weekends and overrides; Today/List membership and ordering.
- Parser: `!` marks, `~list`, `#tag` (new tag queued first), chips removable.
- Reuse the existing fakes (`memoryKeyValue`, `fakeApi`, `setup`) generalised to entities.

### Integration Tests:

- pgTAP per table: owner/other/anon, no hard delete, unknown field/entity, provenance, normalisations, S-01 wrapper (until phase 5).

### Manual Testing Steps:

1. After each phase: hosted migration dry run → apply → push → open web and the iPhone app; confirm old data and queued captures survive.
2. Offline round trip on the iPhone for each new kind of data.
3. Watch the network panel once per phase to confirm incremental fetches stay small.

## Performance Considerations

- Incremental fetch keeps daily egress to a few KB at single-owner scale; the full fetch runs at most daily.
- Quadrant is computed on the device on each render of a list; it is cheap (date arithmetic) and needs no caching at hundreds to low thousands of tasks.
- Tag and list lookups use maps built once per state change, not per row.

## Migration Notes

- Each phase's migration goes to hosted Supabase before the app push (dry run with `npx supabase db push --dry-run`, then apply on approval).
- Priority conversion is one-way; the S-01 `priority` column stays readable until phase 5 so a rollback of the app within S-02 does not lose data.
- Phase 5's cleanup migration is destructive and needs a fresh backup and the owner's go-ahead.
- `context/foundation/roadmap.md` S-03 should be read with this plan: import writes through `apply_changes` with source `owner`, mapping TickTick priorities with the phase 2 conversion.

## References

- Research: `context/changes/organise-tasks/research.md`
- S-01 plan and review: `context/archive/2026-12-14-instant-quick-capture/plan.md`, `reviews/impl-review.md`
- Merge RPC to generalise: `supabase/migrations/20261215090000_tasks_due_time_follows_date.sql:6-115`
- Device merge, selectors: `src/lib/tasks.ts:94-226`
- Sync loop: `src/lib/task-sync.ts:256-333`
- PRD priority rules: `context/foundation/prd.md:179-181`; Free plan: `context/foundation/infrastructure.md` § Supabase plan: Free

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Sync groundwork

#### Automated

- [x] 1.1 Migration applies locally and pgTAP passes — 40974ae
- [x] 1.2 Unit tests pass (store upgrade, generic overlay, provenance, incremental cursor and paging) — 40974ae
- [x] 1.3 Type checking passes — 40974ae
- [x] 1.4 Linting passes — 40974ae
- [x] 1.5 Web build succeeds — 40974ae

#### Manual

- [x] 1.6 Existing local data and queued captures survive the upgrade on web — 963f30f
- [x] 1.7 Offline capture on the iPhone syncs to web — 963f30f
- [x] 1.8 Later syncs fetch only changed rows; full fetch at most daily — 963f30f
- [x] 1.9 Old app version still syncs after the hosted migration

### Phase 2: Priority and dates

#### Automated

- [x] 2.1 Migration applies locally and pgTAP passes — 963f30f
- [x] 2.2 Unit tests pass (quadrant rule, parser marks, Today/List with start dates) — 963f30f
- [x] 2.3 Type checking passes — 963f30f
- [x] 2.4 Linting passes — 963f30f
- [x] 2.5 Web build succeeds — 963f30f

#### Manual

- [x] 2.6 Existing tasks show the expected quadrant after migration
- [x] 2.7 Capture with `!!` sets Important and the right quadrant
- [x] 2.8 Start date brings a task onto Today
- [x] 2.9 Urgent override survives reload and cross-device sync

### Phase 3: Folders and lists

#### Automated

- [x] 3.1 Migration applies locally and pgTAP passes — 6a2e7f5
- [x] 3.2 Unit tests pass (list matching, Inbox membership, delete-list and undo) — 6a2e7f5
- [x] 3.3 Type checking passes — 6a2e7f5
- [x] 3.4 Linting passes — 6a2e7f5
- [x] 3.5 Web build succeeds — 6a2e7f5

#### Manual

- [x] 3.6 Folders and lists sync between web and iPhone
- [x] 3.7 `~list` capture lands in the list; unknown stays in the title
- [x] 3.8 Deleting a list moves tasks to Inbox; undo restores
- [x] 3.9 Lists created offline sync with their tasks

### Phase 4: Tags

#### Automated

- [x] 4.1 Migration applies locally and pgTAP passes — 6122bee
- [x] 4.2 Unit tests pass (tag parsing and creation order, set normalisation, tag filter) — 6122bee
- [x] 4.3 Type checking passes — 6122bee
- [x] 4.4 Linting passes — 6122bee
- [x] 4.5 Web build succeeds — 6122bee

#### Manual

- [x] 4.6 `#tag` capture creates missing tags and shows chips
- [x] 4.7 Tag rename on iPhone updates chips on web
- [x] 4.8 Tag screen lists exactly the tagged open tasks

### Phase 5: Subtasks, checklists and cleanup

#### Automated

- [x] 5.1 Migration applies locally and pgTAP passes — a3a9483
- [x] 5.2 Unit tests pass (subtask membership, orphans, complete/delete parent) — 9eea1b4
- [x] 5.3 Type checking passes — 9eea1b4
- [x] 5.4 Linting passes — 9eea1b4
- [x] 5.5 Web build succeeds — 9eea1b4

#### Manual

- [x] 5.6 Subtasks appear on Today on their own days with the parent's title
- [x] 5.7 Completing or deleting a parent handles subtasks, with undo
- [x] 5.8 Offline checklist ticks sync
- [x] 5.9 All devices on the S-02 build before cleanup; capture and sync work after it
