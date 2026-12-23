# Notes and Attachments — Plan Brief

> Full plan: `context/changes/notes-and-attachments/plan.md`

## What & Why

Roadmap S-15 (FR-013): the owner can add notes and file attachments to a task — one of the features needed before Kairos can replace the current task app. It is also the app's first file storage, so it has to fit the Supabase Free plan (1 GB storage, 5 GB egress a month) and keep the PRD guardrails: nothing silently lost, originals private, the Pi backup the only backup.

## Starting Point

Tasks have a title and the original capture text only; no notes, no Storage bucket, no document picker. Edits sync field by field with "later edit wins", repeat copies are made on the device, and the nightly backup copies only the database.

## Desired End State

On any task the owner writes plain-text notes with clickable links, and can restore an earlier version if one was overwritten. They attach photos (compressed on the device), PDFs and office/text files up to 10 MB, also offline (uploaded later), open them online, remove and undo. Search finds tasks by note words and file names; Account shows storage used. AI tools and the chat read and edit notes (undoable) and see attachment names. Files no live task uses are purged after 30 days, and the Pi backup mirrors them.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| File types | Images, PDFs, Word/Excel/PowerPoint, txt/csv/md | Covers receipts, quotes and documents; unknown types can't be previewed. |
| Size budget | 10 MB per file; warn at 800 MB; refuse past 1 GB | Leaves headroom on the Free plan and for photo capture (S-14). |
| Photo compression | 2400 px long side, JPEG ~0.8 | Photographed documents stay legible at ~0.5–1 MB. |
| Notes format | Plain text, links clickable | No editor library; easy for AI tools and search. |
| Concurrent note edits | Later edit wins; the other text kept in note history (20 per task) | Keeps the simple sync model without losing text. |
| Deleting | Soft remove + Undo; nightly job purges after 30 days | Undo restores files; storage is reclaimed. |
| Offline | List visible offline; opening needs a connection; adds queue and upload later | "Never lose a capture" without caching files. |
| AI access | Read and edit notes (logged, undoable); attachment names only | Chat can use notes; file contents never leave Supabase. |
| Repeats | Copy notes; next occurrence links the same files | Standing instructions and reference files carry over at no storage cost. |
| Search | Notes and attachment names, on device and server | Notes become useful for recall. |
| Backup | Pi mirrors the bucket incrementally, encrypted on Drive | Keeps the Pi backup complete with little egress. |

## Scope

**In scope:** notes + history, attachments (pick, compress, upload queue, open, remove/undo), owner-only storage policies, storage used on Account, search, AI tools/chat/AI features, purge job, Pi backup of files, docs.

**Out of scope:** rich text or markdown, offline file viewing, thumbnails (Pro-only), AI reading file contents, attachments outside tasks, data export, photo-to-task capture (S-14), merging concurrent note edits.

## Architecture / Approach

`tasks.notes` merges through `sync.apply_task_change`, which also writes `task_note_versions` for both the replaced text and a losing stale edit. Files live in a private `attachments` bucket under `<owner>/<file id>` (bucket enforces 10 MB and types; policies scope by owner folder; tool tokens refused). A synced `task_attachments` table holds one row per task↔file link; the device uploads first and queues the row after, and a trigger links the files to a repeat copy. A nightly `attachments-purge` edge function deletes expired files and writes `job_runs`. The Pi mirrors the bucket over Storage's S3 endpoint.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Notes end to end | Notes field, history and restore, links, repeat copy, search | Catching a stale (losing) edit inside the merge function |
| 2. Attachment storage and data | Bucket, owner-only policies, `task_attachments`, repeat linking, search | First storage policies; must prove tool tokens and other folders are refused |
| 3. Attachments in the app | Picker, compression, upload queue, task section, storage used | Offline queue on the iPhone Home Screen app; picker behaviour on web |
| 4. AI access | Tools and chat read/edit notes, see names; AI features read notes | Undo and note history through the agent path |
| 5. Purge job, backup, docs | Nightly purge in JOBS, Pi bucket mirror, docs | Backup changes on the Pi (S3 keys, crypt remote) |

**Prerequisites:** S-02 (archived). Supabase Storage S3 access keys created in the dashboard before phase 5's Pi step.
**Estimated effort:** ~4–5 sessions across 5 phases.

## Open Risks & Assumptions

- `expo-document-picker` on web in a Home Screen app is assumed to open the iOS file picker; verify in phase 3.
- IndexedDB may be cleared by iOS for a Home Screen app under storage pressure; queued files would then be lost before upload — the app already requests persistent storage (`navigator.storage.persist()`).
- Supabase Storage's S3 endpoint is assumed available on the Free plan; if not, the Pi falls back to a list-and-download script with the service key.

## Success Criteria (Summary)

- The owner keeps notes and files on tasks on both devices without losing text or uploads.
- Storage stays inside the Free plan, with a visible meter and automatic clean-up.
- Every attachment is in the nightly backup, and a restore drill brings files back.
