<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Instant Quick Capture

- **Plan**: context/changes/instant-quick-capture/plan.md
- **Scope**: Phases 1–5 of 5 (full plan)
- **Date**: 2026-12-14
- **Verdict**: REJECTED
- **Findings**: 2 critical, 3 warnings, 5 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | WARNING |
| Safety & Quality | FAIL |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

Notes:
- **Plan Adherence**: every planned contract point was found in the code. The deliberate deviations were reported during implementation: the store/API split, `OwnerIdContext`, the offline session fallback, recently deleted tasks in the fetch, `formatDue` and `task-screen.tsx`.
- **Scope Discipline**: the only extras are those benign additions; nothing crosses the "What We're NOT Doing" list.
- **Success Criteria**: on 2026-12-14 `db:reset`, `test:db` (43), `npm test` (84), typecheck, lint and `build:web` all pass. The owner confirmed every manual check.

## Findings

### F1 — One rejected change blocks the whole outbox forever

- **Severity**: ❌ CRITICAL
- **Impact**: 🔬 HIGH — architectural stakes; think carefully before deciding
- **Dimension**: Safety & Quality
- **Location**:
  - supabase/migrations/20261214200000_tasks.sql:20 and :123-142
  - src/lib/task-sync.ts:162-168
  - src/app/task/[id].tsx:106-107
- **Detail**:
  - `apply_task_changes` merges each field on its own. The table, however, checks `due_time is null or due_date is not null`.
  - How it breaks:
    1. Device A clears the date.
    2. Device B, offline, changes only the time.
    3. The merge leaves a time with no date, which raises 23514.
    4. The whole batch rolls back. `runOnce` then resends the same outbox every 2 minutes, and it fails the same way every time.
  - Every later capture on that device stays queued for good. Retry only resends the same batch, and the only way out is to clear storage, which loses the queue.
  - Any data-driven rejection does the same. Examples: an id collision (23505), or PGRST202 if the app ships before the migration.
  - The banner shows `lastError`, but there is no way to inspect, fix or discard the change that fails.
- **Fix A ⭐ Recommended**: Couple date and time in SQL, and quarantine rejected changes on the client.
  - **SQL**: when the merged `due_date` is null, set `due_time` to null instead of raising.
  - **Client**: when a batch is rejected for a non-network reason, resend it one change at a time. Move the change that fails into a stored "couldn't sync" list shown in the banner (title, error, Discard), and let the rest of the outbox through.
  - **Tests**: one pgTAP test and sync tests for both parts.
  - Strength: removes the known cause and also contains causes we don't know yet. The guardrail "no task silently lost" then holds even against server errors.
  - Tradeoff: about 60–100 lines across the migration, `task-sync.ts`, the store, `sync-banner.tsx` and tests. A new migration is needed because the existing one is already applied locally.
  - Confidence: HIGH — failure path traced in code; the one-at-a-time resend reuses the existing RPC.
  - Blind spot: what Discard should do with a quarantined capture (we could keep its text as a new task instead).
- **Fix B**: Only couple date and time in SQL (new migration plus a pgTAP test).
  - Strength: about 10 lines; removes the cause we can reproduce.
  - Tradeoff: any other data-driven rejection still blocks sync on that device for good.
  - Confidence: MED — fixes the known trigger only.
  - Blind spot: other 4xx paths, such as a schema mismatch after a deploy.
- **Decision**: FIXED via Fix A.
  - New migration `20261215090000_tasks_due_time_follows_date.sql`: an empty merged date clears the time. Two pgTAP tests cover it.
  - The client overlay mirrors that rule.
  - A batch the server refuses for its data (4xx other than 401/403/404/408/429) is resent one change at a time. Each refused change moves to a stored quarantine.
  - The banner lists refused changes with Discard (after a confirm) and Retry (which puts them back at the front of the queue). Sign-out counts them as unsynced.
  - Six sync tests and one overlay test added.
  - Checked in the browser: a refused capture showed in the "couldn't sync" card; once the server accepted it again, Retry synced it.

### F2 — A synced task disappears from the screen until the refetch succeeds

- **Severity**: ❌ CRITICAL
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/task-sync.ts:169-180 and :125-127
- **Detail**:
  - After the server accepts a batch, `runOnce` removes the sent changes from the outbox and calls `emit()` before `fetchTasks`. Until the fetch returns, a new capture is in neither the snapshot nor the outbox, so it vanishes. An edited task briefly shows its old values. This happens on every online capture for one round trip (up to the 10 s timeout).
  - If the fetch fails, `fail()` → `scheduleRetry()` returns early because the outbox is empty, so no retry is scheduled. After a reload offline, the task stays hidden until some later fetch succeeds.
  - The data is safe on the server, but the guardrail "every capture lands somewhere visible" is broken on the device.
  - `apply_task_changes` already returns the affected rows, but `SyncApi.applyChanges` discards them.
- **Fix**: Return the RPC rows from `applyChanges` and merge them into the snapshot. Save that snapshot before removing the sent changes from the outbox. Also schedule a retry when the fetch fails, even with an empty outbox. Add a sync test for "send ok, fetch fails".
  - Strength: no visible gap at any moment; uses data the server already sends.
  - Tradeoff: `SyncApi.applyChanges` changes type, and the fake API in the tests needs to return rows.
  - Confidence: HIGH — the RPC already `return query select t.* … where t.id = any(v_ids)`.
  - Blind spot: none significant.
- **Decision**: FIXED.
  - `SyncApi.applyChanges` now returns the rows the RPC sends back.
  - `confirmSent` merges those rows into the snapshot and saves it before removing the sent changes from the outbox.
  - A failed refetch sets `needsRefetch`, so a retry is scheduled even when the outbox is empty.
  - New test: send ok, fetch fails, and the task never disappears.
  - Checked in the browser with the refetch blocked: the capture stayed visible and was stored in the snapshot.

### F3 — A sync still running at sign-out can wipe the cached snapshot

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/task-sync.ts:148-189; src/hooks/use-tasks.ts:41-44
- **Detail**:
  - `stop()` only sets a flag. A `runOnce` that is already past `hasSession` keeps going.
  - After a local sign-out, supabase-js queries as anon. The table's policies cover only `authenticated` users, so the fetch returns `200 []`, and `saveSnapshot(ownerId, [])` erases the owner's cached tasks.
  - The device then shows nothing offline until the next successful fetch.
- **Fix**: In `runOnce`, return early if `stopped` after each await, and re-check `hasSession` just before `saveSnapshot`.
- **Decision**: FIXED.
  - `runOnce` returns early when stopped, after `hasSession`, before the fetch and after it.
  - Before saving the snapshot, `runOnce` checks the session again. If the session ended, it reports offline instead of saving.
  - Two tests: sign-out while the fetch is in flight, and the session ending during the fetch.

### F4 — Two tabs can overwrite each other's stored outbox

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/task-store-core.ts:39-43 and :67-81; src/lib/task-store.web.ts
- **Detail**:
  - `serialized()` orders writes within one JS context only.
  - `appendChange` and `removeChanges` each read and then write in two separate IndexedDB transactions. Two tabs on the same origin can each write their own version of the outbox, and the second write drops the other's change from storage.
- **Fix**: Add `update(key, fn)` to `KeyValue` and use it for the outbox and meta. On web, idb-keyval's `update` runs in one readwrite transaction; on native, `setItemAsync` already accepts an update function.
- **Decision**: FIXED.
  - `KeyValue.update(key, fn)` is used for every read-modify-write of the outbox, quarantine and meta. Web uses idb-keyval's `update` (one readwrite transaction); native uses expo-sqlite's `setItemAsync(key, fn)`.
  - Moves between the quarantine and the outbox touch two keys. Each key is atomic on its own, and the order keeps an interrupted move harmless.
  - Release now clears only the changes it released.
  - Test added: two stores on one storage, interleaved appends.

### F5 — The fetch can be silently cut at the PostgREST row cap

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/task-sync-api.ts:43-55
- **Detail**:
  - The fetch has no `.order()` or `.range()`. Hosted Supabase caps a response at 1000 rows (`max_rows`), so a bigger set comes back as an arbitrary subset.
  - Tasks would then silently drop out of the device snapshot. This becomes likely after the S-03 import.
- **Fix**: Page with `.order('id').range(from, from + 999)` until a short page comes back.
- **Decision**: FIXED. `fetchTasks` now pages with `.order('id').range()` in pages of 500, below max_rows, and stops at a short page. Checked against local Supabase with 1,203 rows: three pages, all 1,203 in the snapshot. The test rows were removed afterwards.

### F6 — Edit times can go backwards after a restart or a clock change

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/task-sync.ts:65 and :105-109
- **Detail**:
  - `lastEditMs` starts at 0 for each engine.
  - If the device clock moves backwards, a real new edit can get an older `edited_at` than that field's stamp. Both the server and the overlay then ignore it, and the edit is silently lost.
  - Cross-device clock skew is accepted by the plan; same-device regressions are not.
- **Fix**: Stamp edits at max(now, the newest stamp on the task's edited fields + 1 ms, `lastEditMs` + 1), and start `lastEditMs` from the stored outbox.
- **Decision**: FIXED.
  - Edits are stamped after `ready` at max(now, the newest stamp on the edited fields + 1 ms, `lastEditMs` + 1).
  - `lastEditMs` starts from the stored outbox and quarantine.
  - `enqueue` takes a function for fields that depend on the edit time (capture, complete, remove).
  - Two tests added, each confirmed to fail without its half of the fix. The fake server now stamps fields like the real one.

### F7 — pgTAP misses direct cross-owner insert/update tests

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/tasks.test.sql
- **Detail**:
  - Cross-owner access is tested only through the RPC and a blanket `update`.
  - Nothing proves that the owner cannot `insert … owner_id = '2222…'` or `update … set owner_id = '2222…'` directly. The policies' `with check` should block both.
  - Also: the RPC's 23505 on another owner's id confirms that the id exists, though no data leaks.
- **Fix**: Add two `throws_ok(…, '42501')` tests for a direct insert and update with another owner's id.
- **Decision**: FIXED. Added two `throws_ok(…, '42501')` tests: a direct insert with another owner's id, and an update that sets `owner_id` to another owner. `test:db` passes: 47 tests. The 23505 existence signal on another owner's id was left as is; it leaks no data.

### F8 — `crypto.randomUUID()` needs a secure context

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/task-sync.ts:51
- **Detail**:
  - Over `http://<LAN-IP>:8081` (testing on the iPhone against the dev server), every capture throws. The capture bar keeps the text and shows an error.
  - It is also not guaranteed on Hermes for the deferred native build.
- **Fix**: Fall back to a `crypto.getRandomValues`-based v4 UUID when `randomUUID` is missing.
- **Decision**: FIXED. New `src/lib/uuid.ts` `randomUuid()`: it tries `crypto.randomUUID`, falling back to `getRandomValues` and then `Math.random`, and always yields a v4 UUID. The sync engine uses it. `uuid.test.ts` adds four tests.

### F9 — New Pressables use `accessibilityRole`; existing ones use `role`

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**:
  - src/components/task-row.tsx:26,42
  - src/components/capture-bar.tsx:59
  - src/components/sync-banner.tsx:65
  - src/components/undo-toast.tsx:54
  - src/app/task/[id].tsx:33,142,196
- **Detail**:
  - Existing Pressables use `role=` (action-button, account, lock-screen, owner-sign-in). The new ones use `accessibilityRole`, and `task/[id].tsx` mixes both styles.
  - The date and priority radios set `accessibilityState={{ selected }}`; a radio should use `checked`.
- **Fix**: Switch the new Pressables to `role=` and the radios to `checked`.
- **Decision**: FIXED.
  - The new components use `role=`.
  - The checkbox and radios use `aria-checked`. react-native-web 0.21 drops `accessibilityState`, so `checked` in it would never reach the DOM.
  - Checked in the browser: the radios render `aria-checked` true/false.
  - Not changed: the older `update-banner`/`job-warning` (`accessibilityRole`) and the `accessibilityState={{ disabled }}` uses in account/action-button (also invisible on web). They predate this change and are a candidate follow-up.

### F10 — Two different components named `TaskScreen`

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/app/task/[id].tsx:44; src/components/task-screen.tsx
- **Detail**: The route's default export and the shared tab frame have the same name, which is confusing in stack traces and searches.
- **Fix**: Rename the route component to `TaskDetailScreen`.
- **Decision**: FIXED. The route's default export is renamed to `TaskDetailScreen`.

## Triage summary (2026-12-15)

- Fixed: F1 (Fix A), F2, F3, F4, F5, F6, F7, F8, F9, F10 (10)
- Skipped: none
- Final checks: `npm test` (101), `npm run test:db` (47), `npm run typecheck`, `npx expo lint` all pass.
- Not yet done: the new migration `20261215090000_tasks_due_time_follows_date.sql` must be pushed to hosted Supabase before or with the next production deploy.
