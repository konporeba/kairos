# Notes and Attachments Implementation Plan

## Overview

Roadmap S-15 (PRD FR-013): the owner can add notes and attachments to a task. Notes are plain text with clickable links, kept in a note history whenever they are overwritten. Attachments are images (compressed on the device), PDFs and common office/text files, stored in a private Supabase Storage bucket — the app's first file storage — within the Free plan: 10 MB per file, storage used shown on Account. Removed files and files of deleted tasks are purged after 30 days by a scheduled job, and the Pi backup mirrors the bucket so it stays the only backup.

## Current State Analysis

- **No notes anywhere.** `public.tasks` (`supabase/migrations/20261214200000_tasks.sql:6-20`) has `title` and `raw_input` (the original capture text) only. Nothing in the client (`src/lib/tasks.ts:18`), the task screen (`src/app/task/[id].tsx`), search, the AI functions or the MCP tools knows a notes field.
- **Sync is field-level "later edit wins".** `sync.apply_task_change` (latest in `supabase/migrations/20270111100000_research_hint.sql`, allowed list `:28-34`) keeps the edit with the later `field_edited_at`; a stale edit is dropped without trace. The checklist (`tasks.checklist jsonb`, `20261215230000_subtasks_checklists.sql:9-24`) is the precedent for a whole-value field.
- **Repeat copies are made on the device.** `nextCopy` in `src/lib/sync-engine.ts:402-` builds the next occurrence (title, raw_input, dates…) with `repeat_of`; the MCP tools have their own copy path in `supabase/functions/kairos-mcp/repeat.ts:12-66`. A partial unique index keeps one live copy per original (`20261226090000_repeating_tasks.sql`).
- **No file storage.** Storage is enabled (`supabase/config.jsonc:134-147`, `file_size_limit: 50MiB`) but no bucket exists and no code calls `.storage.from(`. The only storage SQL is the restrictive `"no tool tokens"` policy on `storage.objects` (`20270113090000_agent_access.sql:98-99`), checked by one assertion in `supabase/tests/tool_token_guard.test.sql`; `rls_guard.test.sql` and the tool-token loop only enumerate `public` tables.
- **Image handling exists once.** `src/components/calendar-import.tsx` uses `expo-image-picker` and `expo-image-manipulator` (new API: `ImageManipulator.manipulate(uri).resize(...)`, `renderAsync()`, `saveAsync`) at 1600 px / JPEG 0.7 and never stores the image. `expo-document-picker` is not installed.
- **Sync entities.** `EntityName` (`src/lib/sync-model.ts:11`) lists every synced table; adding one follows `time_entry` / `goal`. Incremental fetch by `(updated_at,id)` (`src/lib/sync-api.ts`).
- **Scheduled jobs** are pg_cron → `net.http_post` to an edge function with Vault secrets `<fn>_url` + `kairos_cron_secret`, writing `job_runs` ok/failed (pattern: `jobs.research_sweep`, `20270111090000_research.sql:414-`), and listed in `JOBS` (`src/lib/job-health.ts:23-40`).
- **Backup is database-only.** `ops/backup/kairos-backup.sh` dumps roles/schema/data (`:145-156`; `PLATFORM_SCHEMAS="auth,storage"` so `storage.objects` metadata is in the dump), encrypts with age, mirrors dated folders to Drive (`:228-234`), and verifies a restore (`:161-197`). Files in Storage are never copied. `RESTORE.md:34,51` already anticipates S-15.
- **Service worker** (`scripts/build-sw.mjs:148-161`) ignores cross-origin requests, so signed Storage URLs and `blob:` URLs pass through untouched.
- **AI write path.** `public.apply_agent_changes` allows `agent_fields` (`20270113090000_agent_access.sql:224-228`); kairos-mcp `TASK_COLUMNS` (`kairos-mcp/tools.ts:24-25`) is shared by `task-chat` (`_shared/agent-deps.ts`). AI sort reads title + raw_input (`ai-sort/sort.ts:201,219`), research and breakdown likewise.
- **Search** runs on the device (`src/lib/search.ts:28,41-53`) and in SQL (`public.search_completed_tasks`, `20270112090000_task_search.sql`; `public.agent_search_tasks`, `20270114090000_agent_search.sql`), with `sync.search_words` as the shared tokenizer.
- **Account** (`src/app/account.tsx:113-155`) stacks self-contained section components.

## Desired End State

On any task the owner can:

- write notes (multi-line plain text, up to 20,000 characters); links in notes open in the browser; if a note is overwritten — by an edit on another device, a stale offline edit, or an AI tool — the earlier text is listed under "Earlier versions" and can be restored;
- attach a photo, screenshot, PDF or office/text file; photos are resized to a 2400 px long side and saved as JPEG ~0.8 before upload; files over 10 MB, of an unsupported type, or that would take storage past 1 GB are refused with a clear message; a file added offline shows "Waiting to upload" and uploads when back online;
- open an attachment (online), remove it, and undo the removal;
- find a task by words in its notes or attachment names (device search, completed-task search, AI tools' `search_tasks`);
- see on Account how much storage attachments use, with a warning from 800 MB.

A repeating task's next occurrence carries the notes and the same attachments (no re-upload). The owner's AI tools and the in-app chat read and edit notes (logged in `ai_changes`, undoable) and see attachment names, types and sizes, never contents. AI sort, research and breakdown read notes as context. A nightly job (`attachments-purge`, in `JOBS`) deletes files no live task has used for 30 days. The nightly Pi backup mirrors the bucket incrementally and encrypted, and its restore check counts files.

Verify: all automated suites pass (`npx expo lint`, `npm run typecheck`, `npm test`, `npm run test:db`, `npm run test:functions`, `npm run build:web`, backup tests), plus the manual checks per phase on the iPhone Home Screen app and the web.

### Key Discoveries:

- A stale note edit is dropped inside `sync.apply_task_change` before any `update` — a trigger alone would never see it (see Critical Implementation Details).
- `storage.objects` deletes must go through the Storage API (service role), not SQL, so purging needs an edge function, like other jobs.
- Supabase image transformations are Pro-only: no server thumbnails; attachments list as name/type/size and download only on tap (egress).
- The tool-token restrictive policy on `storage.objects` already exists; the new owner policies are permissive and add to it, so tool tokens stay refused.
- `idb-keyval` is already a dependency (web local store), suitable for queued file blobs.

## What We're NOT Doing

- No rich text or markdown rendering — plain text with link detection only.
- No offline viewing or caching of attachment files; the attachment list shows offline, opening needs a connection.
- No server-side thumbnails or image transformations (Pro-only); no inline image previews in lists.
- No AI reading of attachment contents, and no AI adding or removing attachments.
- No attachments on lists, projects or meeting notes — tasks only.
- No data export (PRD NFR) — separate future work; S-15 adds nothing to hook into.
- No photo-to-task capture (S-14); it will reuse this slice's compression and upload code.
- No native-build file handling (native is deferred); on native, offline adds are refused rather than queued.
- No merge of concurrent note edits — later edit wins, the other is kept in history.

## Implementation Approach

Notes first (smallest end-to-end value, no storage), then attachment data and security in the database, then the app experience, then AI access, then the purge job and backup. Attachments are a single synced table, `task_attachments`, one row per task↔file link; a repeat copy gets new rows pointing at the same `file_path`, so files are shared without a second table. A file is uploaded before its row is queued, so no device ever sees a row whose file is missing. Purging works on `file_path`: once every row using a path has been removed (or its task deleted) for 30 days, the job deletes the object and marks the rows `purged_at`.

## Critical Implementation Details

- **Note history must catch the losing edit, not just the replaced value.** In `sync.apply_task_change`, when a change carries `notes`: if it wins, write the current (old) notes to `task_note_versions` before updating; if it loses the edit-time comparison and its text differs from the stored text, write the *incoming* text as a version instead. Do this in the function (and in `apply_agent_changes`, which updates notes directly), not with an `after update` trigger, which never fires for a dropped edit. Skip empty texts and exact duplicates of the newest version; keep the newest 20 per task.
- **Upload, then row.** The device uploads the object to `attachments/<owner_id>/<file_id>` first and enqueues the `task_attachments` insert only after the upload succeeds. A queued (offline) file lives in IndexedDB until then and is shown from the local queue, not as a synced row. If the row insert is quarantined, the object is orphaned and the purge job removes it (objects with no row older than 1 day).
- **Repeat link copy runs on the server.** An `after insert` trigger on `tasks` where `repeat_of is not null` copies the original's live `task_attachments` rows to the new task (new ids, same `file_path`). The device's copy code only copies `notes`. The partial unique index already prevents double copies, so the trigger fires once per live copy.
- **Storage policies scope by folder.** Owner policies on `storage.objects` use `bucket_id = 'attachments' and (storage.foldername(name))[1] = auth.uid()::text`; insert and select only for the owner — no update, and delete only by the purge function (service role). The bucket sets `public = false`, `file_size_limit = 10485760` and `allowed_mime_types`, so the 10 MB and type rules hold even if the client is bypassed.

## Phase 1: Notes End to End

### Overview

Notes on a task: database column, merge, note history, editor with clickable links and an "Earlier versions" view, copied to repeat occurrences, and searchable.

### Changes Required:

#### 1. Notes column, merge and history

**File**: `supabase/migrations/20270117090000_task_notes.sql`

**Intent**: Add `tasks.notes` and let the sync merge carry it; keep every overwritten or losing note text.

**Contract**: `tasks.notes text not null default ''` with `check (char_length(notes) <= 20000)`. `create or replace sync.apply_task_change` with `notes` added to the allowed list and the history rule from Critical Implementation Details. New table `public.task_note_versions (id uuid pk, owner_id uuid default auth.uid(), task_id uuid not null, notes text not null, source text check in ('replaced','lost_edit','ai'), created_at timestamptz default now())`, index `(task_id, created_at desc)`; RLS owner select only (writes come from security-definer functions), plus the restrictive `"no tool tokens"` policy. `public.restore_note_version(p_version uuid)` returns nothing and sets the task's notes through the normal owner edit path (so the current text becomes a version too). Not a synced entity: fetched on demand.

#### 2. Search over notes (server)

**File**: `supabase/migrations/20270117090000_task_notes.sql` (same migration)

**Intent**: Completed-task search and the AI tools' search match note words.

**Contract**: `create or replace` `public.search_completed_tasks` and `public.agent_search_tasks` so their word set includes `sync.search_words(notes)`; signatures unchanged.

#### 3. Client model and sync

**Files**: `src/lib/tasks.ts`, `src/lib/sync-engine.ts`, `src/lib/search.ts`

**Intent**: `Task.notes` flows through parse, field map, select string, normalisation (older stored rows default to `''`), repeat copies and device search.

**Contract**: `Task.notes: string`; `taskEntity.fieldToKey` gains `notes`; `nextCopy` copies `notes: source.notes`; `SearchField` gains `'notes'` (ranked after title and capture text).

#### 4. Notes on the task screen

**Files**: `src/components/task-notes.tsx` (new), `src/components/note-history.tsx` (new), `src/app/task/[id].tsx`

**Intent**: A multi-line notes field under the title, saved with the form's `collect()`/`save()` diff like other fields; when not focused, URLs render as tappable links (reuse `isWebUrl` / `Linking.openURL`). "Earlier versions" opens a list (date, source, first lines) fetched from `task_note_versions`, each with Restore; offline it says it needs a connection. A counter appears near the 20,000-character limit.

**Contract**: `TaskNotes({ value, onChange })`; link detection in a pure helper `src/lib/note-links.ts` (`splitLinks(text): Array<{ text, url? }>`), unit-tested.

#### 5. MCP repeat copy

**File**: `supabase/functions/kairos-mcp/repeat.ts`

**Intent**: A repeating task completed through an AI tool copies notes like the device does.

**Contract**: `notes` added to the copied fields.

### Success Criteria:

#### Automated Verification:

- pgTAP passes, including new `supabase/tests/task_notes.test.sql`: notes round-trip, 20,000-char limit, winning edit stores the old text, losing (stale) edit stores the incoming text, duplicates and empties skipped, 20-version cap, restore, RLS and tool-token refusal on `task_note_versions`, both search functions match note words: `npm run test:db`
- Jest passes, including sync-engine "saves notes as one field", repeat copy carries notes, older rows default to empty notes, `note-links` and device search over notes: `npm test`
- Edge-function tests pass (repeat copy carries notes): `npm run test:functions`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On the web, writing a note with a link saves it, and the link opens in a new tab
- Editing the same note offline on the iPhone and then on the web leaves the later text, and the other text shows under Earlier versions and can be restored
- Completing a repeating task with notes gives the next occurrence the same notes
- Search finds a task by a word that appears only in its notes

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Attachment Storage and Data

### Overview

The private bucket, its owner-only policies, the `task_attachments` table and sync entity, repeat linking and attachment-name search — all proven by database tests before any UI exists.

### Changes Required:

#### 1. Bucket and storage policies

**File**: `supabase/migrations/20270117100000_task_attachments.sql`

**Intent**: Create the private `attachments` bucket with server-enforced size and type limits, and owner-only access by folder.

**Contract**: `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)` — `public false`, `10485760`, types: `image/jpeg, image/png, image/webp, image/gif, application/pdf, text/plain, text/csv, text/markdown`, and the Word/Excel/PowerPoint types (`application/msword`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/vnd.ms-excel`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `application/vnd.ms-powerpoint`, `application/vnd.openxmlformats-officedocument.presentationml.presentation`). Policies on `storage.objects` for `authenticated`: insert and select where the bucket and first folder match `auth.uid()`. Mirror the bucket in `supabase/config.jsonc` `storage.buckets` so local and hosted agree.

#### 2. `task_attachments` table

**File**: `supabase/migrations/20270117100000_task_attachments.sql`

**Intent**: One row per task↔file link, synced to devices, soft-removed and undoable.

**Contract**: `public.task_attachments (id uuid pk, owner_id uuid not null default auth.uid(), task_id uuid not null, file_path text not null check (file_path like '<owner>/%'), name text not null check (char_length between 1 and 200), mime_type text not null, size_bytes bigint not null check (size_bytes between 1 and 10485760), removed_at timestamptz, purged_at timestamptz, created_at, updated_at, field_edited_at jsonb)`. Index `(task_id)`, `(file_path)`, `(owner_id, updated_at, id)` for incremental fetch. RLS owner select/insert/update (no delete), restrictive `"no tool tokens"`. `file_path`'s first segment must equal `owner_id`. At most 20 live attachments per task (checked in the change function). Merge via the existing `apply_changes` path with a new `sync.apply_task_attachment_change`: insert with all fields; update only `removed_at` (later edit wins).

#### 3. Repeat linking and storage total

**File**: `supabase/migrations/20270117100000_task_attachments.sql`

**Intent**: The next occurrence of a repeating task shares the original's files; the app can read total storage used.

**Contract**: `after insert` trigger on `public.tasks` (see Critical Implementation Details). `public.attachment_storage_used() returns bigint`: sum of `size_bytes` over distinct `file_path` among the owner's unpurged rows.

#### 4. Attachment names in search

**File**: `supabase/migrations/20270117100000_task_attachments.sql`

**Intent**: Server searches match words in live attachment names.

**Contract**: `create or replace` the two search functions again, adding the names of a task's live attachments to its word set.

#### 5. Client entity

**Files**: `src/lib/sync-model.ts`, `src/lib/attachments.ts` (new), `src/lib/sync-api.ts`, `src/lib/sync-engine.ts`, `src/lib/search.ts`

**Intent**: `task_attachment` becomes a synced entity (fetched incrementally, edited through the outbox); device search includes attachment names.

**Contract**: `EntityName` gains `'task_attachment'`; type `TaskAttachment { id, taskId, filePath, name, mimeType, sizeBytes, removedAt, purgedAt }`; engine methods `addAttachment(row)` and `setAttachmentRemoved(id, removed: boolean)`; `SearchField` gains `'attachment'`.

### Success Criteria:

#### Automated Verification:

- pgTAP passes, including new `supabase/tests/task_attachments.test.sql`: owner can upload and read in their own folder but not another's; anon refused; a tool token is refused on both the table and `storage.objects`; the bucket refuses an 11 MB object and an unlisted type; the 20-per-task cap; `removed_at` merges later edit wins; the repeat trigger copies live links only; `attachment_storage_used` counts a shared path once; both searches match attachment names. Existing `rls_guard` and `tool_token_guard` pass with the new table: `npm run test:db`
- Jest passes, including sync-engine add/remove/undo of an attachment and device search by attachment name: `npm test`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- `npm run db:reset` applies cleanly and the local Studio shows the private `attachments` bucket with the 10 MB limit

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Attachments in the App

### Overview

Pick, compress, check and upload files (queued when offline), list them on the task with open/remove/undo, and show storage used on Account.

### Changes Required:

#### 1. Picker dependency

**File**: `package.json`

**Intent**: Pick documents as well as images.

**Contract**: `npx expo install expo-document-picker` (read the SDK 58 docs for its web behaviour first, per AGENTS.md).

#### 2. Preparing a file

**File**: `src/lib/attachment-prepare.ts` (new)

**Intent**: Turn a picked asset into an upload-ready blob with a checked name, type and size.

**Contract**: `prepareAttachment(asset) → { ok: true, blob, name, mimeType, sizeBytes } | { ok: false, reason: 'too_large' | 'unsupported_type' | 'unreadable' }`. Images (not GIF) go through `ImageManipulator` at a 2400 px long side, JPEG 0.8, renamed to `.jpg`; other files pass through. Type decided from MIME, falling back to extension; the allow-list matches the bucket's. Size checked after compression (10 MB). Pure checks unit-tested; the manipulator call is injected.

#### 3. Upload queue

**Files**: `src/lib/attachment-queue.ts` (native stub), `src/lib/attachment-queue.web.ts`, `src/hooks/use-attachments.ts` (new)

**Intent**: Upload now when online; otherwise keep the blob in IndexedDB (`idb-keyval`) and retry on reconnect and app open with backoff; after a successful upload, enqueue the row. Before uploading, refuse if `attachment_storage_used() + size > 1 GB`.

**Contract**: `queueAttachment(taskId, prepared)`; queued items `{ id, taskId, name, mimeType, sizeBytes, state: 'waiting' | 'uploading' | 'failed', error? }` exposed by `useAttachments(taskId)` together with synced rows. Upload uses `supabase.storage.from('attachments').upload(path, blob, { contentType, upsert: false })`; a 402/5xx/network error keeps it queued (like the sync engine), a 4xx refusal marks it failed with Retry and Remove. Native stub refuses offline adds with a message.

#### 4. Attachments on the task screen

**Files**: `src/components/task-attachments.tsx` (new), `src/app/task/[id].tsx`

**Intent**: An "Attachments" section under Notes: Add (Photo / File), each item with a type icon, name, size and state; tap opens it via a short-lived signed URL (images in an in-app viewer, others in a new tab / with `download` name); Remove with Undo, following the existing undo pattern; offline, opening says it needs a connection. Clear messages for each refusal reason.

**Contract**: Signed URLs from `createSignedUrl(path, 600)`, created on tap only (no prefetch).

#### 5. Storage used on Account

**Files**: `src/components/storage-usage.tsx` (new), `src/app/account.tsx`

**Intent**: Show "Attachments: X MB of 1 GB", a warning from 800 MB, and a note that removed files free space after 30 days.

**Contract**: Reads `attachment_storage_used()` on open; thresholds as constants in `src/lib/attachments.ts`.

### Success Criteria:

#### Automated Verification:

- Jest passes, including `attachment-prepare` (types by MIME and extension, 10 MB after compression, GIF not recompressed, rename to .jpg), the upload queue (offline waits, reconnect uploads then enqueues the row, 4xx marks failed, 1 GB refusal) and the task-attachments component states: `npm test`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On the iPhone Home Screen app, a photo from the camera attaches, is about 0.5–1 MB, and stays readable when zoomed
- A PDF and a .docx attach from the web and open from the iPhone
- A file over 10 MB and an unsupported type are refused with a clear message
- A photo added in airplane mode shows "Waiting to upload" and uploads when the connection returns
- Removing an attachment and tapping Undo brings it back on both devices
- Account shows storage used, and the number goes up after an upload

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: AI Access to Notes and Attachment Names

### Overview

The owner's AI tools and the in-app chat read and edit notes and see attachment names; AI sort, research and breakdown use notes as context.

### Changes Required:

#### 1. Agent write path

**File**: `supabase/migrations/20270117110000_agent_notes.sql`

**Intent**: `public.apply_agent_changes` accepts `notes` on create and update, logs it in `ai_changes` with before/after (undoable), and records the replaced text in `task_note_versions` with source `ai`.

**Contract**: `agent_fields` gains `notes`; undo of an AI notes change goes through the existing undo path.

#### 2. MCP tools and chat

**Files**: `supabase/functions/kairos-mcp/tools.ts`, `supabase/functions/_shared/agent-deps.ts`, `supabase/functions/task-chat/chat.ts` (context only if needed)

**Intent**: `get_task` and `search_tasks` return `notes` and `attachments: [{ name, mime_type, size_bytes }]` (live only); `create_tasks` / `update_tasks` accept `notes` (max 20,000 chars). Tool descriptions say attachments are names only. The chat's task-scoped context includes notes.

**Contract**: `TASK_COLUMNS` gains `notes`; attachment summaries loaded in one query per call (no N+1); zod field schema gains `notes: z.string().max(20000)`.

#### 3. AI features read notes

**Files**: `supabase/functions/ai-sort/sort.ts` + `deps.ts`, `supabase/functions/task-research/index.ts`, `supabase/functions/task-breakdown/index.ts`

**Intent**: Notes (truncated to 2,000 characters) are added to the prompt context; the AI never writes notes from these features.

**Contract**: Column lists gain `notes`; prompt builders take an optional notes string.

### Success Criteria:

#### Automated Verification:

- pgTAP passes: agent create/update with notes, `ai_changes` before/after, undo restores the old note, note version with source `ai`: `npm run test:db`
- Edge-function tests pass: tools return notes and attachment names (not paths), accept notes, refuse over-long notes; sort/research/breakdown prompts include truncated notes: `npm run test:functions`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- In the in-app chat, "add 'bring the invoice' to the notes of <task>" changes the notes, and Undo restores them
- From Claude (MCP), get_task on a task with an attachment shows its name and size but no link

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 5: Purge Job, Backup and Docs

### Overview

Free storage automatically after 30 days, keep the Pi backup the only complete backup, and document the new pieces.

### Changes Required:

#### 1. Purge function and schedule

**Files**: `supabase/functions/attachments-purge/index.ts` (+ `purge.ts`, `purge_test.ts`), `supabase/migrations/20270117120000_attachment_purge_job.sql`, `src/lib/job-health.ts`

**Intent**: Nightly, delete objects whose every row has been removed — or whose task has been deleted — for 30 days, and objects with no row older than 1 day; mark those rows `purged_at`; write one `job_runs` row (ok or failed, with counts).

**Contract**: Cron `attachments-purge` daily (e.g. `30 3 * * *`) via `jobs.attachments_purge()` → `net.http_post` with Vault secrets `kairos_attachments_purge_url` + `kairos_cron_secret` (missing secrets → failed `job_runs` row, as for other jobs). The function checks `x-kairos-cron`, uses the service role, deletes in batches of 100 via `storage.from('attachments').remove(paths)`, and marks rows only after a successful remove. `JOBS` gains `{ name: 'attachments-purge', label: 'Attachment clean-up', intervalMs: 24h, graceMs: 2h }`.

#### 2. Pi backup of the bucket

**Files**: `ops/backup/kairos-backup.sh`, `ops/backup/README.md`, `ops/backup/RESTORE.md`, `ops/backup/test/*`

**Intent**: After the database dump, mirror the bucket incrementally (rclone over Supabase Storage's S3-compatible endpoint) into a local mirror, then sync it to an rclone `crypt` remote on Drive; files deleted upstream are moved to a dated `--backup-dir` kept 30 days. The restore check compares the mirror's file count with live `storage.objects` rows in the dump. A mirror failure fails the backup's `job_runs` row with its reason.

**Contract**: New `.env` keys on the Pi: `SUPABASE_S3_ENDPOINT`, `SUPABASE_S3_ACCESS_KEY_ID`, `SUPABASE_S3_SECRET_ACCESS_KEY`, `ATTACHMENTS_CRYPT_REMOTE`. RESTORE.md gains "restore attachment files" (`rclone copy` back to the bucket) after the database restore.

#### 3. Docs

**Files**: `context/foundation/infrastructure.md`, `supabase/README.md`, `AGENTS.md` (only if a hard rule changes)

**Intent**: Record the bucket, its limits, the purge job and Vault secret, the backup's S3 keys, and the storage budget (warn 800 MB, refuse at 1 GB).

**Contract**: infrastructure.md § Operational Story gains an "Attachments (S-15)" bullet; the Free-plan table row for storage is updated.

### Success Criteria:

#### Automated Verification:

- Edge-function tests pass: purge selects only fully-expired paths, keeps a path shared with a live repeat copy, removes orphan objects older than 1 day, marks rows only after a successful remove, writes ok/failed with counts: `npm run test:functions`
- pgTAP passes: `jobs.attachments_purge` writes a failed row when Vault secrets are missing: `npm run test:db`
- Jest passes, including `JOBS` contains `attachments-purge`: `npm test`
- Backup tests pass with a fake S3 remote (mirror, count check, mirror failure fails the run): `ops/backup/test/run-tests.sh`
- Typecheck, lint and web build pass: `npm run typecheck`, `npx expo lint`, `npm run build:web`

#### Manual Verification:

- After deploying, Account → Scheduled jobs shows "Attachment clean-up" ok after its first night
- The Pi's next nightly backup mirrors the bucket to Drive (encrypted file names) and reports ok
- A restore drill on the Pi's test restore brings back an attachment file

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding.

---

## Testing Strategy

### Unit Tests:

- `note-links` link splitting (URLs at edges, trailing punctuation, no false positives on emails).
- `attachment-prepare` type/size rules; upload queue states and retries.
- Sync engine: notes as one field, attachment add/remove/undo, repeat copy notes.
- Device search over notes and attachment names.
- Purge selection logic (pure function over rows + objects).

### Integration Tests:

- pgTAP: note history for winning and losing edits, storage policies with owner/other/anon/tool-token JWTs, bucket limits, repeat trigger, storage total, search, agent notes and undo, purge job secrets.
- Edge functions: MCP tools and chat return notes and attachment names only; purge function end to end against the local stack.
- Backup: run-tests with a fake S3 remote.

### Manual Testing Steps:

1. Write a note with a link on the web; open it on the iPhone; tap the link.
2. Edit one note offline on two devices; confirm the earlier version is restorable.
3. Attach a camera photo, a PDF and a .docx; open each on the other device.
4. Try an 11 MB file and a .zip; read the messages.
5. Attach in airplane mode; reconnect; confirm upload.
6. Delete the task, restore it via Undo; attachments are still there.
7. Complete a repeating task with an attachment; the next occurrence shows it.
8. Ask the chat to change a note; undo it.

## Performance Considerations

- Egress: no thumbnails or prefetch; signed URLs only on tap; the Pi mirror is incremental (only new files leave Supabase).
- Storage: ~0.5–1 MB per photo leaves room for about 1,000 photos within the 800 MB warning.
- MCP/chat: attachment summaries for a set of tasks in one query.
- Note history capped at 20 versions per task.

## Migration Notes

All migrations are additive (new column with a default, new tables, a bucket, policies, functions, a trigger, a cron schedule). Hosted deploy: `npx supabase db push --remote`, deploy `attachments-purge`, `kairos-mcp`, `task-chat`, `ai-sort`, `task-research`, `task-breakdown`, set Vault secret `kairos_attachments_purge_url`. Pi: add the S3 keys and crypt remote to `.env` before the first backup after deploy. Take a backup before pushing.

## References

- Roadmap: `context/foundation/roadmap.md` § S-15
- Image handling: `src/components/calendar-import.tsx`
- Job pattern: `supabase/migrations/20270111090000_research.sql:414-`
- Merge function: `supabase/migrations/20270111100000_research_hint.sql:28-34`
- Agent write path: `supabase/migrations/20270113090000_agent_access.sql:224-228`
- Repeat copies: `src/lib/sync-engine.ts:402`, `supabase/functions/kairos-mcp/repeat.ts`
- Backup: `ops/backup/kairos-backup.sh`, `ops/backup/RESTORE.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Notes End to End

#### Automated

- [x] 1.1 pgTAP passes incl. task_notes.test.sql — ea20585
- [x] 1.2 Jest passes incl. notes sync, repeat copy, note-links, device search — ea20585
- [x] 1.3 Edge-function tests pass (MCP repeat copy carries notes) — ea20585
- [x] 1.4 Typecheck and lint pass — ea20585
- [x] 1.5 Web build succeeds — ea20585

#### Manual

- [x] 1.6 Note with a link saves and the link opens — ea20585
- [x] 1.7 Concurrent offline edits keep the other text in Earlier versions, restorable — ea20585
- [x] 1.8 Repeat occurrence carries the notes — ea20585
- [x] 1.9 Search finds a task by a note-only word — ea20585

### Phase 2: Attachment Storage and Data

#### Automated

- [x] 2.1 pgTAP passes incl. task_attachments.test.sql and the guard tests — 9dcd8d8
- [x] 2.2 Jest passes incl. attachment sync and search by name — 9dcd8d8
- [x] 2.3 Typecheck and lint pass — 9dcd8d8

#### Manual

- [x] 2.4 db:reset applies; private attachments bucket with 10 MB limit visible — 9dcd8d8

### Phase 3: Attachments in the App

#### Automated

- [x] 3.1 Jest passes incl. attachment-prepare, upload queue, component states — 68a419b
- [x] 3.2 Typecheck and lint pass — 68a419b
- [x] 3.3 Web build succeeds — 68a419b

#### Manual

- [x] 3.4 iPhone camera photo attaches, ~0.5–1 MB, readable when zoomed — 68a419b
- [x] 3.5 PDF and .docx attach on web and open on iPhone — 68a419b
- [x] 3.6 Oversize and unsupported files refused with clear messages — 68a419b
- [x] 3.7 Offline photo waits, then uploads on reconnect — 68a419b
- [x] 3.8 Remove + Undo restores the attachment on both devices — 68a419b
- [x] 3.9 Account shows storage used, rising after upload — 68a419b

### Phase 4: AI Access to Notes and Attachment Names

#### Automated

- [x] 4.1 pgTAP passes incl. agent notes, ai_changes, undo, ai note version — 3b35edc
- [x] 4.2 Edge-function tests pass for tools, chat and AI features — 3b35edc
- [x] 4.3 Typecheck and lint pass — 3b35edc

#### Manual

- [x] 4.4 Chat changes a note and Undo restores it — 3b35edc
- [x] 4.5 MCP get_task shows attachment name and size, no link — 3b35edc

### Phase 5: Purge Job, Backup and Docs

#### Automated

- [x] 5.1 Edge-function tests pass for attachments-purge — f70d043
- [x] 5.2 pgTAP passes incl. purge job missing-secrets row — f70d043
- [x] 5.3 Jest passes incl. JOBS entry — f70d043
- [x] 5.4 Backup tests pass with a fake S3 remote — f70d043
- [x] 5.5 Typecheck, lint and web build pass — f70d043

#### Manual

- [x] 5.6 Attachment clean-up job shows ok after its first night — f70d043
- [x] 5.7 Pi nightly backup mirrors the bucket to Drive, encrypted — f70d043
- [x] 5.8 Restore drill brings back an attachment file — f70d043
