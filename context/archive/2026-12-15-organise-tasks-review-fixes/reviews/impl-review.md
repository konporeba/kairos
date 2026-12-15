<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Organise tasks (S-02)

- **Plan**: context/archive/2026-12-15-organise-tasks/plan.md
- **Scope**: all 5 phases (commits 40974ae..a3a9483), reviewed after archiving
- **Date**: 2026-12-15
- **Verdict**: NEEDS ATTENTION → resolved (8 fixed, F5 deferred to S-04)
- **Findings**: 0 critical, 5 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS (small, accepted deviations) |
| Scope Discipline | PASS (extras are supporting components) |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS (pgTAP 122, unit 168, typecheck, lint, build; all manual checks confirmed) |

Checked and consistent: RLS on every new table, `search_path = ''` and no dynamic SQL in every
function, execute revoked from anon/public; per-field later-wins, equal-stamp no-op and the
AI-never-over-owner rule match on server and device; time follows date; tag set, self-parent and
checklist normalisation; delete/restore Undo flows; quarantine ordering.

## Findings

### F1 — The task editor overwrites edits made elsewhere while it is open

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/task/[id].tsx:151-159, 207-219
- **Detail**: The form is filled once when the screen opens, but Save compares it with the *live*
  task. If another device (or later the AI) changes the due date while the editor is open, and the
  owner then changes only the title, the old due date differs from the live one and is sent again
  with a newer stamp as an owner edit — silently undoing the other change. Applies to every field
  in the form (dates, times, marks, duration, list, tags).
- **Fix**: Compare with a snapshot of the task taken when the editor opened; send only fields the
  owner actually changed.
- **Decision**: FIXED — the editor compares with a snapshot taken when it opened (verified in the browser: a due date changed elsewhere survives a title-only save)

### F2 — The whole outbox is sent in one request

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/sync-engine.ts:362-364, src/lib/sync-api.ts (10 s client timeout)
- **Detail**: Every pending change goes in a single `apply_changes` call. A large backlog (the S-03
  import, a long offline stretch) can pass the 10 s client timeout or the 8 s database statement
  timeout; that reads as a network failure, so the same oversized batch is retried forever and
  nothing after it syncs.
- **Fix**: Send at most ~100 changes per call, in order, looping until the outbox is empty; a
  refused batch still falls back to one-by-one. Needed before S-03.
  - Strength: Bounded request time whatever the backlog; keeps order.
  - Tradeoff: More round trips for big backlogs.
  - Confidence: HIGH — standard fix; the one-by-one fallback already exists.
  - Blind spot: Exact safe batch size not measured against the hosted database.
- **Decision**: FIXED — at most SEND_BATCH (100) changes per request, in order (unit tests: 210 changes → 100/100/10; a network failure mid-way keeps the rest queued)

### F3 — A capture queued on an S-01 device can no longer sync

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/local-store-core.ts:86-88 (`fromV1Change`), migration 20261216090000
- **Detail**: Upgrading an S-01 device store copies queued changes word for word, including
  `priority`. Since the cleanup the server refuses that field, so such a change lands in "couldn't
  sync" for good (Discard is the only way out). Low likelihood now — production never received an
  S-01 task and the iPhone already runs S-02 — but any browser not opened since S-01 still holds
  the old store.
- **Fix**: Translate `priority` to importance/urgency (`marksFromPriority`) when upgrading the
  outbox and the "couldn't sync" list.
- **Decision**: FIXED — the S-01 upgrade turns `priority` into importance/urgency marks; explicit marks win (unit test)

### F4 — Paging by offset can skip rows

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/sync-api.ts:76-85, src/lib/sync-engine.ts:333-335
- **Detail**: Fetches page with offsets. If a row is inserted or updated on another device while a
  multi-page fetch runs, rows shift and one can be skipped; after a full fetch (which replaces the
  device's rows) that task disappears from the device for up to 24 h. Only matters above 500 rows
  per entity — i.e. after the S-03 import.
- **Fix**: Keyset paging: `id > last id` for full fetches, `(updated_at, id) > last` for
  incremental ones. Needed with S-03.
  - Strength: No skipped or repeated rows, whatever changes during the fetch.
  - Tradeoff: Slightly more involved query building (PostgREST `or` filter for the pair).
  - Confidence: HIGH.
  - Blind spot: None significant.
- **Decision**: FIXED — keyset paging: `id > last` for full fetches, `(updated_at, id) > last` for incremental ones (verified locally: 1,100 rows sharing one updated_at all arrived, each once)

### F5 — An AI change clearing a date also clears an owner-set time

- **Severity**: ⚠️ WARNING (latent until AI writes arrive in S-04)
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261216090000_drop_s01_compat.sql (due_time/start_time cases), src/lib/tasks.ts:202-203
- **Detail**: "A time only exists with a date" empties the time whenever the merged date is empty,
  without checking who set the time. If the owner set 15:00 on an AI-dated task, an AI change
  that clears the date also wipes the owner's time — against "AI never overwrites what the owner
  set". Same for the start time.
- **Fix**: In an `ai` change, ignore clearing a date whose time was set by the owner; same rule on
  server and device. Can be folded into S-04 instead.
- **Decision**: DEFERRED — to S-04, where AI writes arrive

### F6 — Some values the device keeps are refused by the server

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: duration cast `::integer` (drop migration), `sync.uuid_set` (tags migration:49-53); device `normalise`/`idSet` (src/lib/tasks.ts)
- **Detail**: A fractional duration or a non-uuid tag id is kept on the device but makes the server
  raise, so the change is quarantined instead of normalised. The UI cannot produce these today; the
  import and AI later can.
- **Fix**: Round durations and drop non-uuid ids, on both sides.
- **Decision**: FIXED — server rounds durations and drops/nulls non-uuid ids (sync.duration, sync.uuid_or_null, sync.uuid_set); device mirrors duration and tag ids (pgTAP + unit tests)

### F7 — A change to an unknown folder, list or tag creates an "Untitled" one

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261215200000_folders_lists.sql:131-140, 175-185; 20261215220000_tags.sql:77-87
- **Detail**: Tasks refuse a partial create, but folders, lists and tags insert a row named
  "Untitled" for any change to an unknown id. If a list's create is discarded from "couldn't sync",
  a later change to it still creates a visible "Untitled" list everywhere.
- **Fix**: Create only when the change carries `name`; otherwise refuse, as tasks do.
- **Decision**: FIXED — a change to an unknown folder/list/tag without `name` is refused (22023); a blank name still makes "Untitled", as on the device (pgTAP)

### F8 — A subtask whose parent was deleted can get its own subtasks

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/app/task/[id].tsx (Subtasks section shown when there is no live parent)
- **Detail**: An orphan shows the Subtasks section; if the parent is later restored, there are two
  levels, against the one-level rule.
- **Fix**: Hide the section whenever the task has a `parent_id` at all.
- **Decision**: FIXED — the Subtasks section is hidden whenever the task has a parent_id (verified in the browser with a deleted parent)

### F9 — Name trimming differs slightly between server and device

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/lib/lists.ts:40 vs `btrim` in the folders/lists/tags migrations
- **Detail**: JS `trim()` strips tabs and non-breaking spaces; `btrim` strips only spaces, so a
  whitespace-only name differs until the next fetch.
- **Fix**: Trim the same whitespace set in SQL.
- **Decision**: FIXED — sync.trim_name trims the same whitespace as JavaScript trim() (pgTAP)

## Accepted deviations (not findings)

- Completing a parent completes it first, then offers "Complete all" / "Undo" (plan: ask first).
- `capture()` takes an options object; the Undo toast supports several buttons (`showActions`).
- Per-entity fetch state instead of one cursor; quadrant helper named `quadrantOf`.
