---
date: 2026-12-15T10:42:26+0100
researcher: Claude (Opus 5.5)
git_commit: 6b9131fbc3df4e7b1df5850da765ca227e09a670
branch: main
repository: konporeba/kairos
topic: "What S-02 Organise tasks (FR-011) must build on and change"
tags: [research, codebase, tasks, sync, priority, supabase, organise-tasks]
status: complete
last_updated: 2026-12-15
last_updated_by: Claude (Opus 5.5)
---

# Research: What S-02 Organise tasks must build on and change

**Date**: 2026-12-15T10:42:26+0100
**Researcher**: Claude (Opus 5.5)
**Git Commit**: 6b9131f (pushed; permalink base `https://github.com/konporeba/kairos/blob/6b9131fbc3df4e7b1df5850da765ca227e09a670/`)
**Branch**: main
**Repository**: konporeba/kairos

## Research Question

Roadmap S-02 (FR-011): the owner can organise tasks in folders, lists and tags, with subtasks, checklists, and start/due dates that are all-day or timed with a duration, under one priority model — the Eisenhower quadrant derived from importance + urgency, where the owner's own marking always wins. What does the current code give us, what must change, and which decisions must be made before planning?

## Summary

- The app syncs **one entity, `tasks`**, with field-level "later edit wins" merging through a single RPC, `apply_task_changes`, and a device-side outbox. Nothing is generic. New entities (folders, lists, tags, checklist items) each need their own RPC, overlay and fetch, or the engine is generalised to `{entity, id, fields}` changes.
- `tasks` already has `due_date`, `due_time` and `priority` (0–3, None/Low/Medium/High). There are no columns for start date, duration, list, parent, tags, checklist, importance or urgency, and **nothing records who set a field** (owner vs AI), which S-04 and the hard rule "AI never overwrites what the owner set" need.
- **The priority model conflicts with FR-011.** S-01 shipped a flat 0–3 priority, "mapped 1:1 from the current task app". FR-011 and the PRD Business Logic require one model: the quadrant derived from importance + urgency. S-02 must replace it (migration of existing rows, parser `!` syntax, Today/List sort order, task row display).
- **Urgency is partly computed** in the PRD (deadline within ~2 working days, a hard client deadline, someone waiting on the owner), while importance is mostly a judgement. Storing owner inputs and deriving the quadrant fits that better than storing the quadrant.
- There is already a **task detail screen** (`src/app/task/[id].tsx`) editing title, date/time and priority. The new fields belong there; lists need a place in navigation (the List tab or a new screen).
- **Sync costs grow** with every new entity: each sync ends with a full paged refetch. On Supabase Free (5 GB egress/month), incremental fetch is due "before or with S-03"; S-02 is the natural time if it adds per-table fetches.
- Lessons from S-01's review apply: no cross-field CHECK constraints (normalise in the RPC and mirror in `applyChanges`), every new table needs RLS + pgTAP cross-owner tests, and the device store has no schema version.

## Detailed Findings

### Database (supabase/migrations)

- `tasks` (`20261214200000_tasks.sql:6-21`): client-generated uuid `id`; `owner_id` default `auth.uid()`; `title` non-blank; `raw_input`; `due_date date`; `due_time time` with check `tasks_due_time_needs_date`; `priority smallint 0..3` (:13); `completed_at`, `deleted_at` (soft delete only); `captured_at`; `field_edited_at jsonb` (per-field device edit time); `created_at`, `updated_at`. Index `(owner_id, deleted_at, completed_at)` (:23). RLS select/insert/update for the owner, no delete policy (:28-44). No `updated_at` trigger or index.
- `apply_task_changes(changes jsonb)` (latest in `20261215090000_tasks_due_time_follows_date.sql:6-115`): `security invoker`, `search_path = ''`, execute granted to `authenticated` only. Change shape `{id, task_id, edited_at, fields}`. Whitelist `allowed` (:13-16) — unknown keys raise `22023`. Insert requires title, raw_input, captured_at; update applies a field only if its `edited_at` is strictly later (equal = no-op, so replays are idempotent). Each column has a hand-written `CASE` (:84-101); an empty date clears the time (:89-93).
- `owner_settings` (`20261213120000_owner_settings.sql`) holds `time_zone` and defines the shared `set_updated_at()` trigger function (:32-41), unused by `tasks`.
- Adding one task field touches ~9 places: SQL `allowed` + insert + CASE; TS `TaskFields`, `TaskRow`, `Task`, `FIELD_TO_KEY`, `taskFromRow`, `COLUMNS`, `applyChanges`; plus the test fake row (`task-sync.test.ts:41-55`).

### pgTAP tests (supabase/tests)

- Pattern: `begin; … select plan(N);` → fixture users `1111…` (owner) and `2222…` (other) → `set local role authenticated` + `request.jwt.claims` → `reset role; set local role anon` → final block as database owner checking nothing was tampered with → `finish(); rollback;`.
- `rls_guard.test.sql` fails if any public table lacks RLS or any view is not `security_invoker`.
- `tasks.test.sql` (plan 24) covers policies, stamping, idempotent replay, later-edit-wins, unknown field, blank title, date/time merge, no hard delete, cross-owner insert/update, anon. New tables copy this.

### Device store and sync (src/lib)

- `tasks.ts`: `Task` (:6-21), `TaskFields` (:26-35, server names), `TaskChange` (:38-43), `taskFromRow` (:58-71), `FIELD_TO_KEY` (:77-86), `applyChanges` overlay (:94-133, mirrors the server merge incl. the date/time rule at :128), selectors `todayTasks` (:167-183), `listTasks` (:189-204), `formatDue` (:210-226), `localDay` (:136).
- `task-store-core.ts`: per-owner keys `kairos.tasks.<owner>.{snapshot,outbox,quarantine,meta}` (:46); serialized write queue (:49-56); crash-safe quarantine (:105-127); **no schema version or migration** (:74). Backends: IndexedDB via `idb-keyval` on web, `expo-sqlite/kv-store` on native.
- `task-sync.ts`: every action is a field upsert — `capture` (:371-386), `update` (:387), `complete` (:388), `remove`/`restore` (:390-391). `editTime` (:150-160) is monotonic above existing stamps. `runOnce` (:256-316): send whole outbox in one RPC → merge returned rows → on data rejection resend one by one and quarantine refused changes → back-off 5 s/30 s/2 min → **full refetch** replacing the snapshot (session re-checked first). `isDataRejection` excludes `TRANSIENT_STATUSES` {401, 402, 403, 404, 408, 429} (:17-27).
- `task-sync-api.ts`: `COLUMNS` hard-coded (:12); fetch (:50-73) pages 500 rows ordered by id, open tasks plus completed/deleted in the last 7 days; 10 s timeout. No incremental fetch.
- `src/hooks/use-tasks.ts`: one engine per owner (:12-37), syncs on open, foreground and `online`; exposes state + actions via `useSyncExternalStore` (:47-61).

### Capture parser (src/lib/capture-parser.ts)

- Token kinds: date, time, priority (:6). Dates: today/tomorrow, weekdays, next week/next <weekday>, in N days/weeks, day-month forms, numeric D/M (:67-83). Times: am/pm, 24 h, "at N" (:85-93); a lone time means today if still ahead, else tomorrow (:134-137). Priority: `!`/`!!`/`!!!`, `!1-3`, `!low/med/high` → 0..3 (:95-100). `Priority = 0|1|2|3` is shared with the UI (:7).
- `#work` deliberately stays in the title (`capture-parser.test.ts:186-188`).

### UI (src/app, src/components)

- Routes: root Stack, gated by sign-in and Face ID (`app/_layout.tsx:26-62`); tabs Today (◉) and List (☰), text glyphs, no icon library (`app/(tabs)/_layout.tsx:15-36`); `app/task/[id].tsx` detail; `app/account.tsx`.
- `task-screen.tsx` frames Today and List (header + SyncBanner, ScrollView, UndoToast, CaptureBar pinned at the bottom).
- `task-row.tsx`: checkbox (`role="checkbox"` + `aria-checked`), title, due label, "○ Not synced", priority as `!`/`!!`/`!!!` (:10, :69-76).
- `capture-bar.tsx`: live parse chips with × to ignore a token (:53-73).
- Detail `TaskEditor` (`[id].tsx:73-213`): title; date quick picks (Today/Tomorrow/Next week/None) plus a typed phrase; typed time; priority radio None/Low/Medium/High (:17-22, `Choice` pill at :29-42, not exported); Save sends only changed fields (:97-116); Delete with undo toast (:118-126).
- Theme: `constants/theme.ts` (Colors, Fonts, Spacing 2–64, `MaxContentWidth` 800); `ThemedText`, `ThemedView`, `ThemedTextInput`, `ActionButton`. Confirm dialogs: `globalThis.confirm` on web, `Alert.alert` native (`sync-banner.tsx:21-31`).
- No modals, sheets, menus or native date/time pickers. Installed but unused: `@expo/ui`, `expo-symbols`, gesture-handler, reanimated.
- Accessibility: `role=` with `aria-*` (react-native-web 0.21 ignores `accessibilityState`), `accessibilityLabel`/`Hint`, `hitSlop` on small targets.

## Code References

- `supabase/migrations/20261214200000_tasks.sql:6-44` — tasks table, index, RLS
- `supabase/migrations/20261215090000_tasks_due_time_follows_date.sql:6-115` — current `apply_task_changes`
- `supabase/tests/tasks.test.sql` — pgTAP pattern to copy (plan 24)
- `src/lib/tasks.ts:6-226` — model, overlay, Today/List selectors, due label
- `src/lib/task-store-core.ts:19-127` — device store, outbox, quarantine
- `src/lib/task-sync.ts:17-27, 150-180, 256-333, 371-391` — rejection rule, edit time, sync loop, actions
- `src/lib/task-sync-api.ts:12, 50-73` — columns and full paged fetch
- `src/lib/capture-parser.ts:6-7, 67-100, 134-137` — tokens and priority syntax
- `src/app/task/[id].tsx:17-213` — detail editor
- `src/components/task-row.tsx:10, 25-76` — row, checkbox, priority marks
- `src/app/(tabs)/_layout.tsx:15-36` — tabs

## Architecture Insights

- **Field-level merge is the core contract.** Every field change carries a device edit time; server and device apply the same rule. Any rule that spans fields (time needs a date; start ≤ due; duration needs a time; a task can't be its own parent) must be a normalisation in the RPC *and* in `applyChanges`, never a CHECK that rejects — S-01 review F1 showed a rejecting CHECK blocks the outbox.
- **Soft deletes everywhere.** No delete policies; removing a list, tag or tag link must also be a timestamp field.
- **References may arrive before their target.** A task can point to a list or parent created in a later change of the same batch, or on another device. References must not reject a batch (no immediate FK failure); the RPC can apply all inserts before updates, use deferrable FKs, or drop FKs and treat dangling references as "no list" in the UI.
- **Two ways to model tags:** a `uuid[]` / `jsonb` column on `tasks` merges as one field (the whole tag set, last write wins) and needs no new sync entity; a `task_tags` join table is more relational but needs its own sync entity and soft deletes.
- **Provenance hook:** `field_edited_at` exists per field; a sibling per-field source (`owner` / `ai`) is the natural place for "owner set it by hand", which S-04 must respect. S-01 planned S-04 to add it with an `owner` backfill.

## Historical Context (from prior changes)

- `context/archive/2026-12-14-instant-quick-capture/plan.md:39` — lists/folders/tags deferred to S-02/S-04; `#work` stays in the title.
- `…/plan.md:40` and `plan-brief.md:24` — priority None/Low/Medium/High "maps 1:1 from the current task app for S-03"; "S-04 derives quadrants". This predates FR-011's single-model wording and conflicts with it.
- `…/plan.md:41` — no owner-vs-AI source yet; "S-04 adds the source column with an `owner` backfill".
- `…/plan.md:57` — dates are local calendar dates; "today" uses device-local time.
- `…/plan.md:181` — whole-snapshot reads were judged fine at hundreds of tasks.
- `…/plan.md:185` — S-03 import should write through `apply_task_changes` or set `field_edited_at`.
- `…/reviews/impl-review.md` F1 (cross-field CHECK broke merge → quarantine), F5 (paged fetch), F6 (monotonic edit times), F7 (cross-owner pgTAP tests).
- `context/foundation/prd.md:179` — urgent/important definitions; `:181` placement order Q1→Q2→Q3, Q4 suggested for deletion; `:87` priority must stay visible and easy to change; `:189` Q1 drives the streak rule.
- `context/foundation/infrastructure.md` § Supabase plan: Free — incremental fetch before or with S-03; 402 is an outage.
- Downstream consumers: S-03 imports lists, tags and active tasks from TickTick; S-04 auto-assigns list, tags, keywords and quadrant (keywords are separate from tags); S-05 plans by quadrant and time; S-08 Calendar/Kanban/matrix read these fields; S-10 recurrence; S-11 waiting-for feeds urgency; S-21 AI subtask proposals.

## Related Research

- No earlier `research.md` exists in `context/changes/` or `context/archive/`.

## Open Questions

Decisions for the owner before or during planning:

1. **Priority model.** Replace `priority 0–3` with owner-set importance and urgency (each yes / no / unset?) and a derived quadrant? How do existing rows and the `!`/`!!`/`!!!` syntax map (e.g. `!!!` = important + urgent)? Should urgency be computed from the due date (within ~2 working days) unless the owner marked it, or only owner-set in S-02 with computation arriving in S-04/S-05?
2. **Folders and lists.** One level of folders containing lists (TickTick-like), a task in exactly one list (or none = Inbox)?
3. **Subtasks vs checklists.** Subtasks as full tasks with `parent_id` (own dates, priority, completion) and checklist items as lightweight rows on a task? How deep may subtasks nest (one level)?
4. **Tags.** Flat or nested? Stored as a set on the task (simpler sync) or as a join table?
5. **Dates.** Start date + time, due date + time, duration in minutes; is a timed task without a duration allowed (default e.g. 30 min for planning)?
6. **Capture syntax.** Should quick capture learn `#tag` / `~list` / `^list` style tokens now (creating unknown lists/tags offline), or stay as it is until S-04 sorts automatically?
7. **Sync generalisation and egress.** Generalise the sync engine to several entities and move to incremental fetch (`updated_at` since last sync) in S-02, or keep per-entity copies and defer incremental fetch to S-03?
8. **Provenance.** Add the per-field owner/AI source now (all S-02 edits are owner-set) so S-04 starts from a clean contract, or leave it to S-04?
9. **Slice size.** FR-011 is large; should S-02 be planned in phases that ship separately (e.g. priority + dates first; lists/folders; tags; subtasks + checklists)?
