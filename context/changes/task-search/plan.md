# Task Search Implementation Plan

## Overview

Roadmap S-23, FR-014: the owner can search all tasks. A search field at the top of the List tab finds tasks as the owner types. Results from the device appear at once, offline too. When online, a read-only server query adds tasks completed more than 7 days ago, which the device no longer holds. Matching treats every typed word as a word prefix and ignores case and accents, so Polish text matches the way the owner types it.

## Current State Analysis

- No search exists anywhere in the app.
- The sync engine keeps tasks in memory per owner (`src/hooks/use-tasks.ts`). `state.tasks` holds open tasks plus those completed or deleted in the last 7 days (`isCurrentTask`, `src/lib/tasks.ts:359-370`). `state.taskHistory` also holds completed tasks with logged time from the last year, but only for estimates (`taskEntity.keep`, `src/lib/tasks.ts:565`).
- Tasks completed more than 7 days ago exist only on the server. The established pattern for a server read is an online-only `supabase.rpc` call that answers `null` offline or on failure (`src/lib/report-api.ts`).
- Text a task carries today: `title`, `rawInput`, `keywords`, `checklist[].text`, tag ids (resolved through `tagsOf`, live tags only, `src/lib/tags.ts:66`) and the list id (resolved through `liveListId`, `src/lib/lists.ts:115`). There is no notes field yet; notes arrive with S-15.
- An accent-folding helper already exists, private to `src/lib/projects.ts:330`: `plain` (lower case, `ł→l`, NFD, combining marks stripped). `ł` needs explicit handling because NFD does not decompose it.
- The List tab (`src/app/(tabs)/list.tsx`) is a `TaskScreen` with a header and nav rows. `TaskRow` (`src/components/task-row.tsx`) renders a device task, including the "↳ parent" line for subtasks.
- The task screen (`src/app/task/[id].tsx`) finds its task only in `state.tasks`. A task the device doesn't hold shows "Task not found".
- The sync engine stores an edit for any row id (`enqueue`, `src/lib/sync-engine.ts:343`), and `complete(id, false)` only enqueues `completed_at: null, board_status: 'todo'` (`src/lib/sync-engine.ts:819-822`). Reopening a task the device doesn't hold therefore sends a normal owner edit, and the reopened row arrives with the next sync.

## Desired End State

- The List tab has a search field above its navigation rows. While the query is non-empty, the rows give way to results; clearing the field brings them back.
- Results, in sections:
  1. **Open**: open matching tasks from the device.
  2. **Completed in the last 7 days**: from the device.
  3. **Older completed**: from the server when online; at most 50, most recently completed first. It shows "Couldn't search older tasks — offline" when the device is offline or the call fails, and a note when the cap was hit.
- Within sections 1 and 2: title hits first (every query word matches in the title), then due date soonest (undated last), then newest capture, then id.
- A query matches a task when every query word is a prefix of some word in its title, capture text, keywords, checklist items, live tag names or live list name. Case and accents are ignored: "piecyk gaz" finds "Umówić serwis piecyka gazowego", and "zolty" finds "żółty".
- Subtasks appear in their own right, labelled with their parent's title. Deleted tasks never appear.
- A row that is not a title hit says where it matched, for example "Matched in checklist".
- An Older completed row is read-only: title, parent title, list, tags and completion date. Tapping it shows Reopen. Reopen makes the task open again; its row leaves the Older section, and once sync brings it back it appears under Open and opens normally.

Verify by searching on web with Polish test data, offline and online (see Manual Testing Steps).

### Key Discoveries:

- Device window boundary: `now - completedAt <= 7 days` (`src/lib/tasks.ts:367`). The server query must overlap that boundary so that a device clock ahead of or behind the server never makes a task vanish (see Critical Implementation Details).
- `plain` in `src/lib/projects.ts:330` already does the client-side folding. Move it to the new search module and import it from there, so there is one rule.
- RPC conventions: `language plpgsql stable security invoker`, `revoke all … from public, anon`, `grant execute … to authenticated` (`supabase/migrations/20270106090000_report_summary.sql:32-34,190-191`). The pgTAP style, with `pg_temp` helpers that insert tasks for two owners, is in `supabase/tests/report_summary.test.sql`.
- Latest migration: `20270111110000_research_hint_once.sql`, so the new one is `20270112090000_task_search.sql`.

## What We're NOT Doing

- No search in notes or attachments. S-15 adds notes and extends `searchableText` and the RPC then.
- No search on waiting-for names or meeting quotes (owner's choice).
- No typo tolerance or fuzzy scoring, and no infix matches: "aktura" does not find "faktura".
- No filters, operators (`#tag`, `~list`) or saved searches. FR-034 smart lists stay parked.
- No deleted tasks in results, and no restore-from-search. Undo remains the restore path.
- No full or read-only task screen for older completed tasks. Reopen is the only action.
- No AI or semantic search. Chat with tasks (S-17) covers natural-language questions.
- No server-side index. One owner's tasks make a sequential scan cheap.
- No Undo toast for Reopen. Completing the task again reverses it.

## Implementation Approach

Pure matching and ranking first, unit-tested with the Polish cases. Then the server half mirrors the same normalisation and prefix rule in SQL, with pgTAP tests asserting the same cases. Then the UI composes the device results (synchronous, on every keystroke) with a debounced server query (online only, ≥ 2 characters), and drops any server row whose id the device already shows.

## Critical Implementation Details

- **Window overlap and dedupe.** The server returns completed tasks with `completed_at < now() - interval '6 days'`, not 7. The client drops every server row whose id appears in its device results. A task near the 7-day boundary then always shows exactly once, whichever clock is ahead.
- **Normalisation parity.** Client: `plain` (lower case, `ł→l`, NFD, combining marks stripped), then split on runs of anything that is not `\p{L}` or `\p{N}`. Server: `lower`, `replace(…, 'ł', 'l')`, `extensions.unaccent`, then `regexp_split_to_array` on `[^[:alnum:]]+`. The function runs with `set search_path = ''`, so call the two-argument form `extensions.unaccent('extensions.unaccent'::regdictionary, …)`; the one-argument form looks the dictionary up through the search path and fails. Both test suites assert the same case list, so drift shows up as a failing test.
- **Stale responses.** Typing fast fires overlapping server calls. The hook keeps only the response for the query currently in the field (sequence counter or AbortController), so older results never overwrite newer ones.
- **Reopen of a row the device doesn't hold.** Phase 3 must confirm with a sync-engine unit test that `complete(id, false)` on an unknown id enqueues and sends the change, and that the next pull keeps the now-open row. If the overlay drops changes for unknown rows, fall back to `update(id, { completed_at: null, board_status: 'todo' })` through the same path. In both cases the change is an owner edit, logged like any other, and never touches `ai_changes`.

## Phase 1: Matching and ranking core

### Overview

A pure module that decides whether a task matches a query, says where it matched, and puts device results into ordered sections.

### Changes Required:

#### 1. Search module

**File**: `src/lib/search.ts` (new)

**Intent**: One home for search rules, unit-testable, with no storage or network.

**Contract**:
- `plain(text: string): string`, moved here from `src/lib/projects.ts` (which then imports it).
- `queryWords(query: string): string[]`: normalised, split, empty parts dropped, duplicates removed.
- `matchTask(task, words, { tags, lists }): { titleHit: boolean; field: SearchField } | null`. `SearchField` is `'title' | 'capture' | 'keywords' | 'checklist' | 'tag' | 'list'`. A task matches when every word is a prefix of some word across all searchable fields together. `titleHit` means every word matches in the title alone. `field` is the first field, in that order, holding a word that the title lacks.
- `searchTasks(tasks: PendingTask[], query, { tags, lists, now }): { open: SearchHit[]; completed: SearchHit[] }`. It reads tasks for which `isCurrentTask` holds; deleted tasks are excluded. A `SearchHit` is `{ task, titleHit, field }`. Sort: `titleHit` desc, `dueDate` asc with nulls last, `capturedAt` desc, `id` asc.
- Only live tags (`tagsOf`) and the live list (`liveListId`) contribute names. A task in a deleted list is not found by that list's name.

#### 2. Unit tests

**File**: `src/lib/__tests__/search.test.ts` (new)

**Intent**: Pin down the decisions with concrete data.

**Contract**: Cases:
- "piecyk gaz" finds "Umówić serwis piecyka gazowego".
- "zolty" finds "żółty", "LODZ" finds "Łódź", and "łódź" finds "Lodz".
- "faktura anna" needs both words; with one missing, no match.
- "aktura" does not match "faktura" (prefix only).
- "mail" finds "e-mail" (punctuation splits words).
- A keyword-only hit gives `field: 'keywords'` and a checklist-only hit gives `'checklist'`. A tag name hit works; a deleted tag's name doesn't match.
- A deleted task is excluded; a task completed 8 days ago is excluded; a subtask is included.
- Order: a title hit comes before a checklist hit; with the same due date the newer capture comes first; with the same capture the lower id comes first; an undated task comes last.
- A whitespace-only query gives no words and no results.
- The existing `projects.test.ts` still passes after the move.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- None (pure logic; covered by tests)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Server search for older completed tasks

### Overview

A read-only RPC that finds the caller's completed tasks older than the device window, with the same matching rules, plus its client wrapper.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270112090000_task_search.sql` (new)

**Intent**: Search the history the device doesn't hold, under RLS, returning only what an Older completed row shows.

**Contract**:
- `create extension if not exists unaccent with schema extensions;`
- A private helper `sync.search_words(text) returns text[]` (immutable, `search_path = ''`) that implements the normalisation and split above.
- `public.search_completed_tasks(p_query text, p_limit int default 50) returns table (id uuid, title text, completed_at timestamptz, parent_title text, list_name text, tag_names text[])`: `language plpgsql stable security invoker set search_path = ''`.
- Rows: `owner_id = auth.uid()`, `deleted_at is null`, `completed_at < now() - interval '6 days'`. Every query word is a prefix of a word in the combined text: title, raw_input, keywords, checklist item text, names of live tags in `tag_ids`, and the name of the live list. Order: title hit desc, `completed_at` desc, `id`. `limit least(greatest(p_limit, 1), 50)`.
- Fewer than one word, or fewer than 2 characters in total, returns no rows.
- `revoke all … from public, anon; grant execute … to authenticated`.

#### 2. pgTAP tests

**File**: `supabase/tests/task_search.test.sql` (new)

**Intent**: Prove access, the window and parity with the client rules.

**Contract**: Assertions:
- Another owner's matching task is not returned.
- `anon` cannot execute.
- A deleted task is excluded; a task completed 3 days ago is excluded; one completed 10 days ago is returned; an open task is excluded.
- The Polish cases from Phase 1 ("piecyk gaz", "zolty", "LODZ") match; "aktura" does not.
- A live tag name and a live list name match; a deleted tag's name does not.
- Title hits come first; the limit is capped at 50; a one-character query returns nothing.
- `parent_title`, `list_name` and `tag_names` are filled in.

#### 3. Client wrapper

**File**: `src/lib/search-api.ts` (new)

**Intent**: The online half, following `report-api.ts`.

**Contract**: `searchOlderCompleted(query: string, signal?: AbortSignal): Promise<OlderHit[] | null>`, with a 10 s timeout. It returns `null` when offline, on error or when aborted. `OlderHit = { id, title, completedAt, parentTitle, listName, tagNames }`, parsed leniently. No caching.

#### 4. Wrapper tests

**File**: `src/lib/__tests__/search-api.test.ts` (new)

**Intent**: Parsing and the failure path.

**Contract**: Valid rows parse; malformed rows are skipped; an RPC error gives `null`. Mock `supabase` as in `sync-api.test.ts`.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- Database tests pass, including RLS guard: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- With the local stack, calling `search_completed_tasks('zolty')` as the seeded owner in Studio's SQL editor (with the JWT claim set) returns an old completed "Żółty …" task

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Search UI on the List tab

### Overview

The search field, the result sections, the read-only older rows with Reopen, and the empty, offline and loading states.

### Changes Required:

#### 1. Server-search hook

**File**: `src/hooks/use-older-search.ts` (new)

**Intent**: Debounce the server query and ignore stale responses.

**Contract**: `useOlderSearch(query: string): { hits: OlderHit[] | null; state: 'idle' | 'loading' | 'done' | 'unavailable'; capped: boolean }`.
- It calls the server 400 ms after the last keystroke, only when the normalised query has ≥ 2 characters.
- An earlier response arriving after a newer query is ignored.
- `capped` is true when 50 rows came back.

#### 2. Results component

**File**: `src/components/search-results.tsx` (new)

**Intent**: Render the three sections from `searchTasks` and `useOlderSearch`.

**Contract**: `<SearchResults query={string} />`.
- Open and Completed sections use `TaskRow`, with a small "Matched in <field>" line for hits where `titleHit` is false.
- The Older completed section drops ids already shown in the device sections and uses `OlderResultRow`.
- Section headings are shown only when non-empty.
- With no device and no older results: "No tasks match "<query>"".
- Older section states: "Searching older tasks…" while loading; "Couldn't search older tasks — offline" when unavailable; "Showing the 50 most recent — add a word to narrow it" when capped.

#### 3. Older result row

**File**: `src/components/older-result-row.tsx` (new)

**Intent**: The read-only row for a task the device doesn't hold, with Reopen.

**Contract**:
- It shows title, "↳ parent" when present, list name, `#tags` and "Completed <date>" (use the existing day formatter in `task-row.tsx`'s helpers).
- Tapping toggles a Reopen button. Reopen calls `complete(id, false)` from `useTasks`, then `sync()`.
- On success it hides the row and shows "Reopened". On failure it shows "Couldn't reopen on this device. Try again."
- The row is accessible as a button labelled with the title and completion date.

#### 4. List tab

**File**: `src/app/(tabs)/list.tsx`

**Intent**: Host the field and swap the navigation for results while searching.

**Contract**:
- The header gets a `ThemedTextInput` under the "Lists" title: placeholder "Search tasks", `accessibilityLabel="Search tasks"`, `returnKeyType="search"`, plus a clear (✕) control while non-empty.
- The query lives in screen state.
- When `queryWords(query)` is non-empty, render `<SearchResults>`; otherwise render the existing rows and `NewItem`.

#### 5. Sync-engine test for reopening an unknown row

**File**: `src/lib/__tests__/sync-engine.test.ts`

**Intent**: Confirm that Reopen works for a task the device doesn't hold (see Critical Implementation Details).

**Contract**: `complete(unknownId, false)` enqueues a change that is sent on sync, and a following pull that returns the now-open row keeps it in `state.tasks`.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Database tests still pass: `npm run test:db`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On `npm run web`, typing "piecyk gaz" finds "Umówić serwis piecyka gazowego" and "zolty" finds "żółty"
- A checklist-only hit shows "Matched in checklist" and sorts below a title hit
- A matching subtask shows its parent's title; a deleted task never appears
- With DevTools offline, device results still appear and the Older section says it couldn't search
- Online, a task completed more than 7 days ago appears under Older completed; Reopen moves it to Open after sync, and it then opens normally
- Clearing the field restores the List tab's navigation rows; the capture bar still works while searching
- Layout works at iPhone width (375 px) with the keyboard open

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `search.test.ts`: normalisation, prefix and all-words rules, fields, live tags and lists, window, subtasks, deleted tasks, tiebreak order.
- `search-api.test.ts`: parsing and null on failure.
- `sync-engine.test.ts`: reopening a row the device doesn't hold.

### Integration Tests:

- `task_search.test.sql`: RLS, grants, window boundary, parity cases, limit, the fields returned.

### Manual Testing Steps:

1. Seed locally: open tasks with Polish titles, a checklist-only match, a subtask, a deleted task, and a task completed 10 days ago (set `completed_at` in Studio).
2. Search each Polish example on web and check the order and section placement.
3. Go offline in DevTools and confirm the device results and the Older section message.
4. Back online, Reopen the old task and confirm it moves to Open and opens normally.
5. Repeat at 375 px width with the on-screen keyboard (iPhone Home Screen app, if available).

## Performance Considerations

- Device search is synchronous over at most a few thousand tasks per keystroke. Memoise it on `(tasks, tags, lists, query)`, and build the normalised text per task once per `tasks` array (a WeakMap, as `indexOf` does in `use-tasks.ts`).
- Server: one call per paused query of ≥ 2 characters, at most 50 small rows each. This is negligible against Supabase Free's 5 GB egress, and it uses no Edge Function invocations (PostgREST RPC).

## Migration Notes

- Additive only: the `unaccent` extension and two functions. Rollback is a forward migration that drops them. No data changes.

## References

- Roadmap: `context/foundation/roadmap.md` § S-23
- Server read pattern: `src/lib/report-api.ts`, `supabase/migrations/20270106090000_report_summary.sql`
- Device window: `src/lib/tasks.ts:359-370`, `src/lib/tasks.ts:565`
- Accent folding today: `src/lib/projects.ts:330`
- Row rendering: `src/components/task-row.tsx`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Matching and ranking core

#### Automated

- [x] 1.1 Unit tests pass: `npm test` — 6ffb6a9
- [x] 1.2 Type checking passes: `npm run typecheck` — 6ffb6a9
- [x] 1.3 Linting passes: `npx expo lint` — 6ffb6a9

### Phase 2: Server search for older completed tasks

#### Automated

- [x] 2.1 Migration applies cleanly: `npm run db:reset` — 4fa52c2
- [x] 2.2 Database tests pass, including RLS guard: `npm run test:db` — 4fa52c2
- [x] 2.3 Unit tests pass: `npm test` — 4fa52c2
- [x] 2.4 Type checking passes: `npm run typecheck` — 4fa52c2
- [x] 2.5 Linting passes: `npx expo lint` — 4fa52c2

#### Manual

- [x] 2.6 `search_completed_tasks('zolty')` as the seeded owner returns an old completed "Żółty …" task — 4fa52c2

### Phase 3: Search UI on the List tab

#### Automated

- [x] 3.1 Unit tests pass: `npm test` — 4721788
- [x] 3.2 Type checking passes: `npm run typecheck` — 4721788
- [x] 3.3 Linting passes: `npx expo lint` — 4721788
- [x] 3.4 Database tests still pass: `npm run test:db` — 4721788
- [x] 3.5 Web build succeeds: `npm run build:web` — 4721788

#### Manual

- [x] 3.6 Polish examples ("piecyk gaz", "zolty") find their tasks on web — 4721788
- [x] 3.7 Checklist-only hit shows "Matched in checklist" and sorts below a title hit — 4721788
- [x] 3.8 Subtask shows its parent's title; deleted task never appears — 4721788
- [x] 3.9 Offline: device results appear and the Older section says it couldn't search — 4721788
- [x] 3.10 Online: an old completed task appears under Older completed; Reopen moves it to Open — 4721788
- [x] 3.11 Clearing restores navigation rows; capture bar works while searching — 4721788
- [x] 3.12 Layout works at 375 px with the keyboard open — 4721788
