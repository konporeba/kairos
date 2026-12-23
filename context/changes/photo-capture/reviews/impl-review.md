<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Photo Capture Implementation Plan

- **Plan**: context/changes/photo-capture/plan.md
- **Scope**: Phases 1–4 of 4 (full plan)
- **Date**: 2026-12-23
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 5 warnings, 5 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | WARNING |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

Automated checks (re-run 2026-12-23, after 17:00 CET): `npm run test:functions` 275 passed; `npm test` 866 passed; typecheck and lint pass; PR #24 CI checks and preview pass. `npm run test:db` passes on every photo-capture file (`photo_readings`, `apply_photo_reading`) but FAILS on two files the change didn't touch (see F5).

Disclosed deviations were checked and are safe: title and dates go through `sync.apply_task_change` as `ai`; the `already_applied` early return; `finish_photo_reading` accepting `queued`; the photo wait under `p_force`; the placeholder using the device's date; refusing GIFs; `pick-photo.ts`; the `photo_reading_usage` table. The redefined `apply_task_change`, `apply_task_attachment_change` and `claim_ai_sort` keep every earlier rule. RLS and "no tool tokens" are on both new tables, grants are correct, and logs hold no image bytes or note text.

## Findings

### F1 — AI sort waits a full day for a photo capture that never gets a reading

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270118100000_apply_photo_reading.sql:273-278 (with src/hooks/use-attachments.ts:106-111)
- **Detail**: `claim_ai_sort` skips a photo capture under a day old unless a `new` reading is done or failed. If no reading row exists at all, the task gets no list, tags or priority for 24 h, against the 10-second sort requirement. This happens when:
  - `queue.add` fails after the task is saved ("Task saved, but the photo wasn't attached");
  - the photo is removed before it syncs;
  - the server refuses the attachment row.

  The task is never lost.
- **Fix A ⭐ Recommended**: Wait only while a `new` reading exists and is queued or running (`exists (… r.status in ('queued','running'))`), in a new migration redefining `claim_ai_sort`.
  - Strength: Covers every no-reading path at the source, with a one-condition change.
  - Tradeoff: If the sort request reached the server before the attachment row, the task would sort before its reading. The sync engine pushes the attachment row in the same or an earlier push, so this should not happen, but it needs checking.
  - Confidence: MED — the push order is not yet verified.
  - Blind spot: Push ordering when the upload is slow and the task row syncs first.
- **Fix B**: Clear `capture_kind` on the task when attaching the photo fails on the device.
  - Strength: Keeps the server rule as tested.
  - Tradeoff: Misses the remove-before-sync and server-refusal cases, and `capture_kind` is insert-only, so this needs a new write path.
  - Confidence: LOW — conflicts with the insert-only design.
  - Blind spot: Offline captures.
- **Decision**: FIXED (Fix A, adapted). The task row reaches the server before its upload, so "wait only while queued/running" would have sorted every capture before its reading. Instead: wait while a 'new' reading is queued or running, and while no reading exists yet for 30 minutes from `tasks.created_at`. New migration `20270118120000_photo_sort_wait.sql`, plus 3 pgTAP tests.

### F2 — A reading that applied but didn't finish is read again, or shown as failed

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/read-photo/handler.ts:88-95; supabase/migrations/20270118090000_photo_readings.sql:630-633
- **Detail**: If `finish_photo_reading` throws after a successful apply, the reading stays running.
  - At attempt 1, the sweep reclaims it after 3 minutes and makes a second vision call, which the apply then discards with `already_applied`.
  - At attempt 2, the stale branch marks it failed with "didn't finish in time". The owner sees "Couldn't read the photo" although the task already has the changes, and Try again spends another call for nothing.

  Related: the notes "owner edited since the reading started" check uses `claimed_at`, which a reclaim refreshes.
- **Fix**: Before downloading, check for `ai_changes` rows with `batch_id = reading.id` and finish such readings as done. In the sweep's stale-fail branch, mark readings with an applied batch `done` instead of `failed`.
  - Strength: Reuses the batch_id = reading id rule already behind `already_applied`.
  - Tradeoff: One extra query per reading, plus a migration for the sweep branch.
  - Confidence: HIGH — the batch id is already the idempotency key.
  - Blind spot: How often finish actually fails in production (likely rare).
- **Decision**: FIXED in SQL rather than the function. `claim_photo_reading` (new migration `20270118130000_photo_reading_applied.sql`) first closes as done every queued or stale-running reading whose `ai_changes` batch exists, so it is neither read again nor failed. The AI sort sweep then sorts the task. 3 pgTAP tests.

### F3 — The polling window starts when the screen opens, not when the reading starts

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/photo-reading.tsx:25, 52-64
- **Detail**: `pollUntil` is set on mount and reset only by Try again. Suppose a photo task is open offline, or while the upload waits, and the reading appears more than 3 minutes later. The component computes `left = 0`, never polls, and shows "Reading the photo…" with "This is taking a while" until the screen is reopened. The plan says to poll for up to 3 minutes while a reading is active.
- **Fix**: Reset `pollUntil` and `stalled` when `active` turns from false to true.
- **Decision**: FIXED. The polling window now starts when the reading becomes queued or running; Try again bumps a round counter for a fresh window.

### F4 — The placeholder title is sent to the model as the owner's note

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/functions/read-photo/handler.ts:79
- **Detail**: In `new` mode the note is `raw_input`. With no typed note, that is "Photo from 23 Dec", fenced in `<note>` as though the owner wrote it. The prompt asks the model to use the owner's words and to follow the note's language, so the placeholder can push the title toward English or toward the placeholder itself.
- **Fix**: Send an empty note when `raw_input` equals the placeholder. Mark placeholder captures explicitly, or match `photoCaptureTitle`'s pattern.
- **Decision**: FIXED. `ownerNote()` in read-photo/handler.ts sends an empty note when raw_input is the "Photo from <d Mon>" stand-in, and read.ts then says the owner typed no note. One Deno test added.

### F5 — test:db fails after 17:00 local time on two reminder test files the change didn't touch

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/follow_up_push.test.sql (tests 1, 3), supabase/tests/reminder_job.test.sql (tests 2-3, 7-8, 12)
- **Detail**: These tests run against `now()`. After `work_end`, which defaults to 17:00 (supabase/migrations/20270101100000_wrap_up_push.sql:94), they also claim the owner's wrap-up push, so they see one row more than expected. The same suite passed earlier today, and this change adds no reminder or wrap-up code, so the failure predates it. "All pass before a task is done" still fails at evening hours, though.
- **Fix**: In both test files, set the seeded owner's `work_end` to `23:59`, or exclude `wrap_up` rows from the asserted queries. Do this as a separate `fix:` commit.
- **Decision**: FIXED differently. The cause was not the clock in the test: the local stack's own pg_cron had claimed a real 17:00 wrap-up for the seeded owner, and both tests assumed `reminder_sends` starts empty. Both files now `delete from public.reminder_sends` at the start, inside the rolled-back test transaction. test:db: 61 files, 1031 tests, PASS. This predates photo-capture, so it should be committed as a separate `fix:`.

### F6 — Every provider error counts as "AI service unavailable"

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/read-photo/handler.ts:80-85
- **Detail**: `claudeError` maps every `APIError` to `ProviderError`, including a 400 for a photo Claude rejects. Such a photo gets a second attempt, shows "The AI service was unavailable", and marks the sweep's `job_runs` row failed, which raises the job-health warning.
- **Fix**: Treat 4xx responses other than 401, 403 and 429 as `UnreadableError`.
- **Decision**: FIXED. `readPhoto` turns a Claude 4xx (except 401/403/408/409/429) into `UnreadableError("The AI couldn't open this photo.")`, so the reading fails at once with no retry and no job-health warning. One Deno test added.

### F7 — Defence in depth: the image-only and photo-capture rules are enforced in one place each

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270118090000_photo_readings.sql:383, 429; 20270118100000_apply_photo_reading.sql:105-112, 229
- **Detail**: `grant insert (read_mode)` plus the owner-insert RLS let a direct PostgREST insert set `read_mode` on a non-image. `photoProblem` still fails such a file without calling Claude. Separately, `mode 'new'` may replace the title and add "keep?" on any task, not only on one with `capture_kind = 'photo'`. Only the owner can reach either path.
- **Fix**: Add a table check, `read_mode is null or mime_type in ('image/jpeg','image/png','image/webp')`, and add `and v_task.capture_kind = 'photo'` to the new-mode title and keep branches.
- **Decision**: FIXED. Migration `20270118140000_photo_reading_guards.sql` adds a table check (read_mode only on JPEG/PNG/WebP). The queue trigger turns a `new` reading on a task not captured as a photo into `add`, which is smaller than redefining apply_photo_reading. Note: the owner can't insert attachments directly anyway (column grants refuse it), so the table check guards writers other than the sync function. 2 pgTAP tests.

### F8 — The Storage download has no timeout, and the 4 MB limit is checked only on the server

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/read-photo/deps.ts:49-53; src/hooks/use-attachments.ts:81-86
- **Detail**: Only the 150 s wall clock and the 3-minute stale reclaim stop a hung download. A photo over 4 MB saves, then fails with "too large to read"; the 2400 px compression makes this unlikely. Open question: Claude's per-image limit may count base64 bytes (4 MB becomes about 5.6 MB once encoded). read-calendar already used the same limit.
- **Fix**: Add `AbortSignal.timeout(20_000)` to the download, check `MAX_IMAGE_BYTES` in `preparePhoto`, and confirm the image limit in the current Claude docs.
- **Decision**: FIXED. The Storage download gives up after 20 s and is retried. `readProblem()` in src/lib/photo-capture.ts refuses a photo over 4 MB on the device before anything is saved (1 Jest test). Checked the Claude docs (vision page, 2026-12-23): the per-image limit on the Claude API is 10 MB, counted base64-encoded, so 4 MB decoded (about 5.6 MB encoded) is inside it. The server limit stays.

### F9 — AI activity doesn't show what a notes append added

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/ai-changes.ts (`describeValue('notes')`)
- **Detail**: Notes values show their first 80 characters. For an append, before and after begin with the same owner text, so the row looks unchanged.
- **Fix**: For notes, show the text added at the end (after minus the before prefix) when after starts with before.
- **Decision**: FIXED. `appendedNotes()` in src/lib/ai-changes.ts: when a notes change only appended, AI activity shows `Notes: added “…”` (first 80 characters) instead of two identical prefixes. Tests are in agent-tools.test.ts.

### F10 — Progress 4.1 is ticked before the production web deploy; the Vault secret and roadmap are outstanding

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: context/changes/photo-capture/plan.md:459
- **Detail**: PR #24 is open and green, but the web version deploys only on merge to `main`. The production Vault secret `kairos_read_photo_url` has to be added by the owner; until then the `photo-reading` job writes failed runs, and only the device fast path reads photos. `context/foundation/roadmap.md` still holds the uncommitted S-14 → in-progress flip, which was already dirty before this change.
- **Fix**: Merge PR #24, add the Vault secret (SQL in supabase/README.md § Photo capture), confirm one `ok` `photo-reading` run, and commit roadmap.md yourself.
- **Decision**: ACCEPTED. Owner steps: merge PR #24; push the 3 review-fix migrations (20270118120000, 130000, 140000) to production; add the Vault secret; commit roadmap.md.

## Triage summary (2026-12-23)

- Fixed: F1 (adapted Fix A), F2, F3, F4, F5 (different cause than reported), F6, F7, F8, F9
- Accepted: F10 (owner steps)
- After the fixes: `npm run test:db` PASS (61 files, 1033 tests), `npm run test:functions` 277 passed, `npm test` 867 passed, typecheck and lint clean.
