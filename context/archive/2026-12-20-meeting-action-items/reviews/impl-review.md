<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Meeting Action Items

- **Plan**: context/changes/meeting-action-items/plan.md
- **Scope**: All 4 phases (full plan)
- **Date**: 2026-12-20
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 6 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

Automated checks, all run for this review: `db:reset` ok · `test:db` 461 pass · `test:functions` 120 pass · `npm test` 466 pass · `typecheck` ok · `expo lint` ok · `build:web` ok. Every Manual item in Progress is ticked and was confirmed by the owner.

## Findings

### F1 — Undo of a meeting task deletes it even after the owner worked on it, with no way back

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/ai-changes.ts:197-199, src/lib/sync-engine.ts (undoAi → removeTask), src/app/ai-activity.tsx:73
- **Detail**: `canUndo` treats a `created` row as undoable for as long as the task is live, whatever the owner has done since: edits, completion, or subtasks they added. Undo calls `removeTask`, which also deletes those subtasks. "Undo all N" on a meeting's group deletes every task from that meeting in one tap. AI activity shows no restore toast, unlike Delete on the "keep?" chip.
- **Fix A ⭐ Recommended**: Show "Changed since" instead of Undo once the owner has changed any field, completed the task or added a subtask, and offer `showUndo` → `restore` after an undo in AI activity.
  - Strength: Matches how field undos already behave ("Changed since") and puts back the safety net Delete has.
  - Tradeoff: The owner can no longer one-tap remove a task they edited; they delete it as a normal task instead.
  - Confidence: HIGH — the owner-sourced stamps are on every task (`fieldSource`).
  - Blind spot: The undo toast lives only on TaskScreen frames, so in AI activity it shows after going back.
- **Fix B**: Keep the current rule, and only add the restore toast to AI activity's undo.
  - Strength: Smallest change.
  - Tradeoff: A completed or heavily edited task can still be removed by one undo tap; the toast lasts 5 s.
  - Confidence: MED — depends on how often the owner uses Undo all.
  - Blind spot: None significant.
- **Decision**: FIXED via Fix A — `untouchedByOwner` (no owner-set field, open, no live subtasks) gates undo of a created task; AI activity shows "Changed since" otherwise and a restore toast after a delete.

### F2 — Re-read is offered before the meeting's first read, which leads to duplicate tasks

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/meeting-notes/[id].tsx:123-129
- **Detail**: The card hides Re-read only while the note is unsynced (`note.pending`), not while the server has yet to read it (`note.status === 'pending'`). Items added from Re-read at that point are not "existing", and the sweep's import then creates the same items again.
- **Fix**: Hide Re-read (showing "Its action items are being read.") while `note.status === 'pending'`.
- **Decision**: FIXED — Re-read hidden while `note.status === 'pending'`, with "Its action items are being read."

### F3 — A rejected Wispr client leaves Reconnect stuck

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/_shared/wispr.ts:196, supabase/functions/wispr-auth/auth.ts:49-53
- **Detail**: `invalid_client` and `unauthorized_client` are mapped to `WisprAuthExpired`, like `invalid_grant`. `startSignIn` reuses the stored client whenever its redirect URI is unchanged. If Wispr drops Kairos's registration, every Reconnect sends the dead `client_id`, and only deleting the row in `integrations.wispr_clients` by hand recovers.
- **Fix**: When refresh fails with `invalid_client` or `unauthorized_client`, also delete the stored client, so the next Connect registers again. `invalid_grant` keeps it, as the plan says.
- **Decision**: FIXED — migration 20261229130000_wispr_client_reset.sql: `wispr_mark_expired` also deletes the stored client on invalid_client/unauthorized_client (pgTAP wispr_client_reset.test.sql).

### F4 — One meeting Wispr keeps failing on stops all later meetings from being read

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/meeting-notes/sweep.ts:183-188
- **Detail**: `getMeeting` and `participants` for each new meeting have no try/catch of their own. An error aborts `readWispr`, `checked_through` never moves, and every run fails on the same meeting. This would happen with a meeting deleted in Wispr or one whose reply always errors. It shows as a failed job, but no later meeting is saved.
- **Fix**: Catch per meeting: skip it for this run and leave it in `holds`. After it has failed in, say, 6 runs (an hour), ledger it with whatever is known (title, the "couldn't fetch" text), so that the existing fallback task comes up and nothing is silently dropped.
  - Strength: Keeps the "nothing lost" rule: the owner is still shown the meeting through the fallback task.
  - Tradeoff: Needs a per-meeting failure count, either a small table or a jsonb on `wispr_connections`.
  - Confidence: MED — the shape of Wispr's errors for deleted meetings is not confirmed.
  - Blind spot: Whether a deleted meeting still appears in `search_meetings`.
- **Decision**: FIXED via Fix B — per-meeting catch in `readWispr`; a failing meeting is held for `FETCH_GRACE_MS` (1 h) after it ended, then saved without text, but only in a run where another meeting came back (otherwise it stays a Wispr error). The F8 rule turns its read into the fallback task.

### F5 — A token refresh race can leave Wispr "expired" while its tokens are fine

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/_shared/wispr.ts:521-533; supabase/migrations/20261229090000_wispr_connection.sql:168
- **Detail**: Suppose two runs refresh at once, for example the sweep and a Re-read. The loser gets `invalid_grant`; if it reads the store before the winner has saved, it calls `markExpired`. The winner's save (`p_connect=false`) does not set the status back, so the sweep stops reading Wispr until the owner reconnects.
- **Fix**: In `wispr_save_tokens`, a successful refresh also sets `status = 'connected'` (and clears `last_error`) when a connection row exists.
- **Decision**: FIXED — migration 20261229130000: a refresh save marks an expired connection connected again, and `wispr_mark_expired(owner, error, refused)` expires only while the refused token is still stored, so both orders of the race end connected (pgTAP + wispr_test).

### F6 — A meeting with no end time and no "finalized" flag holds the search window forever

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/meeting-notes/sweep.ts:165-169
- **Detail**: When `endedAt` is null and Wispr never marks the meeting finalized, the meeting stays in `holds` on every run, so `checked_through` stays at its start. Every run then pages from there; after about 500 newer meetings (`MAX_PAGES`), new ones would be missed. The contract says the start can fall back to the creation time, which suggests such meetings exist.
- **Fix**: With no end time, apply the 12 h give-up rule (`GIVE_UP_WAITING_MS`) from the start time.
- **Decision**: FIXED — `isSettled` gives up waiting 12 h after the start when there is no end time; the meeting counts from its start (sweep_test).

### F7 — Meeting notes sync to the device without any bound

- **Severity**: 💬 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Pattern Consistency
- **Location**: src/lib/meeting-notes.ts:124-125
- **Detail**: `keep: () => true` with no full-fetch filter, as the plan chose ("a few hundred per year"). Each row carries its summary and notes, up to 200 kB together, and every daily full fetch pulls them all. That costs Free-plan egress (5 GB a month) as the years add up. Its sibling `meetings.ts` bounds by date.
- **Fix A ⭐ Recommended**: Bound the full fetch to the last 90 days of `started_at` (plus notes still pending or failed); older notes load on the card by id.
  - Strength: Egress stays flat over time; it is the same shape as `meetings.ts`.
  - Tradeoff: The Meetings list shows only the last 90 days unless an "older" page is added.
  - Confidence: HIGH — the generic sync model supports per-entity filters.
  - Blind spot: Tasks linked to an older note show "From: a meeting" until that note is loaded.
- **Fix B**: Leave as planned and revisit when the note count grows (record it in follow-ups).
  - Strength: No change now; today's volume is tiny.
  - Tradeoff: The cost grows silently.
  - Confidence: MED.
  - Blind spot: None significant.
- **Decision**: FIXED via Fix A — `meetingNoteEntity` keeps and full-fetches `started_at` within `KEPT_NOTE_DAYS` (90), plus any note not done; the card says the device keeps 90 days.

### F8 — A meeting with an empty summary is marked done with no tasks and no notice

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/meeting-notes/extract.ts:207, sweep.ts:164-172
- **Detail**: The plan's "summary present" rule was replaced by the `finalized` rule, which is documented. Under it, a meeting read after the 12 h give-up with an empty summary and empty notes is marked `done` with 0 tasks, and no fallback task is created.
- **Fix**: Treat a Wispr meeting with empty summary and notes as a failed read, so that the third attempt creates the "Go through action items" task.
- **Decision**: FIXED (together with F4) — `processNotes` fails a note with no summary and no notes ("No meeting text from Wispr"), so the third attempt adds the "Go through action items" task.

### F9 — Some names reach the prompt outside the data wrapper

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/meeting-notes/extract.ts:84,87,93
- **Detail**: `ownerName` and attendee names and relationships come from Wispr (external invitees choose their own display names). They are put into the prompt outside `<meeting>` and without `asData`. The impact is limited: the result only creates undoable tasks.
- **Fix**: Pass those names through `asData` and move the attendee line inside `<meeting>`.
- **Decision**: FIXED — owner and attendee names (and relationships) go through `asData` on one line, with the attendee line inside `<meeting>` (extract_test).

### F10 — Small undocumented differences from the plan

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/functions/wispr-auth/index.ts:63-73; supabase/functions/meeting-notes/index.ts (process); supabase/functions/meeting-notes/reread.ts:98-101
- **Detail**:
  - Disconnect is `POST {action:'disconnect'}`, not `DELETE`, and Disconnect then Connect sets a new `connected_at`.
  - `{process}` reads any of the caller's pending notes, not only pastes.
  - Re-read replaces the stored summary and notes with Wispr's latest text, so the text the first read used is kept only in each task's quote.
  - Extra columns `meeting_notes.notes` and `shared`.

  All are reasonable; none is recorded in change.md.
- **Fix**: Add these to change.md under "Decisions during implementation".
- **Decision**: FIXED — recorded in change.md under "Decisions during implementation", with the rule changes from this triage and the new migration in the production checklist.
