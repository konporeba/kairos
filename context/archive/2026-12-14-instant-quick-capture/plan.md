# Instant Quick Capture Implementation Plan

## Overview

Roadmap S-01 (FR-001, FR-020). The owner captures a task in one line — typed, or dictated with the keyboard mic — on iPhone and web, offline too, and sees it in Today and List. Dates, times and priority written in plain English are understood on the device; everything else is kept as typed for S-02/S-04. Every capture is stored on the device before anything else happens, synced when a connection exists, and visibly marked until it is safe on the server. This slice is where the PRD's "no task silently lost" guardrail is proven.

## Current State Analysis

- The app is a shell: root gate (sign-in → Face ID lock → `Stack`) in `src/app/_layout.tsx`, a placeholder Today in `src/app/index.tsx`, and `src/app/account.tsx`. No tasks table, no List route, no local data store.
- The service worker (`scripts/build-sw.mjs`) precaches the web build only; Supabase traffic is never cached, so offline task data must come from our own store.
- Supabase clients are platform-split (`src/lib/supabase.ts` native with `expo-sqlite/localStorage`, `src/lib/supabase.web.ts` with `window.localStorage`). Native builds are deferred; native-only modules ship as stubs (`src/lib/device-unlock.ts`).
- DB conventions: migrations in `supabase/migrations/`, RLS with `owner_id = (select auth.uid())`, pgTAP tests in `supabase/tests/`, `rls_guard.test.sql` fails on any public table without RLS.
- Read pattern: `src/hooks/use-job-health.ts` — timeout via `AbortController`, offline is a state not a failure, refresh on `AppState` foreground.
- The owner-sign-in plan explicitly deferred "warning about unsynced offline captures on sign-out" to this slice.

## Desired End State

- Today and List are two tabs; both have a pinned one-line capture field. Enter saves, clears the field and keeps focus for the next capture.
- While typing, understood parts (date, time, priority) appear as chips; each chip can be dismissed to keep those words as typed. The saved title has understood words removed.
- A capture is written to the device store first and appears instantly in Today/List; it syncs to Supabase on save, app open, foreground, reconnect and on a back-off timer.
- Unsynced tasks show a per-task "not synced" mark; a banner shows "N waiting to sync" and turns into a warning with Retry when sync keeps failing. Nothing is ever dropped from the queue.
- Offline, the app opens (including after access-token expiry) and shows the last synced tasks plus local changes.
- Tasks can be completed/un-completed, edited (title, date, time, priority) and deleted with Undo — all through the same offline queue.
- Signing out with unsynced changes warns first; the changes stay on the device and sync after the owner signs back in.

Verify by: the Progress checklist below, ending with an airplane-mode capture on the owner's iPhone Home Screen app that appears on the web after reconnecting.

### Key Discoveries:

- `src/lib/session.ts:14` — `useOwnerSession` reads the stored session and "never waits on the network"; offline launch after token expiry must still be verified (see Critical Implementation Details).
- `src/hooks/use-job-health.ts:23` — timeout + `AppState` refresh pattern to reuse for task fetches.
- `supabase/migrations/20261214180000_job_runs.sql` — table/RLS/index style to follow.
- `src/lib/device-unlock.ts` / `.web.ts` — platform-variant pattern for the local store.
- `app.json` already lists the `expo-sqlite` plugin; native store can use `expo-sqlite/kv-store` without a new dependency.
- `src/app/account.tsx:40` — `handleSignOut` is where the unsynced warning goes.

## What We're NOT Doing

- AI parsing, AI fill-in, lists/folders/tags (S-02, S-04). List words like `#work` stay in the title.
- Calendar, Kanban and Eisenhower views (S-08); urgent/important flags (priority is None/Low/Medium/High; S-04 derives quadrants).
- Recording who set a field (owner vs AI). Every value in this slice is owner-set; S-04 adds the source column with an `owner` backfill.
- Realtime subscriptions; an open second device updates on foreground/refetch only.
- Conflict UI — same-field edits on two devices resolve by later device edit time.
- In-app mic button / Web Speech API; dictation is the keyboard mic.
- Non-English date words; hard deletion or purging of soft-deleted rows.
- Showing completed tasks older than 7 days.
- Share-sheet, widget and voice-assistant capture (FR-002, parked).

## Implementation Approach

Local-first with a write queue. The UI only ever writes to the device store: a snapshot of server tasks plus an ordered queue of field-level changes ("outbox"). The rendered task list is snapshot ⊕ pending changes. A single sync loop sends the outbox to one Postgres function, `apply_task_changes`, which upserts by client-generated UUID and applies each field only if its edit time is newer than the stored one — so retries are idempotent and two devices merge per field. After a successful send, the loop refetches and replaces the snapshot. Parsing is a pure function run on the device, so capture never depends on the network.

## Critical Implementation Details

- **State sequencing**: a capture must be persisted to IndexedDB (awaited) before the field clears and before any sync attempt; an outbox entry is removed only after the server response confirming it. Writes to the store are serialized (one promise chain) so two quick captures cannot overwrite each other's outbox array.
- **Timing & lifecycle**: verify early that a cold launch offline with an expired access token (> 1 h since last use) still reaches the app. If `supabase.auth.getSession()` returns no session in that case, `useOwnerSession` must fall back to the stored session instead of showing sign-in; sync simply waits until a refresh succeeds.
- **Day boundary**: "today", `due_date` and "captured today" are all computed in the device's local time zone. `due_date` is a calendar date (no time zone); `captured_at` is the device time of capture, not the server insert time.
- **Storage durability**: call `navigator.storage.persist()` once on web; iOS Home Screen apps keep a storage area separate from Safari, so a Safari tab and the Home Screen app are separate devices as far as the queue is concerned.

## Phase 1: Tasks Schema and Sync Function

### Overview

Server side of tasks: table, RLS, and the merge function the sync loop calls.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<timestamp>_tasks.sql`

**Intent**: Create `public.tasks` owned by the signed-in owner, with soft delete and per-field edit times so the client can merge offline edits safely.

**Contract**: columns `id uuid pk` (client-generated, no default), `owner_id uuid not null default auth.uid() references auth.users on delete cascade`, `title text not null check (length(btrim(title)) > 0)`, `raw_input text not null` (the line as typed), `due_date date`, `due_time time` (only with a `due_date`: check), `priority smallint not null default 0 check (priority between 0 and 3)` (0 none, 1 low, 2 medium, 3 high), `completed_at timestamptz`, `deleted_at timestamptz`, `captured_at timestamptz not null`, `field_edited_at jsonb not null default '{}'`, `created_at`/`updated_at timestamptz not null default now()`. Index on `(owner_id, deleted_at, completed_at)`. RLS enabled; `select`, `insert`, `update` policies for `authenticated` with `owner_id = (select auth.uid())`; no delete policy.

#### 2. Merge function

**File**: same migration

**Intent**: One RPC that applies a batch of client changes idempotently with field-level last-edit-wins, so retries and multi-device edits never duplicate or lose data.

**Contract**: `public.apply_task_changes(changes jsonb) returns setof public.tasks`, `security invoker`, `set search_path = ''`. Each change is `{ id uuid, task_id uuid, edited_at timestamptz, fields {…} }`; allowed field keys: `title, raw_input, due_date, due_time, priority, completed_at, deleted_at, captured_at` (unknown keys raise). If the task does not exist it is inserted with `owner_id = auth.uid()` and every given field stamped `edited_at` (an insert needs `title`, `raw_input`, `captured_at`). If it exists, each field is written only when `edited_at > field_edited_at->>field` (equal → no-op, making replays harmless) and its timestamp updated; `updated_at = now()`. Returns the affected rows. Grant execute to `authenticated` only.

#### 3. DB tests

**File**: `supabase/tests/tasks.test.sql`

**Intent**: Prove isolation and merge rules.

**Contract**: as a second user, the owner's tasks are invisible and `apply_task_changes` cannot update them (a change targeting another owner's id neither updates it nor leaks it); replaying the same change twice yields one row with the same values; an older edit to `title` after a newer one is ignored while a newer `due_date` edit in the same batch applies; unknown field and empty title are rejected; `delete` is denied; anon cannot execute the function.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- DB tests pass, including the RLS guard: `npm run test:db`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- In local Studio, `tasks` shows RLS enabled with select/insert/update policies and no delete policy

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human before proceeding to the next phase.

---

## Phase 2: Capture Parser

### Overview

A pure, device-side parser for dates, times and priority with the agreed rules.

### Changes Required:

#### 1. Parser

**File**: `src/lib/capture-parser.ts`

**Intent**: Turn one typed line into a title plus optional due date, time and priority, reporting which words were understood so the UI can show and dismiss them.

**Contract**: `parseCapture(text: string, now: Date, ignored?: TokenKind[]): ParsedCapture` where `ParsedCapture = { title, rawInput, dueDate: string | null /* YYYY-MM-DD local */, dueTime: string | null /* HH:mm */, priority: 0|1|2|3, tokens: { kind: 'date'|'time'|'priority', start, end, text, label }[] }`. `ignored` lists token kinds the owner dismissed — they stay in the title. Grammar (case-insensitive, whole words, English):
- Dates: `today`/`tod`; `tomorrow`/`tmr`/`tmrw`; a weekday (full, 3-letter, `tues`, `thurs`) = next occurrence **including today**; `next <weekday>` = that occurrence + 7 days; `next week` = Monday of next week; `in N day(s)|week(s)`; `15 dec`, `dec 15`, `15 december` (optional year; without a year a past date rolls to next year); `15/12`, `15.12` (day first, optional `/2027`). Month names only count next to a day number (`may` alone is a word).
- Times: `3pm`, `3:30pm`, `15:00`, `at 9` (24-hour). A time without a date = today if still ahead of `now`, else tomorrow.
- Priority: `!`/`!!`/`!!!` and `!1`/`!2`/`!3` = low/medium/high; `!low`, `!med`/`!medium`, `!high`.
- The first match of each kind wins; later matches stay in the title. Matched words are removed and whitespace collapsed; if nothing remains, the title is the raw text.

#### 2. Tests

**File**: `src/lib/__tests__/capture-parser.test.ts`

**Intent**: Lock in the decided edge cases.

**Contract**: covers "pay rent fri" on a Friday → today; "next fri" on Friday → +7; "fri" on Saturday → +6; "call at 9" at 22:00 → tomorrow 09:00; "15 jan" in December → next year; "15/12" day-first; "buy sun cream" parses Sunday and dismissing `date` keeps it in the title; "may report" stays unparsed; `!!!` → high; two dates → first wins; a line that is only "tomorrow" → title "tomorrow" with due tomorrow; month/year rollover on Dec 31.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: No manual checks in this phase; continue to Phase 3 once automated verification passes.

---

## Phase 3: Local Store and Sync

### Overview

The device store (snapshot + outbox), the sync loop and the React hook every screen reads from.

### Changes Required:

#### 1. Task model and selectors

**File**: `src/lib/tasks.ts`

**Intent**: Pure types and functions: the client `Task` shape, applying pending changes over a snapshot, and the Today/List selections — all unit-testable without storage or network.

**Contract**: `applyChanges(snapshot: Task[], outbox: TaskChange[]): (Task & { pending: boolean })[]`; `todayTasks(tasks, now)` = not deleted and either not completed or completed today, and either `due_date <= today` or (`due_date` null and `captured_at` is today, local) — ordered overdue first (`due_date` asc), then by `due_time` (untimed after timed), then priority desc, then `captured_at` asc, completed-today last; `listTasks(tasks, now)` = open tasks ordered by `due_date` asc (undated last), priority desc, `captured_at` desc, plus completed within 7 days as a separate group. `TaskChange` mirrors the RPC change shape. Final tie-break by `id` for stable order.

#### 2. Device store

**Files**: `src/lib/task-store.web.ts`, `src/lib/task-store.ts`

**Intent**: Durable per-owner storage of the snapshot and outbox. Web uses IndexedDB via `idb-keyval` (`npx expo install idb-keyval`); native uses `expo-sqlite/kv-store` (typechecked, exercised with the deferred native build).

**Contract**: `loadState(ownerId) → { snapshot, outbox, lastSyncedAt, lastError }`, `saveSnapshot`, `appendChange`, `removeChanges(ids)`, `setSyncStatus`, `hasPending(ownerId)`. Keys are prefixed by owner id. All writes go through one serialized queue. Web calls `navigator.storage.persist()` once.

#### 3. Sync engine and hook

**Files**: `src/lib/task-sync.ts`, `src/hooks/use-tasks.ts`

**Intent**: Send the outbox, refetch, and expose state to the UI; never drop a change.

**Contract**: one in-flight sync at a time; triggered on store write, app open, `AppState` active, the browser `online` event, and back-off retries (5 s, 30 s, 2 min, then every 2 min) while pending. Send: `supabase.rpc('apply_task_changes', { changes })` with a 10 s timeout; on success remove those change ids, then fetch tasks (`deleted_at is null` and (`completed_at is null` or within 7 days)) and replace the snapshot. Network/timeout errors leave everything queued silently; any other error is stored as `lastError` (shown in the banner) and also retried. `useTasks()` returns `{ tasks, pendingCount, syncState: 'idle'|'syncing'|'offline'|'failing', lastError, capture(text, ignored), update(id, fields), complete(id, done), remove(id), restore(id), retry() }` via `useSyncExternalStore`. `capture` uses `parseCapture`, a `crypto.randomUUID()` task id and device time for `captured_at`/`edited_at`.

#### 4. Offline launch

**File**: `src/lib/session.ts`

**Intent**: Make sure an offline cold launch with an expired access token still opens the app (see Critical Implementation Details); change only if verification shows it falls back to sign-in.

**Contract**: `useOwnerSession` resolves to the stored session when the refresh fails for network reasons.

#### 5. Tests

**Files**: `src/lib/__tests__/tasks.test.ts`, `src/lib/__tests__/task-sync.test.ts`

**Intent**: Cover selectors and the queue's guarantees with an in-memory store and a fake RPC.

**Contract**: Today includes an undated task captured today and excludes one captured yesterday; includes overdue; captured at 23:50 and viewed at 00:10 counts as yesterday; ordering rules; pending overlay wins over snapshot; failed RPC keeps the outbox intact; a timeout followed by a retry sends the same change ids (idempotent); changes appended during an in-flight sync are kept; success removes only the sent ids.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Production web build (`npm run build:web` + local serve) offline after the access token expired (or with the token's expiry forced in devtools) opens the app, not sign-in

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human before proceeding to the next phase.

---

## Phase 4: Today and List with Capture

### Overview

The screens: tabs, the pinned capture field with chips, task rows, and sync status.

### Changes Required:

#### 1. Tab routes

**Files**: `src/app/(tabs)/_layout.tsx`, `src/app/(tabs)/index.tsx` (Today, moved from `src/app/index.tsx`), `src/app/(tabs)/list.tsx`

**Intent**: Two tabs, Today and List, inside the existing root gate. Read the Expo Router tabs docs for SDK 58 before choosing the tab API. Today keeps its header (date, Account link), `JobWarning` and `BuildVersion`; the "Capture arrives in the next releases" placeholder becomes an empty state ("Nothing for today — type below to capture").

**Contract**: routes `/` (Today) and `/list`; `/account` unchanged.

#### 2. Capture field

**File**: `src/components/capture-bar.tsx`

**Intent**: One-line field pinned to the bottom of both tabs, above the keyboard on iPhone. Shows chips for understood tokens while typing (e.g. "Fri 19 Dec", "15:00", "High"); tapping a chip's × keeps those words as typed. Enter/submit saves via `capture`, clears and keeps focus. Empty or whitespace-only input does nothing.

**Contract**: uses `parseCapture` for the preview and `useTasks().capture` to save; reuses `themed-text-input`.

#### 3. Task rows and sync status

**Files**: `src/components/task-row.tsx`, `src/components/sync-banner.tsx`

**Intent**: A row shows title, due date/time (overdue in warning colour), priority marker and a "not synced" mark when `pending`. The banner shows "N waiting to sync" once something has been pending for more than 5 s, and a warning with the error and a Retry button when `syncState` is `failing` or a change has been pending for over 10 minutes while online.

**Contract**: banner appears on both tabs, below the header.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- `npm run web`: "dentist tomorrow 3pm !!!" shows chips, saves as "dentist", due tomorrow 15:00, high; it appears in List and not in Today
- "buy milk" appears in Today immediately and stays after reload
- With the network off in devtools, captures show the "not synced" mark and the count banner; turning the network on clears both without a reload
- Layout works at iPhone width with the keyboard open

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human before proceeding to the next phase.

---

## Phase 5: Task Actions and iPhone Check

### Overview

Complete, edit, delete with undo, the sign-out warning, and the real-device offline check.

### Changes Required:

#### 1. Complete and delete

**Files**: `src/components/task-row.tsx`, `src/components/undo-toast.tsx`

**Intent**: A checkbox completes/un-completes (`completed_at`); delete (from the edit screen) sets `deleted_at` and shows an Undo toast for 5 s that clears it. Both go through the outbox.

**Contract**: `complete(id, done)`, `remove(id)`, `restore(id)` from `useTasks`.

#### 2. Edit screen

**File**: `src/app/task/[id].tsx`

**Intent**: Tapping a row opens an edit screen: title field, date via quick choices (Today, Tomorrow, Next week, None) or a typed phrase parsed with `parseCapture`, optional time, priority (None/Low/Medium/High), Delete. Saving sends only changed fields.

**Contract**: `update(id, fields)`; unknown id (e.g. deleted on another device) shows "Task not found" with a back link.

#### 3. Sign-out warning

**File**: `src/app/account.tsx`

**Intent**: If the outbox has changes, both sign-out actions first confirm: "N changes haven't synced yet. They stay on this device and sync when you sign in again." Local data is kept per owner id.

**Contract**: uses `hasPending(ownerId)`; existing `confirm`/`Alert` pattern in the file.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Complete, un-complete, edit date/priority and delete with Undo all work on web and survive reload
- Signing out with pending changes shows the warning; after signing back in they sync
- On the owner's iPhone Home Screen app in airplane mode: capture two tasks (one dictated), force-quit, reopen offline — both are listed with the "not synced" mark; turn the network on — they sync and appear on the web
- Same task edited on two devices (title on one, date on the other) ends with both edits

**Implementation Note**: This phase needs the owner's iPhone; pause for confirmation of each manual item.

---

## Testing Strategy

### Unit Tests:

- Parser grammar and the decided edge cases (Phase 2).
- Today/List selection and ordering, local-day boundary, pending overlay (Phase 3).
- Sync engine: failure keeps the queue, idempotent retry, concurrent appends, partial removal (Phase 3).

### Integration Tests:

- pgTAP: RLS isolation, idempotent replay, field-level last-edit-wins, rejected fields, no delete (Phase 1).

### Manual Testing Steps:

1. Web: capture with date/time/priority, check chips and where the task lands.
2. Devtools offline: capture, see marks and banner, go online, see them clear.
3. iPhone airplane mode: capture (typed + dictated), force-quit, reopen, reconnect, check the web.
4. Two devices editing different fields of the same task.
5. Sign out with pending changes.

## Performance Considerations

Single owner with hundreds of tasks: whole-snapshot reads/writes and client-side selection are fine. The fetch is limited to open tasks plus 7 days of completed ones.

## Migration Notes

New table only; no existing data. S-03's import should write through `apply_task_changes` or set `field_edited_at` so later edits merge correctly.

## References

- Roadmap item: `context/foundation/roadmap.md` (S-01)
- PRD: FR-001, FR-020, offline NFR (`context/foundation/prd.md:169`)
- Risk register: offline queue row (`context/foundation/infrastructure.md:88`)
- Patterns: `src/hooks/use-job-health.ts`, `src/lib/device-unlock.ts`, `supabase/migrations/20261214180000_job_runs.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Tasks Schema and Sync Function

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — 02e602a
- [x] 1.2 DB tests pass, including the RLS guard: `npm run test:db` — 02e602a
- [x] 1.3 Type checking passes: `npm run typecheck` — 02e602a
- [x] 1.4 Linting passes: `npx expo lint` — 02e602a

#### Manual

- [x] 1.5 In local Studio, `tasks` shows RLS enabled with select/insert/update policies and no delete policy — 02e602a

### Phase 2: Capture Parser

#### Automated

- [x] 2.1 Unit tests pass: `npm test` — a546f4e
- [x] 2.2 Type checking passes: `npm run typecheck` — a546f4e
- [x] 2.3 Linting passes: `npx expo lint` — a546f4e

### Phase 3: Local Store and Sync

#### Automated

- [x] 3.1 Unit tests pass: `npm test` — 747d4c0
- [x] 3.2 Type checking passes: `npm run typecheck` — 747d4c0
- [x] 3.3 Linting passes: `npx expo lint` — 747d4c0
- [x] 3.4 Web build succeeds: `npm run build:web` — 747d4c0

#### Manual

- [x] 3.5 Offline cold launch with an expired access token opens the app, not sign-in — 747d4c0

### Phase 4: Today and List with Capture

#### Automated

- [x] 4.1 Unit tests pass: `npm test` — b1786b0
- [x] 4.2 Type checking passes: `npm run typecheck` — b1786b0
- [x] 4.3 Linting passes: `npx expo lint` — b1786b0
- [x] 4.4 Web build succeeds: `npm run build:web` — b1786b0

#### Manual

- [x] 4.5 "dentist tomorrow 3pm !!!" shows chips and saves parsed; lands in List, not Today — b1786b0
- [x] 4.6 "buy milk" appears in Today immediately and survives reload — b1786b0
- [x] 4.7 Offline captures show mark and banner; both clear on reconnect without reload — b1786b0
- [x] 4.8 Layout works at iPhone width with the keyboard open — b1786b0

### Phase 5: Task Actions and iPhone Check

#### Automated

- [x] 5.1 Unit tests pass: `npm test` — c98a0c6
- [x] 5.2 Type checking passes: `npm run typecheck` — c98a0c6
- [x] 5.3 Linting passes: `npx expo lint` — c98a0c6
- [x] 5.4 Web build succeeds: `npm run build:web` — c98a0c6

#### Manual

- [x] 5.5 Complete, un-complete, edit and delete with Undo work and survive reload — c98a0c6
- [x] 5.6 Sign-out with pending changes warns; they sync after signing back in — c98a0c6
- [x] 5.7 iPhone airplane-mode capture (typed + dictated) survives force-quit and syncs on reconnect — c98a0c6
- [x] 5.8 Edits to different fields on two devices both survive — c98a0c6
