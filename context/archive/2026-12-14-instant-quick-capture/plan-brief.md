# Instant Quick Capture — Plan Brief

> Full plan: `context/changes/instant-quick-capture/plan.md`

## What & Why

Roadmap S-01 (FR-001, FR-020): capture a task in one line — typed or dictated — on iPhone and web, offline too, and see it in Today and List. It is the first data feature and the place where the PRD guardrail "no task silently lost" is proven; the infrastructure pre-mortem names an offline capture stuck in a queue that never synced as a trust-breaking failure.

## Starting Point

An app shell with sign-in, Face ID lock, update banner, job-health warning and a placeholder Today screen. No tasks table, no List view, no local data store; the service worker caches only the app code.

## Desired End State

Today and List tabs each have a pinned capture field. "dentist tomorrow 3pm !!!" is saved as "dentist", due tomorrow 15:00, high priority, with chips showing what was understood. Captures land on the device first, sync when possible, and stay visibly marked until they are on the server. Tasks can be completed, edited and deleted (with Undo) offline too, and edits from two devices merge.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Plain-language parsing | On-device dates, times, priority; rest kept as typed | Works offline, no AI dependency; parsed values are owner-set so AI won't overwrite them later |
| Weekday rule | "fri" on a Friday = today; "next fri" = +7 | Agreed edge case |
| Understood words | Removed from title, shown as dismissible chips | Clean titles without hidden surprises |
| Priority scale | None / Low / Medium / High (`!`–`!!!`, `!1`–`!3`, `!low/!med/!high`) | Maps 1:1 from the current task app for S-03 |
| Today | Due today + overdue + undated tasks captured today | A fresh capture never "vanishes" |
| Actions | Complete, edit, delete with Undo | Enough to live with the list; fixes mis-parses |
| Unsynced display | Per-task mark + "N waiting to sync" banner, warning when failing | Nothing can sit silently in the queue |
| Cross-device | Refetch on open/foreground/reconnect; field-level last edit wins | Simple and robust for one user |
| Dictation | Keyboard mic | Free, accurate, works in Home Screen apps |
| Capture placement | Pinned field on Today and List | Fastest path, rapid multi-capture |
| Device store | IndexedDB (`idb-keyval`) on web; `expo-sqlite/kv-store` stub on native | Durable and large enough; follows platform-variant pattern |
| Server merge | One `apply_task_changes` RPC, client UUIDs, per-field edit times | Retries are idempotent; offline edits merge |

## Scope

**In scope:** `tasks` table + RLS + merge RPC; capture parser; device store, outbox and sync loop; Today/List tabs; capture bar with chips; sync marks and banner; complete/edit/delete+Undo; sign-out warning for unsynced changes; offline launch check.

**Out of scope:** AI fill-in and lists/tags (S-02, S-04); Calendar/Kanban/matrix views (S-08); realtime; conflict UI; in-app mic; non-English dates; share sheet/widget (FR-002).

## Architecture / Approach

UI → `useTasks` → device store (snapshot + outbox, saved before anything else) → sync loop → `apply_task_changes` RPC (RLS, idempotent, field-level last-edit-wins) → refetch → snapshot. Screens render snapshot ⊕ pending changes, so offline and online look the same except for the "not synced" marks.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Schema and sync function | `tasks`, RLS, merge RPC, pgTAP tests | Merge rules subtly wrong → lost edits |
| 2. Capture parser | Pure parser + edge-case tests | Over-eager matches ("sun cream") |
| 3. Local store and sync | IndexedDB outbox, sync loop, `useTasks` | Offline launch after token expiry shows sign-in |
| 4. Today and List | Tabs, capture bar, chips, sync banner | iPhone keyboard covering the field |
| 5. Actions and iPhone check | Complete/edit/delete+Undo, sign-out warning, airplane-mode test | Real-device storage behaviour differs from desktop |

**Prerequisites:** F-01 and F-02 done; local Supabase (`npm run db:start`) and Docker for `test:db`; the owner's iPhone for Phase 5.
**Estimated effort:** ~4–5 sessions across 5 phases.

## Open Risks & Assumptions

- supabase-js may drop the stored session when an offline token refresh fails; Phase 3 verifies and patches `useOwnerSession` if needed.
- Device clocks decide "later edit"; acceptable for one owner, wrong by the skew between devices.
- iOS keeps Home Screen app storage separate from Safari and may evict it under storage pressure; `navigator.storage.persist()` is requested and the banner surfaces anything unsynced.

## Success Criteria (Summary)

- A task captured in airplane mode on the iPhone survives a force-quit and appears on the web after reconnecting.
- Every capture is visible in Today or List immediately, and anything not yet on the server is visibly marked.
- Typed dates and priorities are understood the way the owner expects, and can be overridden.
