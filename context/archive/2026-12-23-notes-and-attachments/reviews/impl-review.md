<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Notes and Attachments

- **Plan**: context/changes/notes-and-attachments/plan.md
- **Scope**: Full plan (Phases 1–5 of 5)
- **Date**: 2026-12-23
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 7 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated checks run for this review, all passing:
- `npm run test:functions`: 248 tests.
- `npm run test:db`: 58 files, 951 tests.
- `npm test`: 849 tests.
- Typecheck, lint and `npm run build:web`.
- `ops/backup/test/run-tests.sh`: 52 checks.

All manual checks (1.x–5.x) were confirmed by the owner.

Documented deviations, all confirmed present:
- There is no `restore_note_version` RPC.
- Edits to an attachment's fixed fields are ignored.
- The Pi settings are named `KAIROS_S3_*` and `KAIROS_ATTACHMENTS_REMOTE`.
- The backup checks attachments by name, not by count.
- The restore check loads auth and storage policies after the app schema. This fixes a breakage left by S-18.
- `sync.copy_missing_subtasks` doesn't copy notes.

## Triage (2026-12-23)

- Fixed: F1 (Fix A), F2, F3, F4 (Fix A), F5, F7, F8, F9
- Accepted: F6
- Skipped: F10

## Findings

### F1 — The 1-day orphan rule can delete a file whose row is still in the device's outbox

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/attachments-purge/purge.ts:10, src/lib/attachment-queue-core.ts:145-146
- **Detail**:
  1. The queue uploads the file, queues the row in the sync outbox, and deletes its local copy at once.
  2. If the device then stays offline or closed for more than 24 h, the purge sees a file with no row and deletes it.
  3. The late row is then refused ("file is not uploaded") and set aside.
  4. The attachment is lost on every device: visibly, but for good.
- **Fix A ⭐ Recommended**: Raise `ORPHAN_AFTER_MS` to 30 days, the same as the restore window.
  - Strength: A one-line change. It covers any realistic offline gap, and the extra storage is only uploads that never got a row (rare).
  - Tradeoff: Stray files take up to 30 days to go.
  - Confidence: HIGH — the outbox is durable, so a row arrives eventually.
  - Blind spot: An outbox lost entirely (site data cleared) still leaves a stray file, which is then correctly cleaned up after 30 days.
- **Fix B**: Keep the local copy until the server has the row, and re-upload if the row is refused for a missing file.
  - Strength: The file survives whatever the server does.
  - Tradeoff: The queue needs to see sync results; more code and more tests.
  - Confidence: MED — it touches the sync engine's result handling.
  - Blind spot: How the outbox reports a set-aside change to the attachment queue.
- **Decision**: FIXED (Fix A): ORPHAN_AFTER_MS raised to 30 days; purge test and docs updated

### F2 — The purge can finish without writing its job_runs row

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/attachments-purge/purge.ts:99 (also :71)
- **Detail**:
  - `markPurged` runs outside the batch try/catch. If it throws, the `logRun` loop never runs.
  - If reading the facts fails, no row is written either.
  - AGENTS.md asks every job to write an ok or failed row. `send-reminders` handles this by writing a failed row per owner, then rethrowing.
- **Fix**:
  - Count a `markPurged` failure as a failed batch, so the `logRun` loop always runs.
  - When the facts can't be read, write a failed row for the owners, read from `auth.admin.listUsers`.
- **Decision**: FIXED: marking failures count as a failed batch; unreadable facts give every owner a failed run (2 new tests)

### F3 — search_tasks returns every result's full notes, which go into the chat's context

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/kairos-mcp/tools.ts:111-114
- **Detail**: `search_tasks` returns up to 100 tasks, each with notes of up to 20,000 characters. Through `task-chat`, all of it goes into the model's context. A broad search over long notes could overflow the context or push the cost up. MCP clients get the same large payloads.
- **Fix**: In `search_tasks` results, cut notes to 2,000 characters (`promptNotes`) and add `notes_truncated: true` when cut. `get_task` keeps the full text, and the tool description says so.
  - Strength: Keeps the payload bounded and reuses the helper from Phase 4.
  - Tradeoff: A tool needs one more `get_task` call to read a long note.
  - Confidence: HIGH.
  - Blind spot: None significant.
- **Decision**: FIXED: search_tasks cuts notes to 2,000 characters with notes_truncated; get_task keeps the full text (1 new test)

### F4 — Notes go into the research prompt, which searches the web

- **Severity**: 💬 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/task-research/research.ts:152
- **Detail**: The plan asked for this (Phase 4). But notes may hold pasted email or meeting text, and the research model writes web search queries from its prompt, so parts of a note could reach a search provider. The PRD guardrail says that content is "never shared".
- **Fix**: Add a rule to the research system prompt: notes are background only, and their names, numbers and quotes must never go into a search query.
  - Strength: Keeps the useful context and fits the PRD privacy guardrail.
  - Tradeoff: It relies on the model following the rule.
  - Confidence: MED.
  - Blind spot: Whether the owner would rather leave notes out of research altogether.
- **Decision**: FIXED (Fix A): research rules say notes are private background, never in search queries (1 new test)

### F5 — Pasting past 20,000 characters is cut without telling the owner

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/task-notes.tsx:31
- **Detail**: `onChangeText` cuts the text to `NOTES_MAX`, and the cut-off part disappears with no message. Elsewhere, the server refuses over-long notes rather than cutting them.
- **Fix**: When a change arrives longer than the limit, show "Notes are at most 20,000 characters: the end of the pasted text was left out." under the field.
- **Decision**: FIXED: the field cuts in onChangeText (no maxLength, which cut pastes silently on web) and says the end was left out

### F6 — Marking rows purged doesn't re-check that they are still removed

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270117120000_attachment_purge_job.sql:48
- **Detail**: Suppose an Undo restores the row in the seconds between reading the facts and marking. The restored row is still marked purged, and its file is already deleted. The window is tiny: a file removed over 30 days ago, at 03:30 UTC.
- **Fix**: Accept it as is, or limit the update to rows still removed or of deleted tasks (a new migration).
- **Decision**: ACCEPTED: guarding the mark would leave a restored row pointing at a deleted file (worse); marking it purged keeps the devices consistent. The window is seconds, at 03:30 UTC, on files removed over 30 days ago.

### F7 — List reads now fetch every task's notes

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/kairos-mcp/tools.ts:24, supabase/functions/_shared/agent-deps.ts:32
- **Detail**: `TASK_COLUMNS` includes `notes`, so `list_tasks`, `day_plan` and the other reads through `tasks()` (up to 200 rows) fetch all notes, and `publicTask` then drops them. This uses database egress on the Free plan's 5 GB a month.
- **Fix**: Use a list column set without `notes`. Only `get_task`, `search_tasks` and the repeat copy select notes.
- **Decision**: FIXED: TASK_LIST_COLUMNS (no notes) for list and day-plan reads; tasksByIds keeps TASK_COLUMNS (1 new test)

### F8 — The server's merge doesn't refuse note edits from the app's own AI

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/migrations/20270117090000_task_notes.sql:341-345
- **Detail**: The plan says the AI features never write notes. Nothing writes them today, but `sync.apply_task_change` would accept `notes` with source `ai` and only label the version 'ai'. The AI tools are unaffected: they write as the owner through `apply_agent_changes`.
- **Fix**: In a new migration, skip `notes` when the source is `ai`, as is done for other owner-only fields, and add a pgTAP case.
- **Decision**: FIXED: migration 20270117130000_notes_owner_only.sql refuses notes with source 'ai' (22023, as for other owner-only fields); pgTAP notes_owner_only.test.sql (4)

### F9 — Pi backup: the attachment mirror is plain text, and a late backup can race the purge

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: ops/backup/kairos-backup.sh (attachments mirror and check), context/foundation/infrastructure.md
- **Detail**:
  - The database dumps are age-encrypted on the Pi, but the attachment mirror is not. This is documented in ops/backup/README.md but not in infrastructure.md's risk register.
  - A catch-up run (systemd `Persistent=true`) after 03:30 UTC could dump a file the purge then deletes. The per-name check would then fail that night's backup as a false alarm.
- **Fix**:
  - Add a sentence to infrastructure.md.
  - Make the check ignore names that are missing from the bucket's current listing as well as from the mirror.
- **Decision**: FIXED: the check skips (and logs) files gone from the bucket since the dump; a file the bucket still has but the mirror lacks fails it (fake-rclone scenario); infrastructure.md notes the plain-text mirror on the Pi. Backup tests: 54 checks

### F10 — No component-level test for the attachments list

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/__tests__/attachments.test.ts:92-115
- **Detail**: The plan asked for Jest tests of the task-attachments states. They are tested through pure helpers (`queuedLabel`, `canAddAttachment`, `storageSummary`) because the repo has no React Native testing library. This was reported during Phase 3.
- **Fix**: Accept it as is, or add a rendering library in a separate change.
- **Decision**: SKIPPED: helper-level tests accepted; no React Native rendering library for now
